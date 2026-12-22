import { useEffect, useRef, useState } from 'react';
// (inert + blur ao fechar: evita aria-hidden sobre elemento focado)
import { Search, ChevronRight, ChevronLeft, PowerOff, Moon, RotateCcw, Pin, PinOff, Heart } from 'lucide-react';
import { APPS, appById, CAT_LABEL } from '../data/apps';
import { isStartVisible } from '../apps/manifests';
import type { AppCategory } from '../types';

type View = 'pinned' | 'all';

interface Props {
  open: boolean;
  userName: string;
  pinned: string[];
  recent: string[];
  onTogglePin: (id: string) => void;
  onOpenApp: (id: string) => void;
  onClose: () => void;
  onPower: (act: 'sleep' | 'restart' | 'shutdown') => void;
  onUserClick: () => void;
}

export function StartMenu({ open, userName, pinned, recent, onTogglePin, onOpenApp, onClose, onPower, onUserClick }: Props) {
  const [view, setView] = useState<View>('pinned');
  const [query, setQuery] = useState('');
  const [powerOpen, setPowerOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const smRef = useRef<HTMLDivElement>(null);

  // Ao fechar, tira o foco de dentro do painel antes de inert (WCAG).
  useEffect(() => {
    if (!open && smRef.current?.contains(document.activeElement)) {
      (document.activeElement as HTMLElement | null)?.blur();
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      setView('pinned'); setQuery(''); setPowerOpen(false);
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [open]);

  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  const results = searching ? APPS.filter((a) => isStartVisible(a.id) && (a.name.toLowerCase().includes(q) || a.id.includes(q))) : [];
  const cats: AppCategory[] = ['ai', 'sys', 'util', 'game', 'media', 'learn'];

  const launch = (id: string) => { onOpenApp(id); onClose(); };

  return (
    <div ref={smRef} id="sm" className={open ? 'open' : ''} data-design="windows10" role="dialog" aria-modal="false" aria-label="Menu Iniciar" {...(!open ? { inert: true } : {})}>
      <nav className="sm-rail" aria-label="Navegação do Menu Iniciar">
        <button className="sm-rail-menu" onClick={() => setView(view === 'pinned' ? 'all' : 'pinned')} aria-label={view === 'pinned' ? 'Mostrar todos os aplicativos' : 'Mostrar aplicativos fixados'}>
          <ChevronRight size={18} />
        </button>
        <div className="sm-rail-spacer" />
        <button className="sm-rail-user" onClick={onUserClick} aria-label={`Conta de usuário: ${userName}`} title={userName}>
          <span className="sm-uav"><Heart size={15} fill="#fff" color="#fff" /></span>
        </button>
        <div className="sm-pw-wrap">
          <button className="sm-pw" onClick={() => setPowerOpen((v) => !v)} aria-label="Opções de energia" title="Opções de energia"><PowerOff size={16} /></button>
          {powerOpen && (
            <div className="sm-pw-menu open">
              <button onClick={() => onPower('sleep')}><Moon size={14} /> Suspender</button>
              <button onClick={() => onPower('restart')}><RotateCcw size={14} /> Reiniciar</button>
              <button onClick={() => onPower('shutdown')}><PowerOff size={14} /> Desligar</button>
            </div>
          )}
        </div>
      </nav>
      <div className="sm-top">
        <label className="sm-srch">
          <Search size={16} className="sm-srch-icon" />
          <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Pesquisar apps, configurações..." aria-label="Pesquisar apps e configurações" autoComplete="off" />
        </label>
      </div>

      <div className="sm-body">
        {searching ? (
          <div className="sm-view">
            <div className="sm-row-head"><span>Resultados</span></div>
            <div className="sm-search-grid">
              {results.length === 0 && <p className="sm-search-empty">Nenhum resultado para “{query}”</p>}
              {results.map((a) => {
                const Icon = a.Icon;
                return (
                  <button key={a.id} className="sm-app" onClick={() => launch(a.id)}>
                    <span className="ai" style={{ background: a.tile }}><Icon size={16} color={a.color} /></span>
                    <span>{a.name}</span><span className="sm-search-tag">{CAT_LABEL[a.cat]}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : view === 'pinned' ? (
          <div className="sm-view">
            <div className="sm-row-head">
              <span>Fixados</span>
              <button className="sm-alllink" onClick={() => setView('all')}>Todos os apps <ChevronRight size={13} /></button>
            </div>
            <div className="sm-pin-grid" role="listbox" aria-label="Aplicativos Fixados">
              {pinned.map((id) => appById(id)).filter(Boolean).filter((a) => isStartVisible(a!.id)).map((a) => {
                const Icon = a!.Icon;
                return (
                  <button key={a!.id} className={`sm-pin-tile sm-cat-${a!.cat}`} onClick={() => launch(a!.id)} title={a!.name}>
                    <span className="sm-tile-icon" style={{ background: a!.tile }}><Icon size={20} color={a!.color} /></span>
                    <span>{a!.name}</span>
                  </button>
                );
              })}
              {pinned.length === 0 && <span className="sm-recent-empty">Nenhum app fixado — use “Todos os apps” para fixar.</span>}
            </div>

            <div className="sm-row-head" style={{ marginTop: 18 }}>
              <span>Recomendados</span>
              <button className="sm-alllink" onClick={() => setView('all')}>Mais <ChevronRight size={13} /></button>
            </div>
            <div className="sm-recent-list" role="listbox" aria-label="Aplicativos Recentes">
              {recent.map((id) => appById(id)).filter(Boolean).filter((a) => isStartVisible(a!.id)).map((a) => {
                const Icon = a!.Icon;
                return (
                  <button key={a!.id} className="sm-recent-item" onClick={() => launch(a!.id)}>
                    <span className="ri" style={{ background: a!.tile }}><Icon size={17} color={a!.color} /></span>
                    <span className="sm-rec-text"><b>{a!.name}</b><small>{CAT_LABEL[a!.cat]}</small></span>
                  </button>
                );
              })}
              {recent.length === 0 && <span className="sm-recent-empty">Nenhum app recente</span>}
            </div>
          </div>
        ) : (
          <div className="sm-view">
            <div className="sm-row-head sm-row-head-back">
              <button className="sm-backlink" onClick={() => setView('pinned')} aria-label="Voltar"><ChevronLeft size={15} /></button>
              <span>Todos os apps</span>
            </div>
            {cats.map((cat) => {
              const list = APPS.filter((a) => a.cat === cat && isStartVisible(a.id));
              if (!list.length) return null;
              return (
                <div key={cat}>
                  <div className="sm-cat-title">{CAT_LABEL[cat]}</div>
                  <div className="sm-cat-grid">
                    {list.map((a) => {
                      const Icon = a.Icon;
                      const isPinned = pinned.includes(a.id);
                      return (
                        <div key={a.id} className="sm-app">
                          <button className="sm-app-launch" onClick={() => launch(a.id)}>
                            <span className="ai" style={{ background: a.tile }}><Icon size={16} color={a.color} /></span>
                            <span>{a.name}</span>
                          </button>
                          <button className={`sm-pin-btn${isPinned ? ' pinned' : ''}`}
                            title={isPinned ? 'Desafixar' : 'Fixar em Fixados'}
                            onClick={(e) => { e.stopPropagation(); onTogglePin(a.id); }}
                            aria-label={isPinned ? `Desafixar ${a.name}` : `Fixar ${a.name}`}>
                            {isPinned ? <PinOff size={13} /> : <Pin size={13} />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

    </div>
  );
}
