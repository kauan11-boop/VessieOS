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
import { EmulatorEngine } from '../../Web Assembly/Biblioteca/engine/emulator';
import { Win32Runtime } from '../../Web Assembly/Biblioteca/engine/win32';
import type { Win32Host, Win32Surface, Win32Window } from '../../Web Assembly/Biblioteca/engine/win32/types';
import { SessaoRetroTick } from '../../Web Assembly/Biblioteca/engine/comandos/retrotick';
import { detectarHardware } from '../../Web Assembly/Biblioteca/hw';

const token = new URLSearchParams(location.search).get('k') ?? '';
const screenEl = document.getElementById('screen');
const canvasAusente = !(screenEl instanceof HTMLCanvasElement);
const canvas: HTMLCanvasElement = canvasAusente ? document.createElement('canvas') : screenEl;
if (!canvas.width) canvas.width = 640;
if (!canvas.height) canvas.height = 400;
const ctx = canvas.getContext('2d');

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
/** Mesmo teto do watchdog no pai (sessao.ts): 120s. */
const LOAD_TIMEOUT_MS = 120_000;
/** Fatia síncrona da CPU por macrotarefa — pequena para a aba/pai respirarem entre fatias. */
const hwProfile = detectarHardware();
const SLICE_STEPS = hwProfile.sliceSteps;
/** Orçamento de tempo por fatia (<16,7ms) por tier — o teto de steps é só limitador. */
const SLICE_MS = hwProfile.tier === 'high' ? 16 : hwProfile.tier === 'medium' ? 12 : 8;
const CHUNK_MIN = 256;
const REGS_INTERVAL_MS = 100;
const yieldToHost = (): Promise<void> => new Promise<void>((r) => setTimeout(r, 0));

function setStage(text: string | null): void {
  loadingStage = text;
  if (mode === 'pe' || text) drawConsole();
}

function post(type: string, payload?: unknown): void {
  parent.postMessage({ token, type, payload }, location.origin);
}
function log(level: string, msg: string): void {
  consoleLines.push(`[${level}] ${msg}`);
  if (consoleLines.length > 300) consoleLines.splice(0, consoleLines.length - 300);
  post('emu:log', { level, msg });
  if (mode === 'pe') drawConsole();
}
function drawConsole(): void {
  if (!ctx) return;
  // Janela guest visível tem prioridade: o present() do host já compôs o frame
  // dela no #screen — o console não sobrescreve enquanto houver janela visível.
  if (frameHost?.hasVisibleWindow() || frameHost?.hasD3D11Frame()) return;
  ctx.fillStyle = '#05080a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = '13px Consolas,monospace';
  const lines = consoleLines.slice(-(loadingStage ? 25 : 26));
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
      this.targetCtx.putImageData(new ImageData(rgba, width, height), 0, 0);
      this.d3dFrameActive = true;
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

/** Persistência do VFS do guest (§6): snapshot delta em localStorage por executável. */
function guestVfsStorageKey(): string {
  const base = (runtime?.loadedFileName || 'program.exe').toLowerCase().replace(/[^\w.\-]+/g, '_');
  return `vessieos_guestvfs_v1:${base}`;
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
  mode = 'pe';
  getFrameHost().reset(); // sessão anterior: libera offscreens e volta o #screen ao console
  setStage(`Carregando… ${name}`);
  await yieldToHost();
  if (seq !== loadSeq) return;
  engine = new EmulatorEngine({ maxStepsPerRun: SLICE_STEPS, recovery: true, maxRunMs: SLICE_MS * 2 });
  engine.onLog((level, msg) => log(String(level), msg));
  sessao = null;
  setStage(`Carregando… analisando PE ${name}`);
  await yieldToHost();
  if (seq !== loadSeq) return;
  const startedAt = performance.now();
  // loadPE é síncrono: o teto aqui é por tempo decorrido (o watchdog do pai, em
  // outra thread, é o que dispara a tempo se o frame travar de vez).
  const loaded = engine.loadPE(bytes, name) as unknown as {
    entryPointVa?: number; imageBase?: number;
    image?: { entryPoint?: number; imageBase?: number; mappedSections?: unknown[] };
  };
  if (seq !== loadSeq) return;
  if (performance.now() - startedAt > LOAD_TIMEOUT_MS) {
    const msg = `Tempo limite de carregamento (${Math.round(LOAD_TIMEOUT_MS / 1000)}s) ao analisar ${name} na engine PE — executável grande demais ou travado ao carregar.`;
    setStage(null);
    log('error', msg);
    post('emu:state', { state: 'stopped', reason: msg });
    return;
  }
  setStage(`Carregando… ${name}: instalando runtime Win32${secondary.length ? ` + montando ${secondary.length} arquivo(s) da pasta` : ''}`);
  await yieldToHost();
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
    const r = sessao.tick(120);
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
  let chunkSteps = Math.min(2_000, SLICE_STEPS); // aprendido entre fatias pela vazão medida
  const loop = () => {
    if (!running || !engine) return;
    // Fatia por orçamento de TEMPO (com teto de steps): sub-chamadas de
    // run(chunk) até o deadline; chunk recalibra pela vazão steps/ms.
    const deadline = performance.now() + SLICE_MS;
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
    timer = window.setTimeout(loop, 0);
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
  canvas.addEventListener('keydown', (e) => {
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
    if (!runtime || mode !== 'pe') return;
    const hwnd = destino();
    const vk = vkOf(e);
    if (vk) runtime.keysDown.delete(vk);
    if (!hwnd || !vk) return;
    runtime.postMessage(hwnd, WM_KEYUP, vk, (1 << 30) | (1 << 31));
  });
  canvas.addEventListener('mousedown', (e) => {
    canvas.focus();
    if (!runtime || mode !== 'pe') return;
    const hwnd = destino();
    if (!hwnd) return;
    const w = (e.button === 0 ? 0x0001 : 0) | (e.ctrlKey ? 0x08 : 0) | (e.shiftKey ? 0x04 : 0);
    runtime.postMessage(hwnd, WM_LBUTTONDOWN, w, packPos(e));
  });
  canvas.addEventListener('mouseup', (e) => {
    if (!runtime || mode !== 'pe') return;
    const hwnd = destino();
    if (!hwnd) return;
    runtime.postMessage(hwnd, WM_LBUTTONUP, 0, packPos(e));
  });
  canvas.addEventListener('mousemove', (e) => {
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
    addr?: number; len?: number; reqId?: number;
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

drawConsole();
if (canvasAusente) log('error', '#screen ausente — frame em modo headless (canvas offscreen, sem vídeo).');
post('emu:ready', { caps: { wasm: typeof WebAssembly === 'object', sab: typeof SharedArrayBuffer !== 'undefined' } });
