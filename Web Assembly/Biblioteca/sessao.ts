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
export type EmuRenderMode = 'auto' | 'webgpu' | 'webgl2' | 'canvas2d';

function readRenderModeFromSettings(): EmuRenderMode {
  try {
    const raw = localStorage.getItem('vessieos_react_v1');
    const s = raw ? (JSON.parse(raw) as { settings?: { gpuBackend?: string } }).settings : undefined;
    if (s?.gpuBackend === 'vulkan') return 'webgpu';
    if (s?.gpuBackend === 'd3d11') return 'webgl2';
    if (s?.gpuBackend === 'software') return 'canvas2d';
  } catch { /* sem localStorage: auto */ }
  return 'auto';
}

/**
 * Teto de SILÊNCIO durante a carga (não de duração total): o frame ocupado
 * com trabalho síncrono mensurável (logs/regs/perf/estágios) nunca é morto
 * por um relógio genérico — só ~120s sem NENHUMA mensagem encerram a sessão.
 * Dispara mesmo se o frame travar num loop síncrono (timer roda no pai).
 */
export const EMU_LOAD_TIMEOUT_MS = 120_000;
/** Aviso quando o silêncio da carga passa disto (não encerra; repete a cada intervalo). */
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
  private lastFrameAt = 0;
  /** Estágio estruturado da carga (emu:stage do frame): código + rótulo + quando. */
  stage = '';
  stageLabel = '';
  stageAt = 0;
  private lastSlowWarnAt = 0;
  private teardownTimer: number | undefined;
  private throttleLast = new Map<string, number>();
  private throttlePending = new Map<string, EmuEvent>();
  private throttleTimers = new Map<string, number>();
  private logBatch: EmuLogLine[] = [];
  private logBatchTimer: number | undefined;
  private readyPingTimer: number | undefined;
  private stopTimer: number | undefined;
  private lastLoadedWarnAt = 0;
  /** Último emu:perf do frame (stats do renderer soft-D3D11). */
  perfStats: Record<string, unknown> | null = null;
  rendererName = '';
  /** Modo de apresentação pedido pela API/Configurações (auto|webgpu|webgl2|canvas2d). */
  renderMode: EmuRenderMode = readRenderModeFromSettings();
  /** Último backend GPU reportado pelo frame (emu:gpu). */
  gpuBackend = 'indicando';
  private renderWaiters = new Map<number, (dataUrl: string | null) => void>();
  private renderInfoWaiters = new Map<number, (info: unknown) => void>();

  constructor() {
    window.addEventListener('message', (e) => this.onMessage(e));
    window.setInterval(() => {
      // Aba oculta estrangula timers dos dois lados: não matar sessão saudável.
      if (document.visibilityState === 'hidden') { this.lastFrameAt = Date.now(); return; }
      const now = Date.now();
      if (this.loading && this.lastFrameAt > 0) {
        const silentMs = now - this.lastFrameAt;
        const stageTxt = this.stageLabel || this.stage || 'carga';
        if (silentMs > EMU_LOAD_TIMEOUT_MS) {
          const reason = `Frame sem progresso há ${Math.round(silentMs / 1000)}s durante "${stageTxt}" ao carregar ${this.loadName} — sessão encerrada. (Progresso real, mesmo lento, nunca é morto por este teto.)`;
          this.logLocal('error', reason);
          this.unloadSession(reason);
          return;
        }
        if (silentMs > EMU_LOAD_SLOW_MS && now - this.lastSlowWarnAt > EMU_LOAD_SLOW_MS) {
          this.lastSlowWarnAt = now;
          this.logLocal('warn', `Carregando… ${this.loadName}: sem eventos do frame há ${Math.round(silentMs / 1000)}s (estágio: ${stageTxt}). Se a engine estiver trabalhando, ela segue — só o silêncio total encerra.`);
        }
      }
      if (this.state === 'loaded' && this.lastFrameAt > 0
        && now - this.lastFrameAt > 60_000 && now - this.lastLoadedWarnAt > 60_000) {
        // Loaded aguardando run: frame vivo posta heartbeat a cada 2s; silêncio
        // longo = frame morto/preso — avisa (não mata: usuário pode estar lendo).
        this.lastLoadedWarnAt = now;
        this.logLocal('warn', 'Frame sem heartbeat há mais de 60s com o programa carregado — se o jogo não responder ao Executar, pare e recarregue.');
      }
      if (this.state === 'running' && this.lastFrameAt > 0
        && now - this.lastFrameAt > EMU_HEARTBEAT_TIMEOUT_MS) {
        const reason = 'Engine sem resposta (heartbeat de sessão) — frame travado; sessão encerrada.';
        this.logLocal('error', reason);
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
    this.stage = ''; this.stageLabel = ''; this.stageAt = 0; this.lastSlowWarnAt = 0;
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
    this.stage = ''; this.stageLabel = ''; this.stageAt = 0; this.lastSlowWarnAt = 0;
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
    this.stopReadyPing();
    if (this.stopTimer !== undefined) { clearTimeout(this.stopTimer); this.stopTimer = undefined; }
    if (this.logBatchTimer !== undefined) { clearTimeout(this.logBatchTimer); this.logBatchTimer = undefined; }
    this.perfStats = null;
    this.rendererName = '';
    this.gpuBackend = 'indicando';
    this.memWaiters.forEach((r) => r([]));
    this.memWaiters.clear();
    this.renderWaiters.forEach((r) => r(null));
    this.renderWaiters.clear();
    this.renderInfoWaiters.forEach((r) => r(null));
    this.renderInfoWaiters.clear();
    this.clearLoadWatchdogs();
    this.clearThrottles();
    if (frame) { frame.removeAttribute('src'); frame.src = 'about:blank'; }
    // BOOT-53: o lote final de logs sai ANTES do teardown (nunca descartado).
    if (this.logBatch.length) {
      const lines = this.logBatch.splice(0);
      this.emit('emu:logs', { lines });
    }
    this.emit('emu:state', { state: 'idle', reason });
    this.emit('emu:session', { token: '' });
  }

  private clearLoadWatchdogs(): void {
    // Sem timers dedicados: o intervalo do construtor avalia silêncio por
    // estágio a cada 5s (ver EMU_LOAD_TIMEOUT_MS). Mantido para os chamadores.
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
    this.stage = 'sending';
    this.stageLabel = `enviando ${name} ao frame`;
    this.stageAt = Date.now();
    this.lastFrameAt = Date.now();
    this.lastSlowWarnAt = 0;
  }

  attach(frame: HTMLIFrameElement): void {
    this.frame = frame;
    if (this.teardownTimer !== undefined) { clearTimeout(this.teardownTimer); this.teardownTimer = undefined; }
    // Documento novo (mount/reloadKey): ready antigo não vale — ping até o
    // frame responder emu:ready (retry cobre attach antes/depois do boot).
    this.ready = false;
    this.startReadyPing();
  }

  private stopReadyPing(): void {
    if (this.readyPingTimer !== undefined) { clearTimeout(this.readyPingTimer); this.readyPingTimer = undefined; }
  }

  private startReadyPing(): void {
    this.stopReadyPing();
    let tries = 0;
    const ping = (): void => {
      if (this.ready || !this.frame?.contentWindow || !this.token) { this.readyPingTimer = undefined; return; }
      if (++tries > 40) { this.readyPingTimer = undefined; return; }
      try { this.frame.contentWindow.postMessage({ token: this.token, type: 'emu:ping' }, window.location.origin); } catch { /* frame ainda carregando */ }
      this.readyPingTimer = window.setTimeout(ping, 500);
    };
    ping();
  }

  /** Log local do host: entra no anel central ANTES de emitir (BOOT-47). */
  private logLocal(level: string, msg: string): void {
    const line = { level, msg: String(msg).slice(0, 8192) };
    this.logs.push(line);
    if (this.logs.length > 1000) this.logs.splice(0, this.logs.length - 1000);
    this.logBatch.push(line);
    if (this.logBatchTimer === undefined) {
      this.logBatchTimer = window.setTimeout(() => {
        this.logBatchTimer = undefined;
        const lines = this.logBatch.splice(0);
        if (lines.length) this.emit('emu:logs', { lines });
      }, 100);
    }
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
    // BOOT-13: stop/mem-read pré-ready ENFILEIRAM (descartar stop deixava a
    // carga enfileirada executar mesmo após o usuário parar).
    const msg: QueuedMessage = { type, payload, transfer };
    if (this.ready && this.frame?.contentWindow) {
      try {
        this.frame.contentWindow.postMessage({ token: this.token, type, ...payload }, window.location.origin, transfer);
      } catch (err) {
        // BOOT-14: falha síncrona de envio sai do estado loading com erro nomeado.
        const m = `Falha ao enviar ${type} ao frame: ${err instanceof Error ? err.message : String(err)}`;
        this.loading = false;
        this.logLocal('error', m);
        this.emit('emu:state', { state: 'stopped', reason: m });
      }
    } else {
      this.queue.push(msg);
    }
  }

  private flushQueue(): void {
    if (!this.frame?.contentWindow) return;
    const pending = this.queue.splice(0);
    for (const m of pending) {
      // Item a item: uma mensagem ruim não derruba o restante da fila.
      try {
        this.frame.contentWindow.postMessage({ token: this.token, type: m.type, ...m.payload }, window.location.origin, m.transfer ?? []);
      } catch (err) {
        this.logLocal('error', `Falha ao entregar ${m.type} ao frame: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  on(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private emit(type: string, payload?: unknown): void {
    const ev: EmuEvent = { type, payload };
    this.listeners.forEach((f) => { try { f(ev); } catch (err) { console.warn('[emu-host] listener quebrou em', ev.type, err); } });
  }

  /** Entrega regs/retro-state no máximo 1× por intervalo, com flush final (trailing). */
  private emitThrottled(ev: EmuEvent): void {
    const now = Date.now();
    const last = this.throttleLast.get(ev.type) ?? 0;
    if (now - last >= EMIT_THROTTLE_MS) {
      this.throttleLast.set(ev.type, now);
      this.listeners.forEach((f) => { try { f(ev); } catch (err) { console.warn('[emu-host] listener quebrou em', ev.type, err); } });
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
      this.listeners.forEach((f) => { try { f(pending); } catch (err) { console.warn('[emu-host] listener quebrou em', pending.type, err); } });
    }
  }

  private onMessage(e: MessageEvent): void {
    if (!this.frame || e.source !== this.frame.contentWindow) return;
    if (e.origin !== window.location.origin) return;
    const d = e.data as { token?: string; type?: string; payload?: Record<string, unknown> } | null;
    if (!d || d.token !== this.token || typeof d.type !== 'string') return;
    this.lastFrameAt = Date.now();
    const p = (d.payload ?? {}) as Record<string, unknown>;
    switch (d.type) {
      case 'emu:ready':
        this.ready = true;
        this.stopReadyPing();
        this.flushQueue();
        // Aplica o modo de apresentação atual (settings/API) assim que o frame responde.
        if (this.renderMode !== 'auto') this.send('emu:render-mode', { mode: this.renderMode });
        break;
      case 'emu:gpu':
        this.gpuBackend = String(p.backend ?? 'indicando');
        break;
      case 'emu:render-info': {
        const reqId = Number(p.reqId ?? -1);
        if (reqId >= 0) {
          const w = this.renderInfoWaiters.get(reqId);
          if (w) { this.renderInfoWaiters.delete(reqId); w(p.info ?? null); }
        }
        break;
      }
      case 'emu:render-capture': {
        const reqId = Number(p.reqId ?? -1);
        const w = this.renderWaiters.get(reqId);
        if (w) {
          this.renderWaiters.delete(reqId);
          w(typeof p.dataUrl === 'string' ? p.dataUrl : null);
        }
        break;
      }
      case 'emu:log': {
        const line = { level: String(p.level ?? 'info'), msg: String(p.msg ?? '').slice(0, 8192) };
        this.logs.push(line);
        if (this.logs.length > 1000) this.logs.splice(0, this.logs.length - 1000);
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
      case 'emu:stage':
        this.stage = String(p.stage ?? (this.stage || 'loading'));
        this.stageLabel = String(p.label ?? '');
        this.stageAt = Date.now();
        break;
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
        if (this.stopTimer !== undefined) { clearTimeout(this.stopTimer); this.stopTimer = undefined; }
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
    // P0: `bytes` precisa estar no PAYLOAD (send/flushQueue só espalham o
    // payload) — só no transfer ele era destacado e descartado, e o frame
    // nunca chamava o loader (silêncio → watchdogs de 20s/120s).
    this.send(kind === 'pe' ? 'emu:load-pe' : 'emu:load-retro', { name, bytes, secondary }, [bytes, ...secondary.map((s) => s.bytes)]);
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
      this.logLocal('warn', 'Carga interrompida pelo usuário.');
      this.unloadSession('Parado durante a carga');
      return;
    }
    this.loading = false;
    this.queue = [];
    this.clearLoadWatchdogs();
    this.flushThrottled();
    this.state = 'stopped';
    this.send('emu:stop');
    // FASE 1: stop com deadline destrutivo — frame ocupado num loop síncrono
    // nunca lê o emu:stop; sem confirmação em 3s, teardown encerra de verdade.
    if (this.stopTimer !== undefined) clearTimeout(this.stopTimer);
    this.stopTimer = window.setTimeout(() => {
      this.stopTimer = undefined;
      if (this.token && this.state === 'stopped') {
        this.logLocal('error', 'Stop sem resposta do frame em 3s — sessão encerrada à força.');
        this.unloadSession('Stop sem resposta do frame');
      }
    }, 3000);
  }

  /** Define o backend de apresentação (API externa/interna) e avisa o frame. */
  setRenderMode(mode: EmuRenderMode): void {
    this.renderMode = mode;
    try { localStorage.setItem('vessieos_emu_render_mode', mode); } catch { /* best-effort */ }
    // Sincroniza Configurações > Sistema (gpuBackend) para persistir entre sessões.
    try {
      const raw = localStorage.getItem('vessieos_react_v1');
      const parsed = raw ? (JSON.parse(raw) as { settings?: Record<string, unknown> }) : {};
      const gpuBackend = mode === 'webgpu' ? 'vulkan' : mode === 'webgl2' ? 'd3d11' : mode === 'canvas2d' ? 'software' : 'auto';
      parsed.settings = { ...(parsed.settings ?? {}), gpuBackend };
      localStorage.setItem('vessieos_react_v1', JSON.stringify(parsed));
    } catch { /* sessão sem persistência */ }
    if (this.token) this.send('emu:render-mode', { mode });
  }

  /** Captura o frame atual (D3D11 ou 2D) como PNG data URL; null se indisponível. */
  captureFrame(): Promise<string | null> {
    if (!this.token || !this.ready) return Promise.resolve(null);
    const reqId = ++this.reqSeq;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.renderWaiters.delete(reqId)) resolve(null);
      }, 4000);
      this.renderWaiters.set(reqId, (dataUrl) => { clearTimeout(timer); resolve(dataUrl); });
      this.send('emu:render-capture', { reqId });
    });
  }

  /** Info do apresentador (backend real, frames, tempo médio, WebGPU disponível). */
  requestRenderInfo(): Promise<unknown> {
    if (!this.token || !this.ready) return Promise.resolve(null);
    const reqId = ++this.reqSeq;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        if (this.renderInfoWaiters.delete(reqId)) resolve(null);
      }, 4000);
      this.renderInfoWaiters.set(reqId, (info) => { clearTimeout(timer); resolve(info); });
      this.send('emu:render-info', { reqId });
    });
  }

  /** Resumo síncrono do renderer ativo (para APIs/diagnóstico). */
  getRendererInfo(): Record<string, unknown> {
    const present = (this.perfStats?.present as Record<string, unknown> | undefined) ?? null;
    return {
      renderMode: this.renderMode,
      gpuMirror: this.gpuBackend,
      rendererName: this.rendererName,
      present,
    };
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
