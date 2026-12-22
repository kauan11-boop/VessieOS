import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Minus, Square, X } from 'lucide-react';
import type { WinState } from '../types';
import { appById } from '../data/apps';

interface Props {
  win: WinState;
  active: boolean;
  onFocus: (appId: string) => void;
  onClose: (appId: string) => void;
  onToggleMin: (appId: string) => void;
  onToggleMax: (appId: string) => void;
  onMove: (appId: string, x: number, y: number, w: number, h: number) => void;
  children: ReactNode;
}

export function WindowFrame({ win, active, onFocus, onClose, onToggleMin, onToggleMax, onMove, children }: Props) {
  const app = appById(win.appId);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: 'move' | 'resize'; sx: number; sy: number; ox: number; oy: number; ow: number; oh: number } | null>(null);
  const dragCleanup = useRef<(() => void) | null>(null);

  // Se a janela desmontar no meio de um arraste, remove os listeners globais.
  useEffect(() => () => { dragCleanup.current?.(); }, []);

  const onPointerDown = useCallback((e: React.PointerEvent, mode: 'move' | 'resize') => {
    if (win.maximized && mode === 'resize') return;
    e.preventDefault();
    onFocus(win.appId);
    drag.current = { mode, sx: e.clientX, sy: e.clientY, ox: win.x, oy: win.y, ow: win.w, oh: win.h };
    const move = (ev: PointerEvent) => {
      const d = drag.current; if (!d) return;
      if (d.mode === 'move') {
        const nx = Math.min(Math.max(d.ox + ev.clientX - d.sx, -win.w + 120), window.innerWidth - 80);
        const ny = Math.min(Math.max(d.oy + ev.clientY - d.sy, 0), window.innerHeight - 90);
        onMove(win.appId, nx, ny, win.w, win.h);
      } else {
        const minWidth = Math.min(300, Math.max(240, window.innerWidth - 16));
        const minHeight = Math.min(200, Math.max(160, window.innerHeight - 70));
        const nw = Math.max(minWidth, d.ow + ev.clientX - d.sx);
        const nh = Math.max(minHeight, d.oh + ev.clientY - d.sy);
        onMove(win.appId, win.x, win.y, Math.min(nw, window.innerWidth - win.x - 8), Math.min(nh, window.innerHeight - win.y - 60));
      }
    };
    const up = () => {
      drag.current = null;
      dragCleanup.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    dragCleanup.current = up;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }, [win, onFocus, onMove]);

  // Game View: título e ícone são os do jogo aberto (handoff do Game Hub).
  const [gameInfo, setGameInfo] = useState<{ name?: string; icon?: string } | null>(null);
  useEffect(() => {
    if (win.appId !== 'gameview') return;
    const read = () => {
      try {
        const j = JSON.parse(localStorage.getItem('vessieos_gameview') || 'null') as { name?: string; icon?: string } | null;
        if (j) setGameInfo(j);
      } catch { /* ignore */ }
    };
    read();
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ name?: string; icon?: string }>).detail;
      if (d) setGameInfo(d);
    };
    window.addEventListener('vessieos:gameview', on);
    return () => window.removeEventListener('vessieos:gameview', on);
  }, [win.appId]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Digitando num campo (console/memória do emulador, buscas): Esc não fecha a janela.
      const t = e.target as HTMLElement | null;
      if (t && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable)) return;
      onClose(win.appId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, win.appId, onClose]);

  if (!app) return null;
  const { Icon } = app;
  const style: React.CSSProperties = win.maximized
    ? { left: 0, top: 0, width: '100%', height: '100%', zIndex: win.z, borderRadius: 0 }
    : { left: win.x, top: win.y, width: win.w, height: win.h, zIndex: win.z };

  return (
    <section
      ref={ref}
      className={`window${active ? ' active' : ''}${win.minimized ? ' minimized' : ''}`}
      style={style}
      aria-label={app.name}
      onPointerDown={() => onFocus(win.appId)}
    >
      <header
        className="window-header"
        onPointerDown={(e) => { if (!(e.target as HTMLElement).closest('.window-controls')) onPointerDown(e, 'move'); }}
        onDoubleClick={() => onToggleMax(win.appId)}
      >
        <div className="window-title">
          {win.appId === 'gameview' && gameInfo?.icon
            ? <span className="win-ico game"><img src={gameInfo.icon} alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} /></span>
            : <span className="win-ico" style={{ background: app.tile }}><Icon size={14} color={app.color} /></span>}
          <span>{win.appId === 'gameview' && gameInfo?.name ? gameInfo.name : app.name}</span>
        </div>
        <div className="window-controls">
          <button aria-label="Minimizar" onClick={(e) => { (e.currentTarget as HTMLElement).blur(); onToggleMin(win.appId); }}><Minus size={14} /></button>
          <button aria-label="Maximizar/restaurar" onClick={() => onToggleMax(win.appId)}><Square size={12} /></button>
          <button className="close" aria-label="Fechar" onClick={() => onClose(win.appId)}><X size={14} /></button>
        </div>
      </header>
      <div className="window-body">{children}</div>
      {!win.maximized && (
        <div className="window-resize" aria-hidden="true" onPointerDown={(e) => onPointerDown(e, 'resize')} />
      )}
    </section>
  );
}
