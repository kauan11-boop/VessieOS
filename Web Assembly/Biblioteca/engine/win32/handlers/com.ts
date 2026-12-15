import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers HLE mínimos de COM/OLE32 — módulo isolado, fiado pelo runtime via
 * `registerComHandlers(engine.hle, { log, setLastError })`.
 *
 * Evidência (execução FNAF, ~22,7M steps): o guest chama
 * `GetModuleHandleW(L"ole32.dll")` (retornava NULL: OLE32 não era semeado),
 * `GetProcAddress(NULL, "CoGetApartmentType")` (NULL) e
 * `CoGetContextToken` via IAT — sem handler, o retorno 0 vinha sem escrever
 * `*pdwContextToken`, e o guest dereferenciava o token 0 (fault VA=0x0).
 *
 * Escopo (só o observado + inicialização COM trivial):
 * - `CoInitialize/CoInitializeEx` -> S_OK (apartamento único STA lógico);
 * - `CoUninitialize` -> void;
 * - `CoGetApartmentType(pApt, pQual)` -> escreve APTTYPE_STA (0) e
 *   qualificador 0, retorna S_OK;
 * - `CoGetContextToken(pToken)` -> escreve token 1 (8 bytes), retorna S_OK.
 *
 * NÃO OBSERVADO: nenhum outro serviço COM (CoCreateInstance etc.) foi chamado
 * nessas execuções; quando aparecerem, viram handlers próprios com evidência.
 *
 * Convenção: módulos fiados DEPOIS do shim de ABI x64 do runtime tratam x64
 * manualmente (retorno em RAX + `ret` de 8 bytes + `deferReturn()`), como
 * `console.ts`; em x86 usam `setReturn` + `retStdcall(argBytes)`.
 */

export type LogLevelCom = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface OpcoesComHandlers {
  log?: (level: LogLevelCom, message: string) => void;
  setLastError?: (code: number) => void;
  /** Aloca bloco na memória guest (CoTaskMemAlloc); ausente = alocação falha honesta. */
  allocBytes?: (size: number, align?: number) => number;
}

type HandlerCom = (ctx: HleContext) => void;
export type RegistroComHandlers =
  | HleRegistry
  | { register(dll: string, functionName: string, handler: HandlerCom): void }
  | { registerHle(dll: string, functionName: string, handler: HandlerCom): void }
  | { hle: { register(dll: string, functionName: string, handler: HandlerCom): void } };

export const COM_HANDLERS_ESPERADOS: string[] = [
  'OLE32.DLL!CoInitialize',
  'OLE32.DLL!CoInitializeEx',
  'OLE32.DLL!CoUninitialize',
  'OLE32.DLL!CoGetApartmentType',
  'OLE32.DLL!CoGetContextToken',
  'OLE32.DLL!CoTaskMemAlloc',
  'OLE32.DLL!CoTaskMemRealloc',
  'OLE32.DLL!CoTaskMemFree',
  'OLE32.DLL!CoCreateInstance',
];

function resolverRegistro(registry: RegistroComHandlers): (dll: string, fn: string, h: HandlerCom) => void {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerCom) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerCom) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerCom) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[COM] registry sem register/registerHle/hle.register.');
}

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

/** Arg i sem truncar VA de 64 bits (como o shim do runtime). */
function lerArg(ctx: HleContext, i: number): number {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    const regsIdx = [1, 2, 8, 9];
    if (i < 4) return Number(cpu.regs[regsIdx[i]]);
    try {
      const rsp = Number(cpu.regs[4]);
      const addr = rsp + 40 + 8 * (i - 4); // ret addr (8) + shadow space (32)
      if (cpu.readU64) return Number(cpu.readU64(addr));
    } catch { /* cai para 0 */ }
    return 0;
  }
  return ctx.getArg(i) >>> 0;
}

function definirRetorno(ctx: HleContext, valor: number, argBytes: number): void {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; rip?: bigint; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    cpu.regs[0] = BigInt(valor >>> 0) & 0xffffffffffffffffn;
    try {
      const rsp = Number(cpu.regs[4]);
      const retAddr = cpu.readU64 ? cpu.readU64(rsp) : BigInt(ctx.readU32(rsp));
      cpu.regs[4] = (cpu.regs[4] + 8n) & 0xffffffffffffffffn;
      if (cpu.rip !== undefined) cpu.rip = retAddr;
    } catch { /* deferReturn evita ret duplicado */ }
    ctx.deferReturn();
    return;
  }
  ctx.setReturn(valor >>> 0);
  if (typeof ctx.retStdcall === 'function') ctx.retStdcall(argBytes);
}

function escreverU32(ctx: HleContext, addr: number, valor: number): void {
  if (!addr) return;
  const a = addr >>> 0;
  if (typeof ctx.writeU32 === 'function') { ctx.writeU32(a, valor >>> 0); return; }
  const mem = (ctx as unknown as { mem?: { writeU32?: (x: number, v: number) => void } }).mem;
  if (mem && typeof mem.writeU32 === 'function') mem.writeU32(a, valor >>> 0);
}

