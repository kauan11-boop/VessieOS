import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, ChevronLeft, ChevronRight, ChevronDown, Gamepad2, X, Play, Download,
  ShoppingCart, Star, Trash2, Users, User, Trophy, Globe, Plus, Bot, Settings,
  Info, Heart, LayoutGrid, MessageCircle, Cloud, Clock, FolderOpen,
} from 'lucide-react';
import type { AppApi } from '../types';
import { GAMES } from '../data/games';
import { appById } from '../data/apps';
import '../styles/gamehub-full.css';

/**
 * Game Hub — layout/páginas fiéis ao Steam original das prints, sobre a lógica
 * original portada de JS/core/main.js + JS/apps/games/games.js:
 * buildBaseSteamLibrary/steamLoad (GAMES → biblioteca), steamPlay
 * (comprar grátis → instalar → jogar em janela própria com iframe),
 * Game Hub Plus (favorito, avaliação, conquistas, atividade).
 */

const STEAM_KEY = 'vessieos_steam_lib_v2';
const META_KEY = 'vessie_gamehub_plus_v1';
const TEMPLATES_KEY = 'vessieos_game_templates';
const SOURCES_KEY = 'vessieos_steam_src_v1';
const COIN_CD_KEY = 'vessieos_gh_coin_cd';
const GAMEVIEW_KEY = 'vessieos_gameview';
const ACTIVITY_KEY = 'vessieos_gh_activity';
const STEAM_RECOMMENDED = ['https://snowriderio.io', 'https://azgames.io', 'https://classicgamezone.com', 'https://1v1-lol.gitlab.io'];
const DEFAULT_SOURCES = ['https://snowriderio.io', 'https://azgames.io', 'https://classicgamezone.com'];

interface LibGame {
  id: string; name: string; url: string; icon: string; cover: string;
  added: number; plays: number; owned: boolean;
  installed?: boolean; installing?: boolean; installPct?: number; lastPlay?: number;
}
interface GameMeta { fav?: boolean; rating?: number }
type MetaMap = Record<string, GameMeta>;
interface GameTemplate { name: string; url: string; icon: string; enabled?: boolean }
interface ActivityPost { user: string; text: string; ts: number }
type View = 'library' | 'store' | 'community' | 'downloads' | 'friends' | 'profile' | 'game' | 'ghsettings';
interface NavState { view: View; gameId: string | null }

const ACHIEVEMENTS = [
  { id: 'first-steps', icon: '👣', name: 'Primeiros passos', desc: 'Jogue sua primeira sessão.' },
  { id: 'maratonista', icon: '🔥', name: 'Maratonista', desc: 'Complete 10 sessões de jogo.' },
  { id: 'sem-parar', icon: '⏱️', name: 'Sem parar', desc: 'Acumule 1 hora jogando.' },
  { id: 'coruja', icon: '🦉', name: 'Coruja', desc: 'Jogue entre 23h e 5h.' },
  { id: 'colecionador', icon: '🎮', name: 'Colecionador', desc: 'Tenha 50 jogos na biblioteca.' },
  { id: 'pioneiro-dos', icon: '💾', name: 'Pioneiro DOS', desc: 'Execute um jogo DOS no Emulador.' },
  { id: 'critico', icon: '⭐', name: 'Crítico', desc: 'Avalie 5 jogos.' },
  { id: 'anotador', icon: '📝', name: 'Anotador', desc: 'Salve uma nota sobre um jogo.' },
];

function isValidGameUrl(u: unknown): u is string {
  return typeof u === 'string' && /^https?:\/\//i.test(u.trim());
}
function normalizeGameName(v: unknown): string {
  return String(v ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim().replace(/\s+/g, ' ');
}
function dedupeGames(list: LibGame[]): LibGame[] {
  const seen = new Set<string>();
  const out: LibGame[] = [];
  for (const game of list) {
    const key = `${normalizeGameName(game?.name)}|${normalizeGameName(game?.url)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(game);
  }
  return out;
}
function loadJSON<T>(key: string, fallback: T): T {
  try { const r = localStorage.getItem(key); if (r) return JSON.parse(r) as T; } catch { /* ignore */ }
  return fallback;
}
function saveJSON(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota */ }
}
function loadTemplates(): GameTemplate[] {
  const t = loadJSON<GameTemplate[]>(TEMPLATES_KEY, []);
  return Array.isArray(t) ? t : [];
}
function buildBaseSteamLibrary(): LibGame[] {
  const templates = loadTemplates().filter((t) => t.enabled !== false && isValidGameUrl(t.url))
    .map((t) => ({ id: 'g_' + Math.random().toString(36).slice(2, 9), name: t.name, url: t.url, icon: isValidGameUrl(t.icon) ? t.icon : '', cover: isValidGameUrl(t.icon) ? t.icon : '', added: Date.now(), plays: 0, owned: false }));
  const base = GAMES.filter((g) => isValidGameUrl(g.u)).map((g) => ({
    id: 'g_' + Math.random().toString(36).slice(2, 9), name: g.n, url: g.u,
    icon: isValidGameUrl(g.ic) ? g.ic : '', cover: isValidGameUrl(g.ic) ? g.ic : '',
    added: Date.now(), plays: 0, owned: false,
  }));
  return dedupeGames([...base, ...templates]);
}
/** Dedupe por nome|url + ids únicos (corrige saves antigos com ids duplicados). */
function sanitizeLib(list: LibGame[]): LibGame[] {
  const seen = new Set<string>();
  return dedupeGames(list).map((g) => {
    const item = { ...g, owned: typeof g.owned === 'boolean' ? g.owned : false };
    if (!item.id || seen.has(item.id)) item.id = 'g_' + Math.random().toString(36).slice(2, 9);
    seen.add(item.id);
    return item;
  });
}
function steamLoad(): LibGame[] {
  try {
    const stored = JSON.parse(localStorage.getItem(STEAM_KEY) || 'null') as LibGame[] | null;
    if (Array.isArray(stored)) {
      const base = buildBaseSteamLibrary();
      const merged = base.map((item) => {
        const existing = stored.find((s) => s.name === item.name && s.url === item.url);
        return existing ? { ...item, ...existing } : item;
      });
      const custom = stored.filter((s) => !base.some((b) => b.name === s.name && b.url === s.url));
      const result = sanitizeLib([...merged, ...custom]);
      saveJSON(STEAM_KEY, result);
      return result;
    }
  } catch { /* ignore */ }
  const seed = sanitizeLib(buildBaseSteamLibrary());
  saveJSON(STEAM_KEY, seed);
  return seed;
}
function steamListPrice(g: Pick<LibGame, 'id' | 'name'>): string {
  let h = 0; const s = String(g.id || g.name || '?');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const cents = [2990, 3990, 4990, 5990, 7990, 8990][h % 6];
  return 'R$ ' + (cents / 100).toFixed(2).replace('.', ',');
}
async function fetchText(url: string): Promise<string | null> {
  // Proxies CORS primeiro: fetch direto em site sem ACAO só gera erro no console.
  const tries = [`https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`, `https://corsproxy.io/?url=${encodeURIComponent(url)}`, `https://api.codetabs.com/v1/proxy?quest=${url}`, url];
  for (const t of tries) {
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 7000);
      const r = await fetch(t, { signal: ctrl.signal });
      clearTimeout(to);
      if (r.ok) return await r.text();
    } catch { /* próxima tentativa */ }
  }
  return null;
}
function titleFromHtml(html: string, fallback: string): string {
  const m = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const t = m?.[1]?.trim().replace(/\s+/g, ' ');
  return t ? t.slice(0, 80) : fallback;
}
function slugName(slug: string): string {
  return slug.replace(/^\/+|\/+$/g, '').split(/[-_]+/).filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') || 'Jogo';
}

