import {
  MEM_COMMIT,
  MEM_RESERVE,
  PAGE_NOACCESS,
  PAGE_READWRITE,
  PAGE_SIZE,
} from '../loader/memory-manager';

/**
 * Scheduler cooperativo de threads guest x64 — executa o start address de
 * threads criadas via CreateThread desviando a ÚNICA CPU da engine por fatias
 * (`engine.step()`), sem threads reais do host.
 *
 * HOJE (antes disto): `handlers/threads.ts` só registrava a thread sintética;
 * o start address nunca rodava, então code guest que espera um job em outra
 * thread (ex.: job system da Unity) girava em loop de espera na principal.
 *
 * COMO O RUNTIME DEVE CHAMAR (integração — este módulo NÃO se fia sozinho):
 * 1. Criar UMA instância por processo simulado e passá-la ao registro de
 *    threads, que passa a enfileirar todo CreateThread não-suspenso nela:
 *      const scheduler = new ThreadScheduler({ log: (l, m) => this.log(l as never, m) });
 *      this.threadScheduler = scheduler;
 *      registerThreadHandlers(this.engine.hle, this as never, { scheduler, engine: this.engine });
 * 2. Nos pontos em que a thread PRINCIPAL apenas bloquearia/esperaria —
 *    `Sleep`, `WaitForSingleObject[Ex]` com timeout finito cujo objeto não
 *    sinalizou, `SleepConditionVariableSRW` (e equivalentes) — o handler HLE
 *    chama, ANTES de montar o retorno normal da API:
 *      scheduler.runPending(this.engine, 200_000);
 *    O swap salva o contexto exato da CPU nesse instante (no ponto do thunk
 *    HLE: rip=tampolim, rsp->[retorno]) e o restaura intacto ao voltar, então
 *    o `responder`/`retStdcall` subsequente do handler funciona normalmente.
 *    `maxSteps` é a fatia POR THREAD nesta chamada (padrão 200_000): thread
 *    que não termina nem faulta dentro da fatia tem o contexto salvo e volta
 *    para a fila (cooperativo por fatias) — o host nunca trava numa thread.
 * 3. Chamar de dentro de um handler que roda DURANTE uma fatia de outra
 *    thread guest é no-op (`reentrant: true` no resultado, com warn): quem
 *    decide continuar é o laço de fatias externo, senão o swap se aninharia.
 *
 * POR THREAD (spawn): pilha própria via `addressSpace.virtualAlloc`
 * (MEM_RESERVE|MEM_COMMIT, PAGE_READWRITE, 1 MiB úteis + 1 página
 * PAGE_NOACCESS abaixo como guard) e contexto inicial de entry point x64
 * (ABI Microsoft): RCX=param, RSP=stackTop-40 com [RSP]=endereço de retorno
 * SENTINELA e [RSP+8..RSP+40) de shadow space (home do RCX em [RSP+8]=param,
 * resto zerado), RBP=0, demais registradores zerados, EFLAGS=0x202. Uma
 * `ret` da thread cai exatamente na sentinela (página compartilhada do
 * scheduler, preenchida com 0xCC) — o laço detecta rip==sentinela ANTES de
 * executar nela e encerra a thread com RAX como exit code (semântica real de
 * retorno do start routine). A pilha NÃO é liberada no exit (vazamento
 * deliberado e documentado: 1 MiB virtual/thread, evita invalidar ponteiros
 * que o guest possa ter guardado; liberar é trabalho futuro do integrador).
 *
 * TÉRMINO/FALHA (qualquer um encerra a fatia e restaura a thread principal):
 * - rip==sentinela  → exited, exitCode = EAX (low32 do RAX);
 * - ExitThread da thread corrente (via `notifyExit`, chamado pelo handler em
 *   threads.ts) → exited com o código do ExitThread (após o step em curso;
 *   no máximo 1 instrução guest extra roda, limitação do dispatch da engine);
 * - fault/error/halted/breakpoint/interrupt/hle_call não despachado ou
 *   exceção de `engine.step()` → faulted CONTIDO: loga, carrega o motivo no
 *   registro, restaura o contexto da principal (inclusive halted=false) e a
 *   execução principal continua — um start inválido nunca derruba o processo.
 *   As entradas de fault da CPU (`cpu.faults`) são globais da engine e NÃO
 *   são desfeitas; o diagnóstico por thread é `faultMessage`/`lastStopReason`.
 *
 * LIMITES HONESTOS:
 * - Só CPU x64 (regs bigint[16] + rip): `spawn` lança TypeError em engine
 *   x86/sem CPU/sem addressSpace (threads.ts captura e cai no modelo sintético);
 *   `runPending` nunca lança (retorna contadores zerados + log error) porque é
 *   chamado de dentro de handlers HLE.
 * - CPU única e cooperativa: não há preempção real, TEB por thread
 *   (FS/GS continuam apontando para o TEB_BASE_VA único), nem sincronização
 *   fina — guest que faz spin esperando outra thread só avança quando a
 *   principal bloquear e o integrador chamar runPending (fatia por chamada).
 * - `cpu.steps`/faults/trace são globais: steps executados em threads guest
 *   somam no contador global da engine; a fatia é medida pelo delta desse
 *   contador (com teto de iterações para spins só-HLE sem avanço de steps).
 * - O fetch x64 desta engine trunca endereços a 32 bits; pilhas/start acima
 *   de 4 GiB dependem desse comportamento (1 MiB alocados a partir de
 *   0x10000000 pelo findFreeBase do AddressSpace, na prática < 4 GiB).
 * - CreateThread com CREATE_SUSPENDED nasce 'suspended' e só entra na fila
 *   via `resume()`. Threads criadas DURANTE uma fatia só rodam na próxima
 *   chamada a runPending (snapshot da fila no início da chamada).
 */

