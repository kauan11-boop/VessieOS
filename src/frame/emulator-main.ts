/**
 * Frame isolado do emulador (index.html único, modo ?emu=1 — ver src/main.tsx).
 *
 * Roda em iframe sandboxado dedicado: fala com o pai somente por
 * postMessage com token de sessão — o iframe é a trava de segurança entre
 * o código executável convidado e o VessieOS (o executável nunca roda como
 * JS nesta janela; é interpretado pela CPU emulada. `allow-same-origin`
 * existe apenas para carregar os módulos da própria engine, pois origem
 * opaca bloquearia os scripts do servidor por CORS).
 *
 * Protocolo (pai → frame): emu:load-pe | emu:load-retro | emu:run-pe |
 * emu:step | emu:stop | emu:mem-read
 * Protocolo (frame → pai): emu:ready | emu:log | emu:loaded | emu:regs |
 * emu:state | emu:mem | emu:retro-state
 */
// BOOT-12/SITE-37: engines carregam sob demanda (dynamic import no load) —
// o chunk público do frame não arrasta PE+RetroTick juntos a frio.
import type { EmulatorEngine } from '../../Web Assembly/Biblioteca/engine/emulator';
import type { Win32Runtime } from '../../Web Assembly/Biblioteca/engine/win32';
import type { Win32Host, Win32Surface, Win32Window } from '../../Web Assembly/Biblioteca/engine/win32/types';
import type { SessaoRetroTick } from '../../Web Assembly/Biblioteca/engine/comandos/retrotick';
import { detectarHardware } from '../../Web Assembly/Biblioteca/hw';
import { GpuPresenter, type GpuBackendPref } from '../os/gpuPresent';
import { FramePresenter, getOrCreateGpuCanvas, type RenderMode } from './render-backend';

const token = new URLSearchParams(location.search).get('k') ?? '';
const screenEl = document.getElementById('screen');
const canvasAusente = !(screenEl instanceof HTMLCanvasElement);
const canvas: HTMLCanvasElement = canvasAusente ? document.createElement('canvas') : screenEl;
if (!canvas.width) canvas.width = 640;
if (!canvas.height) canvas.height = 400;
const ctx = canvas.getContext('2d');
// Mirror 2D (GDI/RetroTick) tem canvas PRÓPRIO: o #gpu é do FramePresenter
// (frames D3D11 RGBA) — dois contextos GPU no mesmo canvas se destruiriam.
const gpuDisplayEl = document.getElementById('gpu-mirror');
const gpuDisplay: HTMLCanvasElement | null = gpuDisplayEl instanceof HTMLCanvasElement ? gpuDisplayEl : null;
/** Preferência de GPU lida das OSSettings (Configurações > Sistema); default auto. */
function readGpuPref(): GpuBackendPref {
  try {
    const raw = localStorage.getItem('vessieos_react_v1');
    const s = raw ? (JSON.parse(raw) as { settings?: { gpuBackend?: string; emuVerboseLog?: boolean } }).settings : undefined;
    const v = s?.gpuBackend;
    return v === 'vulkan' || v === 'd3d11' || v === 'software' ? v : 'auto';
  } catch { return 'auto'; }
}
function readVerboseLog(): boolean {
  try {
    const raw = localStorage.getItem('vessieos_react_v1');
    const s = raw ? (JSON.parse(raw) as { settings?: { emuVerboseLog?: boolean } }).settings : undefined;
    return s?.emuVerboseLog === true;
  } catch { return false; }
}
let gpuPresenter: GpuPresenter | null = null;
/** Recria o canvas #gpu-mirror: um canvas só aceita um tipo de contexto GPU (troca de backend). */
function mirrorCanvas(): HTMLCanvasElement | null {
  try {
    document.getElementById('gpu-mirror')?.remove();
    const c = document.createElement('canvas');
    c.id = 'gpu-mirror';
    c.width = canvas.width; c.height = canvas.height;
    c.setAttribute('aria-hidden', 'true');
    c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:none;pointer-events:none;object-fit:contain;z-index:1;';
    document.body.appendChild(c);
    return c;
  } catch { return null; }
}
async function initGpu(prefOverride?: 'auto' | 'vulkan' | 'd3d11' | 'software'): Promise<void> {
  const pref = prefOverride ?? readGpuPref();
  gpuPresenter?.dispose();
  gpuPresenter = new GpuPresenter((level, msg) => log(level, msg));
  const backend = await gpuPresenter.init(canvas, mirrorCanvas(), pref);
  post('emu:gpu', { backend, pref });
  log('info', `[GPU] apresentação: ${backend} (preferência ${pref}).`);
  gpuPresenter.requestPresent();
}
window.addEventListener('storage', (e) => {
  if (e.key === 'vessieos_react_v1') void initGpu();
});

let engine: EmulatorEngine | null = null;
let runtime: Win32Runtime | null = null;
let sessao: SessaoRetroTick | null = null;
let mode: 'pe' | 'retro' | null = null;
let running = false;
let timer: number | undefined;
const consoleLines: string[] = [];
let loadingStage: string | null = null;
/** Singleton preguiçoso do host visual (ver CanvasWin32Host/getFrameHost abaixo). */
let frameHost: CanvasWin32Host | null = null;
/** Invalidado por stop()/nova carga: uma carga tardia não posta emu:loaded depois do timeout. */
let loadSeq = 0;
/** A análise síncrona do PE acima disto só vira aviso — sucesso nunca é rejeitado por relógio. */
const LOAD_SLOW_MS = 20_000;
/** Fatia síncrona da CPU por macrotarefa — pequena para a aba/pai respirarem entre fatias. */
const hwProfile = detectarHardware();
const SLICE_STEPS = hwProfile.sliceSteps;
/** Orçamento de tempo por fatia (<16,7ms) por tier — o teto de steps é só limitador. */
const SLICE_MS = hwProfile.tier === 'high' ? 16 : hwProfile.tier === 'medium' ? 12 : 8;
const CHUNK_MIN = 256;
const REGS_INTERVAL_MS = 100;
const yieldToHost = (): Promise<void> => new Promise<void>((r) => setTimeout(r, 0));

function setStage(text: string | null, stageCode = 'loading'): void {
  loadingStage = text;
  // Estágio estruturado ao pai: o watchdog de silêncio (sessao.ts) nomeia o
  // estágio exato em avisos/encerramento, em vez de um timeout genérico.
  post('emu:stage', { stage: text ? stageCode : 'ready', label: text ?? '' });
  if (mode === 'pe' || text) drawConsole();
}

function post(type: string, payload?: unknown): void {
  parent.postMessage({ token, type, payload }, location.origin);
}

