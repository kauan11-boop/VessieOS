import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Home, Download, SlidersHorizontal, Monitor, Gift, Settings, Share2,
  MessageSquare, ChevronDown, ChevronLeft, ChevronRight, RotateCw, Play,
  Check, MoreVertical, Info, ExternalLink, Gamepad2, Eye, Gauge, Zap,
} from 'lucide-react';
import type { AppApi } from '../types';
import { GAMES } from '../data/games';
import '../styles/vessiegpu.css';

/**
 * VessieGPU App — recriação do painel de GPU nos moldes das prints do app
 * oficial (rail lateral, Página inicial com hero/carrossel + Biblioteca,
 * Drivers, Elemento gráfico, Sistema, Resgatar, Configurações), com marcas
 * fictícias por direitos autorais: VessieGPU/VessieForce/V-AI/VessieCast/
 * FrameScope/VessieNOW/VCAT/Project V-Assist/VRX Remix/AdaptiveSync.
 * Métricas de GPU/driver são simuladas (o navegador não acessa a GPU real);
 * a aba Desempenho mede FPS real da aba via rAF.
 */

const PREFS_KEY = 'vessiegpu_prefs_v1';
const STEAM_KEY = 'vessieos_steam_lib_v2';
const GAMEVIEW_KEY = 'vessieos_gameview';

type Page = 'home' | 'drivers' | 'elementos' | 'sistema' | 'resgatar' | 'configs';

interface LibGame { id: string; name: string; url: string; icon: string; cover: string; owned?: boolean; installed?: boolean }
interface Prefs {
  overlay: boolean; filtros: boolean; autoDriver: boolean; autoOpt: boolean;
  idioma: string; notifNews: boolean; notifRewards: boolean; notifTips: boolean;
  latencia: string; escala: string; fpsMax: string; vulkan: string; energia: string; vsync: string;
  otimizados: Record<string, boolean>; slider: Record<string, number>;
  redeems: { title: string; code: string; until: string }[];
  lastCheck: string; tunacaoClock: number; tunacaoMem: number;
}
const DEFAULT_PREFS: Prefs = {
  overlay: true, filtros: false, autoDriver: false, autoOpt: true,
  idioma: 'Português - Brasil (Português)', notifNews: true, notifRewards: true, notifTips: false,
  latencia: 'Global - Desligado', escala: 'Global - Desligado', fpsMax: 'Global - Desligado',
  vulkan: 'Global - Automático', energia: 'Global - Energia ideal', vsync: 'Global - Usar a configuração do aplicativo',
  otimizados: {}, slider: {}, redeems: [], lastCheck: 'agora há pouco', tunacaoClock: 0, tunacaoMem: 0,
};

const SLIDES = [
  { title: 'Reinos ao Vento\ncom V-AI 5', sub: 'Explore Reinos ao Vento em uma nova luz com V-AI 5. Disponível agora.', bg: 'linear-gradient(120deg,#0d2818,#14532d 45%,#052e16)', word: 'REINOS AO VENTO' },
  { title: 'Potência gráfica.\nÉ sua.', sub: 'Com rastreamento de luz em tempo real e V-AI 5.', bg: 'linear-gradient(120deg,#2b0a0a,#7f1d1d 50%,#1a0505)', word: 'LÂMINA FANTASMA' },
  { title: 'Corrida Neon\nEterna', sub: 'Otimizações do novo driver para a temporada de estreia.', bg: 'linear-gradient(120deg,#0c1a2e,#1e3a8a 55%,#0a0f1e)', word: 'NEON ETERNA' },
  { title: 'Driver VessieForce\nGame Ready', sub: 'O mais recente driver, otimizado para os próximos lançamentos.', bg: 'linear-gradient(120deg,#111,#263238 55%,#0b0f0c)', word: 'GAME READY' },
  { title: 'Salve o Reino\nem 4K', sub: 'Supersampling com IA e geração de quadros V-AI 5.', bg: 'linear-gradient(120deg,#1a1033,#4c1d95 55%,#0d0817)', word: 'SALVE O REINO' },
];

const LEARN_MORE_APPS = [
  { name: 'VessieCast', desc: 'Transmissão ao vivo com IA', icon: '🎥', compat: false },
  { name: 'FrameScope', desc: 'Ferramenta de medição de frames', icon: '📊', compat: true },
  { name: 'VessieNOW', desc: 'Jogos na nuvem', icon: '☁️', compat: true },
  { name: 'VCAT', desc: 'Ferramenta de comparação de imagens', icon: '🖼️', compat: true },
  { name: 'Project V-Assist', desc: 'Assistente de IA experimental', icon: '🤖', compat: false },
  { name: 'VRX Remix', desc: 'Plataforma de modding gráfico', icon: '🧩', compat: false },
];