export type ThreadSchedulerLogLevel = 'info' | 'warn' | 'error' | 'api' | 'ok';

/** Superfície estrutural mínima da engine (EmulatorEngine satisfaz). */
export interface ThreadSchedulerEngineLike {
  cpu: unknown;
  addressSpace: {
    virtualAlloc(address: number, size: number, allocationType: number, protection: number, name?: string): number;
    virtualProtect?(address: number, size: number, newProtection: number): number;
    writeU32?(va: number, value: number): void;
    writeBytes?(va: number, data: Uint8Array): void;
  } | null;
  step(): unknown;
  arch?: string;
}

export interface GuestThreadSavedContext {
  regs: bigint[]; // 16 registradores x64 (RAX..R15)
  xmm: bigint[]; // 16 registradores XMM (low64)
  rip: bigint;
  eflags: bigint;
  zf: boolean;
  sf: boolean;
  cf: boolean;
  of: boolean;
  pf: boolean;
  af: boolean;
  halted: boolean;
  haltReason: string | null;
}

export type GuestThreadState = 'pending' | 'running' | 'paused' | 'suspended' | 'exited' | 'faulted';

export interface GuestThreadRecord {
  tid: number;
  /** Alias de tid (mesmo valor), pelo nome usado em ThreadRecordSintetico. */
  id: number;
  handle: number;
  startAddress: number;
  /** Parâmetro da thread (LPVOID), 64 bits; `paramLow32` é o alias 32-bit. */
  param: bigint;
  paramLow32: number;
  stackBase: number;
  stackTop: number;
  stackAllocBase: number;
  stackSize: number;
  sentinelAddress: number;
  state: GuestThreadState;
  suspendCount: number;
  savedRegs: bigint[];
  savedRip: bigint;
  savedEflags: bigint;
  savedContext: GuestThreadSavedContext;
  exitCode: number | null;
  pendingExitCode: number | null;
  exitRequested: boolean;
  pauseRequested: boolean;
  faultMessage: string | null;
  lastStopReason: string | null;
  stepsExecuted: number;
  creationFlags: number;
}

export interface ThreadSchedulerOptions {
  log?(level: ThreadSchedulerLogLevel, message: string): void;
  /** Tamanho útil da pilha por thread (default 1 MiB). */
  stackSize?: number;
  onThreadExit?(thread: GuestThreadRecord, exitCode: number): void;
  onThreadFault?(thread: GuestThreadRecord, faultMessage: string): void;
}

export interface SpawnThreadOptions {
  handle?: number;
  tid?: number;
  identifier?: number;
  stackSize?: number;
  suspended?: boolean;
  creationFlags?: number;
}

export interface RunPendingOptions {
  /** No máximo este número de threads da fila rodam nesta chamada. */
  maxThreads?: number;
  /** Teto de relógio (ms) POR THREAD nesta chamada. Default 0 = sem teto (só steps). */
  sliceMs?: number;
}

export interface RunPendingResult {
  threadsRun: number;
  exited: number;
  faulted: number;
  paused: number;
  stepsExecuted: number;
  reentrant: boolean;
}