/** Apresentação GPU/2D dos frames D3D11 (WebGPU → WebGL2 → Canvas2D). */
let presenter: FramePresenter | null = null;
function getPresenter(): FramePresenter {
  presenter ??= new FramePresenter(getOrCreateGpuCanvas(), (level, msg) => log(level, msg));
  return presenter;
}
function initialRenderMode(): RenderMode {
  // Preferência unificada das OSSettings (Configurações > Sistema):
  // vulkan→webgpu, d3d11→webgl2, software→canvas2d; legado como fallback.
  const pref = readGpuPref();
  if (pref === 'vulkan') return 'webgpu';
  if (pref === 'd3d11') return 'webgl2';
  if (pref === 'software') return 'canvas2d';
  try {
    const saved = localStorage.getItem('vessieos_emu_render_mode');
    if (saved === 'auto' || saved === 'webgpu' || saved === 'webgl2' || saved === 'canvas2d') return saved;
  } catch { /* sem localStorage: usa auto */ }
  return 'auto';
}
let presenterInitKicked = false;
function kickPresenterInit(): void {
  if (presenterInitKicked) return;
  presenterInitKicked = true;
  void getPresenter().setMode(initialRenderMode()).then(() => {
    post('emu:gpu', { backend: getPresenter().info().backend, pref: readGpuPref() });
  });
}
let lastConsoleDrawAt = 0;
interface CoalescedLine { level: string; msg: string; count: number }
const coalescedLines: CoalescedLine[] = [];
let lastRepeatFlushAt = 0;
/**
 * Coalescimento de log: APIs chamadas em loop (HeapAlloc, CriticalSection…)
 * repetem a MESMA linha milhares de vezes — sem isto a janela do jogo virava
 * um paredão de texto repetido. Repetições viram `msg ×N` (exceto no modo
 * verboso das Configurações, que posta tudo).
 */
function log(level: string, msg: string): void {
  const safeMsg = String(msg).slice(0, 8192);
  const verbose = readVerboseLog();
  const last = coalescedLines[coalescedLines.length - 1];
  if (!verbose && last && last.level === level && last.msg === safeMsg) {
    last.count++;
    const nowF = performance.now();
    if (nowF - lastRepeatFlushAt >= 2000) {
      lastRepeatFlushAt = nowF;
      post('emu:log', { level, msg: `${safeMsg} (×${last.count})` });
    }
    return;
  }
  if (!verbose && last && last.count > 1) {
    post('emu:log', { level: last.level, msg: `${last.msg} (repetida ${last.count}× no total)` });
  }
  coalescedLines.push({ level, msg: safeMsg, count: 1 });
  if (coalescedLines.length > 1000) coalescedLines.splice(0, coalescedLines.length - 1000);
  consoleLines.push(`[${level}] ${safeMsg}`);
  if (consoleLines.length > 1000) consoleLines.splice(0, consoleLines.length - 1000);
  post('emu:log', { level, msg: safeMsg });
  if (mode === 'pe') {
    const now = performance.now();
    if (now - lastConsoleDrawAt >= 100) { lastConsoleDrawAt = now; drawConsole(); }
  }
}
function drawConsole(): void {
  if (!ctx) return;
  // Janela guest visível tem prioridade: o present() do host já compôs o frame
  // dela no #screen — o console não sobrescreve enquanto houver janela visível.
  if (frameHost?.hasVisibleWindow() || frameHost?.hasD3D11Frame()) return;
  ctx.fillStyle = '#05080a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = '13px Consolas,monospace';
  const entries = coalescedLines.slice(-(loadingStage ? 25 : 26));
  const lines = entries.map((e) => `[${e.level}] ${e.msg}${e.count > 1 ? ` ×${e.count}` : ''}`);
  let row = 0;
  if (loadingStage) {
    ctx.fillStyle = '#facc15';
    ctx.fillText(loadingStage.slice(0, 96), 12, 24);
    row = 1;
  }
  lines.forEach((l, i) => {
    ctx.fillStyle = l.startsWith('[error]') ? '#f87171' : l.startsWith('[warn]') ? '#facc15' : '#9fdc8a';
    ctx.fillText(l.slice(0, 96), 12, 24 + (row + i) * 17);
  });
  if (!lines.length) {
    ctx.fillStyle = '#5b7a52';
    ctx.fillText('Aguardando executável…', 12, 24);
  }
  gpuPresenter?.requestPresent();
}

/** Info entregue ao sink de Present plugável (ex.: renderer D3D11) a cada present(). */
export interface FramePresentInfo {
  hwnd: number;
  title: string;
  width: number;
  height: number;
  /** Canvas offscreen da janela guest, com o frame já desenhado pela superfície. */
  canvas: HTMLCanvasElement;
  surface: Win32Surface;
}

/**
 * Sink de Present do integrador. Retornar `true` = o sink assumiu a composição
 * do frame (host NÃO faz o drawImage padrão); `false`/`void` (ou sink ausente)
 * = composição padrão: só a janela principal é desenhada no #screen.
 */
export type FramePresentSink = (info: FramePresentInfo) => boolean | void;

interface FrameWindowEntry {
  hwnd: number;
  canvas: HTMLCanvasElement;
  ctx2d: CanvasRenderingContext2D | null;
  surface: Win32Surface;
  title: string;
  visible: boolean;
  dirty: boolean;
  destroyed: boolean;
  seq: number;
}

const clampWinSize = (v: number): number =>
  Math.min(4096, Math.max(1, Math.floor(Number.isFinite(v) ? v : 1)));
const fin = (v: number): number => (Number.isFinite(v) ? v : 0);

/**
 * Host visual concreto do frame: cada janela guest ganha um <canvas> offscreen
 * e a janela "principal" (visível de maior área; empate = criada primeiro) é
 * composta sobre o #screen no present(). Sem janela visível, o #screen volta
 * ao console (drawConsole) no tamanho padrão capturado na construção.
 */
export class CanvasWin32Host implements Win32Host {
  private readonly target: HTMLCanvasElement;
  private readonly targetCtx: CanvasRenderingContext2D | null;
  private readonly defaultWidth: number;
  private readonly defaultHeight: number;
  private readonly logFn: (level: string, msg: string) => void;
  private readonly onNoVisibleWindow: () => void;
  private readonly windows = new Map<number, FrameWindowEntry>();
  private seq = 0;
  private presentSink: FramePresentSink | null = null;
  private d3dFrameActive = false;

  constructor(opts: {
    target: HTMLCanvasElement;
    targetCtx: CanvasRenderingContext2D | null;
    log: (level: string, msg: string) => void;
    onNoVisibleWindow: () => void;
  }) {
    this.target = opts.target;
    this.targetCtx = opts.targetCtx;
    this.defaultWidth = opts.target.width || 640;
    this.defaultHeight = opts.target.height || 400;
    this.logFn = opts.log;
    this.onNoVisibleWindow = opts.onNoVisibleWindow;
  }

  /** Pluga/despluga o sink de Present (ex.: onPresentFrame do renderer D3D11). */
  setPresentSink(sink: FramePresentSink | null): void { this.presentSink = sink; }
  getPresentSink(): FramePresentSink | null { return this.presentSink; }