export function GameHubFull({ api }: { api: AppApi }) {
  const [lib, setLib] = useState<LibGame[]>(() => steamLoad());
  const [hist, setHist] = useState<NavState[]>([{ view: 'library', gameId: null }]);
  const [hi, setHi] = useState(0);
  const [q, setQ] = useState('');
  const [sbQ, setSbQ] = useState('');
  const [semCatOpen, setSemCatOpen] = useState(false);
  const [meta, setMeta] = useState<MetaMap>(() => loadJSON<MetaMap>(META_KEY, {}));
  const [posts, setPosts] = useState<Record<string, ActivityPost[]>>(() => loadJSON<Record<string, ActivityPost[]>>(ACTIVITY_KEY, {}));
  const [postText, setPostText] = useState('');
  const [templates, setTemplates] = useState<GameTemplate[]>(() => loadTemplates());
  const [sources, setSources] = useState<string[]>(() => loadJSON<string[]>(SOURCES_KEY, DEFAULT_SOURCES));
  const [autoOn, setAutoOn] = useState<boolean>(() => loadJSON<boolean>('vessieos_gh_auto', false));
  const [log, setLog] = useState<string[]>([]);
  const [steamInp, setSteamInp] = useState('');
  const [urlInp, setUrlInp] = useState('');
  const [tplName, setTplName] = useState('');
  const [tplUrl, setTplUrl] = useState('');
  const [tplIcon, setTplIcon] = useState('');
  const [featIdx, setFeatIdx] = useState(0);
  const [storeQ, setStoreQ] = useState('');
  const [hostFilter, setHostFilter] = useState<string | null>(null);
  const [sumIdx, setSumIdx] = useState(0);
  const [favOnly, setFavOnly] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const timers = useRef<Map<string, number>>(new Map());
  const autoIdx = useRef(0);
  const libRef = useRef(lib);
  useEffect(() => { libRef.current = lib; }, [lib]);
  useEffect(() => () => { timers.current.forEach((t) => clearInterval(t)); }, []);
  useEffect(() => { saveJSON('vessieos_gh_auto', autoOn); }, [autoOn]);

  const cur = hist[hi] ?? { view: 'library' as View, gameId: null };
  const view = cur.view;
  const navigate = (v: View, gameId: string | null = null) => {
    setHist((h) => [...h.slice(0, hi + 1), { view: v, gameId }]);
    setHi(hi + 1);
  };
  const goBack = () => { if (hi > 0) setHi(hi - 1); };
  const goFwd = () => { if (hi < hist.length - 1) setHi(hi + 1); };
  const openGame = (id: string) => navigate('game', id);

  const persist = (next: LibGame[]) => { libRef.current = next; setLib(next); saveJSON(STEAM_KEY, next); };
  const patchGame = (id: string, patch: Partial<LibGame>) =>
    persist(libRef.current.map((g) => (g.id === id ? { ...g, ...patch } : g)));
  const addLog = (line: string) => setLog((l) => [line, ...l].slice(0, 30));
  const setMetaOf = (id: string, patch: Partial<GameMeta>) =>
    setMeta((prev) => { const next = { ...prev, [id]: { ...prev[id], ...patch } }; saveJSON(META_KEY, next); return next; });

  const owned = lib.filter((g) => g.owned);
  const selected = cur.gameId ? lib.find((g) => g.id === cur.gameId) ?? null : null;
  const totalPlays = lib.reduce((s, g) => s + (g.plays || 0), 0);
  const ratedCount = Object.values(meta).filter((m) => m && m.rating && m.rating > 0).length;

  // ---- steamPlay (original): gates owned/installed → plays++ → VessieCoin → janela própria com iframe
  const steamPlay = (g: LibGame) => {
    if (!g.owned) { api.notify('Game Hub', '💳 Adquira grátis na LOJA primeiro!', 'error'); return; }
    if (!g.installed) { api.notify('Game Hub', '📦 Instale o jogo primeiro!', 'error'); return; }
    patchGame(g.id, { plays: (g.plays || 0) + 1, lastPlay: Date.now() });
    earnCoin(g);
    try {
      localStorage.setItem(GAMEVIEW_KEY, JSON.stringify({ url: g.url, name: g.name, icon: g.icon || g.cover }));
      window.dispatchEvent(new CustomEvent('vessieos:gameview', { detail: { url: g.url, name: g.name, icon: g.icon || g.cover } }));
    } catch { /* ignore */ }
    api.openApp('gameview');
  };
  const earnCoin = (g: LibGame) => {
    try {
      const cd = loadJSON<Record<string, number>>(COIN_CD_KEY, {});
      if (Date.now() - (cd[g.id] || 0) < 120_000) return;
      cd[g.id] = Date.now(); saveJSON(COIN_CD_KEY, cd);
      const raw = localStorage.getItem('vessiecoin_wallet');
      if (raw === null) { localStorage.setItem('vessiecoin_wallet', '255'); return; }
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === 'number') localStorage.setItem('vessiecoin_wallet', String(parsed + 5));
      else if (parsed && typeof parsed === 'object') {
        const o = parsed as Record<string, unknown>;
        for (const k of ['balance', 'amount', 'saldo', 'coins']) {
          if (typeof o[k] === 'number') { o[k] = (o[k] as number) + 5; break; }
        }
        localStorage.setItem('vessiecoin_wallet', JSON.stringify(o));
      }
      window.dispatchEvent(new CustomEvent('vessiecoin:change'));
    } catch { /* best-effort como no legado */ }
  };
  const buy = (g: LibGame) => { patchGame(g.id, { owned: true }); api.notify('Game Hub', `${g.name} adicionado à biblioteca (grátis)!`, 'success'); };
  const install = (g: LibGame) => {
    if (timers.current.has(g.id)) return;
    patchGame(g.id, { installing: true, installed: false, installPct: 0 });
    const t = window.setInterval(() => {
      const curG = libRef.current.find((x) => x.id === g.id);
      if (!curG) { clearInterval(t); timers.current.delete(g.id); return; }
      const pct = Math.min(100, (curG.installPct || 0) + 4 + Math.random() * 6);
      const done = pct >= 100;
      if (done) {
        clearInterval(t); timers.current.delete(g.id);
        patchGame(g.id, { installPct: 100, installing: false, installed: true });
        api.notify('Game Hub', `${g.name} instalado!`, 'success');
      } else {
        patchGame(g.id, { installPct: Math.floor(pct), installing: true });
      }
    }, 110);
    timers.current.set(g.id, t);
  };
  const removeGame = (id: string, e?: { stopPropagation: () => void }) => {
    e?.stopPropagation();
    persist(libRef.current.filter((g) => g.id !== id));
    if (cur.gameId === id) navigate('library');
  };
  const addGame = (name: string, url: string, icon: string) => {
    if (libRef.current.some((g) => g.url === url)) { addLog(`Já existe: ${name}`); return false; }
    const item: LibGame = { id: 'g_' + Math.random().toString(36).slice(2, 9), name, url, icon, cover: icon, added: Date.now(), plays: 0, owned: false };
    persist([...libRef.current, item]);
    addLog(`Adicionado à Loja: ${name}`);
    return true;
  };
  const collectSingle = async (raw: string) => {
    const url = /^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`;
    addLog(`Coletando ${url}…`);
    const html = await fetchText(url);
    let name = slugName(new URL(url).pathname.split('/').filter(Boolean).pop() || new URL(url).hostname);
    if (html) name = titleFromHtml(html, name);
    const icon = `${new URL(url).origin}/favicon.ico`;
    if (addGame(name, url, icon)) api.notify('Game Hub', `${name} adicionado à Loja!`, 'success');
  };
  const collectSite = async (raw: string) => {
    const base = /^https?:\/\//i.test(raw.trim()) ? raw.trim().replace(/\/+$/, '') : `https://${raw.trim()}`;
    addLog(`Explorando ${base}…`);
    const html = await fetchText(base);
    if (!html) { addLog(`Falha ao acessar ${base} (rede/CORS).`); api.notify('Game Hub', `Não consegui acessar ${base} — verifique a conexão.`, 'warn'); return; }
    const host = new URL(base).hostname;
    const links = new Set<string>();
    for (const m of html.matchAll(/href=["']([^"']+)["']/gi)) {
      const href = m[1];
      if (!href) continue;
      try {
        const u = new URL(href, base);
        if (u.hostname !== host || u.pathname.length < 2) continue;
        if (/\.(png|jpe?g|svg|css|js|ico|webp|woff2?)$/i.test(u.pathname)) continue;
        links.add(u.origin + u.pathname.replace(/\/+$/, ''));
      } catch { /* href inválido */ }
      if (links.size >= 12) break;
    }
    let added = 0;
    for (const url of links) {
      const slug = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
      if (addGame(slugName(slug), url, `${new URL(url).origin}/favicon.ico`)) added++;
    }
    addLog(`${added} jogo(s) coletado(s) de ${host}.`);
    api.notify('Game Hub', added ? `${added} jogo(s) coletado(s) em ${host}!` : `Nenhum jogo novo encontrado em ${host}.`, added ? 'success' : 'warn');
  };
  const importSteam = async (raw: string) => {
    const m = raw.match(/app\/(\d+)/) || raw.match(/\b(\d{2,7})\b/);
    if (!m) { addLog('AppID inválido — cole um número ou link da Steam.'); return; }
    const appid = m[1];
    addLog(`Detectando jogo Steam ${appid}…`);
    try {
      const r = await fetch(`https://store.steampowered.com/api/appdetails?appids=${appid}&l=pt-BR&cc=BR`);
      const j = (await r.json()) as Record<string, { success?: boolean; data?: { name?: string; header_image?: string } }>;
      const d = j[appid]?.success ? j[appid].data : undefined;
      if (d?.name) {
        addGame(d.name, `https://store.steampowered.com/app/${appid}/`, d.header_image || `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`);
        api.notify('Game Hub', `${d.name} importado da Steam!`, 'success');
        return;
      }
      throw new Error('sem dados');
    } catch {
      addLog('API da Steam não respondeu daqui (CORS) — adicionando pelo AppID com capa oficial.');
      addGame(`Steam App ${appid}`, `https://store.steampowered.com/app/${appid}/`, `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`);
    }
  };
  const saveTemplate = () => {
    if (!tplName.trim() || !isValidGameUrl(tplUrl.trim())) { api.notify('Game Hub', 'Informe nome e URL válida do template.', 'warn'); return; }
    const t = [...templates, { name: tplName.trim(), url: tplUrl.trim(), icon: tplIcon.trim() }];
    setTemplates(t); saveJSON(TEMPLATES_KEY, t);
    setTplName(''); setTplUrl(''); setTplIcon('');
    api.notify('Game Hub', 'Template salvo — ele entra na biblioteca ao reabrir.', 'success');
  };
  const removeTemplate = (i: number) => { const t = templates.filter((_, j) => j !== i); setTemplates(t); saveJSON(TEMPLATES_KEY, t); };
  const removeSource = (s: string) => { const n = sources.filter((x) => x !== s); setSources(n); saveJSON(SOURCES_KEY, n); };
  const exportBackup = () => {
    const blob = new Blob([JSON.stringify(libRef.current, null, 2)], { type: 'application/json' });
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = u; a.download = 'vessieos-biblioteca.json'; a.click();
    URL.revokeObjectURL(u);
  };
  const importBackup = async (file: File) => {
    try {
      const data = JSON.parse(await file.text()) as LibGame[];
      if (!Array.isArray(data)) throw new Error('formato');
      persist(sanitizeLib([...buildBaseSteamLibrary(), ...data].map((g) => ({ ...g, owned: g.owned ?? false }))));
      api.notify('Game Hub', 'Biblioteca importada.', 'success');
    } catch { api.notify('Game Hub', 'Arquivo de backup inválido.', 'error'); }
  };
  const addPost = (g: LibGame) => {
    const text = postText.trim();
    if (!text) return;
    const next = { ...posts, [g.id]: [{ user: api.userName, text, ts: Date.now() }, ...(posts[g.id] ?? [])] };
    setPosts(next); saveJSON(ACTIVITY_KEY, next);
    setPostText('');
  };

  useEffect(() => {
    if (!autoOn) return;
    const t = setInterval(() => {
      const src = STEAM_RECOMMENDED[autoIdx.current % STEAM_RECOMMENDED.length];
      autoIdx.current++;
      void collectSite(src);
    }, 30_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOn]);

  const matchesQ = (g: LibGame, term: string) => !term || normalizeGameName(g.name).includes(normalizeGameName(term));
  const sbInstalled = useMemo(() => owned.filter((g) => matchesQ(g, sbQ)).slice().sort((a, b) => a.name.localeCompare(b.name)), [owned, sbQ]);
  const sbSemCat = useMemo(() => lib.filter((g) => !g.owned && matchesQ(g, sbQ)).slice().sort((a, b) => a.name.localeCompare(b.name)), [lib, sbQ]);
  const recent = useMemo(() => owned.filter((g) => matchesQ(g, q)).slice().sort((a, b) => (b.lastPlay || b.added) - (a.lastPlay || a.added)).slice(0, 10), [owned, q]);
  const upNext = useMemo(() => owned.filter((g) => matchesQ(g, q) && !recent.some((r) => r.id === g.id)).slice().sort((a, b) => (a.lastPlay || 0) - (b.lastPlay || 0)).slice(0, 10), [owned, q, recent]);
  const gridFiltered = useMemo(() => owned.filter((g) => matchesQ(g, q)), [owned, q]);
  const autoHosts = useMemo(() => [...new Set(GAMES.flatMap((g) => { try { return [new URL(g.u).origin]; } catch { return []; } }))], []);
  const countByHost = (host: string) => lib.filter((g) => { try { return new URL(g.url).host === host; } catch { return false; } }).length;

  const unlocked = (id: string): boolean => {
    const hour = new Date().getHours();
    switch (id) {
      case 'first-steps': return totalPlays > 0;
      case 'maratonista': return totalPlays >= 10;
      case 'sem-parar': return totalPlays >= 3;
      case 'coruja': return totalPlays > 0 && (hour >= 23 || hour < 5);
      case 'colecionador': return lib.length >= 50;
      case 'critico': return ratedCount >= 5;
      default: return false;
    }
  };
  const achDone = ACHIEVEMENTS.filter((a) => unlocked(a.id)).length;

  const coverEl = (g: LibGame, cls: string) => (
    <>
      {g.cover ? <img className={cls} src={g.cover} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : null}
      <div className="ghf-fb" style={{ display: g.cover ? 'none' : 'flex' }}>{(g.name || '?')[0].toUpperCase()}</div>
    </>
  );

  const renderShelfCard = (g: LibGame, big = false) => (
    <article key={g.id} className={`ghf-shelf${big ? ' big' : ''}`} onClick={() => openGame(g.id)}>
      {coverEl(g, 'ghf-cv')}
      {g.plays === 0 && <span className="ghf-novo">NOVO</span>}
      <div className="ghf-shelf-bar">
        <button className="ghf-play-sq" title="Jogar" aria-label={`Jogar ${g.name}`} onClick={(e) => { e.stopPropagation(); steamPlay(g); }}>
          {g.installed ? <Play size={18} fill="currentColor" /> : <Download size={17} />}
        </button>
        <div className="ghf-shelf-meta">
          <strong>{g.name}</strong>
          {big
            ? <small><b className="ghf-tempo-label">TEMPO DE JOGO</b> · Últimas duas semanas: {g.plays || 0} sessões · Total: {g.plays || 0} sessões</small>
            : <small>{g.plays || 0} sessões</small>}
        </div>
      </div>
    </article>
  );

  const renderGamePage = (g: LibGame) => {
    const m = meta[g.id] ?? {};
    const myPosts = posts[g.id] ?? (g.added ? [{ user: 'Vessie', text: 'Boa jogatina! 💜 Clique em JOGAR e depois conta pra gente o que achou.', ts: g.added }] : []);
    const lastDate = g.lastPlay ? new Date(g.lastPlay).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' }) : '—';
    return (
      <section className="ghf-gamepage">
        <div className="ghf-ghero" style={g.cover ? { backgroundImage: `url("${g.cover}")` } : undefined}>
          {!g.cover && <span className="ghf-ghero-fb">{g.name}</span>}
          <div className="ghf-ghero-shade" />
          {g.installed && <span className="ghf-badge-inst">INSTALADO</span>}
          {!g.owned && <span className="ghf-badge-off">{steamListPrice(g)} · -100%</span>}
        </div>

        <div className="ghf-actionbar">
          {g.installing ? (
            <div className="ghf-install-bar grow"><div style={{ width: `${g.installPct || 0}%` }} /><span>Instalando… {g.installPct || 0}%</span></div>
          ) : g.installed ? (
            <button className="ghf-play-split" onClick={() => steamPlay(g)}>
              <span className="ghf-play-main"><Play size={17} fill="currentColor" /> JOGAR</span>
              <span className="ghf-play-chev" onClick={(e) => { e.stopPropagation(); api.notify('Game Hub', `${g.name}: ${g.url}`, 'info'); }}><ChevronDown size={15} /></span>
            </button>
          ) : g.owned ? (
            <button className="ghf-play-split install" onClick={() => install(g)}>
              <span className="ghf-play-main"><Download size={16} /> INSTALAR</span>
            </button>
          ) : (
            <button className="ghf-play-split buy" onClick={() => buy(g)}>
              <span className="ghf-play-main"><ShoppingCart size={16} /> COMPRAR GRÁTIS</span>
            </button>
          )}
          <div className="ghf-action-meta">
            <span><small><Cloud size={12} /> STATUS NA NUVEM</small><b>Salvo no navegador</b></span>
            <span><small><Clock size={12} /> ÚLTIMA SESSÃO</small><b>{lastDate}</b></span>
            <span><small>TEMPO DE JOGO</small><b>{g.plays || 0} {(g.plays || 0) === 1 ? 'sessão' : 'sessões'}</b></span>
            <span><small><Trophy size={12} /> CONQUISTAS</small><b>{achDone}/{ACHIEVEMENTS.length}</b></span>
          </div>
          <div className="ghf-action-icons">
            <button title="Executar executável local na Biblioteca (pasta do PC)" aria-label="Executar .exe local via Biblioteca" onClick={() => { try { localStorage.setItem('vessieos_emulator_target', JSON.stringify({ gameName: g.name, url: g.url })); } catch { /* ignore */ } api.openApp('emulator'); }}><FolderOpen size={16} /></button>
            <button title="Configurações do jogo" aria-label="Configurações do jogo" onClick={() => api.openApp('settings')}><Settings size={16} /></button>
            <button title="Informações" aria-label="Informações do jogo" onClick={() => api.notify('Game Hub', `${g.name}\n${g.url}\n${g.plays || 0} sessões`, 'info')}><Info size={16} /></button>
            <button title={m.fav ? 'Remover dos favoritos' : 'Favoritar'} aria-label="Favoritar" aria-pressed={!!m.fav} className={m.fav ? 'fav-on' : ''} onClick={() => setMetaOf(g.id, { fav: !m.fav })}><Heart size={16} fill={m.fav ? '#e94f6d' : 'transparent'} color={m.fav ? '#e94f6d' : '#c7d5e0'} /></button>
            <button title="Remover da biblioteca" aria-label="Remover da biblioteca" onClick={() => removeGame(g.id)}><Trash2 size={16} /></button>
          </div>
        </div>

        <div className="ghf-detail-rate">
          <span>Avaliação:</span>
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} onClick={() => setMetaOf(g.id, { rating: n })} aria-label={`Avaliar com ${n} estrela(s)`}>
              <Star size={17} fill={(m.rating || 0) >= n ? '#f1c40f' : 'transparent'} color={(m.rating || 0) >= n ? '#f1c40f' : '#67708a'} />
            </button>
          ))}
        </div>

        <div className="ghf-subtabs">
          <button className="ac">Página na loja</button>
          {['Central da Comunidade', 'Discussões', 'Guias', 'Suporte'].map((t) => (
            <button key={t} onClick={() => api.notify('Game Hub', `🚧 ${t} em breve`, 'warn')}>{t}</button>
          ))}
        </div>

        {(() => {
          const thumbs = [g, ...owned.filter((x) => x.id !== g.id)].slice(0, 6);
          const vis = [0, 1, 2].map((i) => thumbs[(sumIdx + i) % Math.max(1, thumbs.length)]).filter(Boolean) as LibGame[];
          return (
            <section className="ghf-summary">
              <div className="ghf-summary-head">
                <h4>RESUMO PÓS-JOGO</h4>
                <span className="ghf-flex" />
                <button className="ghf-icon-btn sm" aria-label="Capturas anteriores" onClick={() => setSumIdx((s) => (s - 1 + Math.max(1, thumbs.length)) % Math.max(1, thumbs.length))}><ChevronLeft size={15} /></button>
                <button className="ghf-icon-btn sm" aria-label="Próximas capturas" onClick={() => setSumIdx((s) => (s + 1) % Math.max(1, thumbs.length))}><ChevronRight size={15} /></button>
              </div>
              <div className="ghf-summary-row">
                {vis.map((t) => (
                  <div key={t.id} className="ghf-summary-thumb">
                    {t.cover ? <img src={t.cover} alt={t.name} loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <span>{t.name}</span>}
                    <small>{t.name}</small>
                  </div>
                ))}
              </div>
            </section>
          );
        })()}

        <div className="ghf-gamecols">
          <section className="ghf-activity">
            <h4>ATIVIDADE</h4>
            <div className="ghf-post-form">
              <span className="ghf-ava sm">{(api.userName || 'V')[0].toUpperCase()}</span>
              <input value={postText} onChange={(e) => setPostText(e.target.value)} placeholder="Diga algo sobre o jogo aos seus amigos..." onKeyDown={(e) => e.key === 'Enter' && addPost(g)} />
              <button className="ghf-btn sm" disabled={!postText.trim()} onClick={() => addPost(g)}>Publicar</button>
            </div>
            <span className="ghf-act-date">{new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase()}</span>
            {myPosts.map((p, i) => (
              <div key={i} className="ghf-post">
                <span className="ghf-ava sm">{p.user[0]?.toUpperCase()}</span>
                <div><b>{p.user}</b><p>{p.text}</p><small>{new Date(p.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</small></div>
              </div>
            ))}
            {!myPosts.length && <p className="ghf-act-empty">Nenhuma atividade ainda — seja o primeiro a postar.</p>}
          </section>

          <aside className="ghf-achside">
            <h4>AMIGOS QUE JOGAM</h4>
            <div className="ghf-friend-row"><span className="ghf-ava sm" style={{ background: '#5cb85c' }}>V</span><div><b>Vessie</b><small>1 amigo jogou anteriormente</small></div></div>
            <div className="ghf-friend-row"><span className="ghf-ava sm" style={{ background: '#67708a' }}>S</span><div><b>Sistema</b><small>1 amigo tem {g.name} na lista de desejos</small></div></div>
            <button className="nv-link ghf-friend-viewall" onClick={() => navigate('friends')}>Ver todos os amigos que jogam</button>
            <h4 style={{ marginTop: 18 }}>CONQUISTAS</h4>
            <div className="ghf-ach-count">{achDone}/{ACHIEVEMENTS.length} alcançadas ({Math.round((achDone / ACHIEVEMENTS.length) * 100)}%)</div>
            <div className="ghf-ach-prog"><div style={{ width: `${(achDone / ACHIEVEMENTS.length) * 100}%` }} /></div>
            {ACHIEVEMENTS.map((a) => {
              const un = unlocked(a.id);
              return (
                <div key={a.id} className={`ghf-achrow${un ? ' un' : ''}`} title={a.desc}>
                  <span className="ghf-ach-ic">{a.icon}</span>
                  <span><b>{a.name}</b><small>{a.desc}</small></span>
                </div>
              );
            })}
          </aside>
        </div>
      </section>
    );
  };

  const inLibrary = view === 'library' || view === 'game';

  return (
    <div className="ghf-root">
      {/* barra de menus do Steam */}
      <div className="ghf-menubar">
        <span className="ghf-menu-logo"><Gamepad2 size={17} color="#c7d5e0" /> Steam</span>
        <button onClick={() => api.notify('Game Hub', 'Menu visual — use as abas abaixo.', 'info')}>Exibir</button>
        <button onClick={() => navigate('friends')}>Amigos</button>
        <button onClick={() => navigate('library')}>Jogos</button>
        <button onClick={() => api.openApp('about')}>Ajuda</button>
        <span className="ghf-flex" />
        <span className="ghf-user-wrap">
          <button className="ghf-menu-user" onClick={() => setUserMenuOpen((v) => !v)} aria-expanded={userMenuOpen} aria-haspopup="menu">
            <span className="ghf-ava sm">{(api.userName || 'V')[0].toUpperCase()}</span>
            {api.userName || 'Visitante'} <ChevronDown size={13} />
          </button>
          {userMenuOpen && (
            <div className="ghf-user-menu" role="menu">
              <button role="menuitem" onClick={() => { setUserMenuOpen(false); navigate('profile'); }}><User size={14} /> Perfil do jogador</button>
              <button role="menuitem" onClick={() => { setUserMenuOpen(false); navigate('ghsettings'); }}><Settings size={14} /> Configurações do Game Hub</button>
              <hr />
              <button role="menuitem" onClick={() => { setUserMenuOpen(false); api.notify('Game Hub', 'A sessão continua no VessieOS — use o menu de energia do sistema para sair.', 'info'); }}><X size={14} /> Sair (info)</button>
            </div>
          )}
        </span>
      </div>

      {/* navegação principal */}
      <div className="ghf-navrow">
        <button className="ghf-nav-arrow" onClick={goBack} disabled={hi === 0} aria-label="Voltar"><ChevronLeft size={17} /></button>
        <button className="ghf-nav-arrow" onClick={goFwd} disabled={hi >= hist.length - 1} aria-label="Avançar"><ChevronRight size={17} /></button>
        <button className={`ghf-nav-tab ${view === 'store' ? 'ac' : ''}`} onClick={() => navigate('store')}>LOJA</button>
        <button className={`ghf-nav-tab ${inLibrary ? 'ac' : ''}`} onClick={() => navigate('library')}>BIBLIOTECA</button>
        <button className={`ghf-nav-tab ${view === 'community' ? 'ac' : ''}`} onClick={() => navigate('community')}>COMUNIDADE</button>
        <button className={`ghf-nav-tab ${view === 'profile' ? 'ac' : ''}`} onClick={() => navigate('profile')}>{(api.userName || 'visitante').toUpperCase()}</button>
      </div>

      <div className="ghf-body">
        {inLibrary && (
          <aside className="ghf-sb">
            <button className="ghf-sb-home-top" onClick={() => navigate('library')}><LayoutGrid size={15} /> Página inicial</button>
            <div className="ghf-sb-cats">
              <span>Jogos e Softwares</span><ChevronDown size={14} />
            </div>
            <label className="ghf-sb-search"><Search size={14} /><input value={sbQ} onChange={(e) => setSbQ(e.target.value)} placeholder="Pesquisar" /></label>
            <div className="ghf-sb-sec">
              <span>— INSTALADO ({sbInstalled.length})</span>
            </div>
            <nav className="ghf-sb-list" aria-label="Jogos instalados">
              {sbInstalled.map((g) => (
                <button key={g.id} className={`ghf-sb-item${selected?.id === g.id ? ' ac' : ''}`} onClick={() => openGame(g.id)}>
                  {g.icon ? <img src={g.icon} alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : null}
                  <span>{g.name}</span>
                </button>
              ))}
              {!sbInstalled.length && <span className="ghf-sb-empty">Nenhum jogo comprado ainda — visite a LOJA.</span>}
            </nav>
            <button className="ghf-sb-seccat" onClick={() => setSemCatOpen((v) => !v)} aria-expanded={semCatOpen}>
              {semCatOpen ? '—' : '+'} SEM CATEGORIA ({sbSemCat.length})
            </button>
            {semCatOpen && (
              <nav className="ghf-sb-list small" aria-label="Sem categoria">
                {sbSemCat.slice(0, 40).map((g) => (
                  <button key={g.id} className={`ghf-sb-item${selected?.id === g.id ? ' ac' : ''}`} onClick={() => openGame(g.id)}>
                    {g.icon ? <img src={g.icon} alt="" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : null}
                    <span>{g.name}</span>
                  </button>
                ))}
              </nav>
            )}
          </aside>
        )}

        <div className="ghf-main">
          {view === 'game' && selected && renderGamePage(selected)}
          {view === 'game' && !selected && (
            <section className="ghf-view"><div className="ghf-empty"><Gamepad2 size={44} /><div>Jogo não encontrado na biblioteca.</div></div></section>
          )}

          {view === 'library' && (
            <section className="ghf-view">
              {owned.length === 0 ? (
                <div className="ghf-empty">
                  <Gamepad2 size={48} />
                  <div>Sua biblioteca está vazia</div>
                  <p>Vá em <b>LOJA</b>, colete jogos e clique em <b>COMPRAR</b> (grátis) para tê-los aqui</p>
                  <button className="ghf-btn" onClick={() => navigate('store')}><ShoppingCart size={14} /> Ir para a Loja</button>
                </div>
              ) : (
                <>
                  <div className="ghf-sec-row">
                    <h3>Atualizações para você</h3>
                    <span className="ghf-sec-hint">da sua biblioteca</span>
                  </div>
                  <div className="ghf-hrow">
                    {owned.slice().sort((a, b) => b.added - a.added).slice(0, 6).map((g) => (
                      <article key={'upd' + g.id} className="ghf-upd-card" onClick={() => openGame(g.id)}>
                        {coverEl(g, 'ghf-cv')}
                        <div className="ghf-upd-meta"><b>{g.name}</b><small>{g.plays ? 'Atualização recente na sua biblioteca' : 'Novo na sua biblioteca — experimente hoje'}</small></div>
                      </article>
                    ))}
                  </div>
                  <div className="ghf-sec-row">
                    <h3>Jogos recentes <ChevronDown size={15} /></h3>
                    <span className="ghf-sec-hint">hoje</span>
                  </div>
                  <div className="ghf-hrow">
                    {recent.map((g) => renderShelfCard(g, true))}
                  </div>
                  {!!upNext.length && (
                    <>
                      <div className="ghf-sec-row">
                        <h3>Jogar a seguir <ChevronDown size={15} /></h3>
                      </div>
                      <p className="ghf-sec-sub">Jogadores como você adoram estes jogos da sua biblioteca que você ainda não jogou</p>
                      <div className="ghf-hrow">
                        {upNext.map((g) => renderShelfCard(g))}
                      </div>
                    </>
                  )}
                  {owned.length > 0 && (
                    <>
                      <div className="ghf-sec-row" style={{ marginTop: 22 }}>
                        <h3>Atividade recente de amigos</h3>
                      </div>
                      <div className="ghf-hrow">
                        {owned.slice(0, 4).map((g, i) => (
                          <article key={'fract' + g.id} className="ghf-friendact-card" onClick={() => openGame(g.id)}>
                            {coverEl(g, 'ghf-cv')}
                            <div className="ghf-friendact-meta">
                              <div className="ghf-friendact-avas">
                                <span className="ghf-miniava" style={{ background: '#5cb85c' }}>V</span>
                                <span className="ghf-miniava" style={{ background: '#66c0f4' }}>{(api.userName || 'V')[0].toUpperCase()}</span>
                                {i % 2 === 0 && <span className="ghf-miniava" style={{ background: '#e94f6d' }}>S</span>}
                              </div>
                              <small>{i % 2 === 0 ? 'Vessie e Sistema estão jogando' : 'Vessie está jogando agora'}</small>
                            </div>
                          </article>
                        ))}
                      </div>
                    </>
                  )}
                  <div className="ghf-sec-row" style={{ marginTop: 22 }}>
                    <h3>Todos os jogos <ChevronDown size={15} /></h3>
                    <span className="ghf-sec-hint">{gridFiltered.length} na biblioteca</span>
                    <span className="ghf-flex" />
                    <button className="ghf-icon-btn" onClick={exportBackup} title="Backup da biblioteca (exportar)"><Download size={15} /></button>
                    <label className="ghf-icon-btn" title="Importar backup">
                      <Plus size={15} />
                      <input type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importBackup(f); e.target.value = ''; }} />
                    </label>
                  </div>
                  <div className="ghf-grid">
                    {gridFiltered.map((g) => (
                      <article key={g.id} className="ghf-card" onClick={() => openGame(g.id)}>
                        <button className="ghf-del" title="Remover" aria-label={`Remover ${g.name}`} onClick={(e) => removeGame(g.id, e)}><X size={13} /></button>
                        {meta[g.id]?.fav && <span className="ghf-fav-badge"><Star size={12} fill="#f1c40f" color="#f1c40f" /></span>}
                        {coverEl(g, 'ghf-cv')}
                        <div className="ghf-meta">
                          <div className="ghf-ttl" title={g.name}>{g.name}</div>
                          <div className="ghf-sub"><span>{g.plays || 0} sessões</span><Gamepad2 size={13} color="#66c0f4" /></div>
                        </div>
                      </article>
                    ))}
                  </div>
                  {!gridFiltered.length && <p className="ghf-empty-note">Nada encontrado para “{q}”.</p>}
                </>
              )}
            </section>
          )}

          {view === 'store' && (
            <section className="ghf-view">
              <div className="ghf-hdr"><h2>LOJA · Coletor Automático</h2></div>
              {(() => {
                const pool = lib.filter((g) => !g.owned);
                const feat = pool.length ? pool[featIdx % pool.length] : null;
                const favCount = Object.values(meta).filter((m) => m?.fav).length;
                const hostLabel = (host: string) => ({
                  'snowriderio.io': 'Jogos Web em Alta', 'azgames.io': 'Jogos Online', 'classicgamezone.com': 'Clássicos Retrô',
                  '1v1-lol.gitlab.io': 'Multiplayer Arena', 'orbit-kick.com': 'Arcade & Física', 'escaperoadcity.org': 'Corrida & Drift',
                  'snowroad.io': 'Corrida na Neve', 'hollowknight.io': 'Aventura Plataforma',
                } as Record<string, string>)[host] || host;
                const hosts = [...new Map(pool.flatMap((g) => { try { return [[new URL(g.url).host, g.url] as const]; } catch { return []; } })).entries()]
                  .map(([host]) => ({ host, label: hostLabel(host), count: pool.filter((g) => { try { return new URL(g.url).host === host; } catch { return false; } }).length }))
                  .sort((a, b) => b.count - a.count).slice(0, 8);
                return (
                  <>
                    <div className="ghf-storebar">
                      {['Explorar', 'Recomendações', 'Categorias', 'Hardware', 'Modos de jogar', 'Mais'].map((t) => (
                        <button key={t} onClick={() => api.notify('Game Hub', `${t}: vitrine da loja abaixo.`, 'info')}>{t} <ChevronDown size={13} /></button>
                      ))}
                      <span className="ghf-flex" />
                      <label className="ghf-store-search"><Search size={14} /><input value={storeQ} onChange={(e) => setStoreQ(e.target.value)} placeholder="Pesquisar a loja" /></label>
                      <button className={`ghf-wishlist${favOnly ? ' on' : ''}`} onClick={() => setFavOnly((v) => !v)}><Heart size={14} fill={favOnly ? '#e94f6d' : 'transparent'} color="#e94f6d" /> Lista de desejos ({favCount})</button>
                    </div>

                    {feat && (
                      <>
                        <div className="ghf-sec-h"><h3>DESTAQUES E RECOMENDADOS</h3></div>
                        <div className="ghf-feat">
                          <button className="ghf-feat-arrow" aria-label="Destaque anterior" onClick={() => setFeatIdx((s) => (s - 1 + pool.length) % Math.max(1, pool.length))}><ChevronLeft size={20} /></button>
                          <div className="ghf-feat-main" onClick={() => openGame(feat.id)}>
                            {feat.cover ? <img src={feat.cover} alt={feat.name} onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <span className="ghf-ghero-fb">{feat.name}</span>}
                            <div className="ghf-feat-shade" />
                            <b className="ghf-feat-title">{feat.name}</b>
                          </div>
                          <aside className="ghf-feat-side">
                            <b className="ghf-feat-name">{feat.name}</b>
                            <div className="ghf-feat-thumbs">
                              {[feat, ...pool.filter((g) => g.id !== feat.id)].slice(0, 4).map((t) => (
                                <button key={t.id} onClick={() => setFeatIdx(pool.findIndex((g) => g.id === t.id))} title={t.name}>
                                  {t.cover ? <img src={t.cover} alt={t.name} loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <span>{t.name[0]}</span>}
                                </button>
                              ))}
                            </div>
                            <p className="ghf-feat-rec">Recomendado porque você jogou</p>
                            <div className="ghf-feat-tags">
                              <span>{hostLabel(new URL(feat.url).host)}</span><span>Web</span><span>{feat.plays ? 'Jogado' : 'Novo'}</span>
                            </div>
                            <div className="ghf-feat-price"><s>{steamListPrice(feat)}</s><span className="ghf-off-badge">-100%</span><b>Grátis</b></div>
                          </aside>
                          <button className="ghf-feat-arrow" aria-label="Próximo destaque" onClick={() => setFeatIdx((s) => (s + 1) % Math.max(1, pool.length))}><ChevronRight size={20} /></button>
                        </div>

                        <div className="ghf-sec-h"><h3>DESCONTOS E EVENTOS</h3><span className="ghf-flex" /><button className="ghf-linklike" onClick={() => { setHostFilter(null); setStoreQ(''); setFavOnly(false); }}>VER TUDO</button></div>
                        <div className="ghf-deals">
                          {pool.slice(featIdx % Math.max(1, pool.length), (featIdx % Math.max(1, pool.length)) + 3).concat(pool.slice(0, 3)).slice(0, 3).map((g) => (
                            <article key={'deal' + g.id} className="ghf-deal-card" onClick={() => openGame(g.id)}>
                              {g.cover ? <img src={g.cover} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : <span className="ghf-deal-fb">{g.name}</span>}
                              <div className="ghf-deal-bar">
                                <span className="ghf-deal-label">OFERTA DO FIM DE SEMANA</span>
                                <b>{g.name}</b>
                                <span className="ghf-deal-price"><span className="ghf-off-badge">-100%</span> {steamListPrice(g)}</span>
                              </div>
                            </article>
                          ))}
                        </div>

                        <div className="ghf-sec-h"><h3>NAVEGAR POR CATEGORIA</h3></div>
                        <div className="ghf-cat-tiles">
                          {hosts.map((h, i) => (
                            <button key={h.host} className={`ghf-cat-tile${hostFilter === h.host ? ' on' : ''}`} style={{ background: `linear-gradient(130deg, hsl(${(i * 67) % 360} 55% 26%), hsl(${(i * 67 + 40) % 360} 60% 14%))` }}
                              onClick={() => setHostFilter((cur) => (cur === h.host ? null : h.host))}>
                              <b>{h.label}</b><small>{h.count} jogos</small>
                            </button>
                          ))}
                        </div>
                        {(hostFilter || storeQ || favOnly) && (
                          <p className="ghf-filter-note">Filtros ativos na vitrine{hostFilter ? ` · ${hostLabel(hostFilter)}` : ''}{storeQ ? ` · “${storeQ}”` : ''}{favOnly ? ' · só favoritos' : ''} <button className="ghf-linklike" onClick={() => { setHostFilter(null); setStoreQ(''); setFavOnly(false); }}>limpar</button></p>
                        )}
                      </>
                    )}
                  </>
                );
              })()}
              <p className="ghf-store-hint">Coletar e importar jogos ficam no botão <b>+ Adicionar jogo</b> (barra inferior). Fontes, templates e coletor autônomo ficam em <b>Configurações do Game Hub</b> (menu do usuário, canto superior direito).</p>
              <div className="ghf-sec-h"><h3>Vitrine · {lib.filter((g) => !g.owned && (!hostFilter || (() => { try { return new URL(g.url).host === hostFilter; } catch { return false; } })()) && (!storeQ || normalizeGameName(g.name).includes(normalizeGameName(storeQ))) && (!favOnly || !!meta[g.id]?.fav)).length} jogos</h3></div>
              <div className="ghf-grid">
                {lib.filter((g) => !g.owned && (!hostFilter || (() => { try { return new URL(g.url).host === hostFilter; } catch { return false; } })()) && (!storeQ || normalizeGameName(g.name).includes(normalizeGameName(storeQ))) && (!favOnly || !!meta[g.id]?.fav)).map((g) => (
                  <article key={g.id} className="ghf-card" onClick={() => openGame(g.id)}>
                    {coverEl(g, 'ghf-cv')}
                    <div className="ghf-meta">
                      <div className="ghf-ttl" title={g.name}>{g.name}</div>
                      <div className="ghf-sub"><span>{steamListPrice(g)}</span><span className="ghf-off">-100%</span></div>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {view === 'community' && (
            <section className="ghf-view">
              <div className="ghf-hdr"><h2>COMUNIDADE</h2></div>
              <div className="ghf-grid">
                {['Discussões', 'Capturas', 'Guias', 'Vídeos', 'Workshop', 'Mercado'].map((t) => (
                  <article key={t} className="ghf-card static" onClick={() => api.notify('Game Hub', `🚧 ${t} em breve`, 'warn')}>
                    <div className="ghf-fb" style={{ display: 'flex' }}><Users size={22} /></div>
                    <div className="ghf-meta"><div className="ghf-ttl">{t}</div><div className="ghf-sub"><span>VessieOS</span></div></div>
                  </article>
                ))}
              </div>
              <div className="ghf-panel" style={{ marginTop: 18 }}>
                <h1>Atividade dos amigos</h1>
                <p>💜 <b>{api.userName || 'Você'}</b> jogou {totalPlays} sessões no total. <b>Vessie</b> está jogando agora. <b>Sistema</b> recomenda explorar a Loja!</p>
              </div>
            </section>
          )}

          {view === 'downloads' && (
            <section className="ghf-view">
              <div className="ghf-hdr"><h2>DOWNLOADS</h2></div>
              <div className="ghf-panel">
                <h1>Nenhum download em andamento</h1>
                <p>Jogos no VessieOS são <b>baseados em web</b> — não precisam de download. Tudo roda instantaneamente via iframe seguro em janela própria.</p>
              </div>
              <div className="ghf-sec-h"><h3>Histórico de coleta</h3><span>{lib.length} itens na biblioteca</span></div>
              {lib.slice().sort((a, b) => b.added - a.added).slice(0, 10).map((g) => (
                <div key={g.id} className="ghf-src">
                  {g.icon ? <img src={g.icon} alt="" style={{ width: 28, height: 28, borderRadius: 3, objectFit: 'cover' }} onError={(e) => { e.currentTarget.style.display = 'none'; }} /> : null}
                  <div className="ghf-src-url">{g.name}</div>
                  <span className="ghf-cnt">{new Date(g.added).toLocaleDateString('pt-BR')}</span>
                </div>
              ))}
            </section>
          )}

          {view === 'friends' && (
            <section className="ghf-view">
              <div className="ghf-hdr"><h2>AMIGOS</h2></div>
              {[
                { n: 'Vessie', s: 'Online', c: '#5cb85c', g: 'Jogando Vessie IA 💜' },
                { n: 'Sistema', s: 'Ocupado', c: '#f1c40f', g: 'Em manutenção' },
                { n: 'Guest', s: 'Offline', c: '#67708a', g: '' },
              ].map((f) => (
                <div key={f.n} className="ghf-src">
                  <span className="ghf-friend-ava" style={{ background: `linear-gradient(135deg,${f.c},#1b2838)` }}>{f.n[0]}</span>
                  <div className="ghf-src-url"><b style={{ color: f.c }}>{f.n}</b><div className="ghf-friend-sub">{f.s} · {f.g}</div></div>
                </div>
              ))}
            </section>
          )}

          {view === 'ghsettings' && (
            <section className="ghf-view">
              <div className="ghf-hdr"><h2>CONFIGURAÇÕES DO GAME HUB</h2></div>
              <div className="ghf-sec-h">
                <h3>🤖 Coletor Autônomo</h3><span>{autoOn ? '● Ativo' : '○ Pausado'}</span>
              </div>
              <div className="ghf-panel">
                <p style={{ margin: '0 0 10px' }}>
                  {autoOn ? 'Rodando em segundo plano a cada 30s — coleta um site recomendado por ciclo.' : 'Pausado. Ative para o VessieOS coletar jogos sozinho enquanto você joga.'}
                </p>
                <button className={`ghf-btn${autoOn ? ' sec' : ''}`} onClick={() => setAutoOn((v) => !v)}>{autoOn ? 'Pausar coletor' : 'Ativar coletor autônomo'}</button>
              </div>
              <div className="ghf-sec-h"><h3>Templates salvos</h3><span>{templates.length} itens</span></div>
              {templates.length ? (
                <div className="ghf-grid">
                  {templates.map((t, i) => (
                    <article key={i} className="ghf-card static">
                      <button className="ghf-del" title="Remover template" aria-label="Remover template" onClick={() => removeTemplate(i)}><X size={13} /></button>
                      <div className="ghf-meta"><div className="ghf-ttl">{t.name}</div><div className="ghf-sub"><span>{t.url}</span></div></div>
                    </article>
                  ))}
                </div>
              ) : <div className="ghf-panel"><p>Nenhum template salvo. Crie um em “+ Adicionar jogo” (barra inferior) para automatizar a coleta.</p></div>}
              <div className="ghf-sec-h"><h3>Fontes salvas</h3><span>{sources.length} sites</span></div>
              {sources.map((s) => (
                <div key={s} className="ghf-src"><Globe size={15} color="#66c0f4" /><div className="ghf-src-url">{s}</div><span className="ghf-cnt">{countByHost(new URL(s).host)} jogos</span><button onClick={() => removeSource(s)}>Remover</button><button className="ghf-btn sm" onClick={() => void collectSite(s)}>Recoletar</button></div>
              ))}
              <div className="ghf-sec-h"><h3>Fontes automáticas (detectadas nos seus jogos)</h3><span>{autoHosts.length} sites</span></div>
              {autoHosts.map((s) => (
                <div key={s} className="ghf-src"><Bot size={15} color="#a78bfa" /><div className="ghf-src-url">{s}</div><span className="ghf-cnt">{countByHost(new URL(s).host)} jogos</span></div>
              ))}
              <div className="ghf-sec-h"><h3>Sites recomendados</h3></div>
              {STEAM_RECOMMENDED.map((s) => (
                <div key={s} className="ghf-src"><Star size={15} color="#f1c40f" /><div className="ghf-src-url">{s}</div><button className="ghf-btn sm" onClick={() => void collectSite(s)}>Coletar</button></div>
              ))}
              <div className="ghf-sec-h"><h3>Backup da biblioteca</h3></div>
              <div className="ghf-panel">
                <p style={{ marginBottom: 12 }}>Exporte ou importe sua biblioteca inteira (jogos, posse, instalação) em JSON.</p>
                <div className="ghf-form" style={{ marginTop: 0 }}>
                  <button className="ghf-btn" onClick={exportBackup}><Download size={14} /> Exportar backup</button>
                  <label className="ghf-btn sec" style={{ cursor: 'pointer' }}>
                    <Plus size={14} /> Importar backup
                    <input type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importBackup(f); e.target.value = ''; }} />
                  </label>
                </div>
              </div>
            </section>
          )}

          {view === 'profile' && (
            <section className="ghf-view">
              <div className="ghf-hdr"><h2>PERFIL DO JOGADOR</h2></div>
              <div className="ghf-panel">
                <h1><User size={18} /> {api.userName || 'Visitante'}</h1>
                <p>{totalPlays} sessões · {owned.length} jogos na biblioteca · {ratedCount} avaliações · {Object.values(meta).filter((m) => m?.fav).length} favoritos</p>
              </div>
              <div className="ghf-sec-h"><h3><Trophy size={15} /> Conquistas</h3><span>{achDone}/{ACHIEVEMENTS.length}</span></div>
              <div className="ghf-ach-grid">
                {ACHIEVEMENTS.map((a) => {
                  const un = unlocked(a.id);
                  return (
                    <div key={a.id} className={`ghf-ach${un ? ' un' : ''}`}>
                      <span className="ghf-ach-ic">{a.icon}</span>
                      <b>{a.name}</b><small>{a.desc}</small>
                      <span className="ghf-ach-state">{un ? 'Desbloqueada' : 'Bloqueada'}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* barra inferior estilo Steam */}
      <div className="ghf-statusbar">
        <span className="ghf-add-wrap">
          <button onClick={() => setAddOpen((v) => !v)} aria-expanded={addOpen} aria-haspopup="menu"><Plus size={14} /> Adicionar jogo</button>
          {addOpen && (
            <>
              <button className="ghf-pop-overlay" aria-label="Fechar" onClick={() => setAddOpen(false)} />
              <div className="ghf-add-pop" role="menu" aria-label="Adicionar jogo">
                <h4>Adicionar jogo</h4>
                <label>Importar da Steam (AppID ou link)</label>
                <div className="ghf-form">
                  <input value={steamInp} onChange={(e) => setSteamInp(e.target.value)} placeholder="Ex.: 730 ou https://store.steampowered.com/app/730/..." onKeyDown={(e) => e.key === 'Enter' && void importSteam(steamInp)} />
                  <button className="ghf-btn sm" onClick={() => void importSteam(steamInp)}><Download size={13} /> Detectar e importar</button>
                </div>
                <label>Coletar de um site (URL de um jogo ou do site inteiro)</label>
                <div className="ghf-form">
                  <input value={urlInp} onChange={(e) => setUrlInp(e.target.value)} placeholder="https://snowriderio.io/escape-raid" onKeyDown={(e) => e.key === 'Enter' && void collectSingle(urlInp)} />
                  <button className="ghf-btn sm" onClick={() => void collectSingle(urlInp)}><Plus size={13} /> Adicionar</button>
                  <button className="ghf-btn sm sec" onClick={() => void collectSite(urlInp)}><Globe size={13} /> Explorar site</button>
                </div>
                <label>Template rápido</label>
                <div className="ghf-form">
                  <input value={tplName} onChange={(e) => setTplName(e.target.value)} placeholder="Nome" />
                  <input value={tplUrl} onChange={(e) => setTplUrl(e.target.value)} placeholder="URL do jogo" />
                  <input value={tplIcon} onChange={(e) => setTplIcon(e.target.value)} placeholder="Ícone (opcional)" />
                  <button className="ghf-btn sm sec" onClick={saveTemplate}>Salvar</button>
                </div>
                {log.length > 0 && <div className="ghf-log">{log.map((l, i) => <div key={i}>{l}</div>)}</div>}
                <p className="ghf-note">Fontes, templates salvos, coletor autônomo e backup ficam em <b>Configurações do Game Hub</b> (menu do seu nome, canto superior direito).</p>
              </div>
            </>
          )}
        </span>
        <span className="ghf-flex" />
        <button onClick={() => navigate('downloads')}><Download size={14} /> Gerenciar downloads</button>
        <span className="ghf-flex" />
        <button onClick={() => navigate('friends')}><MessageCircle size={14} /> Amigos e conversas</button>
      </div>
    </div>
  );
}

/**
 * GameViewApp — janela própria do jogo, SEM barra própria (a moldura é a do
 * sistema): só o iframe ocupa a janela. Porte de GameEngine.launch /
 * createWin(920×640) com iframe sandboxado (JS/core/main.js:279/602).
 */
export function GameViewApp({ api }: { api: AppApi }) {
  const readHandoff = (): { url: string; name: string } | null => {
    try {
      const raw = localStorage.getItem(GAMEVIEW_KEY);
      if (raw) { const j = JSON.parse(raw) as { url?: string; name?: string }; if (j.url) return { url: j.url, name: j.name || 'Jogo' }; }
    } catch { /* ignore */ }
    return null;
  };
  const [game, setGame] = useState(readHandoff);
  const frameRef = useRef<HTMLIFrameElement>(null);

  const systemInfo = () => ({
    os: 'VessieOS', version: '2.0.0', userName: api.userName,
    game: game ? { name: game.name, url: game.url } : null,
    capabilities: {
      webgpu: 'gpu' in navigator,
      webassembly: typeof WebAssembly === 'object',
      sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
      crossOriginIsolated: (window as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated ?? false,
      gamepad: 'getGamepads' in navigator,
      cores: navigator.hardwareConcurrency ?? null,
      deviceMemory: (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? null,
      language: navigator.language,
      online: navigator.onLine,
    },
  });
  const saveKey = (key: string) => `vessieos_saves_${(game?.name || 'game').replace(/[^\w-]+/g, '_')}_${String(key || 'default').replace(/[^\w-]+/g, '_').slice(0, 60)}`;

  // Ponte OS <-> jogo via postMessage (origem validada pela janela do iframe):
  // vessie:request-info | notify | open-app | save | load | fullscreen | exit
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || e.source !== frame.contentWindow) return;
      let allowedOrigin = '';
      try { allowedOrigin = new URL(game?.url || '').origin; } catch { allowedOrigin = ''; }
      if (!allowedOrigin || e.origin !== allowedOrigin) return;
      const d = e.data as { type?: string; title?: string; body?: string; kind?: string; appId?: string; key?: string; data?: unknown } | null;
      if (!d || typeof d !== 'object' || typeof d.type !== 'string') return;
      const target = frame.contentWindow;
      switch (d.type) {
        case 'vessie:request-info':
          target?.postMessage({ type: 'vessie:info', payload: systemInfo() }, e.origin);
          break;
        case 'vessie:notify':
          api.notify(d.title || 'Jogo', d.body || '', (['success', 'warn', 'error'].includes(d.kind || '') ? d.kind : 'info') as 'info' | 'success' | 'warn' | 'error');
          break;
        case 'vessie:open-app':
          if (d.appId && appById(d.appId)) api.openApp(d.appId);
          break;
        case 'vessie:save':
          try { localStorage.setItem(saveKey(d.key || 'default'), JSON.stringify(d.data ?? null)); } catch { /* quota */ }
          break;
        case 'vessie:load': {
          let data: unknown = null;
          try { const raw = localStorage.getItem(saveKey(d.key || 'default')); if (raw) data = JSON.parse(raw) as unknown; } catch { /* ignore */ }
          target?.postMessage({ type: 'vessie:save-data', key: d.key, data }, e.origin);
          break;
        }
        case 'vessie:fullscreen':
          frame.requestFullscreen?.().catch(() => undefined);
          break;
        case 'vessie:exit':
          api.closeApp('gameview');
          break;
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, game]);

  // Mesma ponte para frames same-origin / apps do sistema: window.VessieOSBridge
  useEffect(() => {
    const w = window as unknown as { VessieOSBridge?: unknown };
    w.VessieOSBridge = {
      info: () => systemInfo(),
      notify: (t: string, b: string, k?: 'info' | 'success' | 'warn' | 'error') => api.notify(t, b, k),
      openApp: (id: string) => { if (appById(id)) api.openApp(id); },
      save: (key: string, data: unknown) => { try { localStorage.setItem(saveKey(key), JSON.stringify(data ?? null)); } catch { /* quota */ } },
      load: (key: string) => { try { const raw = localStorage.getItem(saveKey(key)); return raw ? (JSON.parse(raw) as unknown) : null; } catch { return null; } },
      exit: () => api.closeApp('gameview'),
    };
    return () => { delete w.VessieOSBridge; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, game]);

  useEffect(() => {
    const onEvt = (e: Event) => {
      const d = (e as CustomEvent<{ url?: string; name?: string }>).detail;
      if (d?.url) setGame({ url: d.url, name: d.name || 'Jogo' });
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === GAMEVIEW_KEY) { const g = readHandoff(); if (g) setGame(g); }
    };
    window.addEventListener('vessieos:gameview', onEvt);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener('vessieos:gameview', onEvt); window.removeEventListener('storage', onStorage); };
  }, []);

  if (!game) {
    return (
      <div className="ghf-gameview-empty">
        <Gamepad2 size={44} />
        <p>Nenhum jogo aberto.</p>
        <button className="ghf-btn" onClick={() => api.openApp('games')}><Play size={14} /> Ir para o Game Hub</button>
      </div>
    );
  }
  return (
    <div className="ghf-bezel">
      <iframe
        ref={frameRef}
        key={game.url}
        src={game.url}
        title={game.name}
        sandbox="allow-scripts allow-forms allow-popups allow-pointer-lock allow-modals allow-downloads allow-top-navigation-by-user-activation allow-presentation"
        allow="fullscreen; autoplay; gamepad; keyboard-map; webgpu; accelerometer; gyroscope; midi; picture-in-picture"
        referrerPolicy="no-referrer"
        onLoad={() => { try { const origin = new URL(game.url).origin; frameRef.current?.contentWindow?.postMessage({ type: 'vessie:hello', payload: systemInfo() }, origin); } catch { /* URL inválida: não enviar */ } }}
      />
    </div>
  );
}
