import type { HleRegistry } from '../loader/iat-resolver';
import type { HleContext } from '../cpu';

/**
 * Stubs HLE no-op (com sucesso plausível) para as DLLs nativas da Unity do
 * alvo `FAP N.A.F. ARCADE MODE.exe` — módulo isolado, sem fiação no runtime:
 * quem integra chama `registrarStubsUnity(...)` (ver relatório do agente 21/22).
 *
 * Evidência (inventário PE estático, sem executar código do alvo):
 * - O launcher (x64) importa UMA função de `UnityPlayer.dll`: `UnityMain`
 *   (+ 65 de KERNEL32, já cobertos pelo Win32Runtime).
 * - `GameAssembly.dll` (x64) importa 13 funções (mangled MSVC) de
 *   `baselib.dll` — listadas abaixo, nome a nome.
 * - Nenhum PE da pasta importa `GameAssembly.dll` (a UnityPlayer a carrega
 *   dinamicamente); por isso só entram aqui exports dela com semântica de
 *   no-op evidente pelo nome (`mono_pal_init`, `DllCanUnloadNow`), marcados
 *   como preventivos: a chamada dessas duas NÃO foi observada em execução.
 *
 * Execução dinâmica observada (baseline, antes destes stubs): o launcher
 * parou no step 23 em opcode x64 não suportado (0xC1) ANTES de chamar
 * `UnityMain` — logo, `DLL!Função` faltante DESTE trio não apareceu em log;
 * a tabela abaixo cobre o grafo de imports estático, que é o que surgirá
 * nos logs assim que o bloqueio anterior (CPU x64) for resolvido.
 *
 * Convenção dos alvos: todos PE32+/x64 (ABI Microsoft x64) — retorno em
 * RAX, retorno por `ret` de 8 bytes. Os handlers detectam x64 em runtime
 * (presença de `regs[]`/`rip` na CPU) e, nesse caso, fazem o retorno de
 * 8 bytes manualmente + `deferReturn()`; em x86 usam `retCdecl()` (padrão
 * do despachante, que também cobre o caso se o handler não retornar).
 * Valores sintéticos (handles/ponteiros) ficam na faixa baixa (< 2^32)
 * porque o AddressSpace desta engine trunca endereços em 32 bits.
 */

export type LogLevelStubsUnity = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface OpcoesStubsUnity {
  /** Log das chamadas (ex.: repassar ao `Win32Runtime.log`). Default: console.warn. */
  log?: (level: LogLevelStubsUnity, message: string) => void;
}

type HandlerStubsUnity = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroStubsUnity =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerStubsUnity): void }
  | { hle: HleRegistry };

type RegistrarInterno = (dll: string, fn: string, handler: HandlerStubsUnity) => void;

function resolverRegistro(registry: RegistroStubsUnity): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerStubsUnity) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerStubsUnity) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerStubsUnity) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[UNITY-STUB] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

/** Lê o argumento i (0-based) na ABI certa: x64 → RCX,RDX,R8,R9 + pilha; x86 → pilha. */
function lerArg(ctx: HleContext, i: number): number {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) return Number(cpu.regs[regsIdx[i]] & 0xffffffffn) >>> 0;
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const addr = (rsp + 8 + 8 * (i - 4)) >>> 0; // shadow space de 32 bytes já incluso no +8 do ret addr
      if (cpu.readU64) return Number(cpu.readU64(addr) & 0xffffffffn) >>> 0;
    } catch { /* cai para 0 abaixo */ }
    return 0;
  }
  return ctx.getArg(i) >>> 0;
}

function definirRetorno(ctx: HleContext, valor: number): void {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; rip?: bigint; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    cpu.regs[0] = BigInt(valor >>> 0) & 0xffffffffffffffffn; // RAX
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
  ctx.setReturn(valor >>> 0);
  ctx.retCdecl();
}

