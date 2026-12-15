import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';
import { syncHandles } from './sync';

/**
 * Handlers HLE do threadpool do Windows (KERNEL32) sobre o scheduler
 * cooperativo — módulo isolado, no padrão de `threads.ts`/`sync.ts`:
 * `registerThreadpoolHandlers(registry, runtime)` recebe o registry
 * (`engine.hle`, a `engine` ou objeto com `.hle`) e um runtime estrutural
 * `{ threadScheduler?, engine?, log?, setLastError?, getEventSignaled? }`.
 * Este arquivo NÃO se fia sozinho ao runtime (sem edição em `runtime.ts`).
 *
 * Evidência: a UnityPlayer resolve dinamicamente
 * `CreateThreadpoolTimer/Work/Wait` via GetProcAddress e hoje recebe NULL
 * ("GetProcAddress não resolvido: KERNEL32.DLL!CreateThreadpoolTimer ->
 * NULL"), então o job system do guest gira em loop de espera. Com estes
 * handlers, cada submit/fire vira UMA thread guest enfileirada no
 * `ThreadScheduler` (`spawn(engine, callback, pv)` — `thread-scheduler.ts`)
 * e roda em fatias cooperativas quando um `WaitForThreadpool*Callbacks`
 * (ou um ponto de bloqueio do runtime) chama `runPending`.
 *
 * Fiação esperada no integrador (runtime.ts — NÃO feita aqui):
 *   import { registerThreadpoolHandlers } from './handlers/threadpool';
 *   // após wire('threads') — precisa do scheduler já criado:
 *   let threadpoolState;
 *   wire('threadpool', () => {
 *     threadpoolState = registerThreadpoolHandlers(this.engine.hle, this as never);
 *   });
 *   // e nos pontos de bloqueio, junto do runPending existente
 *   // (Sleep em runtime.ts e onBlockingWait do sync):
 *   threadpoolState?.pollTimers();
 *   this.threadScheduler?.runPending(this.engine, 200_000);
 * Os `WaitForThreadpool*Callbacks` deste módulo já chamam `pollTimers()`
 * internamente antes de cada fatia; a fiação acima cobre Sleep/waits
 * genéricos, onde nenhum Wait de threadpool está ativo.
 *
 * ABI: x64 (Microsoft) lê RCX/RDX/R8/R9 + pilha e retorna em RAX com pop
 * manual do endereço de retorno + `deferReturn()`; x86 usa
 * `setReturn() + retStdcall(argBytes)` (KERNEL32 é stdcall). Handles
 * sintéticos na faixa 0x0B020000+0x10*n (sync usa 0x0B01..., threads
 * 0x0B00... — sem colisão). Erro interno NUNCA lança para o guest: vira o
 * retorno de falha da função + log `error`.
 *
 * Limites honestos:
 * - Callback enfileirado como start de thread guest: o scheduler põe
 *   RCX=pv (convenção de thread, 1 argumento). Callbacks reais de
 *   threadpool recebem (instance, context, ...) em RCX/RDX — guest que lê
 *   o contexto do 2º argumento vê 0 até o scheduler ganhar suporte a
 *   entry points multi-argumento. O `spawn(engine, pfn, pv)` é o contrato
 *   pedido para esta fatia.
 * - Sem scheduler/engine configurados, Create* ainda devolvem handle,
 *   mas Submit/fire perdem o callback (log `warn`): não há CPU guest
 *   onde executá-lo. x86 também cai nesse caminho (scheduler é x64).
 * - Esperas são BOUNDED (`maxWaitSlices` fatias de `waitSliceSteps`):
 *   callback que não conclui nesse teto faz o Wait retornar com `warn`
 *   (guest pode chamar Wait de novo e continuar de onde parou — as
 *   fatias já executadas não se repetem).
 * - `dwWindowLengthMs` (janela de coalescência) e `pcid`
 *   (TP_CALLBACK_ENVIRON) são apenas registrados/logados, sem efeito.
 * - Timer: `pftDueTime` segue a convenção FILETIME — negativo = relativo
 *   a agora, positivo = absoluto (1601), 0 = imediato; NULL = now+período
 *   (NULL+período 0 desarma, uso idiomático de cancelamento). Periódico
 *   remapeia pulando períodos perdidos: no máximo UM fire por `pollTimers`.
 * - Wait: sem `getEventSignaled` injetável, o estado default vem de
 *   `syncHandles` (handlers/sync.ts); sem fonte consultável para o handle,
 *   após esgotar as fatias o callback é disparado uma vez (fallback para
 *   não travar o guest) — divergência documentada vs. API real.
 * - Cancelar (`fCancelPendingCallbacks=TRUE` / Close) só descarta
 *   callbacks ainda não iniciados (Wait) ou todos os não-concluídos
 *   (Close), via `scheduler.terminate` quando existe; callback em
 *   execução na fatia corrente não é interrompido.
 */

export type LogLevelThreadpool = 'info' | 'warn' | 'error' | 'api' | 'ok';

/** Thread guest mínima vista pelo scheduler (GuestThreadRecord satisfaz). */
export interface ThreadpoolGuestThreadLike {
  handle?: number;
  tid?: number;
  state?: string;
}

/**
 * Superfície estrutural do ThreadScheduler usada aqui. O `ThreadScheduler`
 * real satisfaz; fakes de teste precisam só de `spawn`/`runPending`
 * (o restante é opcional e usado quando existe).
 */
export interface ThreadpoolSchedulerLike {
  spawn(engine: unknown, startAddress: number | bigint, param?: number | bigint, options?: unknown): ThreadpoolGuestThreadLike | number | undefined | null;
  runPending(engine: unknown, maxSteps?: number, options?: unknown): unknown;
  terminate?(handleOrTid: number, exitCode?: number | bigint): unknown;
  getByHandle?(handle: number): ThreadpoolGuestThreadLike | undefined;
  currentThread?(): ThreadpoolGuestThreadLike | null | undefined;
  isRunning?(): boolean;
  onThreadExit?: ((thread: ThreadpoolGuestThreadLike, exitCode: number) => void) | undefined;
  onThreadFault?: ((thread: ThreadpoolGuestThreadLike, fault: string) => void) | undefined;
}

