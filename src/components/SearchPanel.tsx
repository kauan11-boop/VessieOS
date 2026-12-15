import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Wifi, Bluetooth, Moon, Plane, Sun, Crosshair, Settings as SettingsIcon, TerminalSquare, X } from 'lucide-react';
import type { AppApi } from '../types';
import { APPS, CAT_LABEL } from '../data/apps';

type Cat = 'Tudo' | 'Aplicativos' | 'Ações rápidas';

interface Props {
  api: AppApi;
  open: boolean;
  recent: string[];
  onClose: () => void;
}

/**
 * Menu próprio da Pesquisa (ícone de lupa da taskbar): painel separado do
 * Menu Iniciar, com busca de apps, ações rápidas do sistema e recentes.
 */
export function SearchPanel({ api, open, recent, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState<Cat>('Tudo');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setCat('Tudo');
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const q = norm(query.trim());
  const appResults = useMemo(
    () => APPS.filter((a) => a.id !== 'gameview' && (!q || norm(`${a.name} ${a.id} ${CAT_LABEL[a.cat] ?? ''}`).includes(q))),
    [q],
  );
  const recentApps = recent.map((id) => APPS.find((a) => a.id === id)).filter(Boolean);

  const actions: { label: string; Icon: typeof Wifi; on: boolean; run: () => void }[] = [
    { label: 'Wi-Fi', Icon: Wifi, on: api.settings.wifi, run: () => api.updateSettings({ wifi: !api.settings.wifi }) },
    { label: 'Bluetooth', Icon: Bluetooth, on: api.settings.bluetooth, run: () => api.updateSettings({ bluetooth: !api.settings.bluetooth }) },
    { label: 'Não Perturbe', Icon: Moon, on: api.settings.dnd, run: () => api.updateSettings({ dnd: !api.settings.dnd }) },
    { label: 'Modo avião', Icon: Plane, on: api.settings.airplane, run: () => api.updateSettings({ airplane: !api.settings.airplane }) },
    { label: 'Luz Noturna', Icon: Sun, on: api.settings.nightLight, run: () => api.updateSettings({ nightLight: !api.settings.nightLight }) },
    { label: 'Foco', Icon: Crosshair, on: api.settings.focus, run: () => api.updateSettings({ focus: !api.settings.focus }) },
  ];

  if (!open) return null;

  const openApp = (id: string) => { api.openApp(id); onClose(); };

  return (
    <div className="srchp" role="dialog" aria-modal="false" aria-label="Pesquisar">
      <div className="srchp-top">
        <label className="srchp-search">
          <Search size={16} />
          <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Pesquisar apps, configurações e ações"
            placeholder="Pesquisar apps, configurações, ações..."
            onKeyDown={(e) => { if (e.key === 'Enter' && appResults[0]) openApp(appResults[0].id); }} />
        </label>
        <button className="icon-btn srchp-x" onClick={onClose} aria-label="Fechar pesquisa"><X size={16} /></button>
      </div>
      <div className="srchp-chips" role="tablist" aria-label="Categorias da pesquisa">
        {(['Tudo', 'Aplicativos', 'Ações rápidas'] as Cat[]).map((c) => (
          <button key={c} role="tab" aria-selected={cat === c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>
        ))}
      </div>
      <div className="srchp-body">
        {cat !== 'Ações rápidas' && (
          <>
            {!q && recentApps.length > 0 && (
              <>
                <div className="srchp-sec">Recentes</div>
                <div className="srchp-grid">
                  {recentApps.map((a) => a && (
                    <button key={a.id} className="srchp-row" onClick={() => openApp(a.id)}>
                      <span className="srchp-ic" style={{ background: a.tile }}><a.Icon size={17} color={a.color} /></span>
                      <span><b>{a.name}</b><small>{CAT_LABEL[a.cat]}</small></span>
                    </button>
                  ))}
                </div>
              </>
            )}
            <div className="srchp-sec">{q ? `Resultados para “${query}”` : 'Aplicativos'}</div>
            <div className="srchp-grid">
              {appResults.slice(0, 12).map((a) => {
                const Icon = a.Icon;
                return (
                  <button key={a.id} className="srchp-row" onClick={() => openApp(a.id)}>
                    <span className="srchp-ic" style={{ background: a.tile }}><Icon size={17} color={a.color} /></span>
                    <span><b>{a.name}</b><small>{CAT_LABEL[a.cat]}</small></span>
                  </button>
                );
              })}
              {!appResults.length && <p className="srchp-empty">Nada encontrado para “{query}”.</p>}
            </div>
          </>
        )}
        {cat !== 'Aplicativos' && (
          <>
            <div className="srchp-sec">Ações rápidas</div>
            <div className="srchp-actions">
              {actions.map(({ label, Icon, on, run }) => (
                <button key={label} className={`srchp-action${on ? ' on' : ''}`} onClick={run} aria-pressed={on}>
                  <Icon size={16} /><span>{label}</span><small>{on ? 'Ligado' : 'Desligado'}</small>
                </button>
              ))}
              <button className="srchp-action" onClick={() => openApp('settings')}><SettingsIcon size={16} /><span>Configurações</span><small>Abrir</small></button>
              <button className="srchp-action" onClick={() => openApp('terminal')}><TerminalSquare size={16} /><span>Terminal</span><small>Abrir</small></button>
            </div>
          </>
        )}
      </div>
      <div className="srchp-hint">Enter abre o primeiro resultado · Esc fecha</div>
    </div>
  );
}