const GAME_SETTINGS: [string, string][] = [
  ['Qualidade da IA', 'Baixa'],
  ['Densidade de personagens do ambiente', 'Baixa'],
  ['Qualidade da remoção de ruído da oclusão', 'Desligada'],
  ['Qualidade das sombras do ambiente', 'Desligada'],
  ['Qualidade da animação', 'Baixo'],
  ['Modo Antisserrilhamento', 'Padrão'],
  ['Iluminação refletida', 'Desligada'],
  ['Nível de detalhe dos personagens', 'Baixa'],
  ['Qualidade da textura dos personagens', 'Automática'],
  ['Qualidade das sombras de contato', 'Desligada'],
  ['Distância das sombras direcionais', 'Baixa'],
  ['Resolução das sombras direcionais', 'Baixa'],
  ['Modo de vídeo', 'Tela inteira'],
  ['Distância do Desenho', 'Baixa'],
];

function loadPrefs(): Prefs {
  try {
    const r = localStorage.getItem(PREFS_KEY);
    if (r) return { ...DEFAULT_PREFS, ...(JSON.parse(r) as Partial<Prefs>) };
  } catch { /* ignore */ }
  return DEFAULT_PREFS;
}
function loadLibGames(): LibGame[] {
  try {
    const r = JSON.parse(localStorage.getItem(STEAM_KEY) || '[]') as LibGame[];
    if (Array.isArray(r) && r.length) return r;
  } catch { /* ignore */ }
  return GAMES.slice(0, 6).map((g, i) => ({ id: 'seed' + i, name: g.n, url: g.u, icon: g.ic, cover: g.ic, owned: true, installed: true }));
}