/** Superfície mínima do runtime (estrutural; Win32Runtime satisfaz via cast). */
export interface ThreadpoolRuntimeLike {
  /** Scheduler cooperativo (resolvido a cada chamada: atribuição tardia vale). */
  threadScheduler?: ThreadpoolSchedulerLike | null;
  /** Alias aceito de `threadScheduler`. */
  scheduler?: ThreadpoolSchedulerLike | null;
  /** Engine (EmulatorEngine) usada no spawn/runPending. */
  engine?: unknown;
  log?(level: LogLevelThreadpool, message: string): void;
  setLastError?(code: number): void;
  /** Fallback quando não há setLastError (ex.: campo público do runtime). */
  lastErrorCode?: number;
  /** Estado do objeto esperado pelo TP_WAIT; default: `syncHandles`. */
  getEventSignaled?: (handle: number) => boolean;
  /** Relógio injetável (testes); default: Date.now. */
  now?: () => number;
  maxWaitSlices?: number;
  waitSliceSteps?: number;
}

/** Opções aditivas (3º argumento; têm prioridade sobre o runtime). */
export interface ThreadpoolHandlersOptions {
  scheduler?: ThreadpoolSchedulerLike | null;
  engine?: unknown;
  log?(level: LogLevelThreadpool, message: string): void;
  setLastError?(code: number): void;
  getEventSignaled?: (handle: number) => boolean;
  now?: () => number;
  /** Fatias de runPending por Wait antes de desistir (default 16). */
  maxWaitSlices?: number;
  /** Steps por fatia nos Waits (default 200_000, igual ao runtime). */
  waitSliceSteps?: number;
}

type HandlerThreadpool = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroThreadpoolHandlers =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerThreadpool): void }
  | { hle: HleRegistry };

export interface ThreadpoolPendingCallback {
  kind: 'work' | 'timer' | 'wait' | 'trySubmit';
  /** Handle do objeto dono (0 = TrySubmit avulso). */
  ownerHandle: number;
  callback: number;
  context: number;
  guestThread: ThreadpoolGuestThreadLike | null;
  guestHandle: number | null;
  guestTid: number | null;
  done: boolean;
  cancelled: boolean;
  completedVia: string | null;
}

export interface ThreadpoolWorkRecord {
  handle: number;
  callback: number;
  context: number;
  callbackIdentifier: number;
  closed: boolean;
  submitted: number;
  completed: number;
  cancelled: number;
  inFlight: ThreadpoolPendingCallback[];
}

export interface ThreadpoolTimerRecord {
  handle: number;
  callback: number;
  context: number;
  callbackIdentifier: number;
  closed: boolean;
  armed: boolean;
  /** Deadline absoluta em ms (epoch JS) do próximo disparo, ou null desarmado. */
  deadlineMs: number | null;
  periodMs: number;
  windowLengthMs: number;
  fired: number;
  lastFiredMs: number | null;
  completed: number;
  cancelled: number;
  inFlight: ThreadpoolPendingCallback[];
}

export interface ThreadpoolWaitRecord {
  handle: number;
  callback: number;
  context: number;
  callbackIdentifier: number;
  closed: boolean;
  eventHandle: number;
  timeoutDeadlineMs: number | null;
  /** Já disparou para a associação atual de SetThreadpoolWait? */
  firedForCurrentSet: boolean;
  setCount: number;
  spawned: number;
  completed: number;
  cancelled: number;
  inFlight: ThreadpoolPendingCallback[];
}

/** Estado exposto ao integrador/testes (o registro em si é o efeito colateral). */
export interface ThreadpoolHandlersState {
  worksByHandle: Map<number, ThreadpoolWorkRecord>;
  timersByHandle: Map<number, ThreadpoolTimerRecord>;
  waitsByHandle: Map<number, ThreadpoolWaitRecord>;
  /** Callbacks spawned ainda não concluídos/cancelados (todos os tipos). */
  pendingCallbacks: ThreadpoolPendingCallback[];
  /** Chaves canônicas registradas (mesmo conteúdo de THREADPOOL_HANDLERS_ESPERADOS). */
  handlers: string[];
  /**
   * Dispara os timers vencidos (deadline <= agora): cada um vira UM spawn
   * via scheduler; periódico remapeia um período à frente. Retorna quantos
   * dispararam. O integrador chama nos pontos de bloqueio junto do
   * runPending (Sleep/onBlockingWait) — ver cabeçalho.
   */
  pollTimers(nowMs?: number): number;
  /** Limpa mapas/contadores desta instância (testes, troca de processo). */
  reset(): void;
}

export const THREADPOOL_HANDLE_BASE = 0x0b020000;
export const THREADPOOL_HANDLE_STEP = 0x10;
export const THREADPOOL_DEFAULT_MAX_WAIT_SLICES = 16;
export const THREADPOOL_DEFAULT_WAIT_SLICE_STEPS = 200_000;

const ERROR_INVALID_HANDLE = 6;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_NOT_ENOUGH_MEMORY = 8;

const NOMES_THREADPOOL: string[] = [
  'CreateThreadpoolWork',
  'SubmitThreadpoolWork',
  'WaitForThreadpoolWorkCallbacks',
  'CloseThreadpoolWork',
  'CreateThreadpoolTimer',
  'SetThreadpoolTimer',
  'WaitForThreadpoolTimerCallbacks',
  'CloseThreadpoolTimer',
  'CreateThreadpoolWait',
  'SetThreadpoolWait',
  'WaitForThreadpoolWaitCallbacks',
  'CloseThreadpoolWait',
  'TrySubmitThreadpoolCallback',
];

