import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { OSNotification, OSSettings } from '../types';

interface Props {
  open: boolean;
  items: OSNotification[];
  settings: OSSettings;
  onClose: () => void;
  onClear: () => void;
  onToggle: (key: keyof OSSettings, value: boolean) => void;
  onVolume: (v: number) => void;
  /** Área de bandeja (TrayPanel) — quando presente, substitui a grade rápida interna. */
  tray?: ReactNode;
}

export function NotificationPanel({ open, items, settings, onClose, onClear }: Props) {
  const asideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open && asideRef.current?.contains(document.activeElement)) {
      (document.activeElement as HTMLElement | null)?.blur();
    }
  }, [open]);
  void settings;
  return (
    <aside ref={asideRef} id="np" className={open ? 'open' : ''} aria-label="Central de notificações" {...(!open ? { inert: true } : {})}>
      <div className="np-head">
        <h3>Central de Notificações</h3>
        <button className="icon-btn" onClick={onClose} aria-label="Fechar"><X size={16} /></button>
      </div>
      <p className="np-hint">Ajustes rápidos ficam no botão <b>^</b> da bandeja, separados das notificações.</p>
      <div className="np-list-head">
        <span>Notificações</span>
        <button onClick={onClear}>Limpar todas</button>
      </div>
      <div className="notif-list">
        {items.length === 0 && <p className="dim-note" style={{ padding: '12px 2px' }}>Nenhuma notificação.</p>}
        {items.map((n) => (
          <div key={n.id} className={`n-item ${n.kind}`}>
            <div className="n-title">{n.title}</div>
            <div className="n-body">{n.body}</div>
            <div className="n-time">{n.time}</div>
          </div>
        ))}
      </div>
    </aside>
  );
}