/** Pilha útil padrão de uma thread guest: 1 MiB (como a pilha principal). */
export const GUEST_THREAD_STACK_SIZE = 0x100000;
/** Fatia padrão por thread quando o integrador não passa maxSteps. */
export const DEFAULT_RUN_PENDING_SLICE_STEPS = 200_000;
/** Base de TIDs liváveis (a principal do modelo de threads é 0x0a01). */
export const GUEST_THREAD_TID_BASE = 0x0a02;
/** Base de handles (mesma faixa de novoHandleThread em handlers/threads.ts). */
export const GUEST_THREAD_HANDLE_BASE = 0x0b000100;
export const GUEST_THREAD_DEFAULT_EFLAGS = 0x202n;

const MASK64 = 0xffffffffffffffffn;
const MASK32 = 0xffffffffn;
const PAGE = PAGE_SIZE;

interface CpuLike {
  regs?: unknown;
  xmm?: unknown;
  rip?: unknown;
  eip?: unknown;
  eflags?: unknown;
  zf?: unknown;
  sf?: unknown;
  cf?: unknown;
  of?: unknown;
  pf?: unknown;
  af?: unknown;
  halted?: unknown;
  haltReason?: unknown;
  segBase?: unknown;
  steps?: unknown;
}

interface StopReasonLike {
  kind?: string;
  message?: string;
  faultKind?: string;
}

function alignUp(value: number, alignment: number): number {
  return Math.ceil(value / alignment) * alignment;
}

function toU64(value: number | bigint): bigint {
  return (typeof value === 'bigint' ? value : BigInt(Math.trunc(value) >>> 0)) & MASK64;
}

