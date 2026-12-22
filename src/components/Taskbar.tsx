import { useEffect, useState } from 'react';
import { Search, Wifi, WifiOff, Volume2, VolumeX, BatteryMedium, Bell, BellOff, ChevronUp } from 'lucide-react';
import type { OSSettings, WinState } from '../types';
import { appById } from '../data/apps';

/** Logo de quatro quadrantes no estilo clássico do Windows. */
function WindowsLogo() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2 4.5 10.7 3v8.2H2V4.5Zm10.1-1.7L22 1v10.2h-9.9V2.8ZM2 12.8h8.7V21L2 19.5v-6.7Zm10.1 0H22V23l-9.9-1.8v-8.4Z" fill="currentColor" />
    </svg>
  );
}

function useNow(stepMs = 1000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), stepMs);
    return () => clearInterval(t);
  }, [stepMs]);
  return now;
}

interface Props {
  settings: OSSettings;
  windows: WinState[];
  activeId: string | null;
  taskbarPinned: string[];
  startOpen: boolean;
  notifOpen: boolean;
  onStartToggle: () => void;
  onSearchClick: () => void;
  onAppClick: (id: string) => void;
  onBellToggle: () => void;
  /** Quando presente, o relógio abre o WidgetsBoard da shell em vez do calendário interno. */
  onClockClick?: () => void;
  clockActive?: boolean;
  /** Ícone do jogo aberto no Game View (capa/ícone do jogo, não o genérico do app). */
  gameIcon?: string | null;
  /** Chevron da bandeja: abre os Ajustes rápidos (TrayPanel), separados das notificações. */
  onChevronToggle?: () => void;
  trayActive?: boolean;
}

/**
 * Taskbar escura inspirada no Windows 10: grupo Iniciar/pesquisa/apps à
 * esquerda e bandeja do sistema à direita.
 */
export function Taskbar({ settings, windows, activeId, taskbarPinned, startOpen, notifOpen, onStartToggle, onSearchClick, onAppClick, onBellToggle, onClockClick, clockActive, gameIcon, onChevronToggle, trayActive }: Props) {
  const now = useNow(1000);
  const [calOpen, setCalOpen] = useState(false);

  // Fecha o calendário ao clicar fora dele (exceto no próprio relógio).
  useEffect(() => {
    if (!calOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest('#tb-calendar') && !t.closest('.tb-clk')) setCalOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCalOpen(false); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [calOpen]);

  const time = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const dateShort = `${now.getDate()} de ${now.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '')}.`;

  const openIds = new Set(windows.map((w) => w.appId));
  const trayIds = [...new Set([...taskbarPinned, ...openIds])];

  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();

  return (
    <footer id="tb" data-pos={settings.taskbarPos} role="toolbar" aria-label="Barra de tarefas">
      <div className="tb-l" aria-hidden="true" />

      <div className="tb-c" id="tb-wins">
        <button className={`tbtn${startOpen ? ' active' : ''}`} id="tb-start" title="Iniciar" onClick={() => { setCalOpen(false); onStartToggle(); }} aria-label="Iniciar" aria-pressed={startOpen}>
          <WindowsLogo />
        </button>
        <button className="tbtn tb-search-icon" type="button" onClick={() => { setCalOpen(false); onSearchClick(); }} aria-label="Pesquisar apps e configurações" title="Pesquisar">
          <Search size={17} />
        </button>
        {trayIds.map((id) => {
          const a = appById(id);
          if (!a) return null;
          const Icon = a.Icon;
          const isOpen = openIds.has(id);
          const isActive = activeId === id && windows.find((w) => w.appId === id && !w.minimized);
          return (
            <button key={id} className={`tbp${isOpen ? ' on' : ''}${isActive ? ' active-win' : ''}`} title={a.name}
              onClick={() => onAppClick(id)} aria-label={a.name}>
              <span className="tb-i" style={{ background: a.tile }}>
                {id === 'gameview' && gameIcon
                  ? <img className="tb-game-icon" src={gameIcon} alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                  : <Icon size={18} color={a.color} />}
              </span>
            </button>
          );
        })}
      </div>

      <div className="tb-r">
        <button className={`tbtn tb-chevron${trayActive ? ' active' : ''}`} title="Ajustes rápidos" aria-label="Mostrar ajustes rápidos" aria-pressed={!!trayActive} onClick={() => { setCalOpen(false); if (onChevronToggle) onChevronToggle(); else onBellToggle(); }}>
          <ChevronUp size={15} />
        </button>
        <div className="tb-sys">
          {settings.airplane ? <WifiOff size={16} /> : settings.wifi ? <Wifi size={16} /> : <WifiOff size={16} />}
          {settings.volume > 0 ? <Volume2 size={16} /> : <VolumeX size={16} />}
          <BatteryMedium size={17} />
        </div>
        <button className={`tb-clk${calOpen || clockActive ? ' on' : ''}`} onClick={() => { if (onClockClick) { setCalOpen(false); onClockClick(); } else setCalOpen((v) => !v); }} aria-label="Calendário e horário" title="Calendário e horário" aria-pressed={!!clockActive}>
          <div className="t">{time}</div>
          <div className="d">{dateShort}</div>
        </button>
        <button className={`tbtn bell${notifOpen ? ' active' : ''}`} title="Notificações" onClick={() => { setCalOpen(false); onBellToggle(); }} aria-label="Notificações" aria-pressed={notifOpen}>
          {settings.dnd ? <BellOff size={16} /> : <Bell size={16} />}
        </button>
      </div>

      {calOpen && (
        <div id="tb-calendar" role="dialog" aria-label="Calendário e horário">
          <div className="tb-cal-time">{now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</div>
          <div className="tb-cal-date">{now.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}</div>
          <div className="tb-cal-grid">
            {['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d) => <div key={d} className="tb-cal-dow">{d}</div>)}
            {Array.from({ length: first.getDay() }, (_, i) => <div key={'x' + i} className="tb-cal-day other" />)}
            {Array.from({ length: daysInMonth }, (_, i) => (
              <div key={i} className={`tb-cal-day${i + 1 === now.getDate() ? ' today' : ''}`}>{i + 1}</div>
            ))}
          </div>
        </div>
      )}
    </footer>
  );
}
