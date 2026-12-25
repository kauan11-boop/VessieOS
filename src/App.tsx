import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MoonStar, RotateCcw, Power } from 'lucide-react';
import type { AppApi, OSNotification, OSSettings, WinState } from './types';
import { appById, DEFAULT_PINNED, DEFAULT_RECENT, DEFAULT_TASKBAR_PINNED, WALLPAPERS } from './data/apps';
import { BootScreen, LoginScreen } from './components/BootLogin';
import { Desktop } from './components/Desktop';
import { Taskbar } from './components/Taskbar';
import { StartMenu } from './components/StartMenu';
import { NotificationPanel } from './components/Notifications';
import { WindowFrame } from './components/WindowFrame';
import { renderApp } from './apps';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { manifestById } from './apps/manifests';
import { CommandPalette, TrayPanel, WidgetsBoard } from './components/WidgetsSearch';
import { SearchPanel } from './components/SearchPanel';
import { processRegistry } from './os/coreServices';
import { loadPersistedApps } from './os/appBridge';
import { initPlugins } from './hook/plugins/runtime';

type Phase = 'boot' | 'login' | 'desktop' | 'sleep' | 'off';

const LS_KEY = 'vessieos_react_v1';
const REFERENCE_WIDTH = 1280;
const REFERENCE_HEIGHT = 720;

function resolutionScale(viewportWidth = window.innerWidth, viewportHeight = window.innerHeight): number {
  const scale = Math.min(viewportWidth / REFERENCE_WIDTH, viewportHeight / REFERENCE_HEIGHT);
  return Math.max(0.65, Math.min(1.5, scale));
}

interface Persisted {
  settings: OSSettings;
  pinned: string[];
  recent: string[];
}

const DEFAULT_SETTINGS: OSSettings = {
  userName: 'Visitante',
  wallpaper: WALLPAPERS.find((wallpaper) => wallpaper.url.startsWith('https://'))?.url ?? WALLPAPERS[0].url,
  accent: '#0078d4',
  taskbarPos: 'bottom',
  taskbarH: 52,
  taskbarLocked: false,
  wifi: true,
  bluetooth: true,
  volume: 70,
  brightness: 100,
  nightLight: false,
  airplane: false,
  dnd: false,
  focus: false,
  dark: true,
  backendUrl: '',
  hfToken: '',
  hfModel: 'Qwen/Qwen2.5-7B-Instruct',
  gpuBackend: 'auto',
  emuVerboseLog: false,
};

function loadPersisted(): Persisted {
  try {
    const r = localStorage.getItem(LS_KEY);
    if (r) {
      const p = JSON.parse(r) as Persisted;
      const savedSettings = p.settings ?? DEFAULT_SETTINGS;
      const savedWallpaper = typeof savedSettings.wallpaper === 'string' ? savedSettings.wallpaper : '';
      const oldEmbeddedWallpaper = savedWallpaper.startsWith('data:image/svg+xml');
      // Migração de chaves legadas (pré-unificação no app Configurações):
      // backend URL e HF moravam soltas em localStorage — absorver uma vez.
      const legacyBackend = (localStorage.getItem('vessieos_backend_base_url') ?? '').trim().replace(/\/+$/, '');
      let legacyHf: { token?: string; model?: string } = {};
      try { legacyHf = JSON.parse(localStorage.getItem('vessieos_hf_config_v1') ?? '{}') as typeof legacyHf; } catch { /* corrompido: ignora */ }
      return {
        settings: {
          ...DEFAULT_SETTINGS,
          ...savedSettings,
          backendUrl: savedSettings.backendUrl?.trim() ? savedSettings.backendUrl.trim().replace(/\/+$/, '') : legacyBackend,
          hfToken: savedSettings.hfToken?.trim() ? savedSettings.hfToken : (typeof legacyHf.token === 'string' ? legacyHf.token.trim() : ''),
          hfModel: savedSettings.hfModel?.trim() ? savedSettings.hfModel : (typeof legacyHf.model === 'string' && legacyHf.model.trim() ? legacyHf.model.trim() : DEFAULT_SETTINGS.hfModel),
          gpuBackend: savedSettings.gpuBackend === 'vulkan' || savedSettings.gpuBackend === 'd3d11' || savedSettings.gpuBackend === 'software' ? savedSettings.gpuBackend : 'auto',
          emuVerboseLog: savedSettings.emuVerboseLog === true,
          wallpaper: oldEmbeddedWallpaper ? DEFAULT_SETTINGS.wallpaper : (savedWallpaper || DEFAULT_SETTINGS.wallpaper),
          accent: savedSettings.accent === '#60a5fa' ? DEFAULT_SETTINGS.accent : (savedSettings.accent ?? DEFAULT_SETTINGS.accent),
          dark: savedSettings.dark === false ? false : true,
        },
        pinned: Array.isArray(p.pinned) ? p.pinned : DEFAULT_PINNED,
        recent: Array.isArray(p.recent) ? p.recent : DEFAULT_RECENT,
      };
    }
  } catch { /* ignore */ }
  return { settings: DEFAULT_SETTINGS, pinned: DEFAULT_PINNED, recent: DEFAULT_RECENT };
}

