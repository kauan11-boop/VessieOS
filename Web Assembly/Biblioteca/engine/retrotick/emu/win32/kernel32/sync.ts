import type { Emulator } from '../../emulator';
import { emuCompleteThunk } from '../../emu-exec';

export function registerSync(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');

  // Critical sections (no-op for single-threaded)
  kernel32.register('InitializeCriticalSection', 1, () => 0);
  kernel32.register('InitializeCriticalSectionAndSpinCount', 2, () => 1);
  kernel32.register('InitializeCriticalSectionEx', 3, () => 1);
  kernel32.register('EnterCriticalSection', 1, () => 0);
  kernel32.register('LeaveCriticalSection', 1, () => 0);
  kernel32.register('DeleteCriticalSection', 1, () => 0);
  kernel32.register('TryEnterCriticalSection', 1, () => 1);

  // Interlocked operations
  kernel32.register('InterlockedIncrement', 1, () => {
    const ptr = emu.readArg(0);
    const val = (emu.memory.readI32(ptr) + 1) | 0;
    emu.memory.writeU32(ptr, val >>> 0);
    return val;
  });

  kernel32.register('InterlockedDecrement', 1, () => {
    const ptr = emu.readArg(0);
    const val = (emu.memory.readI32(ptr) - 1) | 0;
    emu.memory.writeU32(ptr, val >>> 0);
    return val;
  });

  kernel32.register('InterlockedExchange', 2, () => {
    const ptr = emu.readArg(0);
    const newVal = emu.readArg(1);
    const old = emu.memory.readU32(ptr);
    emu.memory.writeU32(ptr, newVal);
    return old;
  });

  kernel32.register('InterlockedCompareExchange', 3, () => {
    const ptr = emu.readArg(0);
    const exchange = emu.readArg(1);
    const comparand = emu.readArg(2);
    const old = emu.memory.readU32(ptr);
    if (old === comparand) emu.memory.writeU32(ptr, exchange);
    return old;
  });

  // Events
  interface EventInfo {
    signaled: boolean;
    manualReset?: boolean;
    waiters?: Array<() => void>;
    // semáforo
    count?: number;
    max?: number;
    // thread / processo filho
    threadId?: number;
    childEmu?: unknown;
    childExited?: boolean;
  }
  const createEvent = () => {
    const manualReset = !!emu.readArg(1);
    const initialState = !!emu.readArg(2);
    return emu.handles.alloc('event', { signaled: initialState, manualReset, waiters: [] } as EventInfo);
  };
  kernel32.register('CreateEventA', 4, createEvent);
  kernel32.register('CreateEventW', 4, createEvent);
  // CreateEventExW(lpName, dwFlags, dwDesiredAccess): dwFlags&1 = MANUAL_RESET
  kernel32.register('CreateEventExW', 3, () => {
    const dwFlags = emu.readArg(1);
    return emu.handles.alloc('event', { signaled: false, manualReset: !!(dwFlags & 1), waiters: [] } as EventInfo);
  });
  kernel32.register('ResetEvent', 1, () => {
    const h = emu.readArg(0);
    const ev = emu.handles.get<EventInfo>(h);
    if (!ev || ev.signaled === undefined) return 0;
    ev.signaled = false;
    return 1;
  });
  // Acorda waiters de forma assíncrona (estamos dentro de um handler de thunk;
  // o resume do waiter não pode trocar de thread antes deste handler concluir).
  const wakeWaiters = (obj: EventInfo, all: boolean) => {
    if (!obj.waiters || obj.waiters.length === 0) return;
    const toWake = (all || obj.manualReset) ? obj.waiters.splice(0) : obj.waiters.splice(0, 1);
    for (const w of toWake) setTimeout(w, 0);
  };
  const signalObject = (obj: EventInfo) => {
    obj.signaled = true;
    wakeWaiters(obj, false);
  };
  kernel32.register('SetEvent', 1, () => {
    const h = emu.readArg(0);
    const ev = emu.handles.get<EventInfo>(h);
    if (ev && ev.signaled !== undefined) signalObject(ev);
    return 1;
  });

  // ---- SList (lock-free singly-linked list em memória do guest) ----
  // Estado externo é mantido em JS (pilha de endereços); o Next de cada
  // entrada no guest é espelhado para leituras diretas pelo código do guest.
  const slistStacks = new Map<number, number[]>();
  kernel32.register('InterlockedPushEntrySList', 2, () => {
    const list = emu.readArg(0);
    const entry = emu.readArg(1);
    let stack = slistStacks.get(list);
    if (!stack) { stack = []; slistStacks.set(list, stack); }
    const prev = stack.length ? stack[stack.length - 1] : 0;
    emu.memory.writeU32(entry, prev);
    stack.push(entry);
    return prev;
  });
  kernel32.register('InterlockedPopEntrySList', 1, () => {
    const list = emu.readArg(0);
    const stack = slistStacks.get(list);
    if (!stack || stack.length === 0) return 0;
    const entry = stack.pop()!;
    emu.memory.writeU32(entry, 0);
    return entry;
  });
  kernel32.register('InterlockedFlushSList', 1, () => {
    const list = emu.readArg(0);
    const stack = slistStacks.get(list);
    if (!stack || stack.length === 0) return 0;
    const first = stack[0];
    stack.length = 0;
    return first;
  });
  kernel32.register('QueryDepthSList', 1, () => {
    const list = emu.readArg(0);
    return slistStacks.get(list)?.length ?? 0;
  });

  // ---- SRWLock (estado em JS indexado pelo endereço do lock no guest) ----
  interface SrwState { exclusive: boolean; shared: number }
  const srwLocks = new Map<number, SrwState>();
  const srwMirror = (ptr: number, st: SrwState) => {
    emu.memory.writeU32(ptr, st.exclusive ? 1 : (st.shared > 0 ? 2 : 0));
  };
  const srwGet = (ptr: number): SrwState => {
    let st = srwLocks.get(ptr);
    if (!st) { st = { exclusive: false, shared: 0 }; srwLocks.set(ptr, st); }
    return st;
  };
  kernel32.register('InitializeSRWLock', 1, () => {
    const ptr = emu.readArg(0);
    if (ptr) { srwLocks.set(ptr, { exclusive: false, shared: 0 }); emu.memory.writeU32(ptr, 0); }
    return 0;
  });
  kernel32.register('AcquireSRWLockExclusive', 1, () => {
    const ptr = emu.readArg(0); const st = srwGet(ptr);
    st.exclusive = true; srwMirror(ptr, st);
    return 0;
  });
  kernel32.register('ReleaseSRWLockExclusive', 1, () => {
    const ptr = emu.readArg(0); const st = srwGet(ptr);
    st.exclusive = false; srwMirror(ptr, st);
    return 0;
  });
  kernel32.register('AcquireSRWLockShared', 1, () => {
    const ptr = emu.readArg(0); const st = srwGet(ptr);
    st.shared++; srwMirror(ptr, st);
    return 0;
  });
  kernel32.register('ReleaseSRWLockShared', 1, () => {
    const ptr = emu.readArg(0); const st = srwGet(ptr);
    if (st.shared > 0) st.shared--; srwMirror(ptr, st);
    return 0;
  });
  kernel32.register('TryAcquireSRWLockExclusive', 1, () => {
    const ptr = emu.readArg(0); const st = srwGet(ptr);
    if (st.exclusive || st.shared > 0) return 0;
    st.exclusive = true; srwMirror(ptr, st);
    return 1;
  });
  kernel32.register('TryAcquireSRWLockShared', 1, () => {
    const ptr = emu.readArg(0); const st = srwGet(ptr);
    if (st.exclusive) return 0;
    st.shared++; srwMirror(ptr, st);
    return 1;
  });

  // ---- ConditionVariable + SRWLock ----
  interface CvWaiter { complete: (result: number) => void; srwPtr: number; done: boolean }
  const cvWaiters = new Map<number, CvWaiter[]>();
  kernel32.register('SleepConditionVariableSRW', 4, () => {
    const condPtr = emu.readArg(0);
    const srwPtr = emu.readArg(1);
    const timeout = emu.readArg(2) >>> 0;
    // Libera o lock exclusivo e bloqueia até WakeAllConditionVariable/timeout.
    const st = srwGet(srwPtr);
    st.exclusive = false; srwMirror(srwPtr, st);
    if (timeout === 0) return 0; // FALSE + ERROR_TIMEOUT
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const waiter: CvWaiter = {
      srwPtr, done: false,
      complete: (result: number) => {
        if (waiter.done) return;
        waiter.done = true;
        if (timer !== null) clearTimeout(timer);
        const reacq = srwGet(srwPtr);
        reacq.exclusive = true; srwMirror(srwPtr, reacq); // readquire antes de retornar
        emu.waitingForMessage = false;
        emuCompleteThunk(emu, result, stackBytes);
        if (emu.running && !emu.halted) requestAnimationFrame(emu.tick);
      },
    };
    const captured = emu.captureThreadResume(() => waiter.complete(1));
    waiter.complete = ((orig: (r: number) => void) => (r: number) => orig(r))(waiter.complete);
    let list = cvWaiters.get(condPtr);
    if (!list) { list = []; cvWaiters.set(condPtr, list); }
    list.push({ ...waiter, complete: captured });
    if (timeout !== 0xFFFFFFFF) {
      timer = setTimeout(emu.captureThreadResume(() => {
        const l = cvWaiters.get(condPtr);
        if (l) { const i = l.findIndex(w => w.srwPtr === srwPtr && !w.done); if (i >= 0) l.splice(i, 1); }
        waiter.complete(0);
      }), timeout);
    }
    return undefined;
  });
  kernel32.register('WakeAllConditionVariable', 1, () => {
    const condPtr = emu.readArg(0);
    const list = cvWaiters.get(condPtr);
    if (list && list.length > 0) {
      const toWake = list.splice(0);
      for (const w of toWake) setTimeout(w.complete, 0);
    }
    return 0;
  });
  kernel32.register('WakeConditionVariable', 1, () => {
    const condPtr = emu.readArg(0);
    const list = cvWaiters.get(condPtr);
    if (list && list.length > 0) {
      const w = list.shift()!;
      setTimeout(w.complete, 0);
    }
    return 0;
  });
  const STD_INPUT_HANDLE = 0xFFFFFFF6;
  const WAIT_OBJECT_0 = 0;
  const WAIT_ABANDONED = 0x80;
  const WAIT_TIMEOUT = 0x102;
  const WAIT_FAILED = 0xFFFFFFFF;
  const INFINITE = 0xFFFFFFFF;

  // Consome um sinal de `obj` (semáforo decrementa; evento auto-reset limpa).
  const tryConsume = (obj: EventInfo): boolean => {
    if (obj.count !== undefined && obj.max !== undefined) {
      if (obj.count <= 0) return false;
      obj.count--;
      obj.signaled = obj.count > 0;
      return true;
    }
    if (obj.signaled) {
      if (!obj.manualReset) obj.signaled = false;
      return true;
    }
    return false;
  };
  const isSignaled = (obj: EventInfo | null | undefined): boolean => {
    if (!obj) return false;
    if (obj.count !== undefined && obj.max !== undefined) return obj.count > 0;
    return !!obj.signaled;
  };
  // Thread encerrada conta como sinalizada para waits.
  const threadExited = (obj: EventInfo): boolean => {
    if (obj.threadId === undefined) return false;
    const t = emu.threads.find((x: any) => x.id === obj.threadId);
    return !t || !!(t as any).exited;
  };

  // Espera única compartilhada por WaitForSingleObject[Ex]/SignalObjectAndWait.
  // Retorna o código de espera ou undefined quando bloqueia (resume assíncrono).
  const waitSingle = (hHandle: number, timeout: number): number | undefined => {
    if (hHandle === (STD_INPUT_HANDLE >>> 0) && emu.consoleInputBuffer.length === 0) {
      const stackBytes = emu._currentThunkStackBytes;
      emu.waitingForMessage = true;
      emu._consoleInputResume = { stackBytes, completer: emuCompleteThunk };
      return undefined;
    }
    const obj = emu.handles.get<EventInfo>(hHandle);
    // Pseudo-handles (processo/thread atual) e handles opacos desconhecidos:
    // mantém o comportamento anterior de retornar WAIT_OBJECT_0.
    // Child process handle — block until child exits
    if (obj && obj.childEmu !== undefined) {
      if (obj.childExited) return WAIT_OBJECT_0;
      const stackBytes = emu._currentThunkStackBytes;
      emu._childProcessWaiting = true;
      emu._childProcessResume = { stackBytes, retVal: WAIT_OBJECT_0, completer: emuCompleteThunk };
      emu.waitingForMessage = true;
      return undefined;
    }
    if (obj && obj.threadId !== undefined && obj.count === undefined && obj.signaled === undefined) {
      if (threadExited(obj)) return WAIT_OBJECT_0;
      if (timeout === 0) return WAIT_TIMEOUT;
      const stackBytes = emu._currentThunkStackBytes;
      emu.waitingForMessage = true;
      const deadline = timeout === INFINITE ? Infinity : Date.now() + timeout;
      const poll = emu.captureThreadResume(() => {
        if (threadExited(obj)) {
          clearInterval(iv);
          emu.waitingForMessage = false;
          emuCompleteThunk(emu, WAIT_OBJECT_0, stackBytes);
          if (emu.running && !emu.halted) requestAnimationFrame(emu.tick);
        } else if (Date.now() >= deadline) {
          clearInterval(iv);
          emu.waitingForMessage = false;
          emuCompleteThunk(emu, WAIT_TIMEOUT, stackBytes);
          if (emu.running && !emu.halted) requestAnimationFrame(emu.tick);
        }
      });
      const iv = setInterval(poll, 5);
      return undefined;
    }
    // Evento / semáforo / timer: bloqueia até sinalizar ou timeout.
    if (obj && (obj.signaled !== undefined || obj.count !== undefined)) {
      if (tryConsume(obj)) return WAIT_OBJECT_0;
      if (timeout === 0) return WAIT_TIMEOUT;

      const stackBytes = emu._currentThunkStackBytes;
      emu.waitingForMessage = true;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const complete = (result: number) => {
        emu.waitingForMessage = false;
        emuCompleteThunk(emu, result, stackBytes);
        if (emu.running && !emu.halted) requestAnimationFrame(emu.tick);
      };
      const onSignal = emu.captureThreadResume(() => {
        if (timer !== null) clearTimeout(timer);
        // O sinal pode ter sido consumido por outro waiter; se o objeto
        // continua sinalizado (manual/semaforo com count), consome aqui.
        if (isSignaled(obj)) tryConsume(obj);
        complete(WAIT_OBJECT_0);
      });
      if (!obj.waiters) obj.waiters = [];
      obj.waiters.push(onSignal);
      if (timeout !== INFINITE) {
        timer = setTimeout(emu.captureThreadResume(() => {
          const i = obj.waiters!.indexOf(onSignal);
          if (i >= 0) obj.waiters!.splice(i, 1);
          complete(WAIT_TIMEOUT);
        }), timeout);
      }
      return undefined;
    }
    return WAIT_OBJECT_0;
  };

  kernel32.register('WaitForSingleObject', 2, () => waitSingle(emu.readArg(0), emu.readArg(1) >>> 0));
  // WaitForSingleObjectEx(h, ms, bAlertable): entrega APCs antes de esperar.
  kernel32.register('WaitForSingleObjectEx', 3, () => {
    if (emu.readArg(2) && deliverPendingAPCs() > 0) return 0xC0; // WAIT_IO_COMPLETION
    return waitSingle(emu.readArg(0), emu.readArg(1) >>> 0);
  });

  // SignalObjectAndWait(hSignal, hWait, dwMilliseconds, bAlertable)
  kernel32.register('SignalObjectAndWait', 4, () => {
    const hSignal = emu.readArg(0);
    const hWait = emu.readArg(1);
    const timeout = emu.readArg(2) >>> 0;
    const target = emu.handles.get<EventInfo>(hSignal);
    if (!target || (target.signaled === undefined && target.count === undefined)) return WAIT_FAILED;
    if (target.count !== undefined && target.max !== undefined) {
      if (target.count < target.max) { target.count++; target.signaled = target.count > 0; wakeWaiters(target, false); }
    } else {
      signalObject(target);
    }
    return waitSingle(hWait, timeout);
  });

  // Espera múltipla: retorna WAIT_OBJECT_0+idx (primeiro sinalizado) ou, com
  // bWaitAll, 0 quando todos sinalizam; bloqueia via poll capturado até o prazo.
  const waitMultiple = (nCount: number, lpHandles: number, bWaitAll: boolean, timeout: number): number | undefined => {
    const handlesArr: number[] = [];
    for (let i = 0; i < nCount; i++) handlesArr.push(emu.memory.readU32(lpHandles + i * 4));
    const check = (consume: boolean): number => {
      const states = handlesArr.map(h => emu.handles.get<EventInfo>(h));
      const sig = states.map(o => (o ? (o.threadId !== undefined && o.count === undefined && o.signaled === undefined ? threadExited(o) : isSignaled(o)) : true));
      if (bWaitAll) {
        if (!sig.every(Boolean)) return -1;
        if (consume) states.forEach(o => { if (o) tryConsume(o); });
        return WAIT_OBJECT_0;
      }
      const idx = sig.findIndex(Boolean);
      if (idx < 0) return -1;
      if (consume && states[idx]) tryConsume(states[idx]!);
      return idx;
    };
    const hit = check(true);
    if (hit >= 0) return hit;
    // Intervalo inválido nCount fora de 1..64 → WAIT_FAILED é tratado pelo chamador via timeout
    if (nCount === 0 || nCount > 64) return WAIT_FAILED;
    if (timeout === 0) return WAIT_TIMEOUT;
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    const deadline = timeout === INFINITE ? Infinity : Date.now() + timeout;
    let iv: ReturnType<typeof setInterval> | null = null;
    const finish = (result: number) => {
      if (iv !== null) clearInterval(iv);
      emu.waitingForMessage = false;
      emuCompleteThunk(emu, result, stackBytes);
      if (emu.running && !emu.halted) requestAnimationFrame(emu.tick);
    };
    const poll = emu.captureThreadResume(() => {
      const r = check(true);
      if (r >= 0) finish(r);
      else if (Date.now() >= deadline) finish(WAIT_TIMEOUT);
    });
    iv = setInterval(poll, 5);
    return undefined;
  };

  // WaitForMultipleObjects(nCount, lpHandles, bWaitAll, dwMilliseconds)
  kernel32.register('WaitForMultipleObjects', 4, () => {
    return waitMultiple(emu.readArg(0), emu.readArg(1), !!emu.readArg(2), emu.readArg(3) >>> 0);
  });

  const sleepImpl = (dwMilliseconds: number): number | undefined => {
    if (dwMilliseconds === 0) return 0; // yield — return immediately
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    setTimeout(emu.captureThreadResume(() => {
      emu.waitingForMessage = false;
      emuCompleteThunk(emu, 0, stackBytes);
      if (emu.running && !emu.halted) {
        requestAnimationFrame(emu.tick);
      }
    }), dwMilliseconds);
    return undefined;
  };
  kernel32.register('Sleep', 1, () => sleepImpl(emu.readArg(0)));
  // Entrega APCs enfileirados (QueueUserAPC em process.ts) para a thread atual.
  // Retorna quantos foram entregues. Chamado apenas em esperas alertáveis.
  const deliverPendingAPCs = (): number => {
    const anyEmu = emu as unknown as { _apcQueue?: Map<number, Array<{ fn: number; data: number }>> };
    const q = anyEmu._apcQueue;
    if (!q) return 0;
    const tid = emu.currentThread ? emu.currentThread.id : 1;
    const list = q.get(tid);
    if (!list || list.length === 0) return 0;
    let delivered = 0;
    while (list.length > 0) {
      const apc = list.shift()!;
      delivered++;
      try { emu.callCallback(apc.fn, [apc.data]); } catch { /* */ }
    }
    return delivered;
  };
  const WAIT_IO_COMPLETION = 0xC0;
  // SleepEx(dwMilliseconds, bAlertable): entrega APCs se alertável.
  kernel32.register('SleepEx', 2, () => {
    if (emu.readArg(1) && deliverPendingAPCs() > 0) return WAIT_IO_COMPLETION;
    return sleepImpl(emu.readArg(0));
  });

  // Mutex stubs
  kernel32.register('CreateMutexA', 3, () => emu.handles.alloc('mutex', {}));
  kernel32.register('CreateMutexW', 3, () => emu.handles.alloc('mutex', {}));
  kernel32.register('OpenMutexA', 3, () => emu.handles.alloc('mutex', {}));
  kernel32.register('ReleaseMutex', 1, () => 1);

  // ---- Semáforos com contagem real ----
  const createSemaphore = (initialArg: number, maxArg: number): number => {
    const max = maxArg > 0 ? maxArg : 0x7FFFFFFF;
    const initial = Math.min(Math.max(initialArg | 0, 0), max);
    return emu.handles.alloc('semaphore', {
      count: initial, max, signaled: initial > 0, manualReset: false, waiters: [],
    } as EventInfo);
  };
  // CreateSemaphoreA/W(lInitialCount, lMaximumCount, lpName, ...) — args 0/1.
  // CreateSemaphoreExW(lInitialCount, lMaximumCount, lpName, dwFlags, ...) — args 0/1.
  kernel32.register('CreateSemaphoreA', 4, () => createSemaphore(emu.readArg(0) | 0, emu.readArg(1) | 0));
  kernel32.register('CreateSemaphoreW', 4, () => createSemaphore(emu.readArg(0) | 0, emu.readArg(1) | 0));
  kernel32.register('CreateSemaphoreExW', 5, () => createSemaphore(emu.readArg(0) | 0, emu.readArg(1) | 0));
  kernel32.register('ReleaseSemaphore', 3, () => {
    const h = emu.readArg(0);
    const toRelease = emu.readArg(1) | 0;
    const prevPtr = emu.readArg(2);
    const sem = emu.handles.get<EventInfo>(h);
    if (!sem || sem.count === undefined || sem.max === undefined || toRelease < 0) return 0;
    const prev = sem.count;
    if (prevPtr) emu.memory.writeU32(prevPtr, prev);
    sem.count = Math.min(sem.max, sem.count + toRelease);
    if (sem.count === sem.max && toRelease > 0 && prev + toRelease > sem.max) return 0; // ERROR_TOO_MANY_POSTS (aprox.)
    sem.signaled = sem.count > 0;
    wakeWaiters(sem, false);
    return 1;
  });

  // WaitForMultipleObjectsEx(nCount, lpHandles, bWaitAll, dwMilliseconds, bAlertable) → DWORD
  kernel32.register('WaitForMultipleObjectsEx', 5, () => {
    if (emu.readArg(4) && deliverPendingAPCs() > 0) return 0xC0; // WAIT_IO_COMPLETION
    return waitMultiple(emu.readArg(0), emu.readArg(1), !!emu.readArg(2), emu.readArg(3) >>> 0);
  });

  // ---- Waitable timers ----
  interface TimerInfo extends EventInfo {
    timerId?: ReturnType<typeof setTimeout> | null;
    period?: number;
  }
  const fireTimer = (info: TimerInfo) => {
    info.signaled = true;
    wakeWaiters(info, true);
    if (info.period && info.period > 0) {
      info.timerId = setTimeout(() => fireTimer(info), info.period);
    } else {
      info.timerId = null;
    }
  };
  const createWaitableTimer = () =>
    emu.handles.alloc('waitableTimer', { signaled: false, manualReset: true, waiters: [], timerId: null, period: 0 } as TimerInfo);
  kernel32.register('CreateWaitableTimerA', 1, createWaitableTimer);
  kernel32.register('CreateWaitableTimerW', 1, createWaitableTimer);
  kernel32.register('CreateWaitableTimerExW', 3, createWaitableTimer);
  // SetWaitableTimer(hTimer, lpDueTime, lPeriod, pfnCompletion, lpArg, fResume)
  kernel32.register('SetWaitableTimer', 6, () => {
    const h = emu.readArg(0);
    const lpDueTime = emu.readArg(1);
    const period = emu.readArg(2) | 0;
    const pfnCompletion = emu.readArg(3);
    const lpArg = emu.readArg(4);
    const info = emu.handles.get<TimerInfo>(h);
    if (!info || info.signaled === undefined) return 0;
    if (info.timerId) clearTimeout(info.timerId);
    info.period = period > 0 ? period : 0;
    let delay = 0;
    if (lpDueTime) {
      const lo = emu.memory.readU32(lpDueTime) >>> 0;
      const hi = emu.memory.readU32(lpDueTime + 4) | 0;
      const due = BigInt(hi) * 0x100000000n + BigInt(lo);
      if (due < 0n) {
        delay = Number(-due / 10000n); // relativo (100ns → ms)
      } else {
        const epochMs = Number(due / 10000n) - 11644473600000; // 1601→1970 em ms
        delay = Math.max(0, epochMs - Date.now());
      }
    }
    if (pfnCompletion) {
      info.timerId = setTimeout(emu.captureThreadResume(() => {
        fireTimer(info);
        try { emu.callCallback(pfnCompletion, [lpArg, 0]); } catch { /* */ }
      }), delay);
    } else {
      info.timerId = setTimeout(() => fireTimer(info), delay);
    }
    return 1;
  });
  kernel32.register('CancelWaitableTimer', 1, () => {
    const info = emu.handles.get<TimerInfo>(emu.readArg(0));
    if (!info) return 0;
    if (info.timerId) clearTimeout(info.timerId);
    info.timerId = null;
    info.period = 0;
    return 1;
  });

  // ---- IOCP (fila de conclusões) ----
  interface IocpInfo {
    queue: Array<{ bytes: number; key: number; overlapped: number }>;
    waiters: Array<() => void>;
  }
  const createIocp = () => emu.handles.alloc('ioCompletionPort', { queue: [], waiters: [] } as IocpInfo);
  // CreateIoCompletionPort(hFile, hExisting, key, concurrency): com existing, retorna o mesmo.
  kernel32.register('CreateIoCompletionPort', 4, () => {
    const existing = emu.readArg(1);
    if (existing) {
      return emu.handles.get<IocpInfo>(existing) ? existing : 0;
    }
    return createIocp();
  });
  kernel32.register('PostQueuedCompletionStatus', 4, () => {
    const hPort = emu.readArg(0);
    const iocp = emu.handles.get<IocpInfo>(hPort);
    if (!iocp) return 0;
    iocp.queue.push({ bytes: emu.readArg(1), key: emu.readArg(2), overlapped: emu.readArg(3) });
    if (iocp.waiters.length > 0) {
      const w = iocp.waiters.shift()!;
      setTimeout(w, 0);
    }
    return 1;
  });
  // GetQueuedCompletionStatus(port, lpBytes, lpKey, lpOverlapped*, timeout)
  kernel32.register('GetQueuedCompletionStatus', 5, () => {
    const hPort = emu.readArg(0);
    const lpBytes = emu.readArg(1);
    const lpKey = emu.readArg(2);
    const lpOverlappedPtr = emu.readArg(3);
    const timeout = emu.readArg(4) >>> 0;
    const iocp = emu.handles.get<IocpInfo>(hPort);
    if (!iocp) return 0;
    const deliver = (item: { bytes: number; key: number; overlapped: number }) => {
      if (lpBytes) emu.memory.writeU32(lpBytes, item.bytes);
      if (lpKey) emu.memory.writeU32(lpKey, item.key);
      if (lpOverlappedPtr) emu.memory.writeU32(lpOverlappedPtr, item.overlapped);
    };
    if (iocp.queue.length > 0) { deliver(iocp.queue.shift()!); return 1; }
    if (timeout === 0) return 0;
    const stackBytes = emu._currentThunkStackBytes;
    emu.waitingForMessage = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const complete = (result: number) => {
      emu.waitingForMessage = false;
      emuCompleteThunk(emu, result, stackBytes);
      if (emu.running && !emu.halted) requestAnimationFrame(emu.tick);
    };
    const onItem = emu.captureThreadResume(() => {
      if (timer !== null) clearTimeout(timer);
      if (iocp.queue.length > 0) deliver(iocp.queue.shift()!);
      complete(1);
    });
    iocp.waiters.push(onItem);
    if (timeout !== INFINITE) {
      timer = setTimeout(emu.captureThreadResume(() => {
        const i = iocp.waiters.indexOf(onItem);
        if (i >= 0) iocp.waiters.splice(i, 1);
        complete(0);
      }), timeout);
    }
    return undefined;
  });

  // ---- TimerQueue ----
  interface QueueTimerInfo {
    timerId: ReturnType<typeof setTimeout> | null;
    callback: number;
    parameter: number;
    period: number;
    queueHandle: number;
  }
  const queueTimers = new Map<number, QueueTimerInfo>();
  kernel32.register('CreateTimerQueue', 0, () => emu.handles.alloc('timerQueue', {}));
  // CreateTimerQueueTimer(phNewTimer, hQueue, pfn, param, dueMs, periodMs, flags)
  kernel32.register('CreateTimerQueueTimer', 7, () => {
    const phNewTimer = emu.readArg(0);
    const hQueue = emu.readArg(1);
    const callback = emu.readArg(2);
    const parameter = emu.readArg(3);
    const dueMs = emu.readArg(4);
    const period = emu.readArg(5);
    if (!phNewTimer || !emu.handles.get(hQueue)) return 0;
    const handle = emu.handles.alloc('queueTimer', {});
    const info: QueueTimerInfo = { timerId: null, callback, parameter, period, queueHandle: hQueue };
    const fire = () => {
      try { emu.callCallback(callback, [parameter, handle]); } catch { /* */ }
      if (period !== 0xFFFFFFFF && period > 0) {
        info.timerId = setTimeout(fire, period);
      } else {
        info.timerId = null;
      }
    };
    info.timerId = setTimeout(emu.captureThreadResume(fire), dueMs);
    queueTimers.set(handle, info);
    emu.memory.writeU32(phNewTimer, handle);
    return 1;
  });
  // ChangeTimerQueueTimer(hQueue, hTimer, dueMs, periodMs)
  kernel32.register('ChangeTimerQueueTimer', 4, () => {
    const hTimer = emu.readArg(1);
    const dueMs = emu.readArg(2);
    const period = emu.readArg(3);
    const info = queueTimers.get(hTimer);
    if (!info) return 0;
    if (info.timerId) clearTimeout(info.timerId);
    info.period = period;
    const fire = () => {
      try { emu.callCallback(info.callback, [info.parameter, hTimer]); } catch { /* */ }
      if (period !== 0xFFFFFFFF && period > 0) info.timerId = setTimeout(fire, period);
      else info.timerId = null;
    };
    info.timerId = setTimeout(emu.captureThreadResume(fire), dueMs);
    return 1;
  });
  // DeleteTimerQueueTimer(hQueue, hTimer, hCompletionEvent)
  kernel32.register('DeleteTimerQueueTimer', 3, () => {
    const hTimer = emu.readArg(1);
    const hEvent = emu.readArg(2);
    const info = queueTimers.get(hTimer);
    if (!info) return 0;
    if (info.timerId) clearTimeout(info.timerId);
    queueTimers.delete(hTimer);
    emu.handles.free(hTimer);
    if (hEvent) {
      const ev = emu.handles.get<EventInfo>(hEvent);
      if (ev && ev.signaled !== undefined) signalObject(ev);
    }
    return 1;
  });
  kernel32.register('DeleteTimerQueue', 2, () => {
    const hQueue = emu.readArg(0);
    for (const [h, info] of [...queueTimers.entries()]) {
      if (info.queueHandle === hQueue) {
        if (info.timerId) clearTimeout(info.timerId);
        queueTimers.delete(h);
        emu.handles.free(h);
      }
    }
    emu.handles.free(hQueue);
    return 1;
  });

  // ---- RegisterWaitForSingleObject / UnregisterWait[Ex] ----
  interface WaitRegInfo { eventHandle: number; callback: number; context: number; timer: ReturnType<typeof setInterval> | null; done: boolean }
  const waitRegs = new Map<number, WaitRegInfo>();
  // RegisterWaitForSingleObject(phNewWait, hHandle, pfnCallback, context, ms, flags)
  kernel32.register('RegisterWaitForSingleObject', 6, () => {
    const phNewWait = emu.readArg(0);
    const hHandle = emu.readArg(1);
    const callback = emu.readArg(2);
    const context = emu.readArg(3);
    const timeout = emu.readArg(4) >>> 0;
    const flags = emu.readArg(5);
    const obj = emu.handles.get<EventInfo>(hHandle);
    if (!phNewWait || !callback || (!obj && timeout === 0)) return 0;
    const handle = emu.handles.alloc('waitRegistration', {});
    const info: WaitRegInfo = { eventHandle: hHandle, callback, context, timer: null, done: false };
    waitRegs.set(handle, info);
    const fire = () => {
      if (info.done) return;
      info.done = true;
      if (info.timer) clearInterval(info.timer);
      const waitResult = isSignaled(obj) ? WAIT_OBJECT_0 : WAIT_TIMEOUT;
      if (!(flags & 1)) { /* WT_EXECUTEDEFAULT: callback direto */ }
      try { emu.callCallback(callback, [context, waitResult]); } catch { /* */ }
      if (emu.running && !emu.halted) requestAnimationFrame(emu.tick);
    };
    emu.memory.writeU32(phNewWait, handle);
    if (obj && isSignaled(obj)) {
      const t = setTimeout(emu.captureThreadResume(fire), 0);
      void t;
    } else if (timeout !== INFINITE && timeout > 0) {
      info.timer = setInterval(emu.captureThreadResume(() => {
        if (obj && isSignaled(obj)) fire();
      }), 10);
      setTimeout(emu.captureThreadResume(() => { if (!info.done) fire(); }), timeout);
    } else if (obj) {
      info.timer = setInterval(emu.captureThreadResume(() => {
        if (isSignaled(obj)) fire();
      }), 10);
    } else {
      setTimeout(emu.captureThreadResume(fire), timeout === INFINITE ? 0 : timeout);
    }
    return 1;
  });
  const unregisterWaitImpl = (hWait: number) => {
    const info = waitRegs.get(hWait);
    if (!info) return 0;
    info.done = true;
    if (info.timer) clearInterval(info.timer);
    waitRegs.delete(hWait);
    emu.handles.free(hWait);
    return 1;
  };
  kernel32.register('UnregisterWait', 1, () => unregisterWaitImpl(emu.readArg(0)));
  kernel32.register('UnregisterWaitEx', 2, (emuArg) => {
    void emuArg;
    return unregisterWaitImpl(emu.readArg(0));
  });

  // OpenMutexW: return 0 (not found) — sakura checks single instance
  kernel32.register('OpenMutexW', 3, () => 0);

  // OpenEventA(dwDesiredAccess, bInheritHandle, lpName) — return a new event handle
  kernel32.register('OpenEventA', 3, () => emu.handles.alloc('event', { signaled: false }));

  // FlushInstructionCache(hProcess, lpBaseAddress, dwSize) — no-op for emulator
  kernel32.register('FlushInstructionCache', 3, () => 1);
}
