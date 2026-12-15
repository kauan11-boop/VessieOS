/**
 * Host da sessão do emulador no processo pai.
 *
 * A engine roda dentro do iframe (index.html?emu=1, allow-scripts +
 * allow-same-origin — necessário p/ carregar os módulos da própria engine;
 * a fronteira real é token+origin+source nos dois lados, não o sandbox);
 * o pai fala com ela só por postMessage com token por sessão.
 * As janelas Console/Memória/Jogo assinam os eventos publicados aqui —
 * é a API de comandos entre o SO e o executável convidado.
 */

export interface EmuLogLine { level: string; msg: string }
export interface EmuSection { name: string; va: number; size: number }
export interface EmuEvent { type: string; payload?: unknown }

/** Watchdog de carga no pai: dispara mesmo se o frame travar num loop síncrono. */
export const EMU_LOAD_TIMEOUT_MS = 120_000;
/** Aviso de progresso quando o frame demora a concluir a carga (não encerra). */
export const EMU_LOAD_SLOW_MS = 20_000;
/** Silêncio da engine em `running` acima disto = frame travado (regs vêm a cada ~100ms). */
export const EMU_HEARTBEAT_TIMEOUT_MS = 15_000;
/** Coalesce de emu:regs/emu:retro-state para não disparar re-render a cada fatia. */
const EMIT_THROTTLE_MS = 100;

type Listener = (ev: EmuEvent) => void;

interface QueuedMessage { type: string; payload: Record<string, unknown>; transfer?: Transferable[] }

class EmulatorHost {
  token = '';
  frame: HTMLIFrameElement | null = null;
  ready = false;
  logs: EmuLogLine[] = [];
  sections: EmuSection[] = [];
  entryPointVa = 0;
  imageBase = 0;
  loadedKind: string | null = null;
  loadedName: string | null = null;
  state: 'idle' | 'loading' | 'loaded' | 'running' | 'stopped' = 'idle';
  reason = '';
  exitCode: number | null = null;
  steps = 0;
  lastRegs: unknown = null;
  /** Carga enviada ao frame e ainda não confirmada com emu:loaded. */
  loading = false;
  loadName = '';
  /** Secundários enviados com a carga e efetivamente montados no VFS do frame. */
  secondaryCount = 0;
  secondaryMounted = 0;

  private listeners = new Set<Listener>();
  private queue: QueuedMessage[] = [];
  private memWaiters = new Map<number, (bytes: number[]) => void>();
  private reqSeq = 0;
  private loadTimer: number | undefined;
  private slowTimer: number | undefined;
  private lastFrameAt = 0;
  private teardownTimer: number | undefined;
  private throttleLast = new Map<string, number>();
  private throttlePending = new Map<string, EmuEvent>();
  private throttleTimers = new Map<string, number>();
  private logBatch: EmuLogLine[] = [];
  private logBatchTimer: number | undefined;
  /** Último emu:perf do frame (stats do renderer soft-D3D11). */
  perfStats: Record<string, unknown> | null = null;
  rendererName = '';

  constructor() {
    window.addEventListener('message', (e) => this.onMessage(e));
    window.setInterval(() => {
      // Aba oculta estrangula timers dos dois lados: não matar sessão saudável.
      if (document.visibilityState === 'hidden') { this.lastFrameAt = Date.now(); return; }
      if (this.state === 'running' && this.lastFrameAt > 0
        && Date.now() - this.lastFrameAt > EMU_HEARTBEAT_TIMEOUT_MS) {
        const reason = 'Engine sem resposta (heartbeat de sessão) — frame travado; sessão encerrada.';
        this.emit('emu:log', { level: 'error', msg: reason });
        this.unloadSession(reason);
      }
    }, 5_000);
  }