function escreverU64Seguro(ctx: HleContext, addr: number, valor: number): boolean {
  if (!addr) return false;
  try {
    ctx.writeU32(addr >>> 0, valor >>> 0);
    ctx.writeU32((addr + 4) >>> 0, 0);
    return true;
  } catch {
    return false;
  }
}

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const STUBS_UNITY_ESPERADOS: string[] = [
  'UNITYPLAYER.DLL!UnityMain',
  'BASELIB.DLL!?Baselib_ErrorState_Explain@il2cpp_baselib@@YAIPEBUBaselib_ErrorState@1@QEADIW4Baselib_ErrorState_ExplainVerbosity@1@@Z',
  'BASELIB.DLL!?Baselib_DynamicLibrary_FromNativeHandle@il2cpp_baselib@@YA?AUBaselib_DynamicLibrary_Handle@1@_KIPEAUBaselib_ErrorState@1@@Z',
  'BASELIB.DLL!?Baselib_SystemSemaphore_TryTimedAcquire@il2cpp_baselib@@YA_NUBaselib_SystemSemaphore_Handle@1@I@Z',
  'BASELIB.DLL!?Baselib_SystemSemaphore_TryAcquire@il2cpp_baselib@@YA_NUBaselib_SystemSemaphore_Handle@1@@Z',
  'BASELIB.DLL!?Baselib_Thread_YieldExecution@il2cpp_baselib@@YAXXZ',
  'BASELIB.DLL!?Baselib_DynamicLibrary_GetFunction@il2cpp_baselib@@YAPEAXUBaselib_DynamicLibrary_Handle@1@PEBDPEAUBaselib_ErrorState@1@@Z',
  'BASELIB.DLL!?Baselib_SystemSemaphore_CreateInplace@il2cpp_baselib@@YA?AUBaselib_SystemSemaphore_Handle@1@PEAX@Z',
  'BASELIB.DLL!?Baselib_DynamicLibrary_OpenUtf16@il2cpp_baselib@@YA?AUBaselib_DynamicLibrary_Handle@1@PEBGPEAUBaselib_ErrorState@1@@Z',
  'BASELIB.DLL!?Baselib_SystemSemaphore_Acquire@il2cpp_baselib@@YAXUBaselib_SystemSemaphore_Handle@1@@Z',
  'BASELIB.DLL!?Baselib_Thread_GetCurrentThreadId@il2cpp_baselib@@YA_JXZ',
  'BASELIB.DLL!?Baselib_SystemSemaphore_Release@il2cpp_baselib@@YAXUBaselib_SystemSemaphore_Handle@1@I@Z',
  'BASELIB.DLL!?Baselib_SystemSemaphore_FreeInplace@il2cpp_baselib@@YAXUBaselib_SystemSemaphore_Handle@1@@Z',
  'BASELIB.DLL!?Baselib_DynamicLibrary_Close@il2cpp_baselib@@YAXUBaselib_DynamicLibrary_Handle@1@@Z',
  'GAMEASSEMBLY.DLL!mono_pal_init',
  'GAMEASSEMBLY.DLL!DllCanUnloadNow',
];

/**
 * Registra os stubs Unity neste registry. Idempotente na prática (registrar
 * de novo sobrescreve o handler anterior, como no HleRegistry). Nunca lança
 * por chamada do guest: erro interno vira retorno 0 + log `error`.
 * Retorna as chaves canônicas registradas.
 */
