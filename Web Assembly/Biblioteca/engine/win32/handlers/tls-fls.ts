import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers TLS/FLS reais do runtime principal — módulo isolado, sem fiação:
 * quem integra chama `registerTlsFlsHandlers(...)` (não-editado aqui por ordem
 * da tarefa; o integrador liga em `runtime.ts` no lugar dos stubs atuais).
 *
 * Evidência do problema (runtime.ts atual, linhas ~811-905):
 * - `TlsAlloc/TlsGetValue/TlsSetValue/TlsFree` são `noopStdcall` (0/0/1/1).
 * - `FlsAlloc` incrementa `flsNext`, mas `FlsGetValue` sempre retorna 0 e
 *   `FlsSetValue` retorna 1 SEM escrever nada — valor descartado.
 * O harness `scripts/run-fnaf.mjs` (mapa `docs/fnaf-memory-map.json`) mostra
 * o alvo chamando `FlsAlloc` + `FlsSetValue` antes do fault atual; a causa
 * raiz do fault NÃO foi afirmada aqui, mas persistir o valor é o contrato
 * real destas APIs.
 *
 * Semântica implementada (pedido da tarefa: UMA tabela coerente):
 * - Tabela única compartilhada por TLS e FLS: um só contador monotônico de
 *   índices e um só array de slots. Todo `*Alloc` (de qualquer família) pega
 *   o próximo índice livre do contador — índices são únicos entre as duas
 *   famílias, crescentes e NUNCA reutilizados após `*Free` (slot vira
 *   tombstone até o limite). Como os programas usam o índice retornado de
 *   forma opaca, a unicidade evita colisão entre um slot TLS e um FLS.
 *   (No Windows real TLS/FLS são namespaces separados; aqui não há troca de
 *   thread/fiber nesta engine, então a tabela única é a simplificação
 *   pedida — registrar para o integrador se um dia houver fibers reais.)
 * - `FlsAlloc(callback)` guarda o callback no slot (NÃO o invoca: não há
 *   teardown de fiber nesta engine); `TlsAlloc()` guarda 0.
 * - `*SetValue(idx, valor)`: slot alocado → grava e retorna 1 (TRUE);
 *   índice nunca alocado/liberado/fora da tabela → retorna 0 (FALSE).
 * - `*GetValue(idx)`: slot alocado → valor gravado (0 se nunca escrito);
 *   inválido/liberado → 0.
 * - `*Free(idx)`: slot alocado → limpa valor/callback, marca liberado e
 *   retorna 1; inválido/já liberado → 0 (FALSE).
 * - Esgotamento (`maxSlots`, default 4096): `*Alloc` retorna 0xFFFFFFFF
 *   (FLS_OUT_OF_INDEXES / TLS_OUT_OF_INDEXES).
 * - Valor é ponteiro: em x64 preservamos 64 bits (`bigint` no slot e em RAX);
 *   em x86 truncamos em 32 bits no retorno, como o restante da engine.
 *
 * Convenção dos alvos (padrão `engine/win32/unity-stubs.ts`): retorno x64 em
 * RAX + `ret` manual de 8 bytes + `deferReturn()`; x86 via
 * `setReturn()`+`retCdecl()`. Argumentos x64 em RCX,RDX,R8,R9 + pilha.
 * Erro interno nunca lança para o guest: vira retorno de falha + log `error`.
 */

export type LogLevelTlsFls = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface OpcoesTlsFls {
  /** Log das chamadas (ex.: repassar ao `Win32Runtime.log`). Default: console.warn. */
  log?: (level: LogLevelTlsFls, message: string) => void;
  /** Último erro Win32 em caminhos de falha (87 inválido, 8 sem slots). Opcional. */
  setLastError?: (code: number) => void;
  /** Máx. de índices alocáveis na tabela única. Default: 4096. */
  maxSlots?: number;
}

type HandlerTlsFls = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroTlsFls =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerTlsFls): void }
  | { hle: HleRegistry };

type RegistrarInterno = (dll: string, fn: string, handler: HandlerTlsFls) => void;

function resolverRegistro(registry: RegistroTlsFls): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerTlsFls) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerTlsFls) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerTlsFls) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[TLS/FLS] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