  hasVisibleWindow(): boolean { return this.principal() !== null; }
  principalHwnd(): number | null { return this.principal()?.hwnd ?? null; }
  hasD3D11Frame(): boolean { return this.d3dFrameActive; }

  /**
   * Sink do renderer D3D11 por software (runtime chama via host.presentD3D11Frame):
   * desenha o frame RGBA direto no canvas do jogo e assume a tela (o console
   * não redesenha por cima enquanto houver frame D3D ativo). Retorna true se
   * apresentou; false deixa o runtime só logar nos stats.
   */
  presentD3D11Frame(rgba: Uint8ClampedArray, width: number, height: number): boolean {
    try {
      if (!this.targetCtx || width <= 0 || height <= 0 || rgba.length < width * height * 4) return false;
      if (this.target.width !== width || this.target.height !== height) {
        this.target.width = width;
        this.target.height = height;
      }
      // Caminho GPU preferido: FramePresenter (WebGPU/Vulkan → WebGL2/D3D11 →
      // Canvas2D) apresenta o RGBA direto na camada #gpu.
      kickPresenterInit();
      const gpuAccepted = (() => { try { return getPresenter().present(rgba, width, height); } catch { return false; } })();
      if (gpuAccepted && getPresenter().info().backend !== 'none') {
        this.d3dFrameActive = true;
        const mirror = document.getElementById('gpu-mirror');
        if (mirror) mirror.style.display = 'none';
        return true;
      }
      this.targetCtx.putImageData(new ImageData(rgba, width, height), 0, 0);
      this.d3dFrameActive = true;
      gpuPresenter?.requestPresent();
      return true;
    } catch (err) {
      this.logFn('warn', `[win32-host] presentD3D11Frame falhou: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  log(level: 'info' | 'warn' | 'error' | 'api' | 'ok', message: string): void {
    this.logFn(level, message);
  }

  createWindowSurface(win: Win32Window): Win32Surface | null {
    try {
      const prev = this.principal()?.hwnd ?? null;
      const old = this.windows.get(win.hwnd);
      const replaced = old !== undefined;
      if (old) this.release(old);
      const off = document.createElement('canvas');
      off.width = clampWinSize(win.width);
      off.height = clampWinSize(win.height);
      const entry: FrameWindowEntry = {
        hwnd: win.hwnd,
        canvas: off,
        ctx2d: off.getContext('2d'),
        surface: undefined as unknown as Win32Surface,
        title: win.title ?? '',
        visible: !!win.visible,
        dirty: true,
        destroyed: false,
        seq: ++this.seq,
      };
      const surface: Win32Surface = {
        width: off.width,
        height: off.height,
        clear: (color: string): void => {
          if (entry.destroyed || !entry.ctx2d) return;
          entry.ctx2d.fillStyle = color || '#000000';
          entry.ctx2d.fillRect(0, 0, entry.canvas.width, entry.canvas.height);
        },
        fillRect: (x: number, y: number, w: number, h: number, color: string): void => {
          if (entry.destroyed || !entry.ctx2d) return;
          entry.ctx2d.fillStyle = color;
          entry.ctx2d.fillRect(fin(x), fin(y), Math.max(0, fin(w)), Math.max(0, fin(h)));
        },
        textOut: (x: number, y: number, text: string, color: string, font: string): void => {
          if (entry.destroyed || !entry.ctx2d) return;
          if (font) entry.ctx2d.font = font;
          entry.ctx2d.fillStyle = color || '#000000';
          entry.ctx2d.textBaseline = 'top';
          entry.ctx2d.fillText(String(text ?? ''), fin(x), fin(y));
        },
        drawRect: (x: number, y: number, w: number, h: number, color: string): void => {
          if (entry.destroyed || !entry.ctx2d) return;
          entry.ctx2d.strokeStyle = color;
          entry.ctx2d.lineWidth = 1;
          entry.ctx2d.strokeRect(fin(x), fin(y), Math.max(0, fin(w)), Math.max(0, fin(h)));
        },
        present: (): void => this.present(entry),
      };
      entry.surface = surface;
      this.windows.set(win.hwnd, entry);
      const changed = this.syncPrincipal(prev);
      if (!changed && replaced && this.principal() === entry) this.composite(entry);
      return surface;
    } catch (err) {
      this.logFn('warn', `[win32-host] Falha ao criar superfície da janela hwnd=${win.hwnd}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  updateWindowSurface(hwnd: number, win: Win32Window): void {
    const entry = this.windows.get(hwnd);
    if (!entry || entry.destroyed) return;
    const prev = this.principal()?.hwnd ?? null;
    entry.visible = !!win.visible;
    const title = win.title ?? '';
    if (title !== entry.title) {
      entry.title = title;
      this.logFn('info', `[win32-host] janela 0x${(hwnd >>> 0).toString(16)} título: "${title}"`);
    }
    const w = clampWinSize(win.width);
    const h = clampWinSize(win.height);
    const resized = w !== entry.canvas.width || h !== entry.canvas.height;
    if (resized) this.resizePreserving(entry, w, h);
    entry.surface.width = entry.canvas.width;
    entry.surface.height = entry.canvas.height;
    const changed = this.syncPrincipal(prev);
    if (!changed && resized && this.principal() === entry) this.composite(entry);
  }

  destroyWindowSurface(hwnd: number): void {
    const entry = this.windows.get(hwnd);
    if (!entry) return;
    const prev = this.principal()?.hwnd ?? null;
    this.release(entry);
    this.syncPrincipal(prev);
  }

  /** Nova carga (PE/retro): libera as superfícies da sessão anterior e volta ao console. */
  reset(): void {
    this.d3dFrameActive = false;
    presenter?.reset();
    const prev = this.principal()?.hwnd ?? null;
    for (const e of [...this.windows.values()]) this.release(e);
    this.syncPrincipal(prev);
  }

  private principal(): FrameWindowEntry | null {
    let best: FrameWindowEntry | null = null;
    for (const e of this.windows.values()) {
      if (e.destroyed || !e.visible) continue;
      // Comparação estrita: em empate de área vence a primeira criada (ordem do Map).
      if (!best || e.canvas.width * e.canvas.height > best.canvas.width * best.canvas.height) best = e;
    }
    return best;
  }

  private present(entry: FrameWindowEntry): void {
    if (entry.destroyed) return;
    entry.dirty = true;
    if (this.presentSink) {
      let handled = false;
      try {
        handled = this.presentSink({
          hwnd: entry.hwnd,
          title: entry.title,
          width: entry.canvas.width,
          height: entry.canvas.height,
          canvas: entry.canvas,
          surface: entry.surface,
        }) === true;
      } catch (err) {
        this.logFn('warn', `[win32-host] Sink de Present lançou (${err instanceof Error ? err.message : String(err)}); usando composição padrão.`);
      }
      if (handled) { entry.dirty = false; return; }
    }
    // Padrão: só a principal compõe no #screen; as demais ficam só marcadas dirty.
    if (this.principal() === entry) this.composite(entry);
  }

  /** Desenha o offscreen da principal sobre o #screen (1:1, sem escala de DPR). */
  private composite(entry: FrameWindowEntry): void {
    if (!this.targetCtx || entry.destroyed) return;
    if (this.target.width !== entry.canvas.width || this.target.height !== entry.canvas.height) {
      this.target.width = entry.canvas.width;
      this.target.height = entry.canvas.height;
    }
    this.targetCtx.fillStyle = '#05080a';
    this.targetCtx.fillRect(0, 0, this.target.width, this.target.height);
    try { this.targetCtx.drawImage(entry.canvas, 0, 0); } catch { /* offscreen vazio: mantém o fundo */ }
    entry.dirty = false;
    // Frame GDI volta a ser a fonte: reexibe o mirror (se GPU) e esconde o #gpu D3D11.
    try { getPresenter().reset(); } catch { /* presenter ainda não criado */ }
    gpuPresenter?.requestPresent();
  }

  /** Reage à troca de principal: compõe a nova, ou restaura o console se não há visível. Retorna se trocou. */
  private syncPrincipal(prevHwnd: number | null): boolean {
    const now = this.principal();
    const nowHwnd = now?.hwnd ?? null;
    if (nowHwnd === prevHwnd) return false;
    if (now) {
      this.composite(now);
    } else {
      if (this.target.width !== this.defaultWidth || this.target.height !== this.defaultHeight) {
        this.target.width = this.defaultWidth;
        this.target.height = this.defaultHeight;
      }
      this.onNoVisibleWindow();
    }
    return true;
  }

  private resizePreserving(entry: FrameWindowEntry, w: number, h: number): void {
    const old = entry.canvas;
    let copy: HTMLCanvasElement | null = null;
    if (entry.ctx2d && old.width > 0 && old.height > 0) {
      copy = document.createElement('canvas');
      copy.width = old.width;
      copy.height = old.height;
      try { copy.getContext('2d')?.drawImage(old, 0, 0); } catch { copy = null; }
    }
    old.width = w; // redimensionar limpa o bitmap; o conteúdo volta pela cópia abaixo
    old.height = h;
    entry.ctx2d = old.getContext('2d');
    if (copy) {
      try { entry.ctx2d?.drawImage(copy, 0, 0); } catch { /* conteúdo perdido: guest repinta */ }
    }
  }

  private release(entry: FrameWindowEntry): void {
    entry.destroyed = true;
    entry.dirty = false;
    if (this.windows.get(entry.hwnd) === entry) this.windows.delete(entry.hwnd);
    try { entry.canvas.width = 1; entry.canvas.height = 1; } catch { /* já liberada */ }
    entry.ctx2d = null;
  }
}

/**
 * Host visual do frame (singleton). O integrador pode plugar o sink de Present
 * do renderer aqui, ex.: `getFrameHost().setPresentSink((info) => renderer.onPresentFrame(info))`.
 */
export function getFrameHost(): CanvasWin32Host {
  frameHost ??= new CanvasWin32Host({
    target: canvas,
    targetCtx: ctx,
    log: (level, msg) => log(level, msg),
    onNoVisibleWindow: () => drawConsole(),
  });
  return frameHost;
}

/** Fingerprint do exe principal (nome+tamanhos+amostra) p/ a chave de save do guest. */
let exeFingerprint = '';
function fingerprintExe(bytes: ArrayBuffer, name: string): string {
  const u8 = new Uint8Array(bytes);
  const n = Math.min(u8.length, 65536);
  let h = 0x811c9dc5;
  for (let i = 0; i < n; i++) {
    h ^= u8[i];
    h = Math.imul(h, 0x01000193);
  }
  return `${name.toLowerCase()}:${u8.length}:${(h >>> 0).toString(16)}`;
}

/** Persistência do VFS do guest (§6): snapshot delta em localStorage por executável (hash, não só basename). */
function guestVfsStorageKey(): string {
  const fp = exeFingerprint || (runtime?.loadedFileName || 'program.exe').toLowerCase();
  return `vessieos_guestvfs_v2:${fp.replace(/[^\w.\-:]+/g, '_')}`;
}
function saveGuestVfs(): void {
  if (!runtime || mode !== 'pe') return;
  try {
    const snap = runtime.snapshotGuestVfs();
    localStorage.setItem(guestVfsStorageKey(), JSON.stringify(snap));
    if (snap.skipped > 0) log('warn', `[VFS] save do guest: ${snap.skipped} arquivo(s) ignorado(s) por teto (200 entradas / 2MiB b64 / 1MiB por arquivo).`);
  } catch { /* quota/formato: save é best-effort, nunca derruba o guest */ }
}
function restoreGuestVfs(): void {
  if (!runtime || mode !== 'pe') return;
  try {
    const raw = localStorage.getItem(guestVfsStorageKey());
    if (!raw) return;
    runtime.restoreGuestVfs(JSON.parse(raw) as unknown);
  } catch { /* snapshot inválido/corrompido: segue com o mount fresco */ }
}

function stopLoop(reason = 'Parado pelo host'): void {
  loadSeq++;
  setStage(null);
  running = false;
  if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
  try { sessao?.parar(); } catch { /* ignore */ }
  saveGuestVfs();
  post('emu:state', { state: 'stopped', reason });
}
function regsPayload(): unknown {
  const snap = engine?.getSnapshot();
  return snap ? { regs: snap.regs, eip: snap.eip, eflags: snap.eflags, steps: snap.steps, faults: snap.faults, halted: snap.halted } : null;
}
function readMem(addr: number, len: number): number[] {
  try {
    const sp = engine?.addressSpace as unknown as { readBytes?: (va: number, n: number) => Uint8Array } | null;
    const bytes = sp?.readBytes?.(addr, len);
    return bytes ? Array.from(bytes) : [];
  } catch {
    return [];
  }
}
function sectionList(loaded: unknown): { name: string; va: number; size: number }[] {
  const img = (loaded as { image?: { mappedSections?: unknown[] } } | null)?.image;
  const secs = img?.mappedSections ?? (loaded as { sections?: unknown[] } | null)?.sections ?? [];
  return (secs as Record<string, unknown>[]).map((s) => ({
    name: String(s.name ?? '?'),
    va: Number(s.va ?? s.virtualAddress ?? 0),
    size: Number(s.virtualSize ?? s.size ?? 0),
  }));
}

/**
 * Remove o prefixo comum (raiz do picker, ex.: `Game/`) de principal + secundários:
 * o VFS do Win32Runtime casa path completo ou basename, então `Game/FAP_Data/x`
 * viraria só basename; sem a raiz, `FAP_Data/x` casa o CreateFile relativo do guest.
 */
function relativeMountNames(mainName: string, secondaryNames: string[]): { main: string; secondary: string[] } {
  const norm = (n: string) => n.replace(/\\/g, '/').replace(/^\/+/, '');
  const partsList = [mainName, ...secondaryNames].map((n) => norm(n).split('/').filter(Boolean));
  let common = 0;
  for (;;) {
    const seg = partsList[0]?.[common];
    // Só diretórios: nunca consome o último componente (nome do arquivo) de nenhum nome.
    if (seg === undefined || !partsList.every((p) => common < p.length - 1 && p[common] === seg)) break;
    common++;
  }
  const strip = (parts: string[]): string => parts.slice(common).join('/') || parts[parts.length - 1] || 'program.exe';
  return { main: strip(partsList[0] ?? []), secondary: partsList.slice(1).map(strip) };
}

/**
 * Monta principal + secundários no VFS do runtime ANTES de install()/run (mesma
 * ordem de engine/execution/execute-pe.ts), para CreateFile/LoadLibrary do guest
 * acharem UnityPlayer.dll/GameAssembly.dll/baselib e os assets *_Data. Falha aqui
 * não derruba a carga: loga warn e segue sem os extras (comportamento anterior).
 * Retorna quantos secundários foram montados.
 */
function montarSecundariosPe(
  rt: Win32Runtime,
  bytes: ArrayBuffer,
  name: string,
  secondary: { name: string; bytes: ArrayBuffer }[],
): number {
  const valid = secondary.filter((s) => Boolean(s?.name) && Boolean(s?.bytes));
  const rel = relativeMountNames(name, valid.map((s) => s.name));
  try {
    rt.mountFiles(
      [
        { name: rel.main, data: new Uint8Array(bytes) },
        ...valid.map((s, i) => ({ name: rel.secondary[i] ?? s.name, data: new Uint8Array(s.bytes) })),
      ],
      rel.main,
    );
  } catch (err) {
    log('warn', `Falha ao montar arquivos da pasta no VFS: ${err instanceof Error ? err.message : String(err)} — seguindo sem os ${valid.length} secundário(s).`);
    return 0;
  }
  if (valid.length) {
    const mounted = new Set([rel.main, ...rel.secondary].map((n) => n.split('/').pop()?.toLowerCase()));
    const unityKeys = ['unityplayer.dll', 'gameassembly.dll', 'baselib.dll'].filter((k) => mounted.has(k));
    log('info', `[VFS] ${valid.length + 1} arquivo(s) montado(s) no runtime Win32 antes do run (principal: ${rel.main})${unityKeys.length ? `; chaves Unity presentes: ${unityKeys.join(', ')}` : ''}.`);
  }
  return valid.length;
}

async function loadPe(bytes: ArrayBuffer, name: string, secondary: { name: string; bytes: ArrayBuffer }[]): Promise<void> {
  const seq = ++loadSeq;
  exeFingerprint = fingerprintExe(bytes, name);
  mode = 'pe';
  getFrameHost().reset(); // sessão anterior: libera offscreens e volta o #screen ao console
  setStage(`Carregando… ${name}`, 'preparing');
  await yieldToHost();
  if (seq !== loadSeq) return;
  // registrarComandosPadrao:false — a UI nunca chama banco/farm/comandos da engine
  // (só custo de construção por carga); a sessão retro tem SessaoRetroTick própria.
  const { EmulatorEngine } = await import('../../Web Assembly/Biblioteca/engine/emulator');
  if (seq !== loadSeq) return;
  // Download do chunk Win32 em paralelo ao parse síncrono do PE (sem waterfall).
  const win32Import = import('../../Web Assembly/Biblioteca/engine/win32');
  engine = new EmulatorEngine({ maxStepsPerRun: SLICE_STEPS, recovery: true, maxRunMs: SLICE_MS * 2, registrarComandosPadrao: false });
  engine.onLog((level, msg) => log(String(level), msg));
  sessao = null;
  setStage(`Carregando… analisando PE ${name}`, 'parsing-headers');
  await yieldToHost();
  if (seq !== loadSeq) return;
  const startedAt = performance.now();
  // loadPE é síncrono (parse+mapa+imports): durante ele o frame não posta
  // nada — quem vigia travamento é o watchdog de SILÊNCIO no pai (sessao.ts),
  // que conhece este estágio. Sucesso nunca é rejeitado por relógio decorrido.
  const loaded = engine.loadPE(bytes, name) as unknown as {
    entryPointVa?: number; imageBase?: number;
    image?: { entryPoint?: number; imageBase?: number; mappedSections?: unknown[] };
  };
  if (seq !== loadSeq) return;
  const parseMs = performance.now() - startedAt;
  if (parseMs > LOAD_SLOW_MS) {
    log('warn', `Análise síncrona de ${name} levou ${Math.round(parseMs / 1000)}s, mas concluída — seguindo para o runtime.`);
  }
  setStage(`Carregando… ${name}: instalando runtime Win32${secondary.length ? ` + montando ${secondary.length} arquivo(s) da pasta` : ''}`, 'installing-runtime');
  await yieldToHost();
  if (seq !== loadSeq) return;
  const { Win32Runtime } = await win32Import;
  if (seq !== loadSeq) return;
  runtime = new Win32Runtime(engine, getFrameHost());
  // Secundários montados no VFS antes do install/run: CreateFile do guest enxerga
  // as DLLs vizinhas e os assets *_Data (antes eram só contados/logados).
  const secondaryMounted = montarSecundariosPe(runtime, bytes, name, secondary);
  restoreGuestVfs();
  const okInstall = await runtime.installFatiado(yieldToHost, () => seq !== loadSeq, SLICE_MS);
  if (!okInstall || seq !== loadSeq) return;
  setStage(null);
  drawConsole();
  const entryPointVa = loaded?.image?.entryPoint ?? loaded?.entryPointVa ?? 0;
  post('emu:loaded', {
    kind: 'pe', name,
    entryPointVa,
    imageBase: loaded?.image?.imageBase ?? loaded?.imageBase ?? 0,
    sections: sectionList(loaded),
    secondaryCount: secondary.length,
    secondaryMounted,
  });
  log('ok', `${name} carregado na engine (entry 0x${entryPointVa.toString(16).toUpperCase()})${secondary.length ? ` · ${secondary.length} arquivo(s) secundário(s) da pasta recebidos, ${secondaryMounted} montado(s) no VFS` : ''}.`);
}

async function loadRetro(bytes: ArrayBuffer, name: string, secondary: { name: string; bytes: ArrayBuffer }[] = []): Promise<void> {
  const seq = ++loadSeq;
  mode = 'retro';
  getFrameHost().reset(); // superfícies PE da sessão anterior não podem ficar sobre o canvas do retro
  setStage(`Carregando… ${name}`);
  await yieldToHost();
  if (seq !== loadSeq) return;
  engine = null; runtime = null;
  try { sessao?.parar(); } catch { /* sessão anterior: não deixar o guest velho agendado */ }
  const { SessaoRetroTick } = await import('../../Web Assembly/Biblioteca/engine/comandos/retrotick');
  if (seq !== loadSeq) return;
  sessao = new SessaoRetroTick();
  // Arquivos extras da pasta: SessaoRetroTick.carregar() não tem parâmetro para
  // eles, mas o Emulator exposto por obterEmulator() tem `additionalFiles`
  // (Map público, consumido pelo file-manager/DLL loader do núcleo e NÃO limpo
  // no load — que só acrescenta o exe principal). Montar antes do carregar()
  // faz o pré-load de DLLs importadas e o CreateFile do guest os encontrarem;
  // as chaves ficam com a raiz do picker, que o match canônico do núcleo aceita.
  let secondaryMounted = 0;
  if (secondary.length) {
    try {
      const additional = sessao.obterEmulator().additionalFiles;
      for (const s of secondary) {
        if (!s?.name || !s?.bytes) continue;
        additional.set(s.name, s.bytes);
        secondaryMounted++;
      }
      log('info', `[VFS] ${secondaryMounted} arquivo(s) secundário(s) montado(s) em additionalFiles do RetroTick antes do run.`);
    } catch (err) {
      log('warn', `Falha ao montar arquivos da pasta no RetroTick: ${err instanceof Error ? err.message : String(err)} — seguindo sem os ${secondary.length} secundário(s).`);
      secondaryMounted = 0;
    }
  }
  const estado = await Promise.race([
    sessao.carregar(bytes, canvas, name),
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Tempo limite ao carregar no núcleo RetroTick (executável inválido ou travado)')), 6000)),
  ]);
  if (seq !== loadSeq) return;
  setStage(null);
  post('emu:loaded', { kind: 'retro', name, estado, sections: [], entryPointVa: 0, imageBase: 0, secondaryCount: secondary.length, secondaryMounted });
  log('ok', `${name} carregado no núcleo RetroTick (${estado.apisRegistradas} APIs)${secondary.length ? ` · ${secondaryMounted}/${secondary.length} arquivo(s) secundário(s) montado(s)` : ''}.`);
  running = true;
  const loop = () => {
    if (!running || !sessao) return;
    if (document.hidden) { timer = window.setTimeout(loop, 250); return; }
    let r: ReturnType<SessaoRetroTick['tick']>;
    try {
      r = sessao.tick(120);
    } catch (err) {
      // Tick posterior ao primeiro também vira estado terminal nomeado.
      running = false;
      const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      log('error', `[RETRO] tick falhou: ${msg}`);
      post('emu:state', { state: 'stopped', reason: msg });
      return;
    }
    gpuPresenter?.requestPresent();
    post('emu:retro-state', { estado: r.estado, ticks: r.ticks });
    if (r.estado.halted) {
      running = false;
      post('emu:state', { state: 'stopped', reason: 'halted' });
      return;
    }
    timer = window.setTimeout(loop, 50);
  };
  loop();
}

function runPeLoop(): void {
  if (!engine || running) return;
  running = true;
  let lastRegsAt = 0;
  let lastPerfAt = 0;
  let lastSleepBeat = 0;
  let chunkSteps = Math.min(2_000, SLICE_STEPS); // aprendido entre fatias pela vazão medida
  const loop = () => {
    if (!running || !engine) return;
    // BOOT-17: aba oculta pausa (timers estrangulam; não girar à toa).
    if (document.hidden) { timer = window.setTimeout(loop, 250); return; }
    // BOOT-20/23: gate de sono (Sleep/GetMessage) — nenhuma fatia até expirar.
    const sleepUntil = runtime?.sleepUntilMs ?? 0;
    const nowGate = performance.now();
    if (sleepUntil > nowGate) {
      if (!Number.isFinite(sleepUntil)) {
        // Sleep(INFINITE) na principal: threads guest seguem em fatias curtas.
        try { runtime?.threadScheduler?.runPending(engine, SLICE_STEPS, { maxThreads: 2, sliceMs: SLICE_MS }); } catch { /* scheduler reporta */ }
        timer = window.setTimeout(loop, 50);
      } else {
        // Guest dormindo é saudável: heartbeat p/ o pai não matar por silêncio.
        if (nowGate - lastSleepBeat >= 2000) {
          lastSleepBeat = nowGate;
          post('emu:heartbeat', { state: 'sleeping' });
        }
        timer = window.setTimeout(loop, Math.min(50, Math.max(1, sleepUntil - nowGate)));
      }
      return;
    }
    try {
    const sliceStart = performance.now();
    // Fatia por orçamento de TEMPO (com teto de steps): sub-chamadas de
    // run(chunk) até o deadline; chunk recalibra pela vazão steps/ms.
    const deadline = sliceStart + SLICE_MS;
    let executed = 0;
    let reason: { kind: string; message?: string; eip?: number } = { kind: 'running' };
    do {
      const budget = Math.min(chunkSteps, SLICE_STEPS - executed);
      if (budget <= 0) break;
      const t0 = performance.now();
      reason = engine.run(budget) as typeof reason;
      executed += budget;
      const dt = Math.max(1, performance.now() - t0);
      if (reason.kind === 'step_limit' || reason.kind === 'running') {
        const estimada = Math.floor((budget * SLICE_MS) / dt * 0.9);
        chunkSteps = Math.min(SLICE_STEPS, Math.max(CHUNK_MIN, estimada));
      }
    } while (
      (reason.kind === 'running' || reason.kind === 'step_limit')
      && executed < SLICE_STEPS && performance.now() < deadline
    );
    const terminal = reason.kind !== 'running' && reason.kind !== 'step_limit';
    const now = performance.now();
    if (terminal || now - lastRegsAt >= REGS_INTERVAL_MS) {
      lastRegsAt = now;
      post('emu:regs', regsPayload());
      if (now - lastPerfAt >= 500) {
        lastPerfAt = now;
        try {
          const present = presenter?.info();
          const stats = { ...(runtime?.rendererStatsFn?.() ?? {}), present };
          post('emu:perf', {
            renderer: `D3D11 software + ${present?.backend && present.backend !== 'none' ? present.backend : 'canvas2d'}`,
            stats,
          });
        } catch { /* stats são diagnóstico best-effort */ }
      }
    }
    if (terminal) {
      running = false;
      saveGuestVfs();
      const msg = reason.kind === 'halted' ? `halted: ${reason.message ?? ''}` : `${reason.kind}: ${reason.message ?? ''}`;
      post('emu:state', {
        state: 'stopped', reason: msg,
        exitCode: (runtime as unknown as { processExitCode?: number | null } | null)?.processExitCode ?? null,
      });
      return;
    }
    // BOOT-16: ritmo por parede — descansa o restante do orçamento da fatia
    // (antes: setTimeout 0 = núcleo a 100% mesmo com guest ocioso).
    const elapsed = performance.now() - sliceStart;
    const restMs = Math.max(0, Math.min(50, SLICE_MS - elapsed));
    timer = window.setTimeout(loop, restMs);
    } catch (err) {
      // BOOT-10: erro em qualquer fatia (não só na 1ª) vira terminal nomeado.
      running = false;
      timer = undefined;
      const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      log('error', `[PE] loop falhou: ${msg}`);
      saveGuestVfs();
      post('emu:state', { state: 'stopped', reason: msg });
    }
  };
  loop();
}

/**
 * Input do usuário -> guest PE (antes: nenhum listener; o guest não recebia
 * teclado/mouse). Encaminha WM_KEYDOWN/WM_UP/WM_CHAR e mensagens de botão do
 * mouse para a janela principal via runtime.postMessage (mesma fila do
 * PostMessage do guest), mantém cursorPos/keysDown do runtime atualizados
 * para GetCursorPos/GetAsyncKeyState e foca o canvas no clique. Modo retro
 * não é encaminhado aqui (SessaoRetroTick tem fila própria sem hwnd público).
 */
function installGuestInput(): void {
  canvas.tabIndex = 0;
  canvas.style.outline = 'none';
  const WM_KEYDOWN = 0x0100;
  const WM_KEYUP = 0x0101;
  const WM_CHAR = 0x0102;
  const WM_LBUTTONDOWN = 0x0201;
  const WM_LBUTTONUP = 0x0202;
  const WM_MOUSEMOVE = 0x0200;
  const vkOf = (e: KeyboardEvent): number => {
    const k = e.key;
    if (k.length === 1) {
      const c = k.toUpperCase().charCodeAt(0);
      if ((c >= 65 && c <= 90) || (c >= 48 && c <= 57)) return c;
    }
    const map: Record<string, number> = {
      ArrowUp: 0x26, ArrowDown: 0x28, ArrowLeft: 0x25, ArrowRight: 0x27,
      ' ': 0x20, Enter: 0x0d, Escape: 0x1b, Backspace: 0x08, Tab: 0x09,
      Shift: e.code === 'ShiftRight' ? 0xa1 : 0xa0,
      Control: e.code === 'ControlRight' ? 0xa3 : 0xa2,
      Alt: e.code === 'AltRight' ? 0xa5 : 0xa4,
    };
    if (map[k] !== undefined) return map[k];
    const fm = /^F(\d{1,2})$/.exec(k);
    if (fm) return 0x70 + (Number(fm[1]) - 1);
    return 0;
  };
  const destino = (): number => (frameHost?.principalHwnd() ?? 0) >>> 0;
  const packPos = (e: MouseEvent): number => {
    const r = canvas.getBoundingClientRect();
    const sx = r.width > 0 ? canvas.width / r.width : 1;
    const sy = r.height > 0 ? canvas.height / r.height : 1;
    const x = Math.round((e.clientX - r.left) * sx);
    const y = Math.round((e.clientY - r.top) * sy);
    if (runtime) runtime.cursorPos = { x, y };
    return (((y & 0xffff) << 16) | (x & 0xffff)) >>> 0;
  };
  // Scancodes Set 1 p/ o modo retro (DOS/Win16): {code, ext} — ext = prefixo E0.
  const SCAN1: Record<string, { code: number; ext?: boolean }> = {
    Escape: { code: 0x01 }, Digit1: { code: 0x02 }, Digit2: { code: 0x03 }, Digit3: { code: 0x04 }, Digit4: { code: 0x05 },
    Digit5: { code: 0x06 }, Digit6: { code: 0x07 }, Digit7: { code: 0x08 }, Digit8: { code: 0x09 }, Digit9: { code: 0x0a },
    Digit0: { code: 0x0b }, Minus: { code: 0x0c }, Equal: { code: 0x0d }, Backspace: { code: 0x0e }, Tab: { code: 0x0f },
    KeyQ: { code: 0x10 }, KeyW: { code: 0x11 }, KeyE: { code: 0x12 }, KeyR: { code: 0x13 }, KeyT: { code: 0x14 },
    KeyY: { code: 0x15 }, KeyU: { code: 0x16 }, KeyI: { code: 0x17 }, KeyO: { code: 0x18 }, KeyP: { code: 0x19 },
    BracketLeft: { code: 0x1a }, BracketRight: { code: 0x1b }, Enter: { code: 0x1c }, ControlLeft: { code: 0x1d },
    KeyA: { code: 0x1e }, KeyS: { code: 0x1f }, KeyD: { code: 0x20 }, KeyF: { code: 0x21 }, KeyG: { code: 0x22 },
    KeyH: { code: 0x23 }, KeyJ: { code: 0x24 }, KeyK: { code: 0x25 }, KeyL: { code: 0x26 }, Semicolon: { code: 0x27 },
    Quote: { code: 0x28 }, Backquote: { code: 0x29 }, ShiftLeft: { code: 0x2a }, Backslash: { code: 0x2b },
    KeyZ: { code: 0x2c }, KeyX: { code: 0x2d }, KeyC: { code: 0x2e }, KeyV: { code: 0x2f }, KeyB: { code: 0x30 },
    KeyN: { code: 0x31 }, KeyM: { code: 0x32 }, Comma: { code: 0x33 }, Period: { code: 0x34 }, Slash: { code: 0x35 },
    ShiftRight: { code: 0x36 }, NumpadMultiply: { code: 0x37 }, AltLeft: { code: 0x38 }, Space: { code: 0x39 },
    CapsLock: { code: 0x3a }, F1: { code: 0x3b }, F2: { code: 0x3c }, F3: { code: 0x3d }, F4: { code: 0x3e },
    F5: { code: 0x3f }, F6: { code: 0x40 }, F7: { code: 0x41 }, F8: { code: 0x42 }, F9: { code: 0x43 }, F10: { code: 0x44 },
    F11: { code: 0x57 }, F12: { code: 0x58 },
    ArrowUp: { code: 0x48, ext: true }, ArrowDown: { code: 0x50, ext: true }, ArrowLeft: { code: 0x4b, ext: true },
    ArrowRight: { code: 0x4d, ext: true }, Home: { code: 0x47, ext: true }, End: { code: 0x4f, ext: true },
    PageUp: { code: 0x49, ext: true }, PageDown: { code: 0x51, ext: true }, Insert: { code: 0x52, ext: true },
    Delete: { code: 0x53, ext: true }, ControlRight: { code: 0x1d, ext: true }, AltRight: { code: 0x38, ext: true },
  };
  const retroKey = (e: KeyboardEvent, down: boolean): boolean => {
    if (mode !== 'retro' || !sessao) return false;
    const ent = SCAN1[e.code];
    if (!ent) return false;
    if (ent.ext) sessao.injectKey(0xe0);
    sessao.injectKey(down ? ent.code : ent.code | 0x80, down && e.key.length === 1 ? e.key.charCodeAt(0) : undefined);
    e.preventDefault();
    return true;
  };
  const retroMouse = (e: MouseEvent, type: 'move' | 'down' | 'up'): boolean => {
    if (mode !== 'retro' || !sessao) return false;
    const r = canvas.getBoundingClientRect();
    const px = r.width > 0 ? Math.round((e.clientX - r.left) * (canvas.width / r.width)) : 0;
    const py = r.height > 0 ? Math.round((e.clientY - r.top) * (canvas.height / r.height)) : 0;
    sessao.injectMouse(px, py, e.buttons, type);
    return true;
  };

  canvas.addEventListener('keydown', (e) => {
    if (retroKey(e, true)) return;
    if (!runtime || mode !== 'pe') return;
    const hwnd = destino();
    if (!hwnd) return;
    const vk = vkOf(e);
    if (vk) {
      runtime.keysDown.add(vk);
      runtime.postMessage(hwnd, WM_KEYDOWN, vk, e.repeat ? (1 << 30) : 0);
      if (e.key.length === 1) runtime.postMessage(hwnd, WM_CHAR, e.key.charCodeAt(0), e.repeat ? (1 << 30) : 0);
      e.preventDefault();
    }
  });
  canvas.addEventListener('keyup', (e) => {
    if (retroKey(e, false)) return;
    if (!runtime || mode !== 'pe') return;
    const hwnd = destino();
    const vk = vkOf(e);
    if (vk) runtime.keysDown.delete(vk);
    if (!hwnd || !vk) return;
    runtime.postMessage(hwnd, WM_KEYUP, vk, (1 << 30) | (1 << 31));
  });
  canvas.addEventListener('mousedown', (e) => {
    canvas.focus();
    if (mode === 'retro' && sessao) { sessao.resumeAudio(); retroMouse(e, 'down'); return; }
    if (!runtime || mode !== 'pe') return;
    const hwnd = destino();
    if (!hwnd) return;
    const w = (e.button === 0 ? 0x0001 : 0) | (e.ctrlKey ? 0x08 : 0) | (e.shiftKey ? 0x04 : 0);
    runtime.postMessage(hwnd, WM_LBUTTONDOWN, w, packPos(e));
  });
  canvas.addEventListener('mouseup', (e) => {
    if (retroMouse(e, 'up')) return;
    if (!runtime || mode !== 'pe') return;
    const hwnd = destino();
    if (!hwnd) return;
    runtime.postMessage(hwnd, WM_LBUTTONUP, 0, packPos(e));
  });
  canvas.addEventListener('mousemove', (e) => {
    if (retroMouse(e, 'move')) return;
    packPos(e);
    if (!runtime || mode !== 'pe' || e.buttons === 0) return;
    const hwnd = destino();
    if (!hwnd) return;
    runtime.postMessage(hwnd, WM_MOUSEMOVE, e.buttons & 1 ? 1 : 0, packPos(e));
  });
  canvas.addEventListener('blur', () => { runtime?.keysDown.clear(); });
}
installGuestInput();
window.addEventListener('pagehide', saveGuestVfs);
window.addEventListener('beforeunload', saveGuestVfs);

window.addEventListener('message', (e: MessageEvent) => {
  const d = e.data as {
    token?: string; type?: string;
    bytes?: ArrayBuffer; name?: string;
    secondary?: { name: string; bytes: ArrayBuffer }[];
    addr?: number; len?: number; reqId?: number; mode?: string;
  } | null;
  if (e.origin !== location.origin || e.source !== parent) return;
  if (!d || d.token !== token || typeof d.type !== 'string') return;
  void (async () => {
    try {
      switch (d.type) {
        case 'emu:load-pe':
          log('info', `Carregando ${d.name ?? 'program.exe'} na engine PE…`);
          if (d.bytes) await loadPe(d.bytes, d.name ?? 'program.exe', d.secondary ?? []);
          break;
        case 'emu:load-retro':
          log('info', `Carregando ${d.name ?? 'program.exe'} no núcleo RetroTick…`);
          if (d.bytes) await loadRetro(d.bytes, d.name ?? 'program.exe', d.secondary ?? []);
          break;
        case 'emu:run-pe':
          runPeLoop();
          break;
        case 'emu:step':
          if (engine) { engine.step(); post('emu:regs', regsPayload()); }
          break;
        case 'emu:stop':
          stopLoop();
          break;
        case 'emu:mem-read':
          post('emu:mem', { reqId: d.reqId ?? 0, addr: d.addr ?? 0, bytes: readMem(d.addr ?? 0, Math.min(4096, d.len ?? 256)) });
          break;
        case 'emu:ping':
          // Retry de prontidão: attach/reloadKey do pai re-pergunta até responder.
          post('emu:ready', { caps: { wasm: typeof WebAssembly === 'object', sab: typeof SharedArrayBuffer !== 'undefined' } });
          break;
        case 'emu:render-mode': {
          const m = d.mode;
          if (m === 'auto' || m === 'webgpu' || m === 'webgl2' || m === 'canvas2d') {
            log('info', `[RENDER] modo de apresentação solicitado: ${m}`);
            await getPresenter().setMode(m);
            // Alinha também o espelho 2D (GDI/RetroTick) com o mesmo backend.
            const pref = m === 'webgpu' ? 'vulkan' : m === 'webgl2' ? 'd3d11' : m === 'canvas2d' ? 'software' : 'auto';
            await initGpu(pref);
            post('emu:render-info', { reqId: 0, info: getPresenter().info() });
          }
          break;
        }
        case 'emu:render-info':
          post('emu:render-info', { reqId: d.reqId ?? 0, info: getPresenter().info() });
          break;
        case 'emu:render-capture': {
          // Frame D3D11 direto se houver; senão, o #screen 2D (console/janela/RetroTick).
          let dataUrl = getPresenter().capture();
          if (!dataUrl) {
            try { dataUrl = canvas.toDataURL('image/png'); } catch { dataUrl = null; }
          }
          post('emu:render-capture', { reqId: d.reqId ?? 0, dataUrl });
          break;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      setStage(null);
      running = false;
      if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
      log('error', msg);
      saveGuestVfs();
      post('emu:state', { state: 'stopped', reason: msg });
    }
  })();
});

// FASE 1: erro global do frame sempre vira estado terminal nomeado ao pai —
// nunca overlay/console congelados em silêncio.
let frameFatalReported = false;
function reportFrameFatal(source: string, err: unknown): void {
  if (frameFatalReported) return;
  frameFatalReported = true;
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  try { log('error', `[FRAME] ${source}: ${msg}`); } catch { /* log indisponível */ }
  running = false;
  if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
  try { saveGuestVfs(); } catch { /* save best-effort */ }
  post('emu:state', { state: 'stopped', reason: `[FRAME] ${source}: ${msg}` });
}
window.addEventListener('error', (e) => reportFrameFatal('erro não tratado', e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => reportFrameFatal('promise rejeitada', e.reason));
// Heartbeat em loaded/parado-step: o pai distingue frame vivo de travado.
window.setInterval(() => {
  if (mode === 'pe' && engine && !running) post('emu:heartbeat', { state: 'loaded' });
}, 2000);

drawConsole();
void initGpu();
if (canvasAusente) log('error', '#screen ausente — frame em modo headless (canvas offscreen, sem vídeo).');
post('emu:ready', { caps: { wasm: typeof WebAssembly === 'object', sab: typeof SharedArrayBuffer !== 'undefined' } });
