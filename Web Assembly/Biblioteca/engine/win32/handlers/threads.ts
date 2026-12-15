import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';
import type {
  GuestThreadRecord,
  ThreadScheduler,
  ThreadSchedulerEngineLike,
} from '../thread-scheduler';

export type { GuestThreadRecord, ThreadScheduler, ThreadSchedulerEngineLike } from '../thread-scheduler';

/**
 * Handlers HLE de threads/fibras do runtime principal (KERNEL32) — modelo de
 * ESTADO sintético, sem execução real de thread/fibra guest (módulo isolado:
 * `runtime.ts` NÃO foi alterado; quem integra chama
 * `registerThreadHandlers(engine.hle /* ou engine *, runtime)`).
 *
 * Evidência: no baseline (docs/fnaf-memory-map.json + run-fnaf), o launcher
 * x64 chama `GetCurrentThreadId`/`GetCurrentProcessId`, hoje no-op no
 * runtime retornando 1 para ambos (runtime.ts, noopStdcall). Este módulo
 * substitui esse par por IDs estáveis e coerentes (PID != TID principal,
 * TIDs de CreateThread distintos e resolvidos por GetThreadId).
 *
 * Semântica (WinAPI real → modelo):
 * - CreateThread: registra thread sintética {handle, id, start, param,
 *   stackSize, creationFlags, suspendCount (CREATE_SUSPENDED)} e devolve o
 *   handle; escreve o TID em lpThreadId se não-nulo. OPCIONAL: se o integrador
 *   passar um `ThreadScheduler` (3º argumento de registerThreadHandlers, ou
 *   `runtime.threadScheduler` + `runtime.engine`), o start address é ENFILEIRADO
 *   nele (pilha própria, contexto x64) e executa em fatias cooperativas quando
 *   o runtime chamar `scheduler.runPending(engine, slice)` nos bloqueios da
 *   thread principal (Sleep/Wait/SleepConditionVariable) — ver o cabeçalho de
 *   `../thread-scheduler.ts`. Sem scheduler (ou se o spawn falhar), o
 *   comportamento é o sintético original: start NUNCA executado.
 * - ExitThread: marca a thread "atual" (principal, salvo troca de modelo) como
 *   terminada guardando o exit code e RETORNA ao caller guest — divergência
 *   honesta: a API real nunca retorna.
 * - SuspendThread/ResumeThread: contador de suspensão por thread (retorna o
 *   valor anterior, como a API); handle inválido/terminado → 0xFFFFFFFF.
 * - QueueUserAPC: enfileira {pfn, data} na thread e retorna 1. A entrega só
 *   ocorreria em espera alertável — nenhuma espera alertável é modelada, logo
 *   APCs são registrados e NUNCA entregues/executados.
 * - ConvertThreadToFiber/CreateFiber/DeleteFiber/SwitchToFiber: handles
 *   sintéticos + troca de "fibra atual" apenas registrada em estado. A fibra
 *   secundária NUNCA é executada (SwitchToFiber retorna de imediato ao caller,
 *   divergência honesta vs. API real, que só voltaria numa troca posterior).
 * - GetThreadContext/SetThreadContext: round-trip opaco de até
 *   CONTEXT_BYTES (1232, tamanho do CONTEXT x64) por thread. Não há
 *   suspensão exigida nem aplicação de registradores (a CPU guest é única).
 * - TerminateThread: marca a thread como terminada com o exit code.
 *
 * ABI: x64 (MS x64) lê RCX/RDX/R8/R9 + pilha e retorna em RAX com pop manual
 * do endereço de retorno (padrão de unity-stubs.ts, que este módulo espelha);
 * x86 usa getArg + retStdcall(bytes) como os handlers do runtime principal.
 * Handles/valores sintéticos ficam < 2^32 (AddressSpace desta engine trunca
 * endereços em 32 bits).
 */

export type LogLevelThreads = 'info' | 'warn' | 'error' | 'api' | 'ok';

/** Superfície mínima do runtime realmente usada (estrutural; Win32Runtime satisfaz). */
export interface ThreadRuntimeLike {
  log?(level: LogLevelThreads, message: string): void;
  lastErrorCode?: number;
  /** Privado no Win32Runtime (setLastError): acessado via cast somente-leitura de método. */
  setLastError?(code: number): void;
  /** Scheduler cooperativo opcional (override via 3º argumento tem prioridade). */
  threadScheduler?: ThreadScheduler | null;
  /** Engine usada no spawn automático (default quando o 3º argumento não a traz). */
  engine?: ThreadSchedulerEngineLike | null;
}