export function registrarStubsUnity(registry: RegistroStubsUnity, opcoes: OpcoesStubsUnity = {}): string[] {
  const registrar = resolverRegistro(registry);
  const log: (level: LogLevelStubsUnity, message: string) => void =
    opcoes.log ?? ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  const chamadas = new Map<string, number>();
  let seqHandle = 0;
  let seqPonteiro = 0;
  const novoHandle = (): number => (0x0b000100 + (seqHandle++) * 0x10) >>> 0;
  const novoPonteiroSintetico = (): number => (0xfe000100 + (seqPonteiro++) * 4) >>> 0;

  const contar = (chave: string): number => {
    const n = (chamadas.get(chave) ?? 0) + 1;
    chamadas.set(chave, n);
    return n;
  };

  type Fabrica = (ctx: HleContext, chave: string) => number;
  const stubGenerico = (fabrica: Fabrica): HandlerStubsUnity => (ctx) => {
    const imp = (ctx as unknown as { imp?: { displayName?: string } }).imp;
    const chave = (imp?.displayName ?? 'DESCONHECIDA').toUpperCase();
    const n = contar(chave);
    try {
      const valor = fabrica(ctx, chave);
      log('api', `[UNITY-STUB] ${chave} -> ${valor >>> 0} (no-op seguro, chamada #${n})`);
      definirRetorno(ctx, valor);
    } catch (erro) {
      log('error', `[UNITY-STUB] ${chave} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno 0`);
      try { definirRetorno(ctx, 0); } catch { /* nada mais a fazer */ }
    }
  };

  /** Registra um stub simples cujo retorno é produzido por `fabrica`. */
  const reg = (dll: string, fn: string, fabrica: Fabrica): void => {
    registrar(dll, fn, stubGenerico(fabrica));
  };

  // --- UnityPlayer.dll: única função importada pelo launcher ---
  // UnityMain ≈ WinMain do player; no-op de sucesso = sair com código 0
  // (o jogo real NÃO roda — quem roda é a UnityPlayer.dll nativa).
  reg('UnityPlayer.dll', 'UnityMain', () => 0);

  // --- baselib.dll: os 13 imports de GameAssembly.dll (nomes exatos do PE) ---
  // Retornos inferidos da assinatura mangled (MSVC x64); struct-por-valor
  // pequena volta em RAX — handles sintéticos não-nulos passam em checagens
  // de validade, mas NÃO representam recurso real (ver log de cada chamada).
  const zero = (): number => 0;
  reg('baselib.dll', '?Baselib_ErrorState_Explain@il2cpp_baselib@@YAIPEBUBaselib_ErrorState@1@QEADIW4Baselib_ErrorState_ExplainVerbosity@1@@Z', (ctx) => {
    // (const ErrorState*, char* buffer, unsigned size, verbosity) -> unsigned
    const buf = lerArg(ctx, 1);
    const size = lerArg(ctx, 2);
    if (buf && size > 0) { try { ctx.writeBytes(buf, new Uint8Array([0])); } catch { /* buffer inválido: ignora */ } }
    return 0; // nenhum texto explicativo produzido
  });
  reg('baselib.dll', '?Baselib_DynamicLibrary_FromNativeHandle@il2cpp_baselib@@YA?AUBaselib_DynamicLibrary_Handle@1@_KIPEAUBaselib_ErrorState@1@@Z', () => novoHandle());
  reg('baselib.dll', '?Baselib_SystemSemaphore_TryTimedAcquire@il2cpp_baselib@@YA_NUBaselib_SystemSemaphore_Handle@1@I@Z', () => 1); // bool: adquirido
  reg('baselib.dll', '?Baselib_SystemSemaphore_TryAcquire@il2cpp_baselib@@YA_NUBaselib_SystemSemaphore_Handle@1@@Z', () => 1); // bool: adquirido
  reg('baselib.dll', '?Baselib_Thread_YieldExecution@il2cpp_baselib@@YAXXZ', zero); // void
  reg('baselib.dll', '?Baselib_DynamicLibrary_GetFunction@il2cpp_baselib@@YAPEAXUBaselib_DynamicLibrary_Handle@1@PEBDPEAUBaselib_ErrorState@1@@Z', () => novoPonteiroSintetico());
  reg('baselib.dll', '?Baselib_SystemSemaphore_CreateInplace@il2cpp_baselib@@YA?AUBaselib_SystemSemaphore_Handle@1@PEAX@Z', (ctx) => {
    // (void* storage) -> Handle por valor; grava o handle sintético na storage.
    const handle = novoHandle();
    escreverU64Seguro(ctx, lerArg(ctx, 0), handle);
    return handle;
  });
  reg('baselib.dll', '?Baselib_DynamicLibrary_OpenUtf16@il2cpp_baselib@@YA?AUBaselib_DynamicLibrary_Handle@1@PEBGPEAUBaselib_ErrorState@1@@Z', () => novoHandle());
  reg('baselib.dll', '?Baselib_SystemSemaphore_Acquire@il2cpp_baselib@@YAXUBaselib_SystemSemaphore_Handle@1@@Z', zero); // void
  reg('baselib.dll', '?Baselib_Thread_GetCurrentThreadId@il2cpp_baselib@@YA_JXZ', () => 1); // __int64: thread principal fictícia
  reg('baselib.dll', '?Baselib_SystemSemaphore_Release@il2cpp_baselib@@YAXUBaselib_SystemSemaphore_Handle@1@I@Z', zero); // void
  reg('baselib.dll', '?Baselib_SystemSemaphore_FreeInplace@il2cpp_baselib@@YAXUBaselib_SystemSemaphore_Handle@1@@Z', zero); // void
  reg('baselib.dll', '?Baselib_DynamicLibrary_Close@il2cpp_baselib@@YAXUBaselib_DynamicLibrary_Handle@1@@Z', zero); // void

  // --- GameAssembly.dll: exports preventivos (chamada NÃO OBSERVADA; ver cabeçalho) ---
  reg('GameAssembly.dll', 'mono_pal_init', zero); // init da PAL do IL2CPP: no-op
  reg('GameAssembly.dll', 'DllCanUnloadNow', zero); // COM: S_OK (0) = pode descarregar

  return [...STUBS_UNITY_ESPERADOS];
}
