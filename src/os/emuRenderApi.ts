/**
 * API interna/externa do emulador (render + execução).
 *
 * Interna: o próprio VessieOS usa `window.VessieOS.emu` para controlar o
 * apresentador (escolher WebGPU/Vulkan, WebGL2/D3D11 ou Canvas2D), capturar o
 * frame atual e iniciar um executável a partir de bytes/URL.
 *
 * Externa: outra página/iframe same-origin pode falar via postMessage:
 *   window.postMessage({ type: 'vessie:emu', action: 'set-mode', mode: 'webgpu', reqId: 1 }, origin)
 * Ações: set-mode | info | capture | run-url | open | stop.
 * Resposta: { type: 'vessie:emu:reply', reqId, ok, ... }.
 *
 * Nada aqui simula execução: `runBytes` envia o binário à engine real no
 * frame isolado; `capture` devolve o último frame real ou null.
 */
import { emulatorHost } from '../../Web Assembly/Biblioteca/sessao';
import type { EmuRenderMode } from '../../Web Assembly/Biblioteca/sessao';
import { selecionarBackend } from '../../Web Assembly/Biblioteca/runtime-manager';

export interface EmuRunOptions {
  kind?: 'pe' | 'retro';
  secondary?: { name: string; bytes: ArrayBuffer }[];
}

export interface EmuRunResult {
  ok: boolean;
  name: string;
  backend: string | null;
  arch?: string;
  error?: string;
}

interface EmuApi {
  version: number;
  render: {
    getMode: () => EmuRenderMode;
    setMode: (mode: EmuRenderMode) => void;
    info: () => Record<string, unknown>;
    liveInfo: () => Promise<unknown>;
    capture: () => Promise<string | null>;
  };
  openGameWindow: () => void;
  runBytes: (input: ArrayBuffer | Uint8Array, name: string, opts?: EmuRunOptions) => Promise<EmuRunResult>;
  runFromUrl: (url: string, name?: string, opts?: EmuRunOptions) => Promise<EmuRunResult>;
  stop: () => void;
}

function openGameWindow(): void {
  window.dispatchEvent(new CustomEvent('vessieos:open-app', { detail: { id: 'emugame' } }));
}

let installed = false;

export function installEmuRenderApi(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const w = window as unknown as { VessieOS?: Record<string, unknown> };
  const root = w.VessieOS ?? (w.VessieOS = {});

  const runBytes = async (
    input: ArrayBuffer | Uint8Array,
    name: string,
    opts: EmuRunOptions = {},
  ): Promise<EmuRunResult> => {
    try {
      const bytes: ArrayBuffer = input instanceof Uint8Array
        ? (input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer)
        : input;
      const head = new Uint8Array(bytes.slice(0, 8192));
      const selection = selecionarBackend(head, name);
      const kind = opts.kind ?? selection.hostKind;
      if (!kind) {
        return { ok: false, name, backend: null, error: selection.detection.detail };
      }
      emulatorHost.beginSession();
      openGameWindow();
      emulatorHost.load(kind, bytes, name, opts.secondary ?? []);
      return { ok: true, name, backend: selection.backendId, arch: selection.detection.arch };
    } catch (err) {
      return { ok: false, name, backend: null, error: err instanceof Error ? err.message : String(err) };
    }
  };

  const api: EmuApi = {
    version: 1,
    render: {
      getMode: () => emulatorHost.renderMode,
      setMode: (mode: EmuRenderMode) => emulatorHost.setRenderMode(mode),
      info: () => emulatorHost.getRendererInfo(),
      liveInfo: () => emulatorHost.requestRenderInfo(),
      capture: () => emulatorHost.captureFrame(),
    },
    openGameWindow,
    runBytes,
    async runFromUrl(url: string, name?: string, opts: EmuRunOptions = {}): Promise<EmuRunResult> {
      const label = name ?? (url.split('?')[0].split('/').pop() || 'program.exe');
      try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) return { ok: false, name: label, backend: null, error: `HTTP ${res.status}` };
        return await runBytes(await res.arrayBuffer(), label, opts);
      } catch (err) {
        return { ok: false, name: label, backend: null, error: err instanceof Error ? err.message : String(err) };
      }
    },
    stop: () => emulatorHost.stop(),
  };
  root.emu = api;

  // Ponte externa por postMessage (same-origin apenas).
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.origin !== window.location.origin) return;
    const d = ev.data as {
      type?: string; action?: string; mode?: EmuRenderMode; url?: string; name?: string; reqId?: number;
    } | null;
    if (!d || d.type !== 'vessie:emu' || typeof d.action !== 'string') return;
    const reply = (payload: Record<string, unknown>) => {
      try {
        (ev.source as Window | null)?.postMessage(
          { type: 'vessie:emu:reply', reqId: d.reqId ?? 0, ...payload },
          ev.origin,
        );
      } catch { /* origem fechada */ }
    };
    void (async () => {
      switch (d.action) {
        case 'set-mode':
          if (d.mode) {
            emulatorHost.setRenderMode(d.mode);
            reply({ ok: true, mode: d.mode });
          } else reply({ ok: false, error: 'mode ausente' });
          break;
        case 'info':
          reply({ ok: true, info: emulatorHost.getRendererInfo() });
          break;
        case 'capture':
          reply({ ok: true, dataUrl: await emulatorHost.captureFrame() });
          break;
        case 'open':
          openGameWindow();
          reply({ ok: true });
          break;
        case 'stop':
          emulatorHost.stop();
          reply({ ok: true });
          break;
        case 'run-url':
          if (!d.url) { reply({ ok: false, error: 'url ausente' }); break; }
          reply({ ok: true, result: await api.runFromUrl(d.url, d.name) });
          break;
        default:
          reply({ ok: false, error: `ação desconhecida: ${d.action}` });
      }
    })();
  });
}