export function VessieGPUApp({ api }: { api: AppApi }) {
  const [page, setPage] = useState<Page>('home');
  const [slide, setSlide] = useState(2);
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs());
  const [games] = useState<LibGame[]>(() => loadLibGames());
  const [selGame, setSelGame] = useState<string | null>(null);
  const [elemTab, setElemTab] = useState<'programa' | 'global'>('programa');
  const [sisTab, setSisTab] = useState<'monitores' | 'desempenho' | 'tunacao'>('monitores');
  const [cfgTab, setCfgTab] = useState<'recursos' | 'notificacoes' | 'sobre'>('recursos');
  const [driverKind, setDriverKind] = useState('Driver Game Ready');
  const [checking, setChecking] = useState(false);
  const [installPct, setInstallPct] = useState<number | null>(null);
  const [expandSync, setExpandSync] = useState(false);
  const [expandScreen, setExpandScreen] = useState(false);
  const [expandScale, setExpandScale] = useState(false);
  const [expandColor, setExpandColor] = useState(false);
  const [showReqs, setShowReqs] = useState(false);
  const [showLocais, setShowLocais] = useState(false);
  const [code, setCode] = useState('');
  const [codeErr, setCodeErr] = useState('');
  const [fps, setFps] = useState(0);
  const [heapMb, setHeapMb] = useState<number | null>(null);
  const installTimer = useRef<number | undefined>(undefined);
  const checkDriversTimeout = useRef<number | undefined>(undefined);
  const reinstallFinishTimeout = useRef<number | undefined>(undefined);

  useEffect(() => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ } }, [prefs]);
  const contentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (contentRef.current) contentRef.current.scrollTop = 0; }, [page]);
  useEffect(() => () => {
    if (installTimer.current) clearInterval(installTimer.current);
    if (checkDriversTimeout.current) clearTimeout(checkDriversTimeout.current);
    if (reinstallFinishTimeout.current) clearTimeout(reinstallFinishTimeout.current);
  }, []);
  // FPS real da aba (aba Desempenho)
  useEffect(() => {
    if (sisTabLabel() !== 'desempenho') return;
    let raf = 0; let frames = 0; let last = performance.now();
    const loop = (t: number) => {
      frames++;
      if (t - last >= 1000) { setFps(Math.round((frames * 1000) / (t - last))); frames = 0; last = t; }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    if (mem) setHeapMb(Math.round(mem.usedJSHeapSize / 1048576));
    return () => cancelAnimationFrame(raf);
    function sisTabLabel() { return sisTab; }
  }, [sisTab]);

  const patchPrefs = (patch: Partial<Prefs>) => setPrefs((p) => ({ ...p, ...patch }));
  const ownedGames = useMemo(() => games.filter((g) => g.owned !== false), [games]);
  const libGames = ownedGames.length ? ownedGames : games.slice(0, 6);
  const selected = libGames.find((g) => g.id === selGame) ?? libGames[0];
  const screenLines = useMemo(() => {
    const s = window.screen;
    return {
      res: `${s.width} × ${s.height}`,
      dpr: window.devicePixelRatio || 1,
      cores: navigator.hardwareConcurrency || '—',
      mem: (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? '—',
    };
  }, []);

  const launchGame = (g: LibGame) => {
    try {
      localStorage.setItem(GAMEVIEW_KEY, JSON.stringify({ url: g.url, name: g.name, icon: g.icon || g.cover }));
      window.dispatchEvent(new CustomEvent('vessieos:gameview', { detail: { url: g.url, name: g.name, icon: g.icon || g.cover } }));
    } catch { /* ignore */ }
    api.openApp('gameview');
  };
  const checkDrivers = () => {
    setChecking(true);
    if (checkDriversTimeout.current) clearTimeout(checkDriversTimeout.current);
    checkDriversTimeout.current = window.setTimeout(() => {
      checkDriversTimeout.current = undefined;
      setChecking(false);
      patchPrefs({ lastCheck: 'agora mesmo' });
      api.notify('VessieGPU', 'Nenhuma atualização de driver disponível.', 'success');
    }, 1200);
  };
  const reinstall = () => {
    if (installTimer.current) return;
    setInstallPct(0);
    installTimer.current = window.setInterval(() => {
      setInstallPct((p) => {
        const n = Math.min(100, (p || 0) + 4 + Math.random() * 5);
        if (n >= 100) {
          if (installTimer.current) clearInterval(installTimer.current);
          installTimer.current = undefined;
          reinstallFinishTimeout.current = window.setTimeout(() => {
            reinstallFinishTimeout.current = undefined;
            setInstallPct(null);
            api.notify('VessieGPU', 'Driver reinstalado (simulação).', 'success');
          }, 350);
        }
        return Math.floor(n);
      });
    }, 110);
  };
  const redeem = (title?: string, until?: string) => {
    const c = code.trim().toUpperCase();
    const titleFix = title || 'Recompensa VessieForce';
    if (title) { setCode('XXXX-XXXX-XXXX'); }
    if (!/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(c) && !title) { setCodeErr('Código inválido — use o formato XXXX-XXXX-XXXX.'); return; }
    setCodeErr('');
    patchPrefs({ redeems: [{ title: titleFix, code: title ? 'RECOMPENSA' : c, until: until || 'Resgatado agora' }, ...prefs.redeems] });
    setCode('');
    api.notify('VessieGPU', `${titleFix} resgatado! (simulado, sem login real)`, 'success');
  };

  const toggle = (on: boolean, onClick: () => void, label: string) => (
    <button className={`nv-switch${on ? ' on' : ''}`} role="switch" aria-checked={on} aria-label={label} onClick={onClick}><span className="nv-knob" /></button>
  );

  const rail: { id: Page; label: string; Icon: typeof Home }[] = [
    { id: 'home', label: 'Página…', Icon: Home },
    { id: 'drivers', label: 'Drivers', Icon: Download },
    { id: 'elementos', label: 'Element…', Icon: SlidersHorizontal },
    { id: 'sistema', label: 'Sistema', Icon: Monitor },
    { id: 'resgatar', label: 'Resgatar', Icon: Gift },
    { id: 'configs', label: 'Configu…', Icon: Settings },
  ];
  const pageTitles: Record<Page, string> = {
    home: 'Página principal', drivers: 'Drivers', elementos: 'Elemento gráfico',
    sistema: 'Sistema', resgatar: 'Resgatar', configs: 'Configurações',
  };

  const renderHome = () => (
    <section className="nv-view">
      <div className="nv-hero">
        <div className="nv-hero-text" style={{ background: SLIDES[slide].bg }}>
          <h2>{SLIDES[slide].title.split('\n').map((l, i) => <span key={i}>{l}<br /></span>)}</h2>
          <p>{SLIDES[slide].sub}</p>
          <button className="nv-green-btn" onClick={() => api.notify('VessieGPU', 'Página de detalhes (simulada).', 'info')}>SAIBA MAIS</button>
        </div>
        <div className="nv-hero-art" style={{ background: SLIDES[slide].bg }}>
          <span className="nv-hero-word">{SLIDES[slide].word}</span>
          <button className="nv-hero-arrow l" aria-label="Anterior" onClick={() => setSlide((s) => (s - 1 + SLIDES.length) % SLIDES.length)}><ChevronLeft size={18} /></button>
          <button className="nv-hero-arrow r" aria-label="Próximo" onClick={() => setSlide((s) => (s + 1) % SLIDES.length)}><ChevronRight size={18} /></button>
          <div className="nv-dots">{SLIDES.map((_, i) => <button key={i} className={i === slide ? 'on' : ''} aria-label={`Slide ${i + 1}`} onClick={() => setSlide(i)} />)}</div>
        </div>
      </div>

      <div className="nv-sec-head"><h3>Biblioteca</h3><button className="nv-link" onClick={() => setPage('elementos')}>EXIBIR TUDO</button></div>
      <div className="nv-librow">
        {libGames.slice(0, 6).map((g) => (
          <article key={g.id} className="nv-gamecard">
            {g.cover ? <img src={g.cover} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <span className="nv-gamecard-fb">{g.name[0]}</span>}
            <div className="nv-gamecard-hover">
              <button className="nv-green-btn sm" onClick={() => { setSelGame(g.id); setPage('elementos'); }}>CONFIGURAÇÕES</button>
              <button className="nv-jogar-link" onClick={() => launchGame(g)}>JOGAR</button>
            </div>
            <div className="nv-gamecard-title">{g.name}</div>
          </article>
        ))}
      </div>

      <div className="nv-sec-head"><h3>Saiba mais</h3></div>
      <div className="nv-learn-grid">
        {LEARN_MORE_APPS.map((a) => (
          <article key={a.name} className="nv-learn-card">
            <div className="nv-learn-thumb"><span>{a.icon}</span><b>{a.name}</b><small>{a.desc}</small></div>
            <div className="nv-learn-foot">
              {a.compat
                ? <><span className="nv-flex" /><button className="nv-green-btn sm" onClick={() => api.notify('VessieGPU', `${a.name}: obtenção simulada neste painel.`, 'info')}>OBTER</button></>
                : <><span className="nv-incompat"><Info size={13} /> Sistema incompatível.</span><button className="nv-link green" onClick={() => api.notify('VessieGPU', `${a.name} requer GPU dedicada no PC real; no navegador é apenas vitrine.`, 'warn')}>Confira o porquê</button></>}
            </div>
          </article>
        ))}
      </div>
    </section>
  );

  const renderDrivers = () => (
    <section className="nv-view">
      <div className="nv-row-between">
        <span className="nv-updated">Atualizado</span>
        <span className="nv-row-end">
          <select className="nv-select" value={driverKind} onChange={(e) => setDriverKind(e.target.value)} aria-label="Tipo de driver">
            <option>Driver Game Ready</option><option>Driver Studio</option>
          </select>
          <button className="nv-ghost-icon" onClick={checkDrivers} aria-label="Verificar atualizações" title="Verificar"><RotateCw size={16} className={checking ? 'spin' : ''} /></button>
        </span>
      </div>
      <div className="nv-row-between nv-driverline">
        <div>
          <b>Instalado - VessieForce Security Update Driver</b>
          <small>Versão: 27.4 - Lançada: Sex, 30 Out 2026</small>
        </div>
        <button className="nv-link" onClick={reinstall}>REINSTALAR</button>
      </div>
      {installPct !== null && (
        <div className="nv-installbar"><div style={{ width: `${installPct}%` }} /><span>{installPct >= 100 ? 'Concluído' : `Instalando… ${installPct}%`}</span></div>
      )}
      <div className="nv-driver-hero">
        <div className="nv-driver-hero-text">
          <h2>Detalhes do<br />Driver</h2>
          <p>Nosso novo driver Game Ready inclui otimizações e melhorias para quatro jogos aguardados: AION 2*, CONTROLE Resonant*, Engrenagens da Guerra: Dia E e O Bruxo 3 — Edição Definitiva*</p>
          <button className="nv-green-btn" onClick={() => api.notify('VessieGPU', 'Notas de lançamento (simuladas).', 'info')}>SAIBA MAIS</button>
        </div>
        <div className="nv-driver-hero-art">
          <span className="nv-hero-word big">CONTROLE<br />RESSONANTE</span>
          <span className="nv-hero-dots"><i className="on" /><i /><i /><i /></span>
        </div>
      </div>
      <div className="nv-quote">
        <p>Nosso novo driver Game Ready inclui otimizações para quatro jogos muito aguardados: AION 2*, CONTROLE Resonant*, Engrenagens da Guerra: Dia E e O Bruxo 3 — Edição Definitiva*</p>
        <button className="nv-link" onClick={() => api.notify('VessieGPU', 'Notas de lançamento (simuladas).', 'info')}>LEARN MORE</button>
      </div>
      <div className="nv-two-cards">
        <article className="nv-info-card">
          <h4>O que há de novo</h4>
          <b>Game Ready para:</b>
          <ul>
            <li>AION 2, com supersampling V-AI 5 e geração de quadros</li>
            <li>CONTROLE Resonant, com rastreamento de luz total</li>
            <li>Engrenagens da Guerra: Dia E</li>
            <li>O Bruxo 3 — Edição Definitiva</li>
          </ul>
        </article>
        <article className="nv-info-card">
          <h4>O que foi corrigido</h4>
          <b>Jogos</b>
          <ul><li>Correções de estabilidade em títulos recentes</li><li>Correção de cintilação em sombras direcionais</li></ul>
        </article>
      </div>
      <p className="nv-disclaimer">* Títulos citados como exemplos de vitrine. Este painel é uma recriação simulada no navegador — nenhum driver real é baixado ou instalado.</p>
    </section>
  );

  const renderElementos = () => (
    <section className="nv-view">
      <div className="nv-subtabs">
        <button className={elemTab === 'programa' ? 'ac' : ''} onClick={() => setElemTab('programa')}>Configurações do programa</button>
        <button className={elemTab === 'global' ? 'ac' : ''} onClick={() => setElemTab('global')}>Configurações globais</button>
      </div>
      {elemTab === 'programa' ? (
        <div className="nv-elem-cols">
          <aside className="nv-elem-list">
            <div className="nv-elem-list-head"><b>{libGames.length}/{libGames.length} Programas</b></div>
            {libGames.map((g) => (
              <button key={g.id} className={`nv-elem-item${selected?.id === g.id ? ' ac' : ''}`} onClick={() => setSelGame(g.id)}>
                {g.icon ? <img src={g.icon} alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <Gamepad2 size={18} />}
                <span>{g.name}</span>
                {prefs.otimizados[g.id] && <span className="nv-check"><Check size={11} /></span>}
              </button>
            ))}
          </aside>
          {selected && (
            <div className="nv-elem-detail">
              <div className="nv-elem-head">
                {selected.icon ? <img src={selected.icon} alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <Gamepad2 size={20} />}
                <b>{selected.name}</b>
                <span className="nv-flex" />
                <button className="nv-link" onClick={() => launchGame(selected)}>JOGAR</button>
                <button className="nv-ghost-icon" aria-label="Mais opções" onClick={() => api.notify('VessieGPU', 'Opções do programa (simuladas).', 'info')}><MoreVertical size={16} /></button>
              </div>
              <div className="nv-opt-row">
                {prefs.otimizados[selected.id]
                  ? <><span className="nv-opt-ok"><Check size={15} /> Jogo está otimizado</span><span className="nv-flex" /><button className="nv-link" onClick={() => patchPrefs({ otimizados: { ...prefs.otimizados, [selected.id]: false } })}>REVERTER</button></>
                  : <><span className="nv-opt-todo">Jogo não otimizado</span><span className="nv-flex" /><button className="nv-green-btn sm" onClick={() => { patchPrefs({ otimizados: { ...prefs.otimizados, [selected.id]: true } }); api.notify('VessieGPU', `${selected.name} otimizado (simulado).`, 'success'); }}>OTIMIZAR</button></>}
              </div>
              <div className="nv-slider-row">
                <span>Desempenho</span>
                <input type="range" min={0} max={100} value={prefs.slider[selected.id] ?? 18}
                  onChange={(e) => patchPrefs({ slider: { ...prefs.slider, [selected.id]: +e.target.value } })} aria-label="Desempenho versus qualidade" />
                <span>Qualidade</span>
                <span className="nv-hq">HQ</span>
              </div>
              <div className="nv-slider-scale"><span style={{ left: `${prefs.slider[selected.id] ?? 18}%` }}>Recomendado</span></div>
              <table className="nv-settings-table">
                <thead><tr><th>No jogo Configurações</th><th>Valor atual</th></tr></thead>
                <tbody>{GAME_SETTINGS.map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}</tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="nv-global-table">
          {([
            ['Substituição do V-AI - Modo de Superação', 'Não compatível', 'na'],
            ['DSR - Fatores', 'Global - Desligado', 'na'],
            ['Movimentação suave', 'Não compatível', 'na'],
          ] as [string, string, string][]).map(([k, v]) => (
            <div key={k} className="nv-grow-row"><span>{k}</span><span className="nv-dim">{v}</span></div>
          ))}
          {([
            ['latencia', 'Modo de latência baixa'], ['escala', 'Escala de imagem'], ['fpsMax', 'Taxa máxima de quadros'],
            ['vulkan', 'Compatibilidade com Vulkan/GPU'], ['energia', 'Modo de gerenciamento da energia'], ['vsync', 'Sinc. Vertical'],
          ] as [keyof Prefs, string][]).map(([key, label]) => (
            <div key={key} className="nv-grow-row">
              <span>{label}</span>
              <select className="nv-select sm" value={String(prefs[key])} onChange={(e) => patchPrefs({ [key]: e.target.value } as Partial<Prefs>)} aria-label={label}>
                {['Global - Desligado', 'Global - Automático', 'Global - Energia ideal', 'Global - Usar a configuração do aplicativo', 'Global - Desligado', 'Global - Máxima performance'].filter((v, i, a) => a.indexOf(v) === i).map((v) => <option key={v}>{v}</option>)}
              </select>
            </div>
          ))}
          <button className="nv-link center" onClick={() => api.notify('VessieGPU', 'Configurações herdadas já estão aplicadas globalmente.', 'info')}>Mostrar Configurações herdadas <ChevronDown size={14} /></button>
        </div>
      )}
    </section>
  );

  const renderSistema = () => (
    <section className="nv-view">
      <div className="nv-subtabs">
        <button className={sisTab === 'monitores' ? 'ac' : ''} onClick={() => setSisTab('monitores')}>Monitores</button>
        <button className={sisTab === 'desempenho' ? 'ac' : ''} onClick={() => setSisTab('desempenho')}>Desempenho</button>
        <button className={sisTab === 'tunacao' ? 'ac' : ''} onClick={() => setSisTab('tunacao')}>Minha tunação</button>
      </div>
      {sisTab === 'monitores' && (
        <>
          <div className="nv-sec-row2"><h4>Configurações globais</h4><button className="nv-ghost-icon" aria-label="Mais" onClick={() => api.notify('VessieGPU', 'Opções globais (simuladas).', 'info')}><MoreVertical size={16} /></button></div>
          <button className="nv-expand-row" onClick={() => setExpandSync((v) => !v)} aria-expanded={expandSync}>
            <span><b>AdaptiveSync+ e Multitelas</b><small>AdaptiveSync+: Não disponível | Multitelas: Não disponível</small></span>
            <ChevronDown size={16} className={expandSync ? 'rot' : ''} />
          </button>
          {expandSync && <p className="nv-expand-body">AdaptiveSync e Multitelas exigem GPU dedicada e monitores compatíveis — indisponíveis dentro do navegador (painel simulado).</p>}
          <div className="nv-sec-row2"><h4>Configurações de vídeo</h4></div>
          <div className="nv-screen-panel">
            <div className="nv-screen-head"><b>Telas (1)</b><button className="nv-ghost-icon" aria-label="Editar telas" onClick={() => api.notify('VessieGPU', 'Editar telas (simulado).', 'info')}><SlidersHorizontal size={15} /></button></div>
            <div className="nv-monitor-box">
              <span className="nv-monitor-num">1</span>
              <span className="nv-monitor-star">*</span>
              <button className="nv-monitor-dots" aria-label="Opções da tela" onClick={() => api.notify('VessieGPU', 'Opções da tela (simuladas).', 'info')}><MoreVertical size={14} /></button>
            </div>
          </div>
          <button className="nv-expand-row" onClick={() => setExpandScreen((v) => !v)} aria-expanded={expandScreen}>
            <span><b>Propriedades da tela: Tela principal</b><small>Conector: Virtual | {screenLines.res} (nativo) | DPR {screenLines.dpr}× | *Primário</small></span>
            <ChevronDown size={16} className={expandScreen ? 'rot' : ''} />
          </button>
          {expandScreen && <p className="nv-expand-body">Resolução real da sua janela: {screenLines.res} · {screenLines.cores} núcleos lógicos · memória do aparelho: {String(screenLines.mem)} GB (quando o navegador expõe).</p>}
          <button className="nv-expand-row" onClick={() => setExpandScale((v) => !v)} aria-expanded={expandScale}>
            <span><b>Escala</b><small>Modo: Taxa de proporção | Dispositivo da escala: Vídeo</small></span>
            <ChevronDown size={16} className={expandScale ? 'rot' : ''} />
          </button>
          {expandScale && <p className="nv-expand-body">A escala do sistema operacional gráfico real não pode ser alterada pelo navegador — valores de vitrine.</p>}
          <button className="nv-expand-row" onClick={() => setExpandColor((v) => !v)} aria-expanded={expandColor}>
            <span><b>Cor</b><small>Configurações de saída de cores: Padrão | Modo de precisão da cor: Precisa</small></span>
            <ChevronDown size={16} className={expandColor ? 'rot' : ''} />
          </button>
          {expandColor && <p className="nv-expand-body">Saída de cor do navegador: sRGB (cores do sistema). Nenhuma alteração é aplicada à tela real.</p>}
        </>
      )}
      {sisTab === 'desempenho' && (
        <div className="nv-perf">
          <div className="nv-kpi-grid">
            <div className="nv-kpi"><small>FPS da aba (real)</small><strong>{fps || '—'}</strong><span>medido via rAF</span></div>
            <div className="nv-kpi"><small>Heap JS usado</small><strong>{heapMb === null ? 'n/d' : `${heapMb} MB`}</strong><span>{heapMb === null ? 'navegador não expõe' : 'performance.memory'}</span></div>
            <div className="nv-kpi"><small>Núcleos lógicos</small><strong>{String(screenLines.cores)}</strong><span>hardwareConcurrency</span></div>
            <div className="nv-kpi"><small>Tela</small><strong>{screenLines.res}</strong><span>DPR {screenLines.dpr}×</span></div>
          </div>
          <p className="nv-disclaimer">Estes são medidores reais do navegador rodando este painel — não são sensores da GPU.</p>
        </div>
      )}
      {sisTab === 'tunacao' && (
        <div className="nv-tunacao">
          <div className="nv-tune-row"><span>Clock da GPU</span><input type="range" min={-200} max={200} value={prefs.tunacaoClock} onChange={(e) => patchPrefs({ tunacaoClock: +e.target.value })} /><b>{prefs.tunacaoClock > 0 ? `+${prefs.tunacaoClock}` : prefs.tunacaoClock} MHz</b></div>
          <div className="nv-tune-row"><span>Memória de vídeo</span><input type="range" min={-500} max={1000} step={50} value={prefs.tunacaoMem} onChange={(e) => patchPrefs({ tunacaoMem: +e.target.value })} /><b>{prefs.tunacaoMem > 0 ? `+${prefs.tunacaoMem}` : prefs.tunacaoMem} MHz</b></div>
          <button className="nv-green-btn" onClick={() => api.notify('VessieGPU', 'Tunação salva como preferência do painel (simulada).', 'success')}>APLICAR</button>
          <p className="nv-disclaimer">A tunação é salva apenas como preferência deste painel simulado — nenhum clock real é alterado.</p>
        </div>
      )}
    </section>
  );

  const renderResgatar = () => (
    <section className="nv-view">
      <p className="nv-page-desc">Resgatar códigos de cupom e recompensas exclusivas</p>
      <hr className="nv-hr" />
      <label className="nv-label" htmlFor="nv-code">Código do cupom</label>
      <div className="nv-code-row">
        <input id="nv-code" value={code} onChange={(e) => { setCode(e.target.value.toUpperCase()); setCodeErr(''); }} placeholder="Inserir o código do cupom" onKeyDown={(e) => e.key === 'Enter' && redeem()} />
        <button className="nv-btn-grey" disabled={code.trim().length < 17} onClick={() => redeem()}>RESGATAR</button>
      </div>
      {codeErr && <p className="nv-err">{codeErr}</p>}
      <div className="nv-sec-head"><h3>Disponível</h3></div>
      <div className="nv-reward-row">
        {[
          { title: 'Engrenagens da Guerra: Dia E — Recompensa VessieForce', until: 'Jan 4, 2027', bg: 'linear-gradient(120deg,#3d0a0a,#7f1d1d 60%,#111)' },
          { title: 'War Thunder — Recompensa VessieForce', until: 'Jan 1, 2027', bg: 'linear-gradient(120deg,#0c1a2e,#155e75 60%,#111)' },
        ].map((r) => (
          <article key={r.title} className="nv-reward-card">
            <div className="nv-reward-thumb" style={{ background: r.bg }}><span>{r.title.split('—')[0]}</span></div>
            <div className="nv-reward-meta"><b>{r.title}</b><small>Resgatar até: {r.until}</small></div>
            <button className="nv-green-btn sm" onClick={() => redeem(r.title, r.until)}>RESGATAR</button>
          </article>
        ))}
      </div>
      <div className="nv-sec-head"><h3>Resgatadas e expiradas</h3></div>
      {prefs.redeems.length ? (
        <div className="nv-reward-row">
          {prefs.redeems.map((r, i) => (
            <article key={i} className="nv-reward-card done">
              <div className="nv-reward-thumb grey"><Check size={26} /></div>
              <div className="nv-reward-meta"><b>{r.title}</b><small>{r.code} · {r.until}</small></div>
            </article>
          ))}
        </div>
      ) : <p className="nv-dim-note">Nenhum código resgatado ainda. Os resgates ficam salvos neste navegador.</p>}
    </section>
  );

  const cfgRow = (title: string, desc?: string, right?: React.ReactNode) => (
    <div className="nv-cfg-row">
      <div>{desc ? <><b>{title}</b><p>{desc}</p></> : <b>{title}</b>}</div>
      {right}
    </div>
  );

  const renderConfigs = () => (
    <section className="nv-view">
      <div className="nv-subtabs">
        <button className={cfgTab === 'recursos' ? 'ac' : ''} onClick={() => setCfgTab('recursos')}>Recursos</button>
        <button className={cfgTab === 'notificacoes' ? 'ac' : ''} onClick={() => setCfgTab('notificacoes')}>Notificações</button>
        <button className={cfgTab === 'sobre' ? 'ac' : ''} onClick={() => setCfgTab('sobre')}>Sobre</button>
      </div>
      {cfgTab === 'recursos' && (
        <>
          <h4 className="nv-cfg-h">Sobreposição</h4>
          {cfgRow('Sobreposição VessieGPU', 'Grave vídeos, faça capturas de tela, altere as configurações gráficas, monitore o desempenho — efeito simulado neste painel.', toggle(prefs.overlay, () => patchPrefs({ overlay: !prefs.overlay }), 'Sobreposição VessieGPU'))}
          <p className="nv-cfg-hint"><b>Alt+Z</b> - Abrir sobreposição</p>
          {cfgRow('Filtros do jogo e modo foto', 'Personalize a aparência do jogo e tire fotos incríveis dele (simulado).', toggle(prefs.filtros, () => patchPrefs({ filtros: !prefs.filtros }), 'Filtros do jogo'))}
          <button className="nv-ext-link" onClick={() => setShowReqs((v) => !v)}><ExternalLink size={15} /> Visualize os requisitos completos do sistema</button>
          {showReqs && <p className="nv-expand-body">Requisitos deste painel web: navegador moderno · {screenLines.cores} núcleos · tela {screenLines.res} · heap JS {heapMb === null ? 'n/d' : `${heapMb} MB`}.</p>}
          <hr className="nv-hr" />
          <h4 className="nv-cfg-h">Drivers</h4>
          {cfgRow('Baixar drivers automaticamente e deixar que eu decida quando instalar', undefined, toggle(prefs.autoDriver, () => patchPrefs({ autoDriver: !prefs.autoDriver }), 'Baixar drivers automaticamente'))}
          <hr className="nv-hr" />
          <div className="nv-cfg-row">
            <div><b>Jogos e aplicativos ({ownedGames.length})</b><p>Última verificação: {prefs.lastCheck}</p></div>
            <button className="nv-link" onClick={checkDrivers}>{checking ? 'VERIFICANDO…' : 'VERIFICAR AGORA'}</button>
          </div>
          <div className="nv-cfg-row">
            <b>Locais de verificação (2)</b>
            <button className="nv-link" onClick={() => setShowLocais((v) => !v)}>EXIBIR E MODIFICAR</button>
          </div>
          {showLocais && <p className="nv-expand-body">C:\Program Files\VessieGPU\Biblioteca · C:\Usuários\{api.userName}\Saved Games\VessieGPU (vitrine — nenhum acesso real ao disco).</p>}
          {cfgRow('Otimizar de maneira automática os jogos e aplicativos adicionados recentemente', undefined, toggle(prefs.autoOpt, () => patchPrefs({ autoOpt: !prefs.autoOpt }), 'Otimizar automaticamente'))}
          <button className="nv-ext-link" onClick={() => setPage('elementos')}><ExternalLink size={15} /> Visualizar jogos e aplicativos compatíveis</button>
          <hr className="nv-hr" />
          <h4 className="nv-cfg-h">Idioma</h4>
          <p className="nv-cfg-desc">Alterar as configurações de idioma do VessieGPU App</p>
          <select className="nv-select" value={prefs.idioma} onChange={(e) => patchPrefs({ idioma: e.target.value })} aria-label="Idioma">
            <option>Português - Brasil (Português)</option><option>English (US)</option><option>Español (España)</option>
          </select>
          <hr className="nv-hr" />
          <h4 className="nv-cfg-h">Tema</h4>
          <p className="nv-cfg-desc">Tema atual do sistema: Escuro (o VessieOS usa tema escuro fixo)</p>
        </>
      )}
      {cfgTab === 'notificacoes' && (
        <>
          {cfgRow('Novidades de drivers', 'Avisar quando houver um novo driver Game Ready (simulado).', toggle(prefs.notifNews, () => patchPrefs({ notifNews: !prefs.notifNews }), 'Novidades'))}
          {cfgRow('Recompensas e resgates', 'Avisar sobre novos cupons disponíveis.', toggle(prefs.notifRewards, () => patchPrefs({ notifRewards: !prefs.notifRewards }), 'Recompensas'))}
          {cfgRow('Dicas de recursos', 'Dicas ocasionais de recursos do painel.', toggle(prefs.notifTips, () => patchPrefs({ notifTips: !prefs.notifTips }), 'Dicas'))}
        </>
      )}
      {cfgTab === 'sobre' && (
        <div className="nv-about">
          <span className="nv-about-logo"><Eye size={30} color="#76b900" /></span>
          <h3>VessieGPU App</h3>
          <p>Versão 3.27 · painel de GPU recriado para o VessieOS no navegador.</p>
          <p className="nv-dim-note">Marca fictícia criada para este sistema (direitos autorais): nenhum produto, driver ou sensor real da marca original é acessado — métricas de GPU/driver são simuladas e ficam salvas só neste navegador.</p>
        </div>
      )}
    </section>
  );

  return (
    <div className="nv-root">
      <aside className="nv-rail" aria-label="Navegação principal">
        {rail.map(({ id, label, Icon }) => (
          <button key={id} className={`nv-rail-item${page === id ? ' ac' : ''}`} onClick={() => setPage(id)} title={label}>
            <Icon size={21} />
            <span>{label}</span>
          </button>
        ))}
      </aside>
      <div className="nv-main">
        <header className="nv-header">
          <h2>{pageTitles[page]}</h2>
          <span className="nv-flex" />
          <button className="nv-ghost-icon" aria-label="Compartilhar" onClick={() => api.notify('VessieGPU', 'Compartilhamento simulado.', 'info')}><Share2 size={17} /></button>
          <button className="nv-ghost-icon" aria-label="Feedback" onClick={() => api.notify('VessieGPU', 'Feedback vai para a Central de Erros.', 'info')}><MessageSquare size={17} /></button>
          <button className="nv-user-chip" onClick={() => setPage('configs')}>
            <span className="nv-ava">{(api.userName || 'V')[0].toUpperCase()}</span>
            <span className="nv-user-name">{api.userName || 'Visitante'}</span>
            <ChevronDown size={14} />
          </button>
        </header>
        <div className="nv-content" ref={contentRef}>
          {page === 'home' && renderHome()}
          {page === 'drivers' && renderDrivers()}
          {page === 'elementos' && renderElementos()}
          {page === 'sistema' && renderSistema()}
          {page === 'resgatar' && renderResgatar()}
          {page === 'configs' && renderConfigs()}
        </div>
      </div>
    </div>
  );
}
