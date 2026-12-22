import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, BatteryFull, BatteryLow, BatteryMedium, Bluetooth, BluetoothOff,
  CalendarDays, ChevronLeft, ChevronRight, Contrast, CornerDownLeft, Crosshair, LayoutGrid,
  Moon, Plane, Search, Settings, Sun, SunMedium, User, Volume1, Volume2, VolumeX,
  Wifi, WifiOff, X,
  type LucideIcon,
} from 'lucide-react';
import { APPS, CAT_LABEL, appById } from '../data/apps';
import type { AppApi, AppDef, WinState } from '../types';
import '../styles/widgets-search.css';

/**
 * WidgetsSearch.tsx — WidgetsBoard, CommandPalette e TrayPanel autônomos.
 *
 * Montagem na shell (coordenador), sem props obrigatórias além de `api`:
 *   <WidgetsBoard api={api} />
 *   <TrayPanel api={api} open={trayOpen} onClose={() => setTrayOpen(false)} />
 *   <CommandPalette api={api} />
 *
 * Com `open` definido, Widgets/Tray viram painéis fixos (flyout) e somem com
 * `open={false}`; sem `open`, renderizam inline. A palette é overlay e abre
 * com Ctrl+K / Ctrl+Espaço (legado: command-palette + search-spotlight).
 *
 * INTEGRAÇÃO: o App.tsx atual já liga Ctrl+K ao Menu Iniciar — ao montar a
 * palette na shell, remover esse binding para os dois não abrirem juntos.
 */

export interface ShellPanelProps {
  api: AppApi;
  /** Controla visibilidade; `undefined` = sempre visível (inline). */
  open?: boolean;
  onClose?: () => void;
  className?: string;
}

export interface WidgetStat {
  label: string;
  value: string;
  Icon?: LucideIcon;
}

export interface WidgetsBoardProps extends ShellPanelProps {
  /** Linhas extras (ou substitutas do rótulo) anexadas às mini-stats padrão. */
  stats?: WidgetStat[];
}

export interface TrayPanelProps extends ShellPanelProps {
  windows?: WinState[];
  onAppClick?: (id: string) => void;
}

export interface CommandPaletteProps extends ShellPanelProps {
  /** Chamado ao abrir via Ctrl+K/Ctrl+Espaço quando usado com `open` controlado. */
  onOpen?: () => void;
}

function useNow(stepMs: number) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), stepMs);
    return () => clearInterval(t);
  }, [stepMs]);
  return now;
}

const panelClass = (base: string, open: boolean | undefined, className?: string) =>
  `${base}${open !== undefined ? ` ${base}--fixed` : ''}${className ? ` ${className}` : ''}`;

// ---------------------------------------------------------------------------
// WidgetsBoard — relógio, calendário e mini-stats (legado: state-only em
// JS/kernel/modules/widgets-board; a apresentação é nova aqui).
// ---------------------------------------------------------------------------