/**
 * Opções aditivas de `registerThreadHandlers` (3º argumento, opcional — chamadas
 * existentes com 1-2 argumentos continuam válidas e sintéticas).
 */
export interface ThreadHandlersOptions {
  scheduler?: ThreadScheduler | null;
  engine?: ThreadSchedulerEngineLike | null;
}

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle` (padrão unity-stubs). */
export type RegistroThreads =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: (ctx: HleContext) => void): void }
  | { hle: HleRegistry };

export interface ApcSintetico {
  pfnAPC: number;
  data: number;
}

export interface ThreadRecordSintetico {
  handle: number;
  id: number;
  startAddress: number;
  parameter: number;
  stackSize: number;
  creationFlags: number;
  suspendCount: number;
  terminated: boolean;
  /** null enquanto "viva" no modelo; preenchido por ExitThread/TerminateThread. */
  exitCode: number | null;
  apcs: ApcSintetico[];
  /** Buffer opaco do último SetThreadContext (criado sob demanda, zeros). */
  contextBytes: Uint8Array | null;
  primaryFiberHandle: number;
  currentFiberHandle: number;
}

export interface FiberRecordSintetico {
  handle: number;
  startAddress: number;
  parameter: number;
  stackSize: number;
  primary: boolean;
  deleted: boolean;
  switchedToCount: number;
}

/** Estado exposto ao integrador/testes (o registro em si é o efeito colateral). */
export interface ThreadHandlersState {
  processId: number;
  mainThreadId: number;
  mainThreadHandle: number;
  currentThreadId(): number;
  currentFiberHandle(): number;
  threadsByHandle: Map<number, ThreadRecordSintetico>;
  fibersByHandle: Map<number, FiberRecordSintetico>;
  threadByHandle(handle: number): ThreadRecordSintetico | undefined;
  fiberByHandle(handle: number): FiberRecordSintetico | undefined;
  pendingApcs(handle: number): ApcSintetico[];
  /** Scheduler cooperativo efetivamente usado (null = modelo sintético puro). */
  scheduler?: ThreadScheduler | null;
  /** Registro guest da thread (com pilha/contexto) pelo handle, se houver scheduler. */
  guestThreadByHandle?(handle: number): GuestThreadRecord | undefined;
}

export const THREADS_PROCESS_ID = 0x0a00;
export const THREADS_MAIN_THREAD_ID = 0x0a01;
export const THREADS_MAIN_HANDLE = 0x0b0000f0;
/** Pseudo-handle GetCurrentThread (-2). */
export const THREADS_CURRENT_THREAD_PSEUDO = 0xfffffffe;
/** Bytes copiados em Get/SetThreadContext (tamanho do CONTEXT x64). */
export const THREADS_CONTEXT_BYTES = 1232;

const CREATE_SUSPENDED = 0x00000004;
const ERROR_INVALID_HANDLE = 6;
const ERROR_INVALID_PARAMETER = 87;
const DWORD_INVALido = 0xffffffff;

/** Chaves canônicas registradas por este módulo (verificação do integrador/testes). */
export const THREAD_HANDLERS_ESPERADOS: string[] = [
  'KERNEL32.DLL!CreateThread',
  'KERNEL32.DLL!ExitThread',
  'KERNEL32.DLL!GetCurrentThreadId',
  'KERNEL32.DLL!GetCurrentProcessId',
  'KERNEL32.DLL!GetCurrentThread',
  'KERNEL32.DLL!GetThreadId',
  'KERNEL32.DLL!SuspendThread',
  'KERNEL32.DLL!ResumeThread',
  'KERNEL32.DLL!QueueUserAPC',
  'KERNEL32.DLL!SwitchToFiber',
  'KERNEL32.DLL!ConvertThreadToFiber',
  'KERNEL32.DLL!CreateFiber',
  'KERNEL32.DLL!DeleteFiber',
  'KERNEL32.DLL!GetThreadContext',
  'KERNEL32.DLL!SetThreadContext',
  'KERNEL32.DLL!TerminateThread',
];

type RegistrarInterno = (dll: string, fn: string, handler: (ctx: HleContext) => void) => void;

function resolverRegistro(registry: RegistroThreads): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: (ctx: HleContext) => void) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: (ctx: HleContext) => void) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: (ctx: HleContext) => void) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[THREADS] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

/** Lê o argumento i (0-based) na ABI certa: x64 → RCX,RDX,R8,R9 + pilha; x86 → pilha (getArg). */
function lerArg(ctx: HleContext, i: number): number {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) return Number(cpu.regs[regsIdx[i]] & 0xffffffffn) >>> 0;
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const addr = (rsp + 40 + 8 * (i - 4)) >>> 0; // ret addr (8) + shadow space (32) = +40
      if (cpu.readU64) return Number(cpu.readU64(addr) & 0xffffffffn) >>> 0;
    } catch { /* cai para 0 abaixo */ }
    return 0;
  }
  return ctx.getArg(i) >>> 0;
}

/**
 * Retorno: x64 → RAX + pop de 8 bytes (retorno manual) + deferReturn;
 * x86 → setReturn + retStdcall(argBytes) (kernel32 é stdcall; casa com o runtime).
 */
function responder(ctx: HleContext, valor: number, argBytes: number): void {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; rip?: bigint; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    cpu.regs[0] = BigInt(valor >>> 0) & 0xffffffffffffffffn; // RAX
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const retAddr = cpu.readU64 ? cpu.readU64(rsp) : BigInt(ctx.readU32(rsp));
      cpu.regs[4] = (cpu.regs[4] + 8n) & 0xffffffffffffffffn;
      if (cpu.rip !== undefined) cpu.rip = retAddr;
      else (cpu as unknown as { rip: bigint }).rip = retAddr;
    } catch { /* retorno manual falhou: deferReturn evita o ret duplicar */ }
    ctx.deferReturn();
    return;
  }
  ctx.setReturn(valor >>> 0);
  ctx.retStdcall(argBytes);
}

/** Lê `len` bytes de forma tolerante: readBytes (ctx/mem) → loop readU32 LE; erro vira zeros no trecho. */
function lerBytes(ctx: HleContext, addr: number, len: number): Uint8Array {
  const out = new Uint8Array(len);
  if (!addr) return out;
  const c = ctx as unknown as { readBytes?: (a: number, n: number) => Uint8Array; mem?: { readBytes?: (a: number, n: number) => Uint8Array } };
  try {
    if (typeof c.readBytes === 'function') { out.set(c.readBytes(addr >>> 0, len)); return out; }
  } catch { /* cai para o loop abaixo */ }
  try {
    if (c.mem && typeof c.mem.readBytes === 'function') { out.set(c.mem.readBytes(addr >>> 0, len)); return out; }
  } catch { /* cai para o loop abaixo */ }
  for (let off = 0; off + 4 <= len; off += 4) {
    try {
      const v = ctx.readU32((addr + off) >>> 0) >>> 0;
      out[off] = v & 0xff; out[off + 1] = (v >>> 8) & 0xff; out[off + 2] = (v >>> 16) & 0xff; out[off + 3] = (v >>> 24) & 0xff;
    } catch { /* trecho inválido: mantém zeros */ }
  }
  return out;
}

/** Escreve bytes de forma tolerante: writeBytes (HleContext) → loop writeU32 LE. */
function escreverBytes(ctx: HleContext, addr: number, data: Uint8Array): boolean {
  if (!addr) return false;
  try {
    ctx.writeBytes(addr >>> 0, data);
    return true;
  } catch { /* tenta o loop abaixo */ }
  try {
    for (let off = 0; off < data.length; off += 4) {
      let v = 0;
      for (let k = 0; k < 4 && off + k < data.length; k++) v |= data[off + k] << (8 * k);
      ctx.writeU32((addr + off) >>> 0, v >>> 0);
    }
    return true;
  } catch {
    return false;
  }
}

function hex32(n: number): string {
  return '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

/**
 * Registra os 16 handlers de threads/fibras no KERNEL32.DLL deste registry.
 * Nunca lança por chamada do guest: erro interno vira o retorno de falha da
 * função + log `error`. Sem fiação automática no runtime (ver cabeçalho).
 * Retorna o estado sintético para inspeção do integrador/testes.
 */
export function registerThreadHandlers(
  registry: RegistroThreads,
  runtime?: ThreadRuntimeLike | null,
  options?: ThreadHandlersOptions,
): ThreadHandlersState {
  const registrar = resolverRegistro(registry);
  const log: (level: LogLevelThreads, message: string) => void =
    runtime?.log?.bind(runtime) ??
    ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  const setLastError = (code: number): void => {
    try {
      const rt = runtime as unknown as { setLastError?: (c: number) => void; lastErrorCode?: number } | null | undefined;
      if (rt && typeof rt.setLastError === 'function') rt.setLastError(code >>> 0);
      else if (rt) rt.lastErrorCode = code >>> 0;
    } catch { /* telemetria de erro nunca quebra o handler */ }
  };

  // --- scheduler cooperativo opcional (nada muda sem ele) ---
  const scheduler: ThreadScheduler | null = options?.scheduler ?? runtime?.threadScheduler ?? null;
  const engineSpawn: ThreadSchedulerEngineLike | null = options?.engine ?? runtime?.engine ?? null;
  const schedulerCall = (fn: () => void): void => {
    try { fn(); } catch (erro) {
      log('warn', `[KERNEL32][THREADS] scheduler falhou (ignorado, segue sintético): ${erro instanceof Error ? erro.message : String(erro)}`);
    }
  };

  // --- estado sintético (única CPU guest: "atual" é conceito de modelo) ---
  let seqHandle = 0;
  let seqFiber = 0;
  let nextTid = THREADS_MAIN_THREAD_ID + 1;
  const threadsByHandle = new Map<number, ThreadRecordSintetico>();
  const fibersByHandle = new Map<number, FiberRecordSintetico>();

  const main: ThreadRecordSintetico = {
    handle: THREADS_MAIN_HANDLE,
    id: THREADS_MAIN_THREAD_ID,
    startAddress: 0,
    parameter: 0,
    stackSize: 0,
    creationFlags: 0,
    suspendCount: 0,
    terminated: false,
    exitCode: null,
    apcs: [],
    contextBytes: null,
    primaryFiberHandle: 0,
    currentFiberHandle: 0,
  };
  threadsByHandle.set(main.handle, main);
  let currentThread: ThreadRecordSintetico = main;
  let currentFiberHandle = 0;

  const novoHandleThread = (): number => (0x0b000100 + (seqHandle++) * 0x10) >>> 0;
  const novoHandleFiber = (): number => (0x0b001000 + (seqFiber++) * 0x10) >>> 0;

  const resolverThread = (h: number): ThreadRecordSintetico | undefined => {
    const hh = h >>> 0;
    if (hh === THREADS_CURRENT_THREAD_PSEUDO) return currentThread;
    return threadsByHandle.get(hh);
  };

  // Espelha término/falha da thread guest executada de volta no modelo sintético.
  if (scheduler) {
    const prevOnExit = scheduler.onThreadExit;
    scheduler.onThreadExit = (guest, code) => {
      try { prevOnExit?.(guest, code); } catch { /* listener anterior nunca quebra */ }
      const t = threadsByHandle.get(guest.handle >>> 0);
      if (t) {
        t.terminated = true;
        t.exitCode = code >>> 0;
        t.suspendCount = 0;
      }
    };
    const prevOnFault = scheduler.onThreadFault;
    scheduler.onThreadFault = (guest, fault) => {
      try { prevOnFault?.(guest, fault); } catch { /* idem */ }
      const t = threadsByHandle.get(guest.handle >>> 0);
      log('warn', `[KERNEL32][THREADS] thread guest id=${hex32(guest.tid)} faultou e foi contida pelo scheduler (${fault}); registro sintético marcado terminado${t ? '' : ' (sem registro sintético correspondente)'}`);
      if (t) t.terminated = true; // exitCode segue null: fault ≠ saída limpa
    };
  }

  /** Spawn opcional no scheduler; falha vira warn + fallback sintético (nunca lança). */
  const tentarSpawnGuest = (rec: ThreadRecordSintetico): GuestThreadRecord | undefined => {
    if (!scheduler || !engineSpawn) return undefined;
    try {
      return scheduler.spawn(engineSpawn, rec.startAddress, rec.parameter, {
        handle: rec.handle,
        tid: rec.id,
        stackSize: rec.stackSize > 0 ? rec.stackSize : undefined,
        suspended: rec.suspendCount > 0,
        creationFlags: rec.creationFlags,
      });
    } catch (erro) {
      log('warn', `[KERNEL32][THREADS] CreateThread: spawn no scheduler falhou para id=${hex32(rec.id)} (${erro instanceof Error ? erro.message : String(erro)}); thread segue apenas sintética (start NÃO executado).`);
      return undefined;
    }
  };

  /** Registra um handler KERNEL32 com retorno de falha próprio e log padronizado. */
  const reg = (
    fn: string,
    argBytes: number,
    falha: number,
    corpo: (ctx: HleContext) => number,
  ): void => {
    registrar('KERNEL32.DLL', fn, (ctx) => {
      try {
        const valor = corpo(ctx);
        responder(ctx, valor, argBytes);
      } catch (erro) {
        log('error', `[KERNEL32][THREADS] ${fn} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno ${hex32(falha)}`);
        try { responder(ctx, falha, argBytes); } catch { /* nada mais a fazer */ }
      }
    });
  };

  // CreateThread(attrs, stackSize, start, param, flags, lpThreadId) -> HANDLE (NULL se start==0)
  reg('CreateThread', 24, 0, (ctx) => {
    const stackSize = lerArg(ctx, 1);
    const start = lerArg(ctx, 2);
    const param = lerArg(ctx, 3);
    const flags = lerArg(ctx, 4);
    const lpThreadId = lerArg(ctx, 5);
    if (!start) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', '[KERNEL32][THREADS] CreateThread(start=0) -> NULL (ERROR_INVALID_PARAMETER)');
      return 0;
    }
    const rec: ThreadRecordSintetico = {
      handle: novoHandleThread(),
      id: nextTid++,
      startAddress: start >>> 0,
      parameter: param >>> 0,
      stackSize: stackSize >>> 0,
      creationFlags: flags >>> 0,
      suspendCount: (flags & CREATE_SUSPENDED) !== 0 ? 1 : 0,
      terminated: false,
      exitCode: null,
      apcs: [],
      contextBytes: null,
      primaryFiberHandle: 0,
      currentFiberHandle: 0,
    };
    threadsByHandle.set(rec.handle, rec);
    if (lpThreadId) {
      try { ctx.writeU32(lpThreadId >>> 0, rec.id >>> 0); }
      catch { log('warn', `[KERNEL32][THREADS] CreateThread: lpThreadId ${hex32(lpThreadId)} inválido (ignorado)`); }
    }
    const guest = tentarSpawnGuest(rec);
    setLastError(0);
    log('api', `[KERNEL32][THREADS] CreateThread(start=${hex32(start)}, param=${hex32(param)}, flags=${hex32(flags)}) -> handle=${hex32(rec.handle)} id=${hex32(rec.id)} suspended=${rec.suspendCount > 0} (${guest ? `start ENFILEIRADO no ThreadScheduler: stack=${hex32(guest.stackBase)}..${hex32(guest.stackTop)}, executa em fatias via runPending nos bloqueios da principal` : 'start address NÃO executado: sem scheduler configurado neste runtime'})`);
    return rec.handle;
  });

  // ExitThread(exitCode) — real: nunca retorna (modelo retorna; ver cabeçalho)
  reg('ExitThread', 4, 0, (ctx) => {
    const code = lerArg(ctx, 0);
    const guestAtual = scheduler?.currentThread() ?? null;
    if (guestAtual) {
      // Thread guest em fatia do scheduler: o laço encerra a thread com este
      // código no próximo passo (o retorno ao caller abaixo é só o modelo HLE).
      schedulerCall(() => { scheduler?.notifyExit(code); });
      log('warn', `[KERNEL32][THREADS] ExitThread(${hex32(code)}) na thread guest id=${hex32(guestAtual.tid)}: scheduler encerrará a fatia como exited (modelo retorna ao guest por 1 step; a API real não retornaria)`);
      return 0;
    }
    currentThread.terminated = true;
    currentThread.exitCode = code >>> 0;
    log('warn', `[KERNEL32][THREADS] ExitThread(${hex32(code)}) na thread id=${hex32(currentThread.id)}: marcada terminada (modelo retorna ao guest; a API real não retornaria)`);
    return 0;
  });

  reg('GetCurrentThreadId', 0, 0, () => {
    setLastError(0);
    const guestAtual = scheduler?.currentThread() ?? null;
    return (guestAtual ? guestAtual.tid : currentThread.id) >>> 0;
  });

  reg('GetCurrentProcessId', 0, 0, () => {
    setLastError(0);
    return THREADS_PROCESS_ID >>> 0;
  });

  reg('GetExitCodeThread', 8, 0, (ctx) => {
    const t = resolverThread(lerArg(ctx, 0));
    const pOut = lerArg(ctx, 1);
    if (!t || !pOut) { setLastError(87); return 0; }
    const code = t.terminated ? ((t.exitCode ?? 0) >>> 0) : 259; // STILL_ACTIVE
    try { ctx.writeU32(pOut >>> 0, code); } catch { setLastError(87); return 0; }
    setLastError(0);
    return 1;
  });

  reg('GetExitCodeProcess', 8, 0, (ctx) => {
    const h = lerArg(ctx, 0) >>> 0;
    const pOut = lerArg(ctx, 1);
    if ((h !== 0xffffffff && h !== (THREADS_CURRENT_THREAD_PSEUDO >>> 0)) || !pOut) {
      // Pseudo-handle do processo atual é 0xFFFFFFFF neste runtime (GetCurrentProcess).
      if (h !== 0xffffffff) { setLastError(6); return 0; }
      setLastError(87); return 0;
    }
    const procExit = (runtime as unknown as { processExitCode?: number | null }).processExitCode;
    const code = typeof procExit === 'number' ? procExit >>> 0 : 259;
    try { ctx.writeU32(pOut >>> 0, code); } catch { setLastError(87); return 0; }
    setLastError(0);
    return 1;
  });

  reg('GetCurrentThread', 0, 0, () => {
    setLastError(0);
    return THREADS_CURRENT_THREAD_PSEUDO;
  });

  reg('GetThreadId', 4, 0, (ctx) => {
    const t = resolverThread(lerArg(ctx, 0));
    if (!t) {
      setLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32][THREADS] GetThreadId(${hex32(lerArg(ctx, 0))}) -> 0 (handle desconhecido)`);
      return 0;
    }
    setLastError(0);
    return t.id >>> 0;
  });

  reg('SuspendThread', 4, DWORD_INVALido, (ctx) => {
    const h = lerArg(ctx, 0);
    const t = resolverThread(h);
    if (!t || t.terminated) {
      setLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32][THREADS] SuspendThread(${hex32(h)}) -> -1 (handle desconhecido/terminado)`);
      return DWORD_INVALido;
    }
    const prev = t.suspendCount;
    t.suspendCount++;
    if (scheduler) schedulerCall(() => { scheduler.suspend(t.handle); });
    setLastError(0);
    log('api', `[KERNEL32][THREADS] SuspendThread(id=${hex32(t.id)}) -> ${prev} (contador agora ${t.suspendCount}; modelo de estado, sem pausa real)`);
    return prev >>> 0;
  });

  reg('ResumeThread', 4, DWORD_INVALido, (ctx) => {
    const h = lerArg(ctx, 0);
    const t = resolverThread(h);
    if (!t || t.terminated) {
      setLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32][THREADS] ResumeThread(${hex32(h)}) -> -1 (handle desconhecido/terminado)`);
      return DWORD_INVALido;
    }
    if (t.suspendCount === 0) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', `[KERNEL32][THREADS] ResumeThread(id=${hex32(t.id)}) -> -1 (thread não suspensa)`);
      return DWORD_INVALido;
    }
    const prev = t.suspendCount;
    t.suspendCount--;
    if (scheduler) schedulerCall(() => { scheduler.resume(t.handle); });
    setLastError(0);
    log('api', `[KERNEL32][THREADS] ResumeThread(id=${hex32(t.id)}) -> ${prev} (contador agora ${t.suspendCount})`);
    return prev >>> 0;
  });

  // QueueUserAPC(pfnAPC, hThread, dwData) -> BOOL (1 = enfileirado, nunca entregue)
  reg('QueueUserAPC', 12, 0, (ctx) => {
    const pfn = lerArg(ctx, 0);
    const h = lerArg(ctx, 1);
    const data = lerArg(ctx, 2);
    const t = resolverThread(h);
    if (!t || t.terminated) {
      setLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32][THREADS] QueueUserAPC(${hex32(pfn)}, ${hex32(h)}, ${hex32(data)}) -> 0 (thread desconhecida/terminada)`);
      return 0;
    }
    if (!pfn) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', '[KERNEL32][THREADS] QueueUserAPC(pfnAPC=0) -> 0 (ERROR_INVALID_PARAMETER)');
      return 0;
    }
    t.apcs.push({ pfnAPC: pfn >>> 0, data: data >>> 0 });
    setLastError(0);
    log('api', `[KERNEL32][THREADS] QueueUserAPC(${hex32(pfn)}, id=${hex32(t.id)}, ${hex32(data)}) -> 1 enfileirado (entrega NÃO executada: sem espera alertável modelada; pending=${t.apcs.length})`);
    return 1;
  });

  // ConvertThreadToFiber(lpParameter) -> LPVOID fibra primária (NULL se já convertida? modelo: idempotente)
  reg('ConvertThreadToFiber', 4, 0, (ctx) => {
    const param = lerArg(ctx, 0);
    if (currentThread.primaryFiberHandle) {
      log('warn', `[KERNEL32][THREADS] ConvertThreadToFiber: thread id=${hex32(currentThread.id)} já convertida; devolvendo a fibra primária existente ${hex32(currentThread.primaryFiberHandle)}`);
      return currentThread.primaryFiberHandle;
    }
    const rec: FiberRecordSintetico = {
      handle: novoHandleFiber(),
      startAddress: 0,
      parameter: param >>> 0,
      stackSize: 0,
      primary: true,
      deleted: false,
      switchedToCount: 0,
    };
    fibersByHandle.set(rec.handle, rec);
    currentThread.primaryFiberHandle = rec.handle;
    currentThread.currentFiberHandle = rec.handle;
    currentFiberHandle = rec.handle;
    setLastError(0);
    log('api', `[KERNEL32][THREADS] ConvertThreadToFiber(${hex32(param)}) -> fibra primária ${hex32(rec.handle)} da thread id=${hex32(currentThread.id)}`);
    return rec.handle;
  });

  // CreateFiber(stackSize, start, param) -> LPVOID (NULL se start==0); start NÃO executado
  reg('CreateFiber', 12, 0, (ctx) => {
    const stackSize = lerArg(ctx, 0);
    const start = lerArg(ctx, 1);
    const param = lerArg(ctx, 2);
    if (!start) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', '[KERNEL32][THREADS] CreateFiber(start=0) -> NULL (ERROR_INVALID_PARAMETER)');
      return 0;
    }
    const rec: FiberRecordSintetico = {
      handle: novoHandleFiber(),
      startAddress: start >>> 0,
      parameter: param >>> 0,
      stackSize: stackSize >>> 0,
      primary: false,
      deleted: false,
      switchedToCount: 0,
    };
    fibersByHandle.set(rec.handle, rec);
    setLastError(0);
    log('api', `[KERNEL32][THREADS] CreateFiber(stack=${hex32(stackSize)}, start=${hex32(start)}, param=${hex32(param)}) -> fibra ${hex32(rec.handle)} (start NÃO executado: modelo de estado)`);
    return rec.handle;
  });

  // SwitchToFiber(lpFiber) -> void (real: só retorna numa troca posterior; modelo: registra e retorna já)
  reg('SwitchToFiber', 4, 0, (ctx) => {
    const h = lerArg(ctx, 0) >>> 0;
    const f = fibersByHandle.get(h);
    if (!f || f.deleted) {
      setLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32][THREADS] SwitchToFiber(${hex32(h)}) ignorado (fibra desconhecida/apagada)`);
      return 0;
    }
    const anterior = currentFiberHandle;
    f.switchedToCount++;
    currentFiberHandle = h;
    currentThread.currentFiberHandle = h;
    setLastError(0);
    log('api', `[KERNEL32][THREADS] SwitchToFiber(${hex32(h)}): fibra atual ${hex32(anterior)} -> ${hex32(h)} registrada (fluxo guest NÃO troca de fibra: retorno imediato neste modelo)`);
    return 0;
  });

  // DeleteFiber(lpFiber) -> void
  reg('DeleteFiber', 4, 0, (ctx) => {
    const h = lerArg(ctx, 0) >>> 0;
    const f = fibersByHandle.get(h);
    if (!f) {
      log('warn', `[KERNEL32][THREADS] DeleteFiber(${hex32(h)}) ignorado (fibra desconhecida)`);
      return 0;
    }
    f.deleted = true;
    if (currentFiberHandle === h) {
      currentFiberHandle = currentThread.primaryFiberHandle;
      currentThread.currentFiberHandle = currentThread.primaryFiberHandle;
      log('api', `[KERNEL32][THREADS] DeleteFiber(${hex32(h)}): fibra atual apagada; revertido para a primária ${hex32(currentFiberHandle)}`);
    } else {
      log('api', `[KERNEL32][THREADS] DeleteFiber(${hex32(h)}) marcada apagada`);
    }
    setLastError(0);
    return 0;
  });

  // GetThreadContext(hThread, lpContext) -> BOOL; escreve o buffer opaco guardado (zeros se nunca Set)
  reg('GetThreadContext', 8, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const lp = lerArg(ctx, 1);
    const t = resolverThread(h);
    if (!t) {
      setLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32][THREADS] GetThreadContext(${hex32(h)}) -> 0 (handle desconhecido)`);
      return 0;
    }
    if (!lp) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', '[KERNEL32][THREADS] GetThreadContext(lpContext=0) -> 0 (ERROR_INVALID_PARAMETER)');
      return 0;
    }
    if (!t.contextBytes) t.contextBytes = new Uint8Array(THREADS_CONTEXT_BYTES);
    if (!escreverBytes(ctx, lp, t.contextBytes)) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', `[KERNEL32][THREADS] GetThreadContext(id=${hex32(t.id)}): escrita em ${hex32(lp)} falhou`);
      return 0;
    }
    setLastError(0);
    return 1;
  });

  // SetThreadContext(hThread, lpContext) -> BOOL; guarda cópia opaca do buffer do guest
  reg('SetThreadContext', 8, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const lp = lerArg(ctx, 1);
    const t = resolverThread(h);
    if (!t) {
      setLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32][THREADS] SetThreadContext(${hex32(h)}) -> 0 (handle desconhecido)`);
      return 0;
    }
    if (!lp) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', '[KERNEL32][THREADS] SetThreadContext(lpContext=0) -> 0 (ERROR_INVALID_PARAMETER)');
      return 0;
    }
    t.contextBytes = lerBytes(ctx, lp, THREADS_CONTEXT_BYTES);
    setLastError(0);
    log('api', `[KERNEL32][THREADS] SetThreadContext(id=${hex32(t.id)}): ${THREADS_CONTEXT_BYTES} bytes guardados (opacos; nenhum registrador aplicado)`);
    return 1;
  });

  // TerminateThread(hThread, dwExitCode) -> BOOL
  reg('TerminateThread', 8, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const code = lerArg(ctx, 1);
    const t = resolverThread(h);
    if (!t) {
      setLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32][THREADS] TerminateThread(${hex32(h)}) -> 0 (handle desconhecido)`);
      return 0;
    }
    t.terminated = true;
    t.exitCode = code >>> 0;
    if (scheduler) schedulerCall(() => { scheduler.terminate(t.handle, code); });
    setLastError(0);
    log('api', `[KERNEL32][THREADS] TerminateThread(id=${hex32(t.id)}, exit=${hex32(code)}) -> 1 (marcada terminada no modelo${t === currentThread ? '; thread atual do modelo: guest CONTINUA (divergência vs API real)' : ''}; se houver thread guest correspondente no scheduler, ela sai da fila/encerra a fatia)`);
    return 1;
  });

  return {
    processId: THREADS_PROCESS_ID,
    mainThreadId: THREADS_MAIN_THREAD_ID,
    mainThreadHandle: THREADS_MAIN_HANDLE,
    currentThreadId: () => currentThread.id >>> 0,
    currentFiberHandle: () => currentFiberHandle >>> 0,
    threadsByHandle,
    fibersByHandle,
    threadByHandle: (handle: number) => resolverThread(handle),
    fiberByHandle: (handle: number) => fibersByHandle.get(handle >>> 0),
    pendingApcs: (handle: number) => {
      const t = resolverThread(handle);
      return t ? [...t.apcs] : [];
    },
    scheduler: scheduler ?? null,
    guestThreadByHandle: (handle: number) => scheduler?.getByHandle(handle >>> 0),
  };
}