/** Chaves canônicas registradas por este módulo (verificação do integrador/testes). */
export const THREADPOOL_HANDLERS_ESPERADOS: string[] = NOMES_THREADPOOL.map((fn) => `KERNEL32.DLL!${fn}`);

type RegistrarInterno = (dll: string, fn: string, handler: HandlerThreadpool) => void;

function resolverRegistro(registry: RegistroThreadpoolHandlers): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerThreadpool) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerThreadpool) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerThreadpool) => void).call(hle, dll, fn, h);
  }
  const engine = r.engine as Record<string, unknown> | undefined;
  const engineHle = engine?.hle as Record<string, unknown> | undefined;
  if (engineHle && typeof engineHle.register === 'function') {
    return (dll, fn, h) => (engineHle.register as (d: string, f: string, hh: HandlerThreadpool) => void).call(engineHle, dll, fn, h);
  }
  if (engine && typeof engine.registerHle === 'function') {
    return (dll, fn, h) => (engine.registerHle as (d: string, f: string, hh: HandlerThreadpool) => void).call(engine, dll, fn, h);
  }
  throw new TypeError('[THREADPOOL] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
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
 * x86 → setReturn + retStdcall(argBytes) (kernel32 é stdcall).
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
  if (typeof ctx.retStdcall === 'function') ctx.retStdcall(argBytes);
  else ctx.retCdecl();
}