function hex32(n: number): string {
  return '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

function low32Big(value: bigint): number {
  return Number(value & MASK32) >>> 0;
}

export class ThreadScheduler {
  /** Callbacks mutáveis (encadeáveis pelos integradores, ex.: threads.ts). */
  onThreadExit: ThreadSchedulerOptions['onThreadExit'];
  onThreadFault: ThreadSchedulerOptions['onThreadFault'];

  private readonly logFn: (level: ThreadSchedulerLogLevel, message: string) => void;
  private readonly defaultStackSize: number;
  private readonly queue: GuestThreadRecord[] = [];
  private readonly byHandle = new Map<number, GuestThreadRecord>();
  private readonly byTid = new Map<number, GuestThreadRecord>();
  private current: GuestThreadRecord | null = null;
  private running = false;
  private sentinelAddress: number | null = null;
  private nextTid = GUEST_THREAD_TID_BASE;
  private nextHandleSeq = 0;

  constructor(options: ThreadSchedulerOptions = {}) {
    this.onThreadExit = options.onThreadExit;
    this.onThreadFault = options.onThreadFault;
    this.defaultStackSize = options.stackSize && options.stackSize > 0 ? options.stackSize : GUEST_THREAD_STACK_SIZE;
    this.logFn = options.log ?? ((level, message) => {
      if (level === 'error' || level === 'warn') {
        try { console.warn(message); } catch { /* console indisponível */ }
      }
    });
  }

  // -------------------------------------------------------------------------
  // spawn
  // -------------------------------------------------------------------------

  /**
   * Aloca pilha (+guard) e enfileira a thread com o contexto inicial x64.
   * Lança TypeError em engine inutilizável/x86 e propaga MemoryError do
   * AddressSpace — quem chama de handler HLE (threads.ts) captura e cai no
   * modelo sintético; quem chama direto recebe o erro explicitamente.
   */
  spawn(
    engine: ThreadSchedulerEngineLike,
    startAddress: number | bigint,
    param: number | bigint = 0,
    options: SpawnThreadOptions = {},
  ): GuestThreadRecord {
    this.requireX64Cpu(engine, 'spawn');
    const as = engine.addressSpace;
    if (!as || typeof as.virtualAlloc !== 'function') {
      throw new TypeError('[THREAD-SCHEDULER] spawn: engine.addressSpace sem virtualAlloc.');
    }
    const startBig = toU64(startAddress);
    const paramBig = toU64(param);
    const requested = options.stackSize && options.stackSize > 0 ? options.stackSize : this.defaultStackSize;
    const usableStack = alignUp(Math.min(Math.max(requested, 0x10000), 64 * 1024 * 1024), PAGE);
    const sentinel = this.ensureSentinel(engine);

    const allocSize = usableStack + PAGE;
    const allocBase = as.virtualAlloc(0, allocSize, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE, 'guest-thread-stack');
    const stackBase = allocBase + PAGE;
    const stackTop = allocBase + allocSize;
    try {
      as.virtualProtect?.(allocBase, PAGE, PAGE_NOACCESS);
    } catch { /* guard é best-effort: sem ele a pilha útil continua válida */ }

    // Entry point x64: RSP=stackTop-40, [RSP]=sentinela, shadow space acima.
    const rsp = stackTop - 40;
    this.writeU64(engine, rsp, BigInt(sentinel));
    this.writeU64(engine, rsp + 8, paramBig); // home space do RCX
    this.writeU64(engine, rsp + 16, 0n);
    this.writeU64(engine, rsp + 24, 0n);
    this.writeU64(engine, rsp + 32, 0n);

    const regs: bigint[] = Array(16).fill(0n);
    regs[1] = paramBig; // RCX = param
    regs[4] = BigInt(rsp) & MASK64; // RSP
    const savedContext: GuestThreadSavedContext = {
      regs: [...regs],
      xmm: Array(16).fill(0n),
      rip: startBig,
      eflags: GUEST_THREAD_DEFAULT_EFLAGS,
      zf: false, sf: false, cf: false, of: false, pf: false, af: false,
      halted: false,
      haltReason: null,
    };

    const tid = (options.tid ?? options.identifier ?? this.nextTid) >>> 0;
    this.nextTid = Math.max(this.nextTid, tid + 1);
    const handle = (options.handle ?? (GUEST_THREAD_HANDLE_BASE + (this.nextHandleSeq++) * 0x10)) >>> 0;
    if (options.handle !== undefined) {
      // Mantém a sequência standalone à frente de handles cedidos pelo integrador.
      const seq = Math.floor(((handle - GUEST_THREAD_HANDLE_BASE) >>> 0) / 0x10);
      if (handle >= GUEST_THREAD_HANDLE_BASE && seq >= this.nextHandleSeq) this.nextHandleSeq = seq + 1;
    }

    const suspended = options.suspended === true;
    const rec: GuestThreadRecord = {
      tid,
      id: tid,
      handle,
      startAddress: low32Big(startBig),
      param: paramBig,
      paramLow32: low32Big(paramBig),
      stackBase,
      stackTop,
      stackAllocBase: allocBase,
      stackSize: usableStack,
      sentinelAddress: sentinel,
      state: suspended ? 'suspended' : 'pending',
      suspendCount: suspended ? 1 : 0,
      savedRegs: [...regs],
      savedRip: startBig,
      savedEflags: savedContext.eflags,
      savedContext,
      exitCode: null,
      pendingExitCode: null,
      exitRequested: false,
      pauseRequested: false,
      faultMessage: null,
      lastStopReason: null,
      stepsExecuted: 0,
      creationFlags: (options.creationFlags ?? 0) >>> 0,
    };
    this.byHandle.set(handle, rec);
    this.byTid.set(tid, rec);
    if (!suspended) this.queue.push(rec);
    this.logFn('api', `[THREAD-SCHEDULER] spawn tid=${hex32(tid)} handle=${hex32(handle)} start=${hex32(rec.startAddress)} param=${hex32(rec.paramLow32)} stack=${hex32(stackBase)}..${hex32(stackTop)} sentinel=${hex32(sentinel)} suspended=${suspended}`);
    return rec;
  }

  // -------------------------------------------------------------------------
  // runPending
  // -------------------------------------------------------------------------

  /**
   * Roda uma fatia de até `maxSteps` steps do guest POR thread, em ordem de
   * fila (snapshot no início), trocando o contexto da CPU única. Nunca lança.
   * Ver o cabeçalho do módulo para o ponto exato de integração no runtime.
   */
  runPending(
    engine: ThreadSchedulerEngineLike,
    maxSteps: number = DEFAULT_RUN_PENDING_SLICE_STEPS,
    options: RunPendingOptions = {},
  ): RunPendingResult {
    const result: RunPendingResult = {
      threadsRun: 0, exited: 0, faulted: 0, paused: 0, stepsExecuted: 0, reentrant: false,
    };
    if (this.running) {
      result.reentrant = true;
      this.logFn('warn', '[THREAD-SCHEDULER] runPending reentrante ignorado (já há uma fatia em curso; o laço externo decide continuar).');
      return result;
    }
    let cpu: CpuLike;
    try {
      cpu = this.requireX64Cpu(engine, 'runPending');
    } catch (erro) {
      this.logFn('error', `[THREAD-SCHEDULER] runPending abortado: ${erro instanceof Error ? erro.message : String(erro)}`);
      return result;
    }
    if (this.queue.length === 0) return result;
    const slice = Number.isFinite(maxSteps) && maxSteps > 0 ? Math.floor(maxSteps) : DEFAULT_RUN_PENDING_SLICE_STEPS;
    const maxThreads = options.maxThreads && options.maxThreads > 0 ? Math.floor(options.maxThreads) : this.queue.length;
    const due = this.queue.splice(0, Math.min(maxThreads, this.queue.length));

    this.running = true;
    let callerContext: GuestThreadSavedContext;
    try {
      callerContext = this.saveContext(cpu);
    } catch (erro) {
      this.queue.unshift(...due);
      this.running = false;
      this.logFn('error', `[THREAD-SCHEDULER] runPending: não foi possível salvar o contexto chamador (${erro instanceof Error ? erro.message : String(erro)}); fila restaurada.`);
      return result;
    }

    const stepsAtStart = this.stepsOf(cpu);
    try {
      for (const rec of due) {
        if (rec.state === 'exited' || rec.state === 'faulted' || rec.state === 'suspended') continue;
        result.threadsRun++;
        this.current = rec;
        rec.state = 'running';
        rec.pauseRequested = false;
        try {
          this.installContext(cpu, rec.savedContext);
          const outcome = this.runSlice(engine, cpu, rec, slice,
            options.sliceMs && options.sliceMs > 0 ? Math.floor(options.sliceMs) : 0);
          // Salva o contexto da thread ANTES de restaurar o chamador (diagnóstico/pausa).
          this.saveIntoRecord(rec, this.saveContext(cpu));
          if (outcome.kind === 'exited') {
            rec.state = 'exited';
            rec.exitCode = outcome.exitCode;
            result.exited++;
            this.logFn('api', `[THREAD-SCHEDULER] thread tid=${hex32(rec.tid)} terminou exit=${hex32(outcome.exitCode)} (${outcome.via}, steps=${rec.stepsExecuted}).`);
            try { this.onThreadExit?.(rec, outcome.exitCode); } catch { /* listener do integrador nunca quebra o scheduler */ }
          } else if (outcome.kind === 'faulted') {
            rec.state = 'faulted';
            result.faulted++;
            this.logFn('error', `[THREAD-SCHEDULER] thread tid=${hex32(rec.tid)} FAULT contida: ${rec.faultMessage ?? 'fault'} (start=${hex32(rec.startAddress)}); contexto principal restaurado.`);
            try { this.onThreadFault?.(rec, rec.faultMessage ?? 'fault'); } catch { /* idem */ }
          } else if (rec.pauseRequested && rec.suspendCount > 0) {
            rec.pauseRequested = false;
            rec.state = 'suspended';
            result.paused++;
            this.logFn('api', `[THREAD-SCHEDULER] thread tid=${hex32(rec.tid)} suspensa durante a fatia (steps=${rec.stepsExecuted}); fora da fila até resume().`);
          } else {
            rec.pauseRequested = false;
            rec.state = 'paused';
            result.paused++;
            this.logFn('api', `[THREAD-SCHEDULER] thread tid=${hex32(rec.tid)} pausada por fatia (steps=${rec.stepsExecuted}, retorno do step: ${rec.lastStopReason ?? 'running'}); devolvida à fila.`);
            this.queue.push(rec);
          }
        } catch (erro) {
          rec.state = 'faulted';
          rec.faultMessage = `erro interno do scheduler: ${erro instanceof Error ? erro.message : String(erro)}`;
          result.faulted++;
          this.logFn('error', `[THREAD-SCHEDULER] thread tid=${hex32(rec.tid)} falhou no scheduler: ${rec.faultMessage}; contexto principal restaurado.`);
          try { this.onThreadFault?.(rec, rec.faultMessage); } catch { /* idem */ }
        } finally {
          this.current = null;
          try {
            this.installContext(cpu, callerContext);
          } catch (erro) {
            this.logFn('error', `[THREAD-SCHEDULER] FALHA AO RESTAURAR contexto principal: ${erro instanceof Error ? erro.message : String(erro)}`);
          }
        }
      }
    } finally {
      const stepsAtEnd = this.stepsOf(cpu);
      result.stepsExecuted = stepsAtStart !== null && stepsAtEnd !== null
        ? Math.max(0, stepsAtEnd - stepsAtStart)
        : due.reduce((acc, r) => acc + r.stepsExecuted, 0);
      this.running = false;
      this.current = null;
    }
    return result;
  }

  // -------------------------------------------------------------------------
  // Controle externo (ExitThread/Suspend/Resume/Terminate)
  // -------------------------------------------------------------------------

  /**
   * Chamado pelo handler de ExitThread quando há thread guest em fatia: marca
   * o pedido; o laço encerra a thread no próximo passo (retorno do handler ao
   * guest é o modelo atual de threads.ts, ver cabeçalho).
   */
  notifyExit(exitCode: number | bigint): boolean {
    if (!this.current) return false;
    this.current.exitRequested = true;
    this.current.pendingExitCode = low32Big(toU64(exitCode));
    return true;
  }

  /** Termina thread conhecida (handle ou tid). Na thread corrente vira exit pedido. */
  terminate(handleOrTid: number, exitCode: number | bigint = 0): boolean {
    const rec = this.resolve(handleOrTid);
    if (!rec || rec.state === 'exited' || rec.state === 'faulted') return false;
    const code = low32Big(toU64(exitCode));
    if (rec === this.current) {
      rec.exitRequested = true;
      rec.pendingExitCode = code;
      return true;
    }
    this.removeFromQueue(rec);
    rec.state = 'exited';
    rec.exitCode = code;
    rec.exitRequested = true;
    rec.pendingExitCode = code;
    try { this.onThreadExit?.(rec, code); } catch { /* listener nunca quebra */ }
    return true;
  }

  /** Suspende (incrementa contador); na thread corrente vira pausa ao fim do step. */
  suspend(handleOrTid: number): boolean {
    const rec = this.resolve(handleOrTid);
    if (!rec || rec.state === 'exited' || rec.state === 'faulted') return false;
    rec.suspendCount++;
    if (rec === this.current) {
      rec.pauseRequested = true;
      return true;
    }
    this.removeFromQueue(rec);
    rec.state = 'suspended';
    return true;
  }

  /** Retoma: decrementa contador; a zero, recoloca na fila se estava suspensa. */
  resume(handleOrTid: number): boolean {
    const rec = this.resolve(handleOrTid);
    if (!rec || rec.state === 'exited' || rec.state === 'faulted') return false;
    if (rec.suspendCount === 0) return false;
    rec.suspendCount--;
    if (rec.suspendCount === 0 && rec.state === 'suspended') {
      rec.state = 'pending';
      this.queue.push(rec);
    }
    return true;
  }

  // -------------------------------------------------------------------------
  // Consultas
  // -------------------------------------------------------------------------

  currentThread(): GuestThreadRecord | null {
    return this.current;
  }

  isRunning(): boolean {
    return this.running;
  }

  getByHandle(handle: number): GuestThreadRecord | undefined {
    return this.byHandle.get(handle >>> 0);
  }

  getByTid(tid: number): GuestThreadRecord | undefined {
    return this.byTid.get(tid >>> 0);
  }

  /** Cópia da fila runnable (pending/paused), em ordem. */
  pendingThreads(): GuestThreadRecord[] {
    return [...this.queue];
  }

  /** Todos os registros conhecidos (inclui exited/faulted/suspended). */
  allThreads(): GuestThreadRecord[] {
    return [...this.byHandle.values()];
  }

  getSentinelAddress(): number | null {
    return this.sentinelAddress;
  }

  /** Limpa fila/registros (testes/reuso do scheduler). Pilhas NÃO são liberadas. */
  clear(): void {
    this.queue.length = 0;
    this.byHandle.clear();
    this.byTid.clear();
    this.current = null;
  }

  // -------------------------------------------------------------------------
  // Internos
  // -------------------------------------------------------------------------

  private resolve(handleOrTid: number): GuestThreadRecord | undefined {
    const key = handleOrTid >>> 0;
    return this.byHandle.get(key) ?? this.byTid.get(key);
  }

  private removeFromQueue(rec: GuestThreadRecord): void {
    const i = this.queue.indexOf(rec);
    if (i >= 0) this.queue.splice(i, 1);
  }

  private requireX64Cpu(engine: ThreadSchedulerEngineLike, op: string): CpuLike {
    const cpu = (engine?.cpu ?? null) as CpuLike | null;
    if (!cpu) throw new TypeError(`[THREAD-SCHEDULER] ${op}: engine sem CPU (carregue um PE antes).`);
    const regs = cpu.regs as unknown;
    const isX64Shape = Array.isArray(regs) && regs.length >= 16 && typeof regs[0] === 'bigint' && 'rip' in cpu;
    if (!isX64Shape) {
      throw new TypeError(`[THREAD-SCHEDULER] ${op}: apenas CPU x64 é suportada (regs bigint[16] + rip); arch=${String(engine?.arch ?? 'não observada')}.`);
    }
    if (typeof engine.step !== 'function') {
      throw new TypeError(`[THREAD-SCHEDULER] ${op}: engine sem step().`);
    }
    return cpu;
  }

  private ensureSentinel(engine: ThreadSchedulerEngineLike): number {
    if (this.sentinelAddress !== null) return this.sentinelAddress;
    const base = engine.addressSpace!.virtualAlloc(0, PAGE, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE, 'guest-thread-sentinel');
    // 0xCC (int3) defensivo: o laço nunca executa nela (detecta antes), mas um
    // desvio acidental vira breakpoint contido em vez de interpretar zeros.
    const as = engine.addressSpace!;
    if (typeof as.writeBytes === 'function') {
      as.writeBytes(base, new Uint8Array(16).fill(0xcc));
    } else if (typeof as.writeU32 === 'function') {
      for (let off = 0; off < 16; off += 4) as.writeU32(base + off, 0xcccccccc);
    }
    this.sentinelAddress = base;
    this.logFn('api', `[THREAD-SCHEDULER] página sentinela em ${hex32(base)} (compartilhada; rip==sentinela encerra a thread).`);
    return base;
  }

  private writeU64(engine: ThreadSchedulerEngineLike, va: number, value: bigint): void {
    const v = value & MASK64;
    const as = engine.addressSpace!;
    if (typeof as.writeU32 === 'function') {
      as.writeU32(va >>> 0, low32Big(v));
      as.writeU32((va + 4) >>> 0, Number((v >> 32n) & MASK32) >>> 0);
      return;
    }
    const cpu = engine.cpu as { writeU64?: (a: number, v: bigint) => void };
    if (typeof cpu?.writeU64 === 'function') { cpu.writeU64(va >>> 0, v); return; }
    throw new TypeError('[THREAD-SCHEDULER] addressSpace sem writeU32/writeBytes e CPU sem writeU64 para montar a pilha inicial.');
  }

  private stepsOf(cpu: CpuLike): number | null {
    return typeof cpu.steps === 'number' && Number.isFinite(cpu.steps) ? cpu.steps : null;
  }

  private ripOf(cpu: CpuLike): bigint {
    if (typeof cpu.rip === 'bigint') return cpu.rip & MASK64;
    if (typeof cpu.rip === 'number') return BigInt(cpu.rip >>> 0) & MASK64;
    if (typeof cpu.eip === 'number') return BigInt(cpu.eip >>> 0) & MASK64;
    return 0n;
  }

  private saveContext(cpu: CpuLike): GuestThreadSavedContext {
    const regsArr = cpu.regs as bigint[];
    const regs: bigint[] = [];
    for (let i = 0; i < 16; i++) {
      const v: unknown = regsArr[i];
      regs.push(typeof v === 'bigint' ? v & MASK64 : BigInt(Number(v) >>> 0) & MASK64);
    }
    const xmmArr = Array.isArray(cpu.xmm) ? (cpu.xmm as unknown[]) : [];
    const xmm: bigint[] = [];
    const MASK128 = (1n << 128n) - 1n;
    for (let i = 0; i < 16; i++) {
      const v: unknown = xmmArr[i];
      // XMM é 128 bits: mascarar com MASK64 truncava a metade alta a cada troca.
      xmm.push(typeof v === 'bigint' ? v & MASK128 : BigInt(Number(v ?? 0) >>> 0) & MASK128);
    }
    return {
      regs,
      xmm,
      rip: this.ripOf(cpu),
      eflags: typeof cpu.eflags === 'bigint' ? cpu.eflags & MASK64 : BigInt(Number(cpu.eflags ?? 0) >>> 0) & MASK64,
      zf: cpu.zf === true,
      sf: cpu.sf === true,
      cf: cpu.cf === true,
      of: cpu.of === true,
      pf: cpu.pf === true,
      af: cpu.af === true,
      halted: cpu.halted === true,
      haltReason: typeof cpu.haltReason === 'string' ? cpu.haltReason : null,
    };
  }

  private installContext(cpu: CpuLike, ctx: GuestThreadSavedContext): void {
    const regs = cpu.regs as bigint[];
    for (let i = 0; i < 16 && i < ctx.regs.length; i++) regs[i] = ctx.regs[i] & MASK64;
    if (Array.isArray(cpu.xmm)) {
      const xmm = cpu.xmm as bigint[];
      const MASK128 = (1n << 128n) - 1n;
      for (let i = 0; i < Math.min(xmm.length, ctx.xmm.length); i++) xmm[i] = ctx.xmm[i] & MASK128;
    }
    if ('rip' in cpu) cpu.rip = ctx.rip;
    else cpu.eip = low32Big(ctx.rip);
    if ('eflags' in cpu) {
      cpu.eflags = typeof cpu.eflags === 'bigint' ? ctx.eflags : low32Big(ctx.eflags);
    }
    if (typeof cpu.zf === 'boolean') cpu.zf = ctx.zf;
    if (typeof cpu.sf === 'boolean') cpu.sf = ctx.sf;
    if (typeof cpu.cf === 'boolean') cpu.cf = ctx.cf;
    if (typeof cpu.of === 'boolean') cpu.of = ctx.of;
    if (typeof cpu.pf === 'boolean') cpu.pf = ctx.pf;
    if (typeof cpu.af === 'boolean') cpu.af = ctx.af;
    if ('halted' in cpu) cpu.halted = ctx.halted;
    if ('haltReason' in cpu) cpu.haltReason = ctx.halted ? ctx.haltReason ?? '' : null;
    if (typeof cpu.segBase === 'number') cpu.segBase = 0;
  }

  private saveIntoRecord(rec: GuestThreadRecord, ctx: GuestThreadSavedContext): void {
    rec.savedContext = ctx;
    rec.savedRegs = [...ctx.regs];
    rec.savedRip = ctx.rip;
    rec.savedEflags = ctx.eflags;
  }

  private runSlice(
    engine: ThreadSchedulerEngineLike,
    cpu: CpuLike,
    rec: GuestThreadRecord,
    sliceSteps: number,
    sliceMs = 0,
  ): { kind: 'exited'; exitCode: number; via: string } | { kind: 'faulted' } | { kind: 'paused' } {
    const sentinel = BigInt(rec.sentinelAddress) & MASK64;
    const deadlineThread = sliceMs > 0 ? performance.now() + sliceMs : Number.POSITIVE_INFINITY;
    const startSteps = this.stepsOf(cpu);
    const startExecuted = rec.stepsExecuted;
    const iterCap = Math.max(4096, sliceSteps * 4 + 4096);
    let iterations = 0;
    const stepsUsed = (): number => {
      const now = this.stepsOf(cpu);
      return startSteps !== null && now !== null ? Math.max(0, now - startSteps) : iterations;
    };
    const raxLow32 = (): number => {
      const v: unknown = (cpu.regs as bigint[])?.[0];
      return typeof v === 'bigint' ? low32Big(v) : Number(v ?? 0) >>> 0;
    };

    try {
      for (;;) {
        if (this.ripOf(cpu) === sentinel) {
          return { kind: 'exited', exitCode: rec.pendingExitCode ?? raxLow32(), via: 'ret para a sentinela' };
        }
        if (rec.exitRequested) {
          return { kind: 'exited', exitCode: rec.pendingExitCode ?? raxLow32(), via: 'ExitThread' };
        }
        if (rec.pauseRequested) {
          rec.lastStopReason = 'suspend_pedido';
          return { kind: 'paused' };
        }
        if (performance.now() >= deadlineThread) {
          rec.lastStopReason = 'slice_time';
          return { kind: 'paused' };
        }
        if (stepsUsed() >= sliceSteps) {
          rec.lastStopReason = 'slice';
          return { kind: 'paused' };
        }
        if (iterations >= iterCap) {
          rec.lastStopReason = 'slice_iteration_cap';
          this.logFn('warn', `[THREAD-SCHEDULER] thread tid=${hex32(rec.tid)}: teto de iterações da fatia sem avanço de steps (HLE-only?); pausando em vez de girar.`);
          return { kind: 'paused' };
        }

        let reason: StopReasonLike | null = null;
        try {
          reason = (engine.step() ?? null) as StopReasonLike | null;
        } catch (erro) {
          rec.faultMessage = `engine.step() lançou: ${erro instanceof Error ? erro.message : String(erro)}`;
          rec.lastStopReason = 'exception';
          return { kind: 'faulted' };
        }
        iterations++;
        const kind = typeof reason?.kind === 'string' ? reason.kind : 'running';
        rec.lastStopReason = kind;

        if (rec.exitRequested) {
          return { kind: 'exited', exitCode: rec.pendingExitCode ?? raxLow32(), via: 'ExitThread' };
        }
        if (this.ripOf(cpu) === sentinel) {
          return { kind: 'exited', exitCode: rec.pendingExitCode ?? raxLow32(), via: 'ret para a sentinela' };
        }
        if (rec.pauseRequested) return { kind: 'paused' };
        if (kind === 'step_limit') return { kind: 'paused' };
        if (kind === 'fault' || kind === 'error' || kind === 'halted' || kind === 'breakpoint' || kind === 'interrupt' || kind === 'hle_call') {
          const detail = [reason?.faultKind, reason?.message].filter(Boolean).join(': ');
          rec.faultMessage = detail ? `${kind}: ${detail}` : kind;
          return { kind: 'faulted' };
        }
        // kind 'running' (ou desconhecido tolerado como running): continua a fatia.
      }
    } finally {
      // Atribuição por fatia: delta de cpu.steps quando o contador global
      // existe; senão, as iterações desta fatia. Nunca retrocede.
      rec.stepsExecuted = startExecuted + (startSteps !== null ? stepsUsed() : iterations);
    }
  }
}