export function registerComHandlers(registry: RegistroComHandlers, opts: OpcoesComHandlers = {}): string[] {
  const reg = resolverRegistro(registry);
  const log = opts.log ?? (() => {});
  let initCount = 0;

  reg('OLE32.DLL', 'CoInitializeEx', (ctx) => {
    const repetido = initCount > 0;
    initCount++;
    log('api', `[COM] CoInitializeEx -> ${repetido ? 'S_FALSE' : 'S_OK'} (chamada #${initCount})`);
    definirRetorno(ctx, repetido ? 1 : 0, 8);
  });
  reg('OLE32.DLL', 'CoInitialize', (ctx) => {
    const repetido = initCount > 0;
    initCount++;
    log('api', `[COM] CoInitialize -> ${repetido ? 'S_FALSE' : 'S_OK'} (chamada #${initCount})`);
    definirRetorno(ctx, repetido ? 1 : 0, 4);
  });
  reg('OLE32.DLL', 'CoUninitialize', (ctx) => {
    initCount = Math.max(0, initCount - 1);
    log('api', '[COM] CoUninitialize -> void');
    definirRetorno(ctx, 0, 0);
  });
  reg('OLE32.DLL', 'CoGetApartmentType', (ctx) => {
    const pApt = lerArg(ctx, 0);
    const pQual = lerArg(ctx, 1);
    if (!pApt && !pQual) {
      log('warn', '[COM] CoGetApartmentType com ambos NULL -> E_POINTER');
      definirRetorno(ctx, 0x80004003, 8);
      return;
    }
    // APTTYPE_STA = 0; qualificador 0.
    escreverU32(ctx, pApt, 0);
    escreverU32(ctx, pQual, 0);
    log('api', `[COM] CoGetApartmentType -> APTTYPE_STA (pApt=0x${(pApt >>> 0).toString(16)})`);
    definirRetorno(ctx, 0, 8);
  });
  reg('OLE32.DLL', 'CoGetContextToken', (ctx) => {
    const pToken = lerArg(ctx, 0);
    if (!pToken) {
      log('warn', '[COM] CoGetContextToken com token NULL -> E_POINTER');
      definirRetorno(ctx, 0x80004003, 4);
      return;
    }
    // Token fictício não-nulo (8 bytes: ULONG_PTR).
    escreverU32(ctx, pToken, 1);
    if (ehX64(ctx)) escreverU32(ctx, pToken + 4, 0);
    log('api', `[COM] CoGetContextToken -> token=1 (p=0x${(pToken >>> 0).toString(16)})`);
    definirRetorno(ctx, 0, 4);
  });

  // CoTaskMemAlloc/Free/Realloc: contrato usado por SHGetKnownFolderPath e
  // pelos enumeradores COM. Alocações vivem até o unload da sessão; o Free é
  // no-op seguro (sem free na superfície do AddressSpace para esses blocos).
  reg('OLE32.DLL', 'CoTaskMemAlloc', (ctx) => {
    const size = lerArg(ctx, 0);
    let ptr = 0;
    try { ptr = opts.allocBytes ? opts.allocBytes(size >>> 0, 8) >>> 0 : 0; } catch { ptr = 0; }
    log(ptr ? 'api' : 'warn', `[COM] CoTaskMemAlloc(${size}) -> 0x${ptr.toString(16)}`);
    definirRetorno(ctx, ptr, 4);
  });
  reg('OLE32.DLL', 'CoTaskMemFree', (ctx) => {
    definirRetorno(ctx, 0, 4);
  });
  reg('OLE32.DLL', 'CoTaskMemRealloc', (ctx) => {
    const oldPtr = lerArg(ctx, 0);
    const size = lerArg(ctx, 1) >>> 0;
    let ptr = 0;
    try { ptr = opts.allocBytes ? opts.allocBytes(size, 8) >>> 0 : 0; } catch { ptr = 0; }
    if (ptr && oldPtr && size > 0) {
      try {
        const mem = (ctx as unknown as { mem?: { readU8?(a: number): number; writeU8?(a: number, v: number): void } }).mem;
        if (mem?.readU8 && mem?.writeU8) {
          for (let i = 0; i < size; i++) mem.writeU8(ptr + i, mem.readU8(oldPtr + i) & 0xff);
        }
      } catch { /* cópia best-effort: realloc com bloco ilegível não deve derrubar o guest */ }
    }
    log(ptr ? 'api' : 'warn', `[COM] CoTaskMemRealloc(0x${oldPtr.toString(16)}, ${size}) -> 0x${ptr.toString(16)}`);
    definirRetorno(ctx, ptr, 8);
  });
  // Sem servidor COM/fábricas reais: falha definida (REGDB_E_CLASSNOTREG) em
  // vez de sucesso fingido com objeto vazio.
  reg('OLE32.DLL', 'CoCreateInstance', (ctx) => {
    const ppv = lerArg(ctx, 4);
    if (ppv) escreverU32(ctx, ppv, 0);
    log('warn', '[COM] CoCreateInstance -> REGDB_E_CLASSNOTREG (sem fábricas COM neste runtime)');
    definirRetorno(ctx, 0x80040154, 20);
  });

  return [...COM_HANDLERS_ESPERADOS];
}