const DOW = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export function WidgetsBoard({ api, open, onClose, className, stats }: WidgetsBoardProps) {
  const active = open !== false;
  const now = useNow(active ? 1000 : 30_000);
  // Mês exibido (0 = mês atual); navegação pelas setas do calendário.
  const [monthOffset, setMonthOffset] = useState(0);

  useEffect(() => { if (open) setMonthOffset(0); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!active) return null;

  const { settings, userName } = api;
  const hour = now.getHours();
  const greeting = hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';

  const view = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1);
  const vy = view.getFullYear();
  const vm = view.getMonth();
  const monthTitleRaw = view.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  const monthTitle = monthTitleRaw.charAt(0).toUpperCase() + monthTitleRaw.slice(1);
  const gridStart = new Date(vy, vm, 1 - view.getDay());
  const cells = Array.from({ length: 42 }, (_, i) => new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i));
  const isToday = (d: Date) => d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();

  const defaultStats: WidgetStat[] = [
    { label: 'Usuário', value: userName, Icon: User },
    {
      label: 'Wi-Fi',
      value: settings.airplane ? 'Modo avião' : settings.wifi ? 'Ligado' : 'Desligado',
      Icon: settings.wifi && !settings.airplane ? Wifi : WifiOff,
    },
    { label: 'Bluetooth', value: settings.bluetooth ? 'Ligado' : 'Desligado', Icon: settings.bluetooth ? Bluetooth : BluetoothOff },
    { label: 'Volume', value: `${settings.volume}%`, Icon: settings.volume === 0 ? VolumeX : Volume2 },
    { label: 'Brilho', value: `${settings.brightness}%`, Icon: SunMedium },
    { label: 'Tema', value: settings.dark ? 'Escuro' : 'Claro', Icon: settings.dark ? Moon : Sun },
  ];
  const allStats = [...defaultStats, ...(stats ?? [])];

  return (
    <section className={panelClass('ws-board', open, className)} aria-label="Widgets">
      <div className="ws-board-head">
        <span className="ws-sect-title"><CalendarDays size={14} /> {greeting}, {userName}</span>
        {onClose && (
          <button type="button" className="ws-icon-btn" onClick={onClose} aria-label="Fechar widgets">
            <X size={15} />
          </button>
        )}
      </div>

      <div className="ws-clock">
        <div className="ws-clock-time" aria-label={`Agora ${now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`}>
          {now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
        </div>
        <div className="ws-clock-date">
          {now.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })}
        </div>
      </div>

      <div className="ws-cal" role="group" aria-label={`Calendário de ${monthTitleRaw}`}>
        <div className="ws-cal-head">
          <button type="button" className="ws-icon-btn" onClick={() => setMonthOffset((v) => v - 1)} aria-label="Mês anterior">
            <ChevronLeft size={15} />
          </button>
          <span className="ws-cal-title">{monthTitle}</span>
          <button type="button" className="ws-icon-btn" onClick={() => setMonthOffset((v) => v + 1)} aria-label="Próximo mês">
            <ChevronRight size={15} />
          </button>
        </div>
        <div className="ws-cal-grid">
          {DOW.map((d) => <div key={d} className="ws-cal-dow">{d}</div>)}
          {cells.map((d, i) => {
            const today = isToday(d);
            return (
              <div
                key={i}
                className={`ws-cal-day${d.getMonth() !== vm ? ' other' : ''}${today ? ' today' : ''}`}
                aria-current={today ? 'date' : undefined}
                aria-label={d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })}
              >
                {d.getDate()}
              </div>
            );
          })}
        </div>
      </div>

      <div className="ws-stats" aria-label="Resumo do sistema">
        {allStats.map((s, i) => {
          const Icon = s.Icon ?? LayoutGrid;
          return (
            <div key={`${s.label}-${i}`} className="ws-stat">
              <span className="ws-stat-ic"><Icon size={15} /></span>
              <span className="ws-stat-text">
                <small>{s.label}</small>
                <strong>{s.value}</strong>
              </span>
            </div>
          );
        })}
        <div className="ws-stat">
          <span className="ws-stat-ic"><LayoutGrid size={15} /></span>
          <span className="ws-stat-text">
            <small>Aplicativos</small>
            <strong>{APPS.length} no catálogo</strong>
          </span>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// CommandPalette — Ctrl+K / Ctrl+Espaço, fuzzy sobre catálogo + ações reais
// de configurações (legado: command-palette + search-spotlight + search.js).
// ---------------------------------------------------------------------------

interface PaletteItem {
  id: string;
  label: string;
  hint: string;
  tag: 'App' | 'Sistema';
  keywords: string;
  tile?: string;
  color?: string;
  Icon: AppDef['Icon'];
  run: () => void;
}

const normalize = (s: string) =>
  s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

/** Scoring do SpotlightSearch legado: exato 100, prefixo 80, contém 60, subsequência 30. */
function scoreText(text: string, q: string): number {
  const t = normalize(text);
  if (!t || !q) return -1;
  if (t === q) return 100;
  if (t.startsWith(q)) return 80;
  if (t.includes(q)) return 60;
  let ti = 0;
  for (const ch of q) {
    ti = t.indexOf(ch, ti);
    if (ti === -1) return -1;
    ti++;
  }
  return 30;
}

function appItem(a: AppDef, onLaunch: (id: string) => void): PaletteItem {
  return {
    id: `app:${a.id}`,
    label: a.name,
    hint: CAT_LABEL[a.cat] ?? a.cat,
    tag: 'App',
    keywords: `${a.id} ${a.cat}`,
    tile: a.tile,
    color: a.color,
    Icon: a.Icon,
    run: () => onLaunch(a.id),
  };
}