function paraBigInt(v: unknown): bigint {
  if (typeof v === 'bigint') return v & 0xffffffffffffffffn;
  if (typeof v === 'number' && Number.isFinite(v)) return BigInt(Math.trunc(v)) & 0xffffffffffffffffn;
  return 0n;
}

/** Lê o argumento i (0-based) como bigint: x64 → RCX,RDX,R8,R9 + pilha; x86 → pilha (32 bits). */
function lerArgBig(ctx: HleContext, i: number): bigint {
  const cpu = ctx.cpu as unknown as { regs?: unknown[]; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && Array.isArray(cpu.regs)) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) return paraBigInt(cpu.regs[regsIdx[i]]);
    try {
      const rsp = Number(paraBigInt(cpu.regs[4]) & 0xffffffffn) >>> 0;
      const addr = (rsp + 40 + 8 * (i - 4)) >>> 0; // ret addr (8) + shadow space (32) = +40
      if (cpu.readU64) return cpu.readU64(addr) & 0xffffffffffffffffn;
    } catch { /* cai para 0 abaixo */ }
    return 0n;
  }
  return BigInt(ctx.getArg(i) >>> 0);
}

/** Índice como DWORD (0-based a partir do retorno de *Alloc). */
function lerIndice(ctx: HleContext, i: number): number {
  return Number(lerArgBig(ctx, i) & 0xffffffffn) >>> 0;
}

function definirRetorno(ctx: HleContext, valor: number | bigint, argBytesX86 = 0): void {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; rip?: bigint; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    cpu.regs[0] = (typeof valor === 'bigint' ? valor : BigInt(valor >>> 0)) & 0xffffffffffffffffn; // RAX
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const retAddr = cpu.readU64 ? cpu.readU64(rsp) : BigInt(ctx.readU32(rsp));
      cpu.regs[4] = (cpu.regs[4] + 8n) & 0xffffffffffffffffn; // consome o ret addr de 8 bytes
      if (cpu.rip !== undefined) cpu.rip = retAddr;
      else (cpu as unknown as { rip: bigint }).rip = retAddr;
    } catch { /* retorno manual falhou: deferReturn evita o retCdecl duplicar */ }
    ctx.deferReturn();
    return;
  }
  ctx.setReturn(Number((typeof valor === 'bigint' ? valor : BigInt(valor >>> 0)) & 0xffffffffn));
  ctx.retStdcall(argBytesX86);
}

function fmtValor(v: number | bigint): string {
  return '0x' + (typeof v === 'bigint' ? (v & 0xffffffffffffffffn).toString(16) : (v >>> 0).toString(16));
}

const ERROR_INVALID_PARAMETER = 87;
const ERROR_NOT_ENOUGH_MEMORY = 8;
const OUT_OF_INDEXES = 0xffffffff;

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const TLS_FLS_ESPERADOS: string[] = [
  'KERNEL32.DLL!FlsAlloc',
  'KERNEL32.DLL!FlsGetValue',
  'KERNEL32.DLL!FlsSetValue',
  'KERNEL32.DLL!FlsFree',
  'KERNEL32.DLL!TlsAlloc',
  'KERNEL32.DLL!TlsGetValue',
  'KERNEL32.DLL!TlsSetValue',
  'KERNEL32.DLL!TlsFree',
];

interface SlotTlsFls {
  alocado: boolean;
  valor: bigint;
  callback: bigint;
}

/**
 * Registra os 8 handlers TLS/FLS reais neste registry, sobre UMA tabela
 * compartilhada (ver cabeçalho). Retorna as chaves canônicas registradas.
 */