  beginSession(): string {
    if (this.token || this.frame) this.unloadSession('Nova sessão iniciada');
    this.token = ((): string => {
      const c = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => void } }).crypto;
      if (c?.randomUUID) return c.randomUUID();
      if (c?.getRandomValues) {
        const b = new Uint8Array(16);
        c.getRandomValues(b);
        return 's' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      }
      return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    })();
    this.ready = false;
    this.logs = [];
    this.sections = [];
    this.entryPointVa = 0;
    this.imageBase = 0;
    this.loadedKind = null;
    this.loadedName = null;
    this.state = 'idle';
    this.reason = '';
    this.exitCode = null;
    this.steps = 0;
    this.lastRegs = null;
    this.queue = [];
    this.loading = false;
    this.loadName = '';
    this.secondaryCount = 0;
    this.secondaryMounted = 0;
    this.clearLoadWatchdogs();
    this.clearThrottles();
    this.emit('emu:session', { token: this.token });
    return this.token;
  }

  /**
   * Teardown completo: invalida token, limpa fila/timers/waiters e destrói o
   * documento do frame (troca de src) — um `emu:stop` sozinho não destrói
   * engine travada num loop síncrono (a mensagem nunca é lida).
   */
  unloadSession(reason = 'Sessão encerrada'): void {
    if (this.teardownTimer !== undefined) { clearTimeout(this.teardownTimer); this.teardownTimer = undefined; }
    const frame = this.frame;
    try { frame?.contentWindow?.postMessage({ token: this.token, type: 'emu:stop' }, window.location.origin); } catch { /* frame já morto */ }
    this.token = '';
    this.ready = false;
    this.frame = null;
    this.loading = false;
    this.loadName = '';
    this.state = 'idle';
    this.reason = reason;
    this.exitCode = null;
    this.loadedKind = null;
    this.loadedName = null;
    this.entryPointVa = 0;
    this.imageBase = 0;
    this.sections = [];
    this.steps = 0;
    this.lastRegs = null;
    this.secondaryCount = 0;
    this.secondaryMounted = 0;
    this.queue = [];
    this.logBatch = [];
    if (this.logBatchTimer !== undefined) { clearTimeout(this.logBatchTimer); this.logBatchTimer = undefined; }
    this.perfStats = null;
    this.rendererName = '';
    this.memWaiters.forEach((r) => r([]));
    this.memWaiters.clear();
    this.clearLoadWatchdogs();
    this.clearThrottles();
    if (frame) { frame.removeAttribute('src'); frame.src = 'about:blank'; }
    this.emit('emu:state', { state: 'idle', reason });
    this.emit('emu:session', { token: '' });
  }

  private clearLoadWatchdogs(): void {
    if (this.loadTimer !== undefined) { clearTimeout(this.loadTimer); this.loadTimer = undefined; }
    if (this.slowTimer !== undefined) { clearTimeout(this.slowTimer); this.slowTimer = undefined; }
  }

  private clearThrottles(): void {
    this.throttleTimers.forEach((t) => clearTimeout(t));
    this.throttleTimers.clear();
    this.throttlePending.clear();
    this.throttleLast.clear();
  }

  private startLoadWatchdogs(name: string): void {
    this.clearLoadWatchdogs();
    this.loading = true;
    this.loadName = name;
    this.slowTimer = window.setTimeout(() => {
      if (this.loading) {
        this.emit('emu:log', {
          level: 'warn',
          msg: `Carregando… ${name}: o frame ainda não concluiu em ${Math.round(EMU_LOAD_SLOW_MS / 1000)}s — PE grande (ex.: Unity) pode demorar; aguardando até ${Math.round(EMU_LOAD_TIMEOUT_MS / 1000)}s.`,
        });
      }
    }, EMU_LOAD_SLOW_MS);
    this.loadTimer = window.setTimeout(() => {
      if (!this.loading) return;
      const reason = `Tempo limite de carregamento (${Math.round(EMU_LOAD_TIMEOUT_MS / 1000)}s) ao carregar ${name} no frame — o executável pode ser grande demais, estar travado num loop síncrono ou faltar DLLs/dados da pasta.`;
      this.emit('emu:log', { level: 'error', msg: reason });
      this.unloadSession(reason);
    }, EMU_LOAD_TIMEOUT_MS);
  }

  attach(frame: HTMLIFrameElement): void {
    this.frame = frame;
    if (this.teardownTimer !== undefined) { clearTimeout(this.teardownTimer); this.teardownTimer = undefined; }
  }

  detach(): void {
    this.frame = null;
    this.ready = false;
    // Adiado 1 tick: StrictMode remonta síncrono (attach cancela); fechamento real não remonta.
    if (this.teardownTimer !== undefined) clearTimeout(this.teardownTimer);
    this.teardownTimer = window.setTimeout(() => {
      this.teardownTimer = undefined;
      if (!this.frame) this.unloadSession('Janela do jogo fechada');
    }, 0);
  }

  send(type: string, payload: Record<string, unknown> = {}, transfer: Transferable[] = []): void {
    if (!this.token) return; // sem sessão: nada enfileira (transferíveis vazariam)
    if (!this.ready && (type === 'emu:stop' || type === 'emu:mem-read')) return;
    const msg: QueuedMessage = { type, payload, transfer };
    if (this.ready && this.frame?.contentWindow) {
      this.frame.contentWindow.postMessage({ token: this.token, type, ...payload }, window.location.origin, transfer);
    } else {
      this.queue.push(msg);
    }
  }

  private flushQueue(): void {
    if (!this.frame?.contentWindow) return;
    const pending = this.queue.splice(0);
    for (const m of pending) {
      this.frame.contentWindow.postMessage({ token: this.token, type: m.type, ...m.payload }, window.location.origin, m.transfer ?? []);
    }
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private emit(type: string, payload?: unknown): void {
    const ev: EmuEvent = { type, payload };
    this.listeners.forEach((f) => { try { f(ev); } catch { /* listener isolado */ } });
  }

  /** Entrega regs/retro-state no máximo 1× por intervalo, com flush final (trailing). */
  private emitThrottled(ev: EmuEvent): void {
    const now = Date.now();
    const last = this.throttleLast.get(ev.type) ?? 0;
    if (now - last >= EMIT_THROTTLE_MS) {
      this.throttleLast.set(ev.type, now);
      this.listeners.forEach((f) => { try { f(ev); } catch { /* listener isolado */ } });
      return;
    }
    this.throttlePending.set(ev.type, ev);
    if (!this.throttleTimers.has(ev.type)) {
      const timer = window.setTimeout(() => {
        this.throttleTimers.delete(ev.type);
        this.flushThrottled(ev.type);
      }, EMIT_THROTTLE_MS - (now - last));
      this.throttleTimers.set(ev.type, timer);
    }
  }

  private flushThrottled(type?: string): void {
    const types = type ? [type] : [...this.throttlePending.keys()];
    for (const t of types) {
      const pending = this.throttlePending.get(t);
      if (!pending) continue;
      this.throttlePending.delete(t);
      this.throttleLast.set(t, Date.now());
      this.listeners.forEach((f) => { try { f(pending); } catch { /* listener isolado */ } });
    }
  }

  private onMessage(e: MessageEvent): void {
    if (!this.frame || e.source !== this.frame.contentWindow) return;
    const d = e.data as { token?: string; type?: string; payload?: Record<string, unknown> } | null;
    if (!d || d.token !== this.token || typeof d.type !== 'string') return;
    this.lastFrameAt = Date.now();
    const p = (d.payload ?? {}) as Record<string, unknown>;
    switch (d.type) {
      case 'emu:ready':
        this.ready = true;
        this.flushQueue();
        break;
      case 'emu:log': {
        const line = { level: String(p.level ?? 'info'), msg: String(p.msg ?? '').slice(0, 8192) };
        this.logs.push(line);
        if (this.logs.length > 300) this.logs.splice(0, this.logs.length - 300);
        // Batch de 100ms: guest HLE-intensivo não deve gerar 1 evento/React-render por linha.
        this.logBatch.push(line);
        if (this.logBatchTimer === undefined) {
          this.logBatchTimer = window.setTimeout(() => {
            this.logBatchTimer = undefined;
            const lines = this.logBatch.splice(0);
            if (lines.length) this.emit('emu:logs', { lines });
          }, 100);
        }
        break;
      }
      case 'emu:loaded':
        this.loading = false;
        this.clearLoadWatchdogs();
        this.loadedKind = String(p.kind ?? null);
        this.loadedName = String(p.name ?? '') || null;
        this.entryPointVa = Number(p.entryPointVa ?? 0);
        this.imageBase = Number(p.imageBase ?? 0);
        this.sections = Array.isArray(p.sections) ? (p.sections as EmuSection[]) : [];
        this.secondaryCount = Number(p.secondaryCount ?? 0);
        this.secondaryMounted = Number(p.secondaryMounted ?? 0);
        this.state = 'loaded';
        this.reason = '';
        break;
      case 'emu:regs': {
        this.lastRegs = p;
        const snap = p as { steps?: number } | null;
        if (snap && typeof snap.steps === 'number') this.steps = snap.steps;
        break;
      }
      case 'emu:state': {
        this.loading = false;
        this.clearLoadWatchdogs();
        const st = String(p.state ?? 'stopped');
        this.state = st === 'idle' || st === 'loading' || st === 'loaded' || st === 'running' ? st : 'stopped';
        this.reason = String(p.reason ?? '');
        this.exitCode = typeof p.exitCode === 'number' ? p.exitCode : null;
        break;
      }
      case 'emu:retro-state': {
        const estado = p.estado as { running?: boolean; halted?: boolean } | undefined;
        if (estado?.running) this.state = 'running';
        break;
      }
      case 'emu:perf': {
        this.perfStats = (p.stats as Record<string, unknown> | null) ?? null;
        this.rendererName = typeof p.renderer === 'string' ? p.renderer : this.rendererName;
        break;
      }
      case 'emu:mem': {
        const reqId = Number(p.reqId ?? 0);
        const waiter = this.memWaiters.get(reqId);
        if (waiter) {
          this.memWaiters.delete(reqId);
          waiter(Array.isArray(p.bytes) ? (p.bytes as number[]) : []);
        }
        break;
      }
    }
    if (d.type === 'emu:log') {
      // consumido pelo batch acima (emitido como emu:logs a cada ~100ms)
    } else if (d.type === 'emu:regs' || d.type === 'emu:retro-state') {
      this.emitThrottled({ type: d.type, payload: p });
    } else {
      this.flushThrottled();
      this.emit(d.type, p);
    }
  }

  load(kind: 'pe' | 'retro', bytes: ArrayBuffer, name: string, secondary: { name: string; bytes: ArrayBuffer }[]): void {
    this.state = 'loading';
    this.startLoadWatchdogs(name);
    this.send(kind === 'pe' ? 'emu:load-pe' : 'emu:load-retro', { name, secondary }, [bytes, ...secondary.map((s) => s.bytes)]);
  }

  runPe(): void {
    this.state = 'running';
    this.lastFrameAt = Date.now();
    this.send('emu:run-pe');
  }

  stepPe(): void {
    this.send('emu:step');
  }

  stop(): void {
    if (this.loading || this.state === 'loading') {
      // Parar durante a carga: emu:stop seria descartado pré-ready e a carga
      // enfileirada executaria depois — teardown destrutivo encerra de verdade.
      this.emit('emu:log', { level: 'warn', msg: 'Carga interrompida pelo usuário.' });
      this.unloadSession('Parado durante a carga');
      return;
    }
    this.loading = false;
    this.queue = [];
    this.clearLoadWatchdogs();
    this.flushThrottled();
    this.state = 'stopped';
    this.send('emu:stop');
  }

  readMemory(addr: number, len: number): Promise<number[]> {
    if (!this.token || !this.ready) return Promise.resolve([]);
    const reqId = ++this.reqSeq;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.memWaiters.delete(reqId)) resolve([]);
      }, 4000);
      this.memWaiters.set(reqId, (bytes) => { clearTimeout(timer); resolve(bytes); });
      this.send('emu:mem-read', { reqId, addr, len });
    });
  }
}

export const emulatorHost = new EmulatorHost();