export function CommandPalette({ api, open, onClose, onOpen }: CommandPaletteProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const isOpen = open ?? internalOpen;
  const close = () => { setInternalOpen(false); onClose?.(); };
  const openPalette = () => { setInternalOpen(true); onOpen?.(); };

  // Atalho global: Ctrl+K (palette) / Ctrl+Espaço (spotlight). Fechado, não
  // sequestra o atalho enquanto o usuário digita num campo de outro app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isK = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k';
      const isSpace = e.ctrlKey && e.key === ' ';
      if (isK || isSpace) {
        if (!isOpen) {
          const t = e.target as HTMLElement | null;
          const tag = t?.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable) return;
        }
        e.preventDefault();
        if (isOpen) close(); else openPalette();
      } else if (e.key === 'Escape' && isOpen) {
        close();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, onClose]);

  // Ao abrir: limpa a busca (legado) e foca o input.
  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setSelected(0);
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [isOpen]);

  const items = useMemo<PaletteItem[]>(() => {
    const { settings } = api;
    const launch = (id: string) => api.openApp(id);
    const toggle = (patch: Parameters<AppApi['updateSettings']>[0]) => () => api.updateSettings(patch);
    const actions: PaletteItem[] = [
      { id: 'act:settings', label: 'Configurações', hint: 'Sistema', tag: 'Sistema', keywords: 'ajustes preferencias painel', Icon: Settings, run: () => launch('settings') },
      { id: 'act:wifi', label: settings.wifi ? 'Desligar Wi-Fi' : 'Ligar Wi-Fi', hint: 'Rede', tag: 'Sistema', keywords: 'wifi rede internet wireless conexao', Icon: settings.wifi ? Wifi : WifiOff, run: toggle({ wifi: !settings.wifi }) },
      { id: 'act:bluetooth', label: settings.bluetooth ? 'Desligar Bluetooth' : 'Ligar Bluetooth', hint: 'Conexões', tag: 'Sistema', keywords: 'bluetooth bt parear dispositivos', Icon: settings.bluetooth ? Bluetooth : BluetoothOff, run: toggle({ bluetooth: !settings.bluetooth }) },
      { id: 'act:dnd', label: settings.dnd ? 'Desativar Não Perturbe' : 'Ativar Não Perturbe', hint: 'Notificações', tag: 'Sistema', keywords: 'nao perturbe dnd silencio notificacoes foco', Icon: Moon, run: toggle({ dnd: !settings.dnd }) },
      { id: 'act:airplane', label: settings.airplane ? 'Desativar Modo Avião' : 'Ativar Modo Avião', hint: 'Conexões', tag: 'Sistema', keywords: 'modo aviao airplane offline voo', Icon: Plane, run: toggle({ airplane: !settings.airplane }) },
      { id: 'act:night', label: settings.nightLight ? 'Desativar Luz Noturna' : 'Ativar Luz Noturna', hint: 'Tela', tag: 'Sistema', keywords: 'luz noturna brilho tela warm', Icon: Sun, run: toggle({ nightLight: !settings.nightLight }) },
      { id: 'act:focus', label: settings.focus ? 'Desativar Foco' : 'Ativar Foco', hint: 'Sessão', tag: 'Sistema', keywords: 'foco concentracao focus', Icon: Crosshair, run: toggle({ focus: !settings.focus }) },
      { id: 'act:dark', label: settings.dark ? 'Usar tema claro' : 'Usar tema escuro', hint: 'Aparência', tag: 'Sistema', keywords: 'tema escuro claro dark light modo', Icon: Contrast, run: toggle({ dark: !settings.dark }) },
    ];
    const all = [...APPS.map((a) => appItem(a, launch)), ...actions];
    const q = normalize(query);
    if (!q) return all;
    return all
      .map((item, idx) => ({
        item,
        idx,
        score: Math.max(scoreText(item.label, q), scoreText(item.hint, q), scoreText(item.keywords, q)),
      }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map((r) => r.item);
  }, [api, query]);

  const activeIndex = items.length ? Math.min(selected, items.length - 1) : 0;

  useEffect(() => { setSelected(0); }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-pal-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, isOpen]);

  if (!isOpen) return null;

  const runItem = (item: PaletteItem) => {
    close();
    try {
      item.run();
    } catch {
      api.notify('Ação não executada', `Não foi possível executar “${item.label}”.`, 'error');
    }
  };

  const onInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) {
      e.preventDefault();
      setSelected((v) => Math.min(v + 1, Math.max(items.length - 1, 0)));
    } else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) {
      e.preventDefault();
      setSelected((v) => Math.max(v - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = items[activeIndex];
      if (item) runItem(item);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  };

  return (
    <div
      className="ws-cp-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div className="ws-cp-box" role="dialog" aria-modal="true" aria-label="Busca rápida de apps e ações">
        <div className="ws-cp-bar">
          <Search size={17} className="ws-cp-search-ic" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onInputKeyDown}
            placeholder="Digite para buscar um app ou ação…"
            aria-label="Buscar apps e ações"
            aria-activedescendant={items.length ? `ws-cp-item-${activeIndex}` : undefined}
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className="ws-icon-btn" onClick={close} aria-label="Fechar busca">
            <X size={16} />
          </button>
        </div>

        <div className="ws-cp-list" ref={listRef} role="listbox" aria-label="Resultados">
          {items.length === 0 ? (
            <div className="ws-cp-empty">
              {query.trim() ? `Nenhum resultado para “${query.trim()}”.` : 'Nenhum app encontrado.'}
            </div>
          ) : (
            items.map((item, i) => {
              const Icon = item.Icon;
              return (
                <div
                  key={item.id}
                  id={`ws-cp-item-${i}`}
                  data-pal-index={i}
                  role="option"
                  aria-selected={i === activeIndex}
                  className={`ws-cp-item${i === activeIndex ? ' active' : ''}`}
                  onMouseEnter={() => setSelected(i)}
                  onClick={() => runItem(item)}
                >
                  <span className="ws-cp-ic" style={item.tile ? { background: item.tile } : undefined}>
                    <Icon size={15} color={item.color} />
                  </span>
                  <span className="ws-cp-label">{item.label}</span>
                  <span className="ws-cp-hint-text">{item.hint}</span>
                  <span className="ws-cp-tag">{item.tag}</span>
                </div>
              );
            })
          )}
        </div>

        <div className="ws-cp-foot" aria-hidden="true">
          <span><ArrowUp size={12} /><ArrowDown size={12} /> navegar</span>
          <span><CornerDownLeft size={12} /> abrir</span>
          <span>Esc fechar</span>
          <span>Ctrl+K alternar</span>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// TrayPanel — ajustes rápidos + volume/brilho + status reais de rede/bateria
// (legado: JS/modules/tray.js — sem permissão/suporte, diz isso em vez de
// inventar número).
// ---------------------------------------------------------------------------

interface BatteryManagerLike extends EventTarget {
  level: number;
  charging: boolean;
  chargingTime: number;
  dischargingTime: number;
}
type NavigatorWithBattery = Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
interface NetworkInfoLike {
  effectiveType?: string;
  downlink?: number;
  saveData?: boolean;
}

function fmtEta(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0 || sec === Infinity) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h > 0 ? `~${h}h${m ? ` ${m}min` : ''}` : `~${m}min`;
}

function connInfo(): string {
  const c = (navigator as Navigator & { connection?: NetworkInfoLike }).connection;
  if (!c) return '';
  const parts: string[] = [];
  if (c.effectiveType) parts.push(c.effectiveType.toUpperCase());
  if (typeof c.downlink === 'number') parts.push(`${c.downlink} Mb/s`);
  if (c.saveData) parts.push('economia de dados');
  return parts.join(' · ');
}

interface BatteryState {
  supported: boolean;
  level: number;
  charging: boolean;
  eta: string;
}

export function TrayPanel({ api, open, onClose, className, windows = [], onAppClick }: TrayPanelProps) {
  const { settings } = api;
  const lastVolumeRef = useRef(settings.volume || 70);
  const [battery, setBattery] = useState<BatteryState | null>(null);
  const [online, setOnline] = useState<boolean>(() => navigator.onLine);
  const [netInfo, setNetInfo] = useState<string>(() => connInfo());

  // Volume real nos <audio>/<video> da página, como no legado (tray.js).
  useEffect(() => {
    const v = Math.max(0, Math.min(100, settings.volume));
    document.querySelectorAll<HTMLMediaElement>('audio, video').forEach((m) => {
      try {
        m.volume = v / 100;
        m.muted = v === 0;
      } catch { /* mídia sem permissão de volume: ignora */ }
    });
    if (v > 0) lastVolumeRef.current = v;
  }, [settings.volume]);

  // Bateria real (Battery Status API) quando o navegador expõe.
  useEffect(() => {
    const nav = navigator as NavigatorWithBattery;
    if (!nav.getBattery) {
      setBattery({ supported: false, level: 0, charging: false, eta: '' });
      return;
    }
    let cancelled = false;
    let bat: BatteryManagerLike | null = null;
    const paint = () => {
      if (!bat || cancelled) return;
      setBattery({
        supported: true,
        level: bat.level,
        charging: bat.charging,
        eta: fmtEta(bat.charging ? bat.chargingTime : bat.dischargingTime),
      });
    };
    nav.getBattery()
      .then((b) => {
        bat = b;
        paint();
        b.addEventListener('levelchange', paint);
        b.addEventListener('chargingchange', paint);
      })
      .catch(() => {
        if (!cancelled) setBattery({ supported: false, level: 0, charging: false, eta: '' });
      });
    return () => {
      cancelled = true;
      bat?.removeEventListener('levelchange', paint);
      bat?.removeEventListener('chargingchange', paint);
    };
  }, []);

  // Rede real do navegador hospedeiro (online/offline + Network Information).
  useEffect(() => {
    const update = () => { setOnline(navigator.onLine); setNetInfo(connInfo()); };
    const conn = (navigator as Navigator & { connection?: EventTarget }).connection;
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    conn?.addEventListener?.('change', update);
    update();
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      conn?.removeEventListener?.('change', update);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (open === false) return null;

  const tiles: { key: 'wifi' | 'bluetooth' | 'dnd' | 'airplane' | 'nightLight' | 'focus' | 'dark'; label: string; Icon: LucideIcon; on: boolean }[] = [
    { key: 'wifi', label: 'Wi-Fi', Icon: settings.wifi ? Wifi : WifiOff, on: settings.wifi },
    { key: 'bluetooth', label: 'Bluetooth', Icon: settings.bluetooth ? Bluetooth : BluetoothOff, on: settings.bluetooth },
    { key: 'dnd', label: 'Não Perturbe', Icon: Moon, on: settings.dnd },
    { key: 'airplane', label: 'Modo avião', Icon: Plane, on: settings.airplane },
    { key: 'nightLight', label: 'Luz Noturna', Icon: Sun, on: settings.nightLight },
    { key: 'focus', label: 'Foco', Icon: Crosshair, on: settings.focus },
    { key: 'dark', label: 'Tema escuro', Icon: Contrast, on: settings.dark },
  ];

  const muted = settings.volume === 0;
  const VolIcon = muted ? VolumeX : settings.volume < 40 ? Volume1 : Volume2;
  const pct = battery?.supported ? Math.round(battery.level * 100) : null;
  const BatIcon = pct === null ? BatteryMedium : pct > 87 ? BatteryFull : pct > 37 ? BatteryMedium : BatteryLow;
  const batSub = !battery
    ? 'Verificando bateria…'
    : !battery.supported
      ? 'Sensor indisponível neste navegador — nenhum valor é inventado.'
      : battery.charging
        ? `Carregando… ${battery.eta}`.trim()
        : pct !== null && pct < 25
          ? `Nível baixo — conecte o carregador. ${battery.eta}`.trim()
          : `Descarregando. ${battery.eta}`.trim();

  return (
    <section className={panelClass('ws-tray', open, className)} aria-label="Bandeja do sistema e ajustes rápidos">
      <div className="ws-tray-head">
        <h3>Ajustes rápidos</h3>
        {onClose && (
          <button type="button" className="ws-icon-btn" onClick={onClose} aria-label="Fechar bandeja">
            <X size={15} />
          </button>
        )}
      </div>

      {windows.length > 0 && (
        <div className="ws-background-apps">
          <div className="ws-sect-title">Em segundo plano</div>
          <div className="ws-background-list">
            {[...new Map(windows.map((w) => [w.appId, w])).values()].map((w) => {
              const app = appById(w.appId);
              if (!app) return null;
              const Icon = app.Icon;
              return (
                <button
                  type="button"
                  key={w.appId}
                  className="ws-background-app"
                  onClick={() => onAppClick?.(w.appId)}
                  title={w.minimized ? `Restaurar ${app.name}` : `Mostrar ${app.name}`}
                >
                  <span className="ws-background-icon" style={{ background: app.tile }}>
                    <Icon size={15} color={app.color} />
                  </span>
                  <span>{app.name}</span>
                  <small>{w.minimized ? 'Minimizado' : 'Em execução'}</small>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="ws-tiles">
        {tiles.map(({ key, label, Icon, on }) => (
          <button
            key={key}
            type="button"
            className={`ws-tile${on ? ' on' : ''}`}
            onClick={() => api.updateSettings({ [key]: !on } as Partial<typeof settings>)}
            aria-pressed={on}
            title={`${label}: ${on ? 'ligado' : 'desligado'}`}
          >
            <Icon size={17} />{label}
          </button>
        ))}
      </div>

      <div className="ws-slider-row">
        <VolIcon size={16} className="ws-slider-ic" />
        <label className="ws-slider-label" htmlFor="ws-tray-vol">Volume</label>
        <input
          id="ws-tray-vol"
          type="range" min={0} max={100} value={settings.volume}
          onChange={(e) => api.updateSettings({ volume: +e.target.value })}
          aria-valuetext={muted ? 'Mudo' : `${settings.volume}%`}
        />
        <button
          type="button" className="ws-mute-btn"
          onClick={() => api.updateSettings({ volume: muted ? (lastVolumeRef.current || 70) : 0 })}
          aria-label={muted ? 'Restaurar volume' : 'Silenciar'}
          title={muted ? 'Restaurar volume' : 'Silenciar'}
        >
          <VolIcon size={16} />
        </button>
        <span className="ws-slider-val">{muted ? 'Mudo' : `${settings.volume}%`}</span>
      </div>

      <div className="ws-slider-row">
        <Sun size={16} className="ws-slider-ic" />
        <label className="ws-slider-label" htmlFor="ws-tray-bright">Brilho</label>
        <input
          id="ws-tray-bright"
          type="range" min={10} max={100} value={settings.brightness}
          onChange={(e) => api.updateSettings({ brightness: +e.target.value })}
          aria-valuetext={`${settings.brightness}%`}
        />
        <span className="ws-slider-val">{settings.brightness}%</span>
      </div>

      <div className="ws-status">
        <div className="ws-status-row">
          <span className={`ws-dot${online && settings.wifi ? '' : ' off'}`} aria-hidden="true" />
          <b>{online ? (settings.wifi ? 'Conectado' : 'Wi-Fi desligado') : 'Sem conexão'}</b>
          <span className="ws-status-tag"><Wifi size={13} /></span>
        </div>
        <p className="ws-status-sub">
          {online
            ? (netInfo || 'Rede ativa (estado do navegador hospedeiro).')
            : 'Verifique o cabo ou o Wi-Fi do computador.'}
        </p>
      </div>

      <div className="ws-status">
        <div className="ws-status-row">
          <span className="ws-status-tag"><BatIcon size={16} /></span>
          <b>{pct !== null ? `${pct}%` : 'Bateria'}</b>
          {battery?.supported && <span className="ws-status-sub-inline">{battery.charging ? 'Carregando' : 'Usando bateria'}</span>}
        </div>
        {battery?.supported && (
          <div className="ws-bat-bar" role="progressbar" aria-valuenow={pct ?? undefined} aria-valuemin={0} aria-valuemax={100} aria-label="Nível da bateria">
            <i className={pct !== null && pct < 25 && !battery.charging ? 'low' : ''} style={{ width: `${pct ?? 0}%` }} />
          </div>
        )}
        <p className="ws-status-sub">{batSub}</p>
      </div>

      <button
        type="button" className="ws-link-btn"
        onClick={() => { api.openApp('settings'); onClose?.(); }}
      >
        <Settings size={14} /> Abrir Configurações
      </button>
    </section>
  );
}
