import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers HLE de console Win32 (KERNEL32) — módulo isolado, sem fiação no
 * runtime principal: quem integra chama
 * `registerConsoleHandlers(engine.hle, { log, setLastError, onWrite })`
 * (ver `registrarStubsUnity` como molde). NÃO registra nada em `runtime.ts`.
 *
 * Por que este módulo existe (evidência no runtime atual):
 * - `GetStdHandle` já existe, mas `SetStdHandle` é no-op que NÃO guarda o
 *   handle dado (um `GetStdHandle` seguinte devolveria o padrão, não o setado);
 * - `WriteConsoleW` existe (lê UTF-16 e loga), mas `WriteConsoleA` não;
 * - `GetConsoleMode`/`SetConsoleMode` são `noopStdcall(..., 0)`: retornam
 *   FALSE e nunca escrevem `*lpMode`;
 * - `ReadConsoleW/A`, `AllocConsole`, `FreeConsole` e
 *   `SetConsoleCtrlHandler` NÃO estão registrados (thunk não resolvido).
 * Registrar este módulo SOBRESCREVE os stubs do runtime com versões
 * coerentes (handles estáveis, modo escrito, `*written`/`*charsRead`).
 *
 * NÃO OBSERVADO: nenhuma chamada de console apareceu nos logs de execução
 * até aqui (baseline FNAF: 685 steps, fault `unmapped_memory` em VA garbage
 * antes de qualquer API de console) — estes handlers são preventivos.
 *
 * Convenção dos alvos: PE32+/x64 (ABI Microsoft x64) — retorno em RAX,
 * retorno por `ret` de 8 bytes. Como em `unity-stubs.ts`, os handlers
 * detectam x64 em runtime e fazem o retorno manualmente + `deferReturn()`;
 * em x86 usam `setReturn` + `retStdcall(argBytes)` (todas estas APIs são
 * stdcall). Handles sintéticos `-10/-11/-12` são os mesmos do runtime
 * principal (`STD_INPUT/OUTPUT/ERROR_HANDLE`); endereços truncam em 32 bits.
 *
 * `ReadConsoleW/A` sem entrada (host headless, sem buffer de teclado):
 * esvazia o buffer (terminador nulo), escreve `*charsRead = 0`, retorna
 * FALSE e seta `ERROR_GEN_FAILURE` (31) via `opts.setLastError` — falha
 * determinística e coerente, em vez de bloquear ou deixar lixo no buffer.
 */

export type LogLevelConsole = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface OpcoesConsoleHandlers {
  /** Log das chamadas (ex.: repassar ao `Win32Runtime.log`). Default: console.warn. */
  log?: (level: LogLevelConsole, message: string) => void;
  /**
   * Seta o last-error do runtime (ex.: `(c) => (runtime as any).setLastError(c)`).
   * Opcional: sem ele, retorno e ponteiros de saída continuam coerentes e o
   * código de erro só vai ao log.
   */
  setLastError?: (code: number) => void;
  /** Callback opcional com o texto escrito (ex.: acumular em stdoutBytes do runtime). */
  onWrite?: (text: string, stream: 'stdout' | 'stderr') => void;
  /** Handles std iniciais (default: -10/-11/-12 do runtime principal). */
  stdHandles?: { input?: number; output?: number; error?: number };
  /** Modo inicial de entrada (default: ENABLE_PROCESSED|LINE|ECHO_INPUT = 0x7). */
  initialInputMode?: number;
  /** Modo inicial de saída (default: ENABLE_PROCESSED_OUTPUT|WRAPAROUND = 0x81). */
  initialOutputMode?: number;
}

type HandlerConsole = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroConsoleHandlers =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerConsole): void }
  | { hle: HleRegistry };