export function registerTlsFlsHandlers(registry: RegistroTlsFls, opts: OpcoesTlsFls = {}): string[] {
  const registrar = resolverRegistro(registry);
  const log: (level: LogLevelTlsFls, message: string) => void =
    opts.log ?? ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  const setLastError = opts.setLastError;
  const maxSlots = Number.isInteger(opts.maxSlots) && (opts.maxSlots as number) > 0 ? (opts.maxSlots as number) : 4096;

  const slots: SlotTlsFls[] = [];
  let proximoIndice = 0;
  const chamadas = new Map<string, number>();

  const contar = (chave: string): number => {
    const n = (chamadas.get(chave) ?? 0) + 1;
    chamadas.set(chave, n);
    return n;
  };

  const falhar = (code: number): void => {
    try { setLastError?.(code); } catch { /* last-error do host não pode derrubar o handler */ }
  };

  /** Slot válido para uso: já alocado e não liberado. */
  const slotValido = (idx: number): SlotTlsFls | null => {
    if (!Number.isInteger(idx) || idx < 0 || idx >= slots.length) return null;
    const s = slots[idx];
    return s && s.alocado ? s : null;
  };

  const alocar = (callback: bigint): number | null => {
    if (proximoIndice >= maxSlots) return null;
    const idx = proximoIndice++;
    slots[idx] = { alocado: true, valor: 0n, callback };
    return idx;
  };

  type Fabrica = (ctx: HleContext) => number | bigint;
  const ARG_BYTES_TLS: Record<string, number> = {
    FlsAlloc: 4, FlsGetValue: 4, FlsSetValue: 8, FlsFree: 4,
    TlsAlloc: 0, TlsGetValue: 4, TlsSetValue: 8, TlsFree: 4,
  };
  const registrarHandler = (fn: string, valorFalha: number | bigint, fabrica: Fabrica): void => {
    registrar('KERNEL32.DLL', fn, (ctx) => {
      const imp = (ctx as unknown as { imp?: { displayName?: string } }).imp;
      const chave = (imp?.displayName ?? `KERNEL32.DLL!${fn}`).toUpperCase();
      const argBytes = ARG_BYTES_TLS[fn] ?? 0;
      const n = contar(chave);
      try {
        const valor = fabrica(ctx);
        log('api', `[TLS/FLS] ${chave} -> ${fmtValor(valor)} (chamada #${n})`);
        definirRetorno(ctx, valor, argBytes);
      } catch (erro) {
        falhar(ERROR_INVALID_PARAMETER);
        log('error', `[TLS/FLS] ${chave} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno ${fmtValor(valorFalha)}`);
        try { definirRetorno(ctx, valorFalha, argBytes); } catch { /* nada mais a fazer */ }
      }
    });
  };

  const getValue = (ctx: HleContext): bigint => {
    const idx = lerIndice(ctx, 0);
    const s = slotValido(idx);
    if (!s) { falhar(ERROR_INVALID_PARAMETER); return 0n; }
    return s.valor;
  };

  const setValue = (ctx: HleContext): number => {
    const idx = lerIndice(ctx, 0);
    const s = slotValido(idx);
    if (!s) { falhar(ERROR_INVALID_PARAMETER); return 0; }
    s.valor = lerArgBig(ctx, 1);
    return 1;
  };

  const freeValue = (ctx: HleContext): number => {
    const idx = lerIndice(ctx, 0);
    const s = slotValido(idx);
    if (!s) { falhar(ERROR_INVALID_PARAMETER); return 0; }
    s.alocado = false;
    s.valor = 0n;
    s.callback = 0n;
    return 1;
  };

  // --- FLS ---
  registrarHandler('FlsAlloc', OUT_OF_INDEXES, (ctx) => {
    const callback = lerArgBig(ctx, 0);
    const idx = alocar(callback);
    if (idx === null) { falhar(ERROR_NOT_ENOUGH_MEMORY); return OUT_OF_INDEXES; }
    return idx;
  });
  registrarHandler('FlsGetValue', 0n, getValue);
  registrarHandler('FlsSetValue', 0, setValue);
  registrarHandler('FlsFree', 0, freeValue);

  // --- TLS (mesma tabela dos FLS acima) ---
  registrarHandler('TlsAlloc', OUT_OF_INDEXES, () => {
    const idx = alocar(0n);
    if (idx === null) { falhar(ERROR_NOT_ENOUGH_MEMORY); return OUT_OF_INDEXES; }
    return idx;
  });
  registrarHandler('TlsGetValue', 0n, getValue);
  registrarHandler('TlsSetValue', 0, setValue);
  registrarHandler('TlsFree', 0, freeValue);

  return [...TLS_FLS_ESPERADOS];
}

/** Alias PT-BR no padrão dos demais módulos (`registrarStubsUnity`). */
export const registrarTlsFlsHandlers = registerTlsFlsHandlers;