function hex32(n: number): string {
  return '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

/**
 * FILETIME (100ns desde 1601) → deadline em ms epoch JS, na convenção
 * Win32 de due-time: valor >= 2^63 é negativo (relativo a `nowMs`);
 * positivo é absoluto; 0 é imediato. Puro (testável sem ctx).
 */
export function filetimeToDeadlineMs(filetimeLow: number, filetimeHigh: number, nowMs: number): number {
  const ft = ((BigInt(filetimeHigh >>> 0) << 32n) | BigInt(filetimeLow >>> 0)) & 0xffffffffffffffffn;
  if (ft === 0n) return nowMs;
  if (ft >= (1n << 63n)) {
    const relMs = Number(((1n << 64n) - ft) / 10000n);
    return nowMs + relMs;
  }
  return Number(ft / 10000n - 11644473600000n);
}

let activeState: ThreadpoolHandlersState | null = null;

/** Estado da última instância registrada (null antes do primeiro registro). */
export function getActiveThreadpoolState(): ThreadpoolHandlersState | null {
  return activeState;
}

/**
 * Atalho de módulo para `state.pollTimers()` da última instância registrada
 * (o integrador pode guardar o estado retornado e chamar o método dele;
 * este atalho existe para quem só importou a função). Sem instância: 0.
 */
export function pollTimers(nowMs?: number): number {
  try {
    return activeState?.pollTimers(nowMs) ?? 0;
  } catch {
    return 0;
  }
}

/** Limpa a instância ativa e desvincula o atalho de módulo (testes). */
export function resetThreadpoolState(): void {
  try { activeState?.reset(); } catch { /* estado já limpo */ }
  activeState = null;
}

/**
 * Registra os 13 handlers de threadpool no KERNEL32.DLL deste registry.
 * Nunca lança por chamada do guest: erro interno vira o retorno de falha
 * da função + log `error`. Retorna o estado (com `pollTimers`) para o
 * integrador chamar nos pontos de bloqueio junto do `runPending`.
 */
export function registerThreadpoolHandlers(
  registry: RegistroThreadpoolHandlers,
  runtime?: ThreadpoolRuntimeLike | null,
  options?: ThreadpoolHandlersOptions,
): ThreadpoolHandlersState {
  const registrar = resolverRegistro(registry);
  const opts: ThreadpoolHandlersOptions = options ?? {};
  const logFonte = opts.log ?? runtime?.log ?? null;
  const log: (level: LogLevelThreadpool, message: string) => void = logFonte
    ? (level, message) => { try { logFonte.call(runtime, level, message); } catch { /* log nunca quebra o handler */ } }
    : ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  const setLastError = (code: number): void => {
    try {
      if (typeof opts.setLastError === 'function') opts.setLastError(code >>> 0);
      else if (runtime && typeof runtime.setLastError === 'function') runtime.setLastError(code >>> 0);
      else if (runtime) runtime.lastErrorCode = code >>> 0;
    } catch { /* telemetria de erro nunca quebra o handler */ }
  };
  const maxWaitSlices = Math.max(1, Math.floor(opts.maxWaitSlices ?? runtime?.maxWaitSlices ?? THREADPOOL_DEFAULT_MAX_WAIT_SLICES));
  const waitSliceSteps = Math.max(1, Math.floor(opts.waitSliceSteps ?? runtime?.waitSliceSteps ?? THREADPOOL_DEFAULT_WAIT_SLICE_STEPS));

  const resolveNow = (explicit?: number): number => {
    if (explicit !== undefined && Number.isFinite(explicit)) return explicit;
    try {
      const v = opts.now?.() ?? runtime?.now?.();
      if (v !== undefined && Number.isFinite(v)) return v;
    } catch { /* relógio injetado falhou: cai para Date.now */ }
    return Date.now();
  };

  // --- estado (closure por registro; handles nunca reutilizados) ---
  let seqHandle = 0;
  const worksByHandle = new Map<number, ThreadpoolWorkRecord>();
  const timersByHandle = new Map<number, ThreadpoolTimerRecord>();
  const waitsByHandle = new Map<number, ThreadpoolWaitRecord>();
  const pendingCallbacks: ThreadpoolPendingCallback[] = [];
  const hookedSchedulers = new Set<unknown>();

  const novoHandle = (): number => (THREADPOOL_HANDLE_BASE + (seqHandle++) * THREADPOOL_HANDLE_STEP) >>> 0;

  const ownerOf = (p: ThreadpoolPendingCallback): ThreadpoolWorkRecord | ThreadpoolTimerRecord | ThreadpoolWaitRecord | undefined => {
    if (p.kind === 'work') return worksByHandle.get(p.ownerHandle);
    if (p.kind === 'timer') return timersByHandle.get(p.ownerHandle);
    if (p.kind === 'wait') return waitsByHandle.get(p.ownerHandle);
    return undefined;
  };

  const setDone = (p: ThreadpoolPendingCallback, via: string): void => {
    if (p.done) return;
    p.done = true;
    p.completedVia = via;
    const owner = ownerOf(p);
    if (owner) {
      if (p.cancelled) owner.cancelled++;
      else owner.completed++;
    }
    const i = pendingCallbacks.indexOf(p);
    if (i >= 0) pendingCallbacks.splice(i, 1);
  };

  /** Marca concluídos os pendentes cuja thread guest é `rec` (exit/fault do scheduler). */
  const markGuestDone = (rec: unknown, via: string): void => {
    if (!rec || typeof rec !== 'object') return;
    const recHandle = typeof (rec as ThreadpoolGuestThreadLike).handle === 'number'
      ? ((rec as ThreadpoolGuestThreadLike).handle as number) >>> 0
      : null;
    for (const p of [...pendingCallbacks]) {
      if (p.done) continue;
      if (p.guestThread === rec || (recHandle !== null && p.guestHandle === recHandle)) setDone(p, via);
    }
  };

  /** Encadeia onThreadExit/onThreadFault uma vez por scheduler (resolução tardia inclusa). */
  const ensureHooked = (sched: ThreadpoolSchedulerLike): void => {
    if (hookedSchedulers.has(sched)) return;
    hookedSchedulers.add(sched);
    try {
      const prevExit = sched.onThreadExit;
      sched.onThreadExit = (rec, code) => {
        try { prevExit?.(rec, code); } catch { /* listener anterior nunca quebra */ }
        markGuestDone(rec, 'onThreadExit');
      };
      const prevFault = sched.onThreadFault;
      sched.onThreadFault = (rec, fault) => {
        try { prevFault?.(rec, fault); } catch { /* idem */ }
        markGuestDone(rec, 'onThreadFault');
      };
    } catch (erro) {
      hookedSchedulers.delete(sched);
      log('warn', `[KERNEL32][THREADPOOL] não foi possível encadear onThreadExit/onThreadFault do scheduler (${erro instanceof Error ? erro.message : String(erro)}); conclusão será detectada por estado do registro`);
    }
  };

  const getScheduler = (): ThreadpoolSchedulerLike | null => {
    const cand = opts.scheduler ?? runtime?.threadScheduler ?? runtime?.scheduler ?? null;
    if (!cand || typeof cand.spawn !== 'function' || typeof cand.runPending !== 'function') return null;
    ensureHooked(cand);
    return cand;
  };

  const getEngine = (): unknown => {
    if (opts.engine !== undefined && opts.engine !== null) return opts.engine;
    if (runtime?.engine !== undefined && runtime?.engine !== null) return runtime.engine;
    // Runtime que É a engine (step+addressSpace próprios): usa a si mesma.
    const r = runtime as unknown as { step?: unknown; addressSpace?: unknown } | null | undefined;
    if (r && typeof r.step === 'function' && 'addressSpace' in r) return r;
    return null;
  };

  const isDone = (p: ThreadpoolPendingCallback): boolean => {
    if (p.done) return true;
    const rec = p.guestThread as (ThreadpoolGuestThreadLike & { state?: string }) | null;
    if (rec && typeof rec === 'object') {
      if (rec.state === 'exited' || rec.state === 'faulted') {
        setDone(p, `scheduler:${rec.state}`);
        return true;
      }
      const sched = getScheduler();
      const h = p.guestHandle ?? (typeof rec.handle === 'number' ? rec.handle >>> 0 : null);
      if (sched && h !== null && typeof sched.getByHandle === 'function') {
        try {
          const fresh = sched.getByHandle(h) as (ThreadpoolGuestThreadLike & { state?: string }) | undefined;
          if (fresh && typeof fresh === 'object') {
            p.guestThread = fresh;
            if (fresh.state === 'exited' || fresh.state === 'faulted') {
              setDone(p, `scheduler:${fresh.state}`);
              return true;
            }
          }
        } catch { /* consulta ao scheduler é best-effort */ }
      }
    }
    return false;
  };

  const refreshPending = (): void => {
    for (const p of [...pendingCallbacks]) isDone(p);
  };

  const pruneOwner = (owner: ThreadpoolWorkRecord | ThreadpoolTimerRecord | ThreadpoolWaitRecord): void => {
    owner.inFlight = owner.inFlight.filter((p) => !isDone(p));
  };

  /** Enfileira UM callback via scheduler.spawn(engine, callback, context). Null = não enfileirou. */
  const spawnCallback = (
    kind: ThreadpoolPendingCallback['kind'],
    ownerHandle: number,
    callback: number,
    context: number,
    label: string,
  ): ThreadpoolPendingCallback | null => {
    if (!callback) {
      log('warn', `[KERNEL32][THREADPOOL] ${label}: callback=0 — nada enfileirado`);
      return null;
    }
    const sched = getScheduler();
    const engine = getEngine();
    if (!sched) {
      log('warn', `[KERNEL32][THREADPOOL] ${label}: sem ThreadScheduler configurado neste runtime — callback ${hex32(callback)} NÃO executado (registre com runtime.threadScheduler/runtime.engine)`);
      return null;
    }
    if (engine === null || engine === undefined) {
      log('warn', `[KERNEL32][THREADPOOL] ${label}: sem engine configurada neste runtime — callback ${hex32(callback)} NÃO executado`);
      return null;
    }
    let rec: unknown;
    try {
      rec = sched.spawn(engine, callback >>> 0, context >>> 0);
    } catch (erro) {
      log('warn', `[KERNEL32][THREADPOOL] ${label}: scheduler.spawn falhou para callback ${hex32(callback)} (${erro instanceof Error ? erro.message : String(erro)}); callback NÃO enfileirado`);
      return null;
    }
    const guestThread = rec && typeof rec === 'object' ? (rec as ThreadpoolGuestThreadLike) : null;
    const p: ThreadpoolPendingCallback = {
      kind,
      ownerHandle: ownerHandle >>> 0,
      callback: callback >>> 0,
      context: context >>> 0,
      guestThread,
      guestHandle: typeof rec === 'number' ? rec >>> 0 : (guestThread && typeof guestThread.handle === 'number' ? guestThread.handle >>> 0 : null),
      guestTid: guestThread && typeof guestThread.tid === 'number' ? guestThread.tid >>> 0 : null,
      done: false,
      cancelled: false,
      completedVia: null,
    };
    pendingCallbacks.push(p);
    const owner = ownerOf(p);
    if (owner) owner.inFlight.push(p);
    isDone(p); // registro já terminal (fake imediato): conta como concluído
    return p;
  };

  /** Uma fatia do scheduler. Retorna false se não há scheduler/engine (nada roda). */
  const runSliceOnce = (label: string): boolean => {
    const sched = getScheduler();
    const engine = getEngine();
    if (!sched || engine === null || engine === undefined) return false;
    try {
      sched.runPending(engine, waitSliceSteps, { maxThreads: 2 });
    } catch (erro) {
      // ThreadScheduler.runPending nunca lança por contrato; fake pode lançar.
      log('warn', `[KERNEL32][THREADPOOL] ${label}: scheduler.runPending falhou (${erro instanceof Error ? erro.message : String(erro)})`);
      return false;
    }
    // Spawn sem registro retornado (fake que só registra): sem handle para
    // acompanhar estado, considera-se concluído após uma fatia rodada.
    for (const p of [...pendingCallbacks]) {
      if (!p.done && !p.guestThread && p.guestHandle === null) setDone(p, 'runPending(sem-registro)');
    }
    refreshPending();
    return true;
  };

  const schedulerRunning = (): boolean => {
    try { return getScheduler()?.isRunning?.() === true; } catch { return false; }
  };

  /** Descarta pendentes: 'pendingOnly' (Wait com cancel) ou 'all' (Close). Retorna quantos. */
  const cancelPending = (
    list: ThreadpoolPendingCallback[],
    mode: 'pendingOnly' | 'all',
    label: string,
  ): number => {
    const sched = getScheduler();
    let current: ThreadpoolGuestThreadLike | null | undefined;
    try { current = sched?.currentThread?.(); } catch { current = null; }
    let n = 0;
    for (const p of [...list]) {
      if (isDone(p)) continue;
      const st = typeof p.guestThread?.state === 'string' ? p.guestThread.state : null;
      if (mode === 'pendingOnly' && st !== null && st !== 'pending') continue; // já iniciou: não cancela em andamento
      const ehAtual = !!current && (current === p.guestThread
        || (p.guestHandle !== null && typeof current.handle === 'number' && (current.handle >>> 0) === p.guestHandle));
      if (ehAtual) {
        log('warn', `[KERNEL32][THREADPOOL] ${label}: callback ${hex32(p.callback)} é a thread em execução — cancelamento ignorado`);
        continue;
      }
      p.cancelled = true;
      setDone(p, mode === 'all' ? 'cancelled-close' : 'cancelled-pending');
      n++;
      const target = p.guestHandle ?? p.guestTid;
      let terminated = false;
      if (sched && typeof sched.terminate === 'function' && target !== null) {
        try { terminated = sched.terminate(target, 0) === true; } catch { terminated = false; }
      }
      log('api', `[KERNEL32][THREADPOOL] ${label}: callback ${hex32(p.callback)} pendente descartado como no-op (cancelado${terminated ? ', removido do scheduler via terminate' : ', sem terminate aplicável no scheduler — só o registro foi descartado'})`);
    }
    return n;
  };

  // --- timers: pollTimers (estado + atalho de módulo) ---
  const pollTimersImpl = (nowOverride?: number): number => {
    const now = resolveNow(nowOverride);
    let fired = 0;
    for (const rec of [...timersByHandle.values()]) {
      if (rec.closed || !rec.armed || rec.deadlineMs === null) continue;
      if (now < rec.deadlineMs) continue;
      rec.fired++;
      rec.lastFiredMs = now;
      fired++;
      // Remapeia ANTES do spawn: poll reentrante (spawn→guest→poll) não redispara.
      if (rec.periodMs > 0 && rec.armed && !rec.closed) {
        // Pulando períodos perdidos: UM fire por poll, sem rajada.
        const skipped = Math.floor((now - (rec.deadlineMs as number)) / rec.periodMs) + 1;
        rec.deadlineMs = (rec.deadlineMs as number) + skipped * rec.periodMs;
      } else {
        rec.armed = false;
        rec.deadlineMs = null;
      }
      spawnCallback('timer', rec.handle, rec.callback, rec.context, `timer ${hex32(rec.handle)}`);
    }
    if (fired > 0) {
      log('api', `[KERNEL32][THREADPOOL] pollTimers: ${fired} timer(s) vencido(s) disparado(s) via scheduler (agora=${now})`);
    }
    return fired;
  };

  /** Roda fatias até os callbacks do dono concluírem (bounded). Já poll-a timers por fatia. */
  const waitForOwner = (
    owner: ThreadpoolWorkRecord | ThreadpoolTimerRecord,
    cancelPendingCallbacks: boolean,
    label: string,
  ): boolean => {
    pruneOwner(owner);
    if (cancelPendingCallbacks && owner.inFlight.length > 0) {
      cancelPending(owner.inFlight, 'pendingOnly', label);
      pruneOwner(owner);
    }
    if (owner.inFlight.length === 0) return true;
    if (schedulerRunning()) {
      log('warn', `[KERNEL32][THREADPOOL] ${label}: já há uma fatia do scheduler em curso (Wait dentro de thread guest) — não é possível dirigir fatias daqui; retornando com ${owner.inFlight.length} callback(s) pendente(s)`);
      return false;
    }
    for (let i = 0; i < maxWaitSlices; i++) {
      pollTimersImpl();
      if (!runSliceOnce(label)) {
        log('warn', `[KERNEL32][THREADPOOL] ${label}: sem scheduler/engine para rodar fatias — ${owner.inFlight.length} callback(s) pendente(s) não concluído(s)`);
        break;
      }
      pruneOwner(owner);
      if (owner.inFlight.length === 0) return true;
      if (schedulerRunning()) break;
    }
    pruneOwner(owner);
    if (owner.inFlight.length === 0) return true;
    log('warn', `[KERNEL32][THREADPOOL] ${label}: estourou o limite de ${maxWaitSlices} fatia(s) x ${waitSliceSteps} steps com ${owner.inFlight.length} callback(s) ainda pendente(s) — Wait retorna mesmo assim (guest pode repetir a espera)`);
    return false;
  };

  /** Lê deadline de um FILETIME* guest (erro de leitura vira "agora", com warn). */
  const lerDeadline = (ctx: HleContext, ptr: number, nowMs: number, label: string): number => {
    try {
      const lo = ctx.readU32(ptr >>> 0) >>> 0;
      const hi = ctx.readU32((ptr + 4) >>> 0) >>> 0;
      return filetimeToDeadlineMs(lo, hi, nowMs);
    } catch (erro) {
      log('warn', `[KERNEL32][THREADPOOL] ${label}: leitura do FILETIME em ${hex32(ptr)} falhou (${erro instanceof Error ? erro.message : String(erro)}); usando agora`);
      return nowMs;
    }
  };

  /** Fonte de sinal do TP_WAIT: getter injetado > syncHandles > null (sem fonte). */
  const consultarSinal = (eventHandle: number): boolean | null => {
    const getter = opts.getEventSignaled ?? runtime?.getEventSignaled ?? null;
    if (getter) {
      try { return !!getter(eventHandle >>> 0); } catch { return null; }
    }
    try {
      const st = syncHandles.get(eventHandle >>> 0);
      if (!st) return null;
      if (st.kind === 'event') return st.signaled;
      if (st.kind === 'mutex') return !st.owned;
      return st.count > 0;
    } catch {
      return null;
    }
  };

  /** Registra um handler KERNEL32 com retorno de falha próprio e log padronizado. */
  const reg = (fn: string, argBytes: number, falha: number, corpo: (ctx: HleContext) => number): void => {
    registrar('KERNEL32.DLL', fn, (ctx) => {
      try {
        const valor = corpo(ctx);
        responder(ctx, valor, argBytes);
      } catch (erro) {
        log('error', `[KERNEL32][THREADPOOL] ${fn} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno ${hex32(falha)}`);
        try { responder(ctx, falha, argBytes); } catch { /* nada mais a fazer */ }
      }
    });
  };

  const invalido = (label: string, h: number, code = ERROR_INVALID_HANDLE): number => {
    setLastError(code);
    log('warn', `[KERNEL32][THREADPOOL] ${label}(${hex32(h)}) -> 0 (handle desconhecido/fechado, ERROR_INVALID_HANDLE)`);
    return 0;
  };

  // --- Work: CreateThreadpoolWork / Submit / Wait / Close ---
  reg('CreateThreadpoolWork', 12, 0, (ctx) => {
    const pfn = lerArg(ctx, 0);
    const pv = lerArg(ctx, 1);
    const pcid = lerArg(ctx, 2);
    if (!pfn) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', '[KERNEL32][THREADPOOL] CreateThreadpoolWork(pfnwk=0) -> NULL (ERROR_INVALID_PARAMETER)');
      return 0;
    }
    const rec: ThreadpoolWorkRecord = {
      handle: novoHandle(), callback: pfn >>> 0, context: pv >>> 0, callbackIdentifier: pcid >>> 0,
      closed: false, submitted: 0, completed: 0, cancelled: 0, inFlight: [],
    };
    worksByHandle.set(rec.handle, rec);
    setLastError(0);
    log('api', `[KERNEL32][THREADPOOL] CreateThreadpoolWork(callback=${hex32(pfn)}, context=${hex32(pv)}) -> ${hex32(rec.handle)}`);
    return rec.handle;
  });

  // SubmitThreadpoolWork é "hot" no job system: sucesso não loga (só falha).
  reg('SubmitThreadpoolWork', 4, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const rec = worksByHandle.get(h >>> 0);
    if (!rec || rec.closed) return invalido('SubmitThreadpoolWork', h);
    rec.submitted++;
    const p = spawnCallback('work', rec.handle, rec.callback, rec.context, `work ${hex32(rec.handle)} submit #${rec.submitted}`);
    if (!p) setLastError(ERROR_NOT_ENOUGH_MEMORY);
    else setLastError(0);
    return 0;
  });

  reg('WaitForThreadpoolWorkCallbacks', 8, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const cancel = lerArg(ctx, 1) !== 0;
    const rec = worksByHandle.get(h >>> 0);
    if (!rec || rec.closed) return invalido('WaitForThreadpoolWorkCallbacks', h);
    waitForOwner(rec, cancel, `work ${hex32(rec.handle)}`);
    setLastError(0);
    return 0;
  });

  reg('CloseThreadpoolWork', 4, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const rec = worksByHandle.get(h >>> 0);
    if (!rec || rec.closed) return invalido('CloseThreadpoolWork', h);
    const n = cancelPending(rec.inFlight, 'all', `CloseThreadpoolWork ${hex32(rec.handle)}`);
    rec.closed = true;
    pruneOwner(rec);
    worksByHandle.delete(rec.handle);
    setLastError(0);
    log('api', `[KERNEL32][THREADPOOL] CloseThreadpoolWork(${hex32(rec.handle)}) -> registro liberado (submitted=${rec.submitted}, completed=${rec.completed}, pendentes descartados=${n})`);
    return 0;
  });

  // --- Timer: Create / Set / Wait / Close ---
  reg('CreateThreadpoolTimer', 12, 0, (ctx) => {
    const pfn = lerArg(ctx, 0);
    const pv = lerArg(ctx, 1);
    const pcid = lerArg(ctx, 2);
    if (!pfn) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', '[KERNEL32][THREADPOOL] CreateThreadpoolTimer(pfnti=0) -> NULL (ERROR_INVALID_PARAMETER)');
      return 0;
    }
    const rec: ThreadpoolTimerRecord = {
      handle: novoHandle(), callback: pfn >>> 0, context: pv >>> 0, callbackIdentifier: pcid >>> 0,
      closed: false, armed: false, deadlineMs: null, periodMs: 0, windowLengthMs: 0,
      fired: 0, lastFiredMs: null, completed: 0, cancelled: 0, inFlight: [],
    };
    timersByHandle.set(rec.handle, rec);
    setLastError(0);
    log('api', `[KERNEL32][THREADPOOL] CreateThreadpoolTimer(callback=${hex32(pfn)}, context=${hex32(pv)}) -> ${hex32(rec.handle)}`);
    return rec.handle;
  });

  reg('SetThreadpoolTimer', 16, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const pftDueTime = lerArg(ctx, 1);
    const periodMs = lerArg(ctx, 2) >>> 0;
    const windowMs = lerArg(ctx, 3) >>> 0;
    const rec = timersByHandle.get(h >>> 0);
    if (!rec || rec.closed) return invalido('SetThreadpoolTimer', h);
    const now = resolveNow();
    rec.periodMs = periodMs;
    rec.windowLengthMs = windowMs;
    if (!pftDueTime) {
      if (periodMs === 0) {
        rec.armed = false;
        rec.deadlineMs = null;
        setLastError(0);
        log('api', `[KERNEL32][THREADPOOL] SetThreadpoolTimer(${hex32(rec.handle)}, NULL, 0) -> timer desarmado`);
        return 0;
      }
      rec.deadlineMs = now + periodMs;
    } else {
      rec.deadlineMs = lerDeadline(ctx, pftDueTime, now, `SetThreadpoolTimer ${hex32(rec.handle)}`);
    }
    rec.armed = true;
    setLastError(0);
    log('api', `[KERNEL32][THREADPOOL] SetThreadpoolTimer(${hex32(rec.handle)}, due=${pftDueTime ? hex32(pftDueTime) : 'NULL'} -> deadline=${rec.deadlineMs}, periodMs=${periodMs}, windowMs=${windowMs}) armado`);
    return 0;
  });

  reg('WaitForThreadpoolTimerCallbacks', 8, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const cancel = lerArg(ctx, 1) !== 0;
    const rec = timersByHandle.get(h >>> 0);
    if (!rec || rec.closed) return invalido('WaitForThreadpoolTimerCallbacks', h);
    waitForOwner(rec, cancel, `timer ${hex32(rec.handle)}`);
    setLastError(0);
    return 0;
  });

  reg('CloseThreadpoolTimer', 4, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const rec = timersByHandle.get(h >>> 0);
    if (!rec || rec.closed) return invalido('CloseThreadpoolTimer', h);
    rec.armed = false;
    rec.deadlineMs = null;
    const n = cancelPending(rec.inFlight, 'all', `CloseThreadpoolTimer ${hex32(rec.handle)}`);
    rec.closed = true;
    pruneOwner(rec);
    timersByHandle.delete(rec.handle);
    setLastError(0);
    log('api', `[KERNEL32][THREADPOOL] CloseThreadpoolTimer(${hex32(rec.handle)}) -> desarmado e liberado (fired=${rec.fired}, completed=${rec.completed}, pendentes descartados=${n})`);
    return 0;
  });

  // --- Wait: Create / Set / WaitCallbacks / Close ---
  reg('CreateThreadpoolWait', 12, 0, (ctx) => {
    const pfn = lerArg(ctx, 0);
    const pv = lerArg(ctx, 1);
    const pcid = lerArg(ctx, 2);
    if (!pfn) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', '[KERNEL32][THREADPOOL] CreateThreadpoolWait(pfnwta=0) -> NULL (ERROR_INVALID_PARAMETER)');
      return 0;
    }
    const rec: ThreadpoolWaitRecord = {
      handle: novoHandle(), callback: pfn >>> 0, context: pv >>> 0, callbackIdentifier: pcid >>> 0,
      closed: false, eventHandle: 0, timeoutDeadlineMs: null, firedForCurrentSet: false,
      setCount: 0, spawned: 0, completed: 0, cancelled: 0, inFlight: [],
    };
    waitsByHandle.set(rec.handle, rec);
    setLastError(0);
    log('api', `[KERNEL32][THREADPOOL] CreateThreadpoolWait(callback=${hex32(pfn)}, context=${hex32(pv)}) -> ${hex32(rec.handle)}`);
    return rec.handle;
  });

  reg('SetThreadpoolWait', 12, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const hEvent = lerArg(ctx, 1);
    const pftTimeout = lerArg(ctx, 2);
    const rec = waitsByHandle.get(h >>> 0);
    if (!rec || rec.closed) return invalido('SetThreadpoolWait', h);
    rec.eventHandle = hEvent >>> 0;
    rec.timeoutDeadlineMs = pftTimeout ? lerDeadline(ctx, pftTimeout, resolveNow(), `SetThreadpoolWait ${hex32(rec.handle)}`) : null;
    rec.firedForCurrentSet = false;
    rec.setCount++;
    setLastError(0);
    log('api', `[KERNEL32][THREADPOOL] SetThreadpoolWait(${hex32(rec.handle)}, event=${hex32(hEvent)}, timeoutDeadline=${rec.timeoutDeadlineMs}) associado`);
    return 0;
  });

  reg('WaitForThreadpoolWaitCallbacks', 4, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const rec = waitsByHandle.get(h >>> 0);
    if (!rec || rec.closed) return invalido('WaitForThreadpoolWaitCallbacks', h);
    const label = `wait ${hex32(rec.handle)}`;
    pruneOwner(rec);
    if (rec.firedForCurrentSet && rec.inFlight.length === 0) {
      // Callback desta associação já disparou e concluiu em Wait anterior.
      setLastError(0);
      return 0;
    }
    let firedPending: ThreadpoolPendingCallback | null = rec.firedForCurrentSet ? (rec.inFlight[0] ?? null) : null;
    if (schedulerRunning()) {
      log('warn', `[KERNEL32][THREADPOOL] ${label}: já há uma fatia do scheduler em curso — retornando sem dirigir fatias`);
      setLastError(0);
      return 0;
    }
    let spawnFalhou = false;
    const disparar = (motivo: string): ThreadpoolPendingCallback | null => {
      const p = spawnCallback('wait', rec.handle, rec.callback, rec.context, `${label} (${motivo})`);
      if (!p) { spawnFalhou = true; return null; }
      rec.firedForCurrentSet = true;
      rec.spawned++;
      log('api', `[KERNEL32][THREADPOOL] ${label}: callback ${hex32(rec.callback)} disparado (${motivo}, event=${hex32(rec.eventHandle)})`);
      return p;
    };
    for (let i = 0; i < maxWaitSlices; i++) {
      if (!firedPending && !rec.firedForCurrentSet) {
        const sig = consultarSinal(rec.eventHandle);
        const timedOut = rec.timeoutDeadlineMs !== null && resolveNow() >= rec.timeoutDeadlineMs;
        if (sig === true) {
          firedPending = disparar('objeto sinalizado');
        } else if (timedOut) {
          firedPending = disparar('timeout expirado');
        } else if (sig === null && i === maxWaitSlices - 1) {
          firedPending = disparar('fallback: sem fonte de estado do objeto, disparando após esgotar as fatias');
        }
        if (spawnFalhou) {
          log('warn', `[KERNEL32][THREADPOOL] ${label}: disparo do callback falhou (sem scheduler/engine ou spawn recusado) — Wait retorna sem callback`);
          setLastError(ERROR_NOT_ENOUGH_MEMORY);
          return 0;
        }
      }
      pollTimersImpl();
      if (!runSliceOnce(label)) {
        log('warn', `[KERNEL32][THREADPOOL] ${label}: sem scheduler/engine para rodar fatias — callback não pôde ser aguardado/disparado`);
        break;
      }
      pruneOwner(rec);
      if (firedPending && isDone(firedPending)) {
        setLastError(0);
        return 0;
      }
      if (schedulerRunning()) break;
    }
    pruneOwner(rec);
    if (firedPending && isDone(firedPending)) {
      setLastError(0);
      return 0;
    }
    if (!rec.firedForCurrentSet) {
      log('warn', `[KERNEL32][THREADPOOL] ${label}: estourou ${maxWaitSlices} fatia(s) sem sinalização/timeout do objeto ${hex32(rec.eventHandle)} — Wait retorna sem disparar (guest pode repetir)`);
    } else {
      log('warn', `[KERNEL32][THREADPOOL] ${label}: estourou ${maxWaitSlices} fatia(s) aguardando o callback disparado concluir — Wait retorna mesmo assim`);
    }
    setLastError(0);
    return 0;
  });

  reg('CloseThreadpoolWait', 4, 0, (ctx) => {
    const h = lerArg(ctx, 0);
    const rec = waitsByHandle.get(h >>> 0);
    if (!rec || rec.closed) return invalido('CloseThreadpoolWait', h);
    const n = cancelPending(rec.inFlight, 'all', `CloseThreadpoolWait ${hex32(rec.handle)}`);
    rec.closed = true;
    pruneOwner(rec);
    waitsByHandle.delete(rec.handle);
    setLastError(0);
    log('api', `[KERNEL32][THREADPOOL] CloseThreadpoolWait(${hex32(rec.handle)}) -> registro liberado (spawned=${rec.spawned}, completed=${rec.completed}, pendentes descartados=${n})`);
    return 0;
  });

  // --- TrySubmitThreadpoolCallback ---
  reg('TrySubmitThreadpoolCallback', 12, 0, (ctx) => {
    const pfn = lerArg(ctx, 0);
    const pv = lerArg(ctx, 1);
    lerArg(ctx, 2); // pcid (TP_CALLBACK_ENVIRON): ignorado nesta fatia
    if (!pfn) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', '[KERNEL32][THREADPOOL] TrySubmitThreadpoolCallback(pfnwk=0) -> FALSE (ERROR_INVALID_PARAMETER)');
      return 0;
    }
    const p = spawnCallback('trySubmit', 0, pfn, pv, 'TrySubmitThreadpoolCallback');
    if (!p) {
      setLastError(ERROR_NOT_ENOUGH_MEMORY);
      return 0;
    }
    setLastError(0);
    log('api', `[KERNEL32][THREADPOOL] TrySubmitThreadpoolCallback(callback=${hex32(pfn)}, context=${hex32(pv)}) -> TRUE (enfileirado via scheduler)`);
    return 1;
  });

  const state: ThreadpoolHandlersState = {
    worksByHandle,
    timersByHandle,
    waitsByHandle,
    pendingCallbacks,
    handlers: [...THREADPOOL_HANDLERS_ESPERADOS],
    pollTimers: (nowMs?: number) => pollTimersImpl(nowMs),
    reset: () => {
      worksByHandle.clear();
      timersByHandle.clear();
      waitsByHandle.clear();
      pendingCallbacks.length = 0;
      seqHandle = 0;
    },
  };
  activeState = state;
  return state;
}