export const ERROR_GEN_FAILURE = 31;
export const ERROR_INVALID_PARAMETER_CONSOLE = 87;
export const INVALID_HANDLE_VALUE_CONSOLE = 0xffffffff;

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const CONSOLE_HANDLERS_ESPERADOS: string[] = [
  'KERNEL32.DLL!WriteConsoleW',
  'KERNEL32.DLL!WriteConsoleA',
  'KERNEL32.DLL!ReadConsoleW',
  'KERNEL32.DLL!ReadConsoleA',
  'KERNEL32.DLL!GetStdHandle',
  'KERNEL32.DLL!SetStdHandle',
  'KERNEL32.DLL!SetConsoleCtrlHandler',
  'KERNEL32.DLL!GetConsoleMode',
  'KERNEL32.DLL!SetConsoleMode',
  'KERNEL32.DLL!AllocConsole',
  'KERNEL32.DLL!FreeConsole',
];

type RegistrarInterno = (dll: string, fn: string, handler: HandlerConsole) => void;

function resolverRegistro(registry: RegistroConsoleHandlers): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerConsole) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerConsole) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerConsole) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[CONSOLE] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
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

function definirRetorno(ctx: HleContext, valor: number, argBytes: number): void {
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
  if (typeof ctx.retStdcall === 'function') ctx.retStdcall(argBytes);
  else ctx.retCdecl();
}