let notifSeq = 0;
const mkNotif = (title: string, body: string, kind: OSNotification['kind'] = 'info'): OSNotification => ({
  id: ++notifSeq, title, body, kind,
  time: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
});

export default function App() {
  const persisted = useMemo(loadPersisted, []);
  const [phase, setPhase] = useState<Phase>('boot');
  const [settings, setSettings] = useState<OSSettings>(persisted.settings);
  const [pinned, setPinned] = useState<string[]>(persisted.pinned);
  const [recent, setRecent] = useState<string[]>(persisted.recent);
  const [windows, setWindows] = useState<WinState[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [startOpen, setStartOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [widgetsOpen, setWidgetsOpen] = useState(false);
  const [trayOpen, setTrayOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [gameIcon, setGameIcon] = useState<string | null>(() => {
    try { const j = JSON.parse(localStorage.getItem('vessieos_gameview') || 'null') as { icon?: string } | null; return j?.icon || null; } catch { return null; }
  });
  const [notifs, setNotifs] = useState<OSNotification[]>([
    mkNotif('💜 Bem-vindo ao VessieOS!', 'Sistema iniciado com sucesso. Clique no ícone da Vessie para começar.'),
    mkNotif('🎮 Jogos disponíveis', '4 jogos prontos. Abra o Game Hub para jogar!'),
  ]);
  const zRef = useRef(100);

  // boot funcional (etapas reais) conclui via onComplete do BootScreen.

  // persistência
  useEffect(() => {
    try { localStorage.setItem(LS_KEY, JSON.stringify({ settings, pinned, recent } satisfies Persisted)); }
    catch { /* ignore */ }
    document.documentElement.style.setProperty('--a', settings.accent);
    document.documentElement.style.setProperty('--color-accent', settings.accent);
    document.documentElement.dataset.theme = settings.dark ? 'dark' : 'light';
    document.body.dataset.tbpos = settings.taskbarPos;
    document.documentElement.style.setProperty('--th', `${Math.max(48, Math.min(120, settings.taskbarH))}px`);
    document.documentElement.style.setProperty('--resolution-scale', resolutionScale().toFixed(3));
  }, [settings, pinned, recent]);

  const notify = useCallback((title: string, body: string, kind: OSNotification['kind'] = 'info') => {
    setNotifs((n) => [mkNotif(title, body, kind), ...n].slice(0, 30));
  }, []);

  const openApp = useCallback((appId: string) => {
    const def = appById(appId);
    if (!def) return;
    if (manifestById[appId]?.enabled === false) {
      notify('VessieOS', `${def.name} está indisponível no momento.`, 'warn');
      return;
    }
    setRecent((r) => [appId, ...r.filter((x) => x !== appId)].slice(0, 6));
    setWindows((ws) => {
      const existing = ws.find((w) => w.appId === appId);
      const z = ++zRef.current;
      if (existing) {
        return ws.map((w) => w.appId === appId ? { ...w, minimized: false, z } : w);
      }
      const vw = window.innerWidth, vh = window.innerHeight;
      const scale = resolutionScale(vw, vh);
      const w = Math.max(280, Math.min(def.w * scale, vw - 24));
      const h = Math.max(200, Math.min(def.h * scale, vh - 90));
      const cascade = (ws.length % 5) * 28;
      return [...ws, { appId, x: Math.max(8, (vw - w) / 2 + cascade - 40), y: Math.max(8, (vh - h) / 2 - 20 + cascade), w, h, z, minimized: false, maximized: false }];
    });
    setActiveId(appId);
  }, []);

  const closeApp = useCallback((appId: string) => {
    setWindows((ws) => {
      const rest = ws.filter((w) => w.appId !== appId);
      return rest;
    });
    setActiveId((cur) => (cur === appId ? null : cur));
  }, []);

  const focusWin = useCallback((appId: string) => {
    setActiveId(appId);
    setWindows((ws) => ws.map((w) => w.appId === appId ? { ...w, z: ++zRef.current } : w));
  }, []);

  const toggleMin = useCallback((appId: string) => {
    setWindows((ws) => ws.map((w) => w.appId === appId ? { ...w, minimized: !w.minimized } : w));
    setActiveId((cur) => (cur === appId ? null : cur));
  }, []);

  const toggleMax = useCallback((appId: string) => {
    setWindows((ws) => ws.map((w) => {
      if (w.appId !== appId) return w;
      if (w.maximized && w.prev) return { ...w, ...w.prev, maximized: false, prev: undefined };
      return { ...w, prev: { x: w.x, y: w.y, w: w.w, h: w.h }, maximized: true };
    }));
    setActiveId(appId);
  }, []);

  // Janelas responsivas: ao redimensionar a viewport, prende cada janela na área útil.
  useEffect(() => {
    let previousWidth = window.innerWidth;
    let previousHeight = window.innerHeight;
    const onResize = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const sx = vw / Math.max(1, previousWidth);
      const sy = vh / Math.max(1, previousHeight);
      const scale = Math.min(sx, sy);
      setWindows((ws) => ws.map((w) => {
        if (w.maximized) return w;
        const nw = Math.max(280, Math.min(w.w * scale, vw - 16));
        const nh = Math.max(200, Math.min(w.h * scale, vh - 70));
        const nx = Math.min(Math.max(8, w.x * sx), Math.max(8, vw - nw - 8));
        const ny = Math.min(Math.max(8, w.y * sy), Math.max(8, vh - nh - 60));
        return (nw === w.w && nh === w.h && nx === w.x && ny === w.y) ? w : { ...w, x: nx, y: ny, w: nw, h: nh };
      }));
      previousWidth = vw;
      previousHeight = vh;
      document.documentElement.style.setProperty('--resolution-scale', resolutionScale(vw, vh).toFixed(3));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const moveWin = useCallback((appId: string, x: number, y: number, w: number, h: number) => {
    setWindows((ws) => ws.map((win) => win.appId === appId ? { ...win, x, y, w, h } : win));
  }, []);

  const taskbarAppClick = useCallback((appId: string) => {
    const win = windows.find((w) => w.appId === appId);
    if (!win) { openApp(appId); return; }
    if (win.minimized || activeId !== appId) { focusWin(appId); setWindows((ws) => ws.map((w) => w.appId === appId ? { ...w, minimized: false } : w)); }
    else toggleMin(appId);
  }, [windows, activeId, openApp, focusWin, toggleMin]);

  const trayAppClick = useCallback((appId: string) => {
    const win = windows.find((w) => w.appId === appId);
    if (!win) { openApp(appId); return; }
    focusWin(appId);
    setWindows((ws) => ws.map((w) => w.appId === appId ? { ...w, minimized: false } : w));
  }, [windows, openApp, focusWin]);

  const updateSettings = useCallback((patch: Partial<OSSettings>) => {
    setSettings((s) => ({ ...s, ...patch }));
  }, []);

  const togglePin = useCallback((id: string) => {
    setPinned((p) => p.includes(id) ? p.filter((x) => x !== id) : [...p, id]);
  }, []);

  const handlePower = useCallback((act: 'sleep' | 'restart' | 'shutdown') => {
    setStartOpen(false);
    if (act === 'sleep') setPhase('sleep');
    else if (act === 'restart') { setWindows([]); setActiveId(null); setPhase('boot'); }
    else setPhase('off');
  }, []);

  // Esc fecha primeiro os painéis da shell (captura: impede o Esc de também
  // fechar a janela ativa via WindowFrame). Sem painel aberto, o Esc segue
  // para a janela ativa normalmente.
  // Ctrl+K não dispara mais o Iniciar: quem ouve é a CommandPalette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (startOpen || notifOpen || widgetsOpen || trayOpen || searchOpen) {
        setStartOpen(false); setNotifOpen(false); setWidgetsOpen(false); setTrayOpen(false); setSearchOpen(false);
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [startOpen, notifOpen, widgetsOpen, trayOpen, searchOpen]);

  const api: AppApi = useMemo(() => ({
    openApp, closeApp, notify, settings, updateSettings, userName: settings.userName,
  }), [openApp, closeApp, notify, settings, updateSettings]);

  // Ícone do jogo atual para a taskbar (handoff do Game Hub).
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ icon?: string }>).detail;
      if (d?.icon) setGameIcon(d.icon);
    };
    window.addEventListener('vessieos:gameview', on);
    return () => window.removeEventListener('vessieos:gameview', on);
  }, []);

  // API externa/interna do emulador: abrir app por evento (ex.: janela do jogo).
  useEffect(() => {
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (id) openApp(id);
    };
    window.addEventListener('vessieos:open-app', onOpen);
    return () => window.removeEventListener('vessieos:open-app', onOpen);
  }, [openApp]);

  // Kernel web: restaura apps externos persistidos e registra o processo do shell.
  useEffect(() => {
    loadPersistedApps();
    initPlugins(api);
    const proc = processRegistry.register({ name: 'VessieOS Shell', path: 'C:/Program Files/VessieOS/VessieOS.exe' });
    return () => { processRegistry.unregister(proc.pid); };
  }, []);

  if (phase === 'boot') return <BootScreen onComplete={() => setPhase('login')} />;
  if (phase === 'login') {
    return <LoginScreen settings={settings} onLogin={(name) => { updateSettings({ userName: name }); setPhase('desktop'); notify('VessieOS', `Bem-vindo(a), ${name}!`, 'success'); }} />;
  }
  if (phase === 'sleep') {
    return (
      <div className="sleep-overlay" onClick={() => setPhase('desktop')} role="button" aria-label="Acordar" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setPhase('desktop')}>
        <MoonStar size={44} /><span>Suspenso — clique para acordar</span>
      </div>
    );
  }
  if (phase === 'off') {
    return (
      <div className="off-screen">
        <button className="power-big" onClick={() => setPhase('boot')} aria-label="Ligar"><Power size={36} /></button>
        <p>Sistema desligado. Clique para ligar.</p>
      </div>
    );
  }

  const brightness = settings.nightLight ? Math.min(settings.brightness, 72) : settings.brightness;

  return (
    <div className="os-root"
      style={{
        filter: `brightness(${brightness / 100})${settings.nightLight ? ' sepia(.28)' : ''}`,
      }}>
      <Desktop settings={settings} openApp={openApp} onSelectDesktop={() => setActiveId(null)} />

      <CommandPalette api={api} />

      <main className="windows-layer" aria-label="Janelas">
        {windows.map((w) => (
          <WindowFrame key={w.appId} win={w} active={activeId === w.appId}
            onFocus={focusWin} onClose={closeApp} onToggleMin={toggleMin} onToggleMax={toggleMax} onMove={moveWin}>
            <AppErrorBoundary name={appById(w.appId)?.name}>
              {renderApp(w.appId, api)}
            </AppErrorBoundary>
          </WindowFrame>
        ))}
      </main>

      <StartMenu
        open={startOpen}
        userName={settings.userName}
        pinned={pinned}
        recent={recent}
        onTogglePin={togglePin}
        onOpenApp={openApp}
        onClose={() => setStartOpen(false)}
        onPower={handlePower}
        onUserClick={() => { setStartOpen(false); openApp('settings'); }}
      />

      <NotificationPanel
        open={notifOpen}
        items={notifs}
        settings={settings}
        onClose={() => setNotifOpen(false)}
        onClear={() => setNotifs([])}
        onToggle={(key, value) => updateSettings({ [key]: value } as Partial<OSSettings>)}
        onVolume={(v) => updateSettings({ volume: v })}
      />

      <WidgetsBoard api={api} open={widgetsOpen} onClose={() => setWidgetsOpen(false)} />

      <TrayPanel api={api} open={trayOpen} onClose={() => setTrayOpen(false)} windows={windows} onAppClick={trayAppClick} />

      <SearchPanel api={api} open={searchOpen} recent={recent} onClose={() => setSearchOpen(false)} />

      <Taskbar
        settings={settings}
        windows={windows}
        activeId={activeId}
        taskbarPinned={DEFAULT_TASKBAR_PINNED}
        startOpen={startOpen}
        notifOpen={notifOpen}
        onStartToggle={() => { setNotifOpen(false); setWidgetsOpen(false); setTrayOpen(false); setSearchOpen(false); setStartOpen((v) => !v); }}
        onSearchClick={() => { setStartOpen(false); setNotifOpen(false); setWidgetsOpen(false); setTrayOpen(false); setSearchOpen((v) => !v); }}
        onAppClick={taskbarAppClick}
        onBellToggle={() => { setStartOpen(false); setWidgetsOpen(false); setTrayOpen(false); setSearchOpen(false); setNotifOpen((v) => !v); }}
        onChevronToggle={() => { setStartOpen(false); setNotifOpen(false); setWidgetsOpen(false); setSearchOpen(false); setTrayOpen((v) => !v); }}
        trayActive={trayOpen}
        onClockClick={() => { setStartOpen(false); setNotifOpen(false); setTrayOpen(false); setSearchOpen(false); setWidgetsOpen((v) => !v); }}
        clockActive={widgetsOpen}
        gameIcon={gameIcon}
      />

      {startOpen && <div className="click-catcher" onClick={() => setStartOpen(false)} aria-hidden="true" />}
      <div className="restart-hint" aria-hidden="true"><RotateCcw size={0} /></div>
    </div>
  );
}