function hex32(v: number): string {
  return '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

/** Lê um WCHAR do guest; null = endereço não mapeado/ilegível (para a leitura). */
function lerU16Guest(ctx: HleContext, addr: number): number | null {
  try {
    const mem = (ctx as unknown as { mem?: Record<string, unknown> }).mem;
    if (mem && typeof mem.readU16 === 'function') return (mem.readU16 as (a: number) => number)(addr >>> 0) & 0xffff;
    if (mem && typeof mem.readBytes === 'function') {
      const b = (mem.readBytes as (a: number, n: number) => Uint8Array)(addr >>> 0, 2);
      if (b && b.length >= 2) return (b[0] | (b[1] << 8)) & 0xffff;
    }
    if (typeof ctx.readU32 === 'function') return ctx.readU32(addr >>> 0) & 0xffff;
    return null;
  } catch {
    return null;
  }
}

/** Lê um byte ANSI do guest; null = endereço não mapeado/ilegível (para a leitura). */
function lerU8Guest(ctx: HleContext, addr: number): number | null {
  try {
    const mem = (ctx as unknown as { mem?: Record<string, unknown> }).mem;
    if (mem && typeof mem.readU8 === 'function') return (mem.readU8 as (a: number) => number)(addr >>> 0) & 0xff;
    if (mem && typeof mem.readBytes === 'function') {
      const b = (mem.readBytes as (a: number, n: number) => Uint8Array)(addr >>> 0, 1);
      if (b && b.length >= 1) return b[0] & 0xff;
    }
    if (typeof ctx.readU32 === 'function') return ctx.readU32(addr >>> 0) & 0xff;
    return null;
  } catch {
    return null;
  }
}

function escreverU32Guest(ctx: HleContext, addr: number, valor: number): boolean {
  if (!addr) return false;
  try {
    if (typeof ctx.writeU32 === 'function') { ctx.writeU32(addr >>> 0, valor >>> 0); return true; }
    const mem = (ctx as unknown as { mem?: Record<string, unknown> }).mem;
    if (mem && typeof mem.writeU32 === 'function') {
      (mem.writeU32 as (a: number, v: number) => void)(addr >>> 0, valor >>> 0);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function escreverU16Guest(ctx: HleContext, addr: number, valor: number): boolean {
  if (!addr) return false;
  try {
    const mem = (ctx as unknown as { mem?: Record<string, unknown> }).mem;
    if (mem && typeof mem.writeU16 === 'function') {
      (mem.writeU16 as (a: number, v: number) => void)(addr >>> 0, valor & 0xffff);
      return true;
    }
    if (mem && typeof mem.writeU8 === 'function') {
      const w8 = mem.writeU8 as (a: number, v: number) => void;
      w8(addr >>> 0, valor & 0xff);
      w8((addr + 1) >>> 0, (valor >> 8) & 0xff);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function escreverU8Guest(ctx: HleContext, addr: number, valor: number): boolean {
  if (!addr) return false;
  try {
    const mem = (ctx as unknown as { mem?: Record<string, unknown> }).mem;
    if (mem && typeof mem.writeU8 === 'function') {
      (mem.writeU8 as (a: number, v: number) => void)(addr >>> 0, valor & 0xff);
      return true;
    }
    if (typeof ctx.writeU32 === 'function') { ctx.writeU32(addr >>> 0, valor & 0xff); return true; }
    return false;
  } catch {
    return false;
  }
}

/**
 * Registra os handlers de console KERNEL32 neste registry. Idempotente na
 * prática (registrar de novo sobrescreve o handler anterior, como no
 * HleRegistry) — inclusive os stubs atuais do runtime para as mesmas APIs.
 * Nunca lança por chamada do guest: erro interno vira retorno 0 + log `error`.
 * Retorna as chaves canônicas registradas.
 */
export function registerConsoleHandlers(registry: RegistroConsoleHandlers, opts: OpcoesConsoleHandlers = {}): string[] {
  const registrar = resolverRegistro(registry);
  const log: (level: LogLevelConsole, message: string) => void =
    opts.log ?? ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  const setLastError = (code: number): void => {
    try { opts.setLastError?.(code >>> 0); } catch { /* last-error do host falhou: só logar já basta */ }
  };

  // Estado do console virtual (fechamento): handles estáveis dados,
  // modos por(stream) e handler de controle instalado pelo guest.
  let inputHandle = (opts.stdHandles?.input ?? 0xffffffF6) >>> 0; // STD_INPUT_HANDLE (-10)
  let outputHandle = (opts.stdHandles?.output ?? 0xffffffF5) >>> 0; // STD_OUTPUT_HANDLE (-11)
  let errorHandle = (opts.stdHandles?.error ?? 0xffffffF4) >>> 0; // STD_ERROR_HANDLE (-12)
  let inputMode = (opts.initialInputMode ?? 0x0007) >>> 0; // ENABLE_PROCESSED|LINE|ECHO_INPUT
  let outputMode = (opts.initialOutputMode ?? 0x0081) >>> 0; // ENABLE_PROCESSED_OUTPUT|WRAPAROUND
  let ctrlHandler = 0;
  let ctrlHandlerAdd = 0;
  let consoleAllocated = false;

  const chamadas = new Map<string, number>();
  const contar = (chave: string): number => {
    const n = (chamadas.get(chave) ?? 0) + 1;
    chamadas.set(chave, n);
    return n;
  };

  /** Wrapper: conta a chamada, protege contra exceções e aplica o retorno stdcall. */
  const reg = (fn: string, argBytes: number, corpo: (ctx: HleContext) => number): void => {
    registrar('KERNEL32.DLL', fn, (ctx) => {
      const imp = (ctx as unknown as { imp?: { displayName?: string } }).imp;
      const chave = (imp?.displayName ?? `KERNEL32.DLL!${fn}`).toUpperCase();
      const n = contar(chave);
      try {
        const valor = corpo(ctx);
        definirRetorno(ctx, valor, argBytes);
      } catch (erro) {
        log('error', `[CONSOLE] ${chave} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno 0 (chamada #${n})`);
        setLastError(ERROR_GEN_FAILURE);
        try { definirRetorno(ctx, 0, argBytes); } catch { /* nada mais a fazer */ }
      }
    });
  };

  const ehHandleEntrada = (h: number): boolean => (h >>> 0) === (inputHandle >>> 0);

  // --- WriteConsoleW/A: (hConsoleOutput, lpBuffer, nLength, lpNumberOfCharsWritten, lpReserved) -> BOOL ---
  const escreverConsole = (wide: boolean) => (ctx: HleContext): number => {
    const nome = wide ? 'WriteConsoleW' : 'WriteConsoleA';
    const h = lerArg(ctx, 0) >>> 0;
    const buf = lerArg(ctx, 1) >>> 0;
    const nLength = lerArg(ctx, 2) >>> 0;
    const writtenPtr = lerArg(ctx, 3) >>> 0;
    const stream: 'stdout' | 'stderr' = h === (errorHandle >>> 0) ? 'stderr' : 'stdout';

    if (!buf && nLength > 0) {
      if (writtenPtr) escreverU32Guest(ctx, writtenPtr, 0);
      setLastError(ERROR_INVALID_PARAMETER_CONSOLE);
      log('warn', `[CONSOLE] ${nome}(${hex32(h)}, NULL, ${nLength}) -> FALSE (ERROR_INVALID_PARAMETER)`);
      return 0;
    }
    if (nLength === 0) {
      if (writtenPtr) escreverU32Guest(ctx, writtenPtr, 0);
      setLastError(0);
      return 1;
    }

    const limite = Math.min(nLength, 0x10000);
    let texto = '';
    let lidos = 0;
    for (let i = 0; i < limite; i++) {
      const code = wide ? lerU16Guest(ctx, (buf + i * 2) >>> 0) : lerU8Guest(ctx, (buf + i) >>> 0);
      if (code === null) break; // página não mapeada: escrita parcial até aqui
      texto += String.fromCharCode(code);
      lidos++;
    }

    if (writtenPtr) escreverU32Guest(ctx, writtenPtr, lidos);
    if (lidos === 0) {
      setLastError(ERROR_INVALID_PARAMETER_CONSOLE);
      log('warn', `[CONSOLE] ${nome}(${hex32(h)}, ${hex32(buf)}, ${nLength}) -> FALSE (buffer ilegível, ERROR_INVALID_PARAMETER)`);
      return 0;
    }
    log('api', `[CONSOLE] ${nome}: ${texto}`);
    try { opts.onWrite?.(texto, stream); } catch { /* callback do host falhou: escrita já logada */ }
    setLastError(0);
    return 1;
  };
  reg('WriteConsoleW', 20, escreverConsole(true));
  reg('WriteConsoleA', 20, escreverConsole(false));

  // --- ReadConsoleW/A: (hConsoleInput, lpBuffer, nNumberOfCharsToRead, lpNumberOfCharsRead, lpReserved) -> BOOL ---
  // Sem entrada no host headless: buffer vazio + *charsRead=0 + FALSE/ERROR_GEN_FAILURE.
  const lerConsole = (wide: boolean) => (ctx: HleContext): number => {
    const nome = wide ? 'ReadConsoleW' : 'ReadConsoleA';
    const h = lerArg(ctx, 0) >>> 0;
    const buf = lerArg(ctx, 1) >>> 0;
    const nToRead = lerArg(ctx, 2) >>> 0;
    const charsReadPtr = lerArg(ctx, 3) >>> 0;
    if (charsReadPtr) escreverU32Guest(ctx, charsReadPtr, 0);
    if (buf && nToRead > 0) {
      if (wide) escreverU16Guest(ctx, buf, 0);
      else escreverU8Guest(ctx, buf, 0);
    }
    setLastError(ERROR_GEN_FAILURE);
    log('warn', `[CONSOLE] ${nome}(${hex32(h)}, ${hex32(buf)}, ${nToRead}) -> FALSE (sem entrada; *charsRead=0, ERROR_GEN_FAILURE)`);
    return 0;
  };
  reg('ReadConsoleW', 20, lerConsole(true));
  reg('ReadConsoleA', 20, lerConsole(false));

  // --- GetStdHandle/SetStdHandle: handles estáveis dados (Set vale para o Get seguinte) ---
  reg('GetStdHandle', 4, (ctx) => {
    const nStdHandle = lerArg(ctx, 0) | 0;
    let handle: number;
    if (nStdHandle === -10) handle = inputHandle;
    else if (nStdHandle === -11) handle = outputHandle;
    else if (nStdHandle === -12) handle = errorHandle;
    else {
      setLastError(ERROR_INVALID_PARAMETER_CONSOLE);
      log('warn', `[CONSOLE] GetStdHandle(${nStdHandle}) -> INVALID_HANDLE_VALUE (ERROR_INVALID_PARAMETER)`);
      return INVALID_HANDLE_VALUE_CONSOLE;
    }
    setLastError(0);
    log('api', `[CONSOLE] GetStdHandle(${nStdHandle}) -> ${hex32(handle)}`);
    return handle >>> 0;
  });

  reg('SetStdHandle', 8, (ctx) => {
    const nStdHandle = lerArg(ctx, 0) | 0;
    const hHandle = lerArg(ctx, 1) >>> 0;
    if (nStdHandle === -10) inputHandle = hHandle;
    else if (nStdHandle === -11) outputHandle = hHandle;
    else if (nStdHandle === -12) errorHandle = hHandle;
    else {
      setLastError(ERROR_INVALID_PARAMETER_CONSOLE);
      log('warn', `[CONSOLE] SetStdHandle(${nStdHandle}, ${hex32(hHandle)}) -> FALSE (ERROR_INVALID_PARAMETER)`);
      return 0;
    }
    setLastError(0);
    log('api', `[CONSOLE] SetStdHandle(${nStdHandle}, ${hex32(hHandle)}) -> TRUE`);
    return 1;
  });

  // --- SetConsoleCtrlHandler: (PHANDLER_ROUTINE, Add) -> BOOL; guarda o par (rotina nunca é invocada pelo host virtual) ---
  reg('SetConsoleCtrlHandler', 8, (ctx) => {
    ctrlHandler = lerArg(ctx, 0) >>> 0;
    ctrlHandlerAdd = lerArg(ctx, 1) >>> 0;
    setLastError(0);
    log('api', `[CONSOLE] SetConsoleCtrlHandler(${hex32(ctrlHandler)}, ${ctrlHandlerAdd ? 'TRUE' : 'FALSE'}) -> TRUE`);
    return 1;
  });

  // --- GetConsoleMode/SetConsoleMode: (hConsoleHandle, *lpMode / dwMode) -> BOOL ---
  reg('GetConsoleMode', 8, (ctx) => {
    const h = lerArg(ctx, 0) >>> 0;
    const lpMode = lerArg(ctx, 1) >>> 0;
    if (!lpMode) {
      setLastError(ERROR_INVALID_PARAMETER_CONSOLE);
      log('warn', `[CONSOLE] GetConsoleMode(${hex32(h)}, NULL) -> FALSE (ERROR_INVALID_PARAMETER)`);
      return 0;
    }
    const mode = ehHandleEntrada(h) ? inputMode : outputMode;
    if (!escreverU32Guest(ctx, lpMode, mode)) {
      setLastError(ERROR_INVALID_PARAMETER_CONSOLE);
      log('warn', `[CONSOLE] GetConsoleMode(${hex32(h)}, ${hex32(lpMode)}) -> FALSE (ponteiro ilegível)`);
      return 0;
    }
    setLastError(0);
    log('api', `[CONSOLE] GetConsoleMode(${hex32(h)}) -> TRUE, modo=${hex32(mode)}`);
    return 1;
  });

  reg('SetConsoleMode', 8, (ctx) => {
    const h = lerArg(ctx, 0) >>> 0;
    const mode = lerArg(ctx, 1) >>> 0;
    if (ehHandleEntrada(h)) inputMode = mode;
    else outputMode = mode;
    setLastError(0);
    log('api', `[CONSOLE] SetConsoleMode(${hex32(h)}, ${hex32(mode)}) -> TRUE`);
    return 1;
  });

  // --- AllocConsole/FreeConsole: no-op de sucesso logado (console virtual já existe) ---
  reg('AllocConsole', 0, () => {
    const jaAlocada = consoleAllocated;
    consoleAllocated = true;
    setLastError(0);
    log('info', `[CONSOLE] AllocConsole -> TRUE (no-op sucesso; console virtual já disponível${jaAlocada ? ', já alocada' : ''})`);
    return 1;
  });

  reg('FreeConsole', 0, () => {
    const estavaAlocada = consoleAllocated;
    consoleAllocated = false;
    setLastError(0);
    log('info', `[CONSOLE] FreeConsole -> TRUE (no-op sucesso${estavaAlocada ? '' : ' (nada alocado)'}; console virtual permanece)`);
    return 1;
  });

  return [...CONSOLE_HANDLERS_ESPERADOS];
}
