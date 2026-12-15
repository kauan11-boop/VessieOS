import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, RotateCw, Home, Lock, Plus, X, Star, History as HistoryIcon,
  Trash2, Globe, Search, ExternalLink, Info, Bookmark, Compass, Play, BookOpen, Code2,
} from 'lucide-react';
import type { AppApi } from '../types';
import '../styles/browser-full.css';

/* ================================ BROWSER (Chrome) — completo ================================
   Portado de JS/apps/browser/browser.js + view.html + view.css:
   abas persistidas, barra de URL com normalização https:// (ou busca no Google),
   voltar/avançar/recarregar, página inicial com atalhos e iframe com sandbox.
   Acrescenta favoritos e histórico (localStorage), pedidos da tarefa 9/20. */

interface BTab {
  id: string;
  /** pilha de navegações feitas pela barra/atalhos/favoritos desta aba */
  stack: string[];
  idx: number;
  title: string;
  /** contador incrementado no recarregar para forçar remontagem do iframe */
  reload: number;
}
interface BSide { url: string; title: string }
interface BHist extends BSide { at: number }

const TABS_KEY = 'vessieos_react_browser_full_tabs_v1';
const FAV_KEY = 'vessieos_react_browser_full_fav_v1';
const HIST_KEY = 'vessieos_react_browser_full_hist_v1';

const HOME_URL = 'https://www.google.com/webhp?igu=1'; // home do modo "chrome" no legado
const SANDBOX = 'allow-forms allow-scripts allow-same-origin allow-popups allow-top-navigation-by-user-activation';
const ALLOW = 'fullscreen *; autoplay *; clipboard-read *; clipboard-write *; webgpu *; gamepad *; keyboard-map *; xr-spatial-tracking *';
const HIST_MAX = 120;

const SHORTCUTS: { name: string; url: string; Icon: typeof Search }[] = [
  { name: 'Google', url: 'https://www.google.com/webhp?igu=1', Icon: Search },
  { name: 'YouTube', url: 'https://www.youtube.com', Icon: Play },
  { name: 'Wikipédia', url: 'https://pt.wikipedia.org', Icon: BookOpen },
  { name: 'GitHub', url: 'https://github.com', Icon: Code2 },
];

const uid = () => 'bt' + Math.random().toString(36).slice(2, 9);
const tabUrl = (t: BTab) => t.stack[t.idx] ?? '';

function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return url.replace(/^https?:\/\//i, '').split('/')[0] || url; }
}
function titleOf(url: string): string {
  return hostOf(url).replace(/^www\./, '') || 'Nova aba';
}

/** Mesma regra do legado: sem esquema e sem espaço com "." vira https://; senão busca no Google. */
function normalizeUrl(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (url.startsWith('//')) return 'https:' + url;
  if (/^https?:\/\//i.test(url)) return url;
  if (/^localhost(:\d+)?([/?#]|$)/i.test(url)) return 'https://' + url;
  if (!url.includes(' ') && url.includes('.')) return 'https://' + url;
  return `https://www.google.com/search?q=${encodeURIComponent(url)}&igu=1`;
}

function newTab(url = ''): BTab {
  return { id: uid(), stack: url ? [url] : [], idx: url ? 0 : -1, title: url ? titleOf(url) : 'Nova aba', reload: 0 };
}

function loadJSON<T>(key: string, fallback: T): T {
  try {
    const r = localStorage.getItem(key);
    if (r) return JSON.parse(r) as T;
  } catch { /* ignore */ }
  return fallback;
}

function loadTabs(): { tabs: BTab[]; activeId: string } {
  const raw = loadJSON<{ tabs?: unknown; activeId?: unknown } | null>(TABS_KEY, null);
  const list = Array.isArray(raw?.tabs) ? (raw.tabs as Partial<BTab>[]).map((t) => {
    const stack = Array.isArray(t.stack) ? t.stack.filter((u): u is string => typeof u === 'string') : [];
    const idx = Math.min(Math.max(typeof t.idx === 'number' ? t.idx : stack.length - 1, -1), stack.length - 1);
    return {
      id: typeof t.id === 'string' && t.id ? t.id : uid(),
      stack,
      idx,
      title: typeof t.title === 'string' && t.title ? t.title : stack[idx] ? titleOf(stack[idx]!) : 'Nova aba',
      reload: 0,
    } satisfies BTab;
  }) : [];
  const tabs = list.length ? list : [newTab()];
  const activeId = tabs.some((t) => t.id === raw?.activeId) ? (raw!.activeId as string) : tabs[0]!.id;
  return { tabs, activeId };
}

const fmtTime = (at: number) =>
  new Date(at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export function BrowserFull({ api }: { api: AppApi }) {
  const [initial] = useState(loadTabs);
  const [tabs, setTabs] = useState<BTab[]>(initial.tabs);
  const [activeId, setActiveId] = useState(initial.activeId);
  const [favorites, setFavorites] = useState<BSide[]>(() => loadJSON<BSide[]>(FAV_KEY, []));
  const [history, setHistory] = useState<BHist[]>(() => loadJSON<BHist[]>(HIST_KEY, []));
  const [draft, setDraft] = useState('');
  const [homeQuery, setHomeQuery] = useState('');
  const [panel, setPanel] = useState<'fav' | 'hist' | null>(null);
  const [showNote, setShowNote] = useState(true);

  const urlRef = useRef<HTMLInputElement>(null);
  const framesRef = useRef(new Map<string, HTMLIFrameElement | null>());

  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0]!;
  const activeUrl = tabUrl(activeTab);
  const isFav = !!activeUrl && favorites.some((f) => f.url === activeUrl);

  /* ---------- persistência ---------- */
  useEffect(() => {
    try { localStorage.setItem(TABS_KEY, JSON.stringify({ tabs, activeId })); } catch { /* ignore */ }
  }, [tabs, activeId]);
  useEffect(() => {
    try { localStorage.setItem(FAV_KEY, JSON.stringify(favorites)); } catch { /* ignore */ }
  }, [favorites]);
  useEffect(() => {
    try { localStorage.setItem(HIST_KEY, JSON.stringify(history)); } catch { /* ignore */ }
  }, [history]);

  /* Arquivo HTML vindo do Explorador ("Abrir com → Chrome"): abre em aba nova via blob. */
  useEffect(() => {
    try {
      const u = localStorage.getItem('vessieos_browser_url');
      if (!u) return;
      localStorage.removeItem('vessieos_browser_url');
      const t = newTab(u);
      setTabs((ts) => [...ts, t]);
      setActiveId(t.id);
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* a caixa de URL acompanha a aba ativa / navegação pelas pilhas */
  useEffect(() => { setDraft(activeUrl); }, [activeTab.id, activeUrl]);

  /* ---------- abas ---------- */
  const addTab = (url = '') => {
    const t = newTab(url);
    setTabs((ts) => [...ts, t]);
    setActiveId(t.id);
    setPanel(null);
    return t.id;
  };

  const closeTab = (id: string) => {
    const i = tabs.findIndex((t) => t.id === id);
    if (i === -1) return;
    if (tabs.length === 1) { const t = newTab(); setTabs([t]); setActiveId(t.id); return; }
    const next = tabs.filter((t) => t.id !== id);
    setTabs(next);
    if (id === activeId) setActiveId(next[Math.max(0, i - 1)]!.id);
  };

  /* ---------- navegação ---------- */
  const pushHistory = (url: string, title: string) => {
    setHistory((h) => (h[0]?.url === url ? h : [{ url, title, at: Date.now() }, ...h].slice(0, HIST_MAX)));
  };

  const navigate = (raw: string, tabId = activeTab.id) => {
    const url = normalizeUrl(raw);
    if (!url) return;
    setTabs((ts) => ts.map((t) => {
      if (t.id !== tabId) return t;
      if (tabUrl(t) === url) return { ...t, reload: t.reload + 1 };
      const stack = [...t.stack.slice(0, t.idx + 1), url];
      return { ...t, stack, idx: stack.length - 1, title: titleOf(url) };
    }));
    pushHistory(url, titleOf(url));
    setDraft(url);
    setPanel(null);
  };

  const stepHistory = (delta: -1 | 1) => {
    const t = activeTab;
    const next = t.idx + delta;
    if (next >= 0 && next < t.stack.length) {
      setTabs((ts) => ts.map((x) => (x.id === t.id ? { ...x, idx: next } : x)));
      return;
    }
    /* fallback do legado: tenta o histórico interno do iframe (falha silenciosa cross-origin) */
    try {
      const cw = framesRef.current.get(t.id)?.contentWindow;
      if (delta < 0) cw?.history.back(); else cw?.history.forward();
    } catch { /* cross-origin */ }
  };

  const reloadTab = () => {
    if (!activeUrl) return;
    setTabs((ts) => ts.map((t) => (t.id === activeTab.id ? { ...t, reload: t.reload + 1 } : t)));
  };

  const goHome = () => navigate(HOME_URL);

  /* ---------- favoritos ---------- */
  const toggleFavorite = () => {
    if (!activeUrl) { api.notify('Navegador', 'Abra uma página para favoritar.', 'warn'); return; }
    if (isFav) {
      setFavorites((fs) => fs.filter((f) => f.url !== activeUrl));
      api.notify('Navegador', 'Removido dos favoritos.', 'success');
    } else {
      setFavorites((fs) => [{ url: activeUrl, title: activeTab.title || titleOf(activeUrl) }, ...fs]);
      api.notify('Navegador', 'Adicionado aos favoritos.', 'success');
    }
  };
  const removeFavorite = (url: string) => setFavorites((fs) => fs.filter((f) => f.url !== url));

  const clearHistory = () => {
    setHistory([]);
    api.notify('Navegador', 'Histórico limpo.', 'success');
  };

  const openExternal = () => {
    if (activeUrl) window.open(activeUrl, '_blank', 'noopener,noreferrer');
  };

  /* título real da página quando same-origin (cross-origin fica o hostname) */
  const onFrameLoad = (tabId: string) => (e: React.SyntheticEvent<HTMLIFrameElement>) => {
    try {
      const title = e.currentTarget.contentDocument?.title?.trim();
      if (title) setTabs((ts) => ts.map((t) => (t.id === tabId ? { ...t, title } : t)));
    } catch { /* cross-origin */ }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') { e.preventDefault(); addTab(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      urlRef.current?.focus(); urlRef.current?.select();
    }
  };

  const row = (item: BSide, extra?: React.ReactNode, keyId = item.url) => (
    <div className="bf-row" key={keyId}>
      <button type="button" className="bf-row-main" title={item.url} onClick={() => navigate(item.url)}>
        <Globe size={14} className="bf-row-ico" />
        <span className="bf-row-text">
          <span className="bf-row-title">{item.title || titleOf(item.url)}</span>
          <span className="bf-row-url">{item.url}</span>
        </span>
        {extra}
      </button>
    </div>
  );

  return (
    <div className="bf-root" onKeyDown={onKeyDown}>
      {/* abas */}
      <div className="bf-tabs">
        <div className="bf-tabs-list" role="tablist" aria-label="Abas do navegador">
          {tabs.map((t) => {
            const u = tabUrl(t);
            return (
              <div
                key={t.id}
                role="tab"
                aria-selected={t.id === activeId}
                tabIndex={0}
                className={`bf-tab${t.id === activeId ? ' active' : ''}`}
                title={u || 'Nova aba'}
                onClick={() => setActiveId(t.id)}
                onKeyDown={(e) => { if (e.key === 'Enter') setActiveId(t.id); }}
              >
                {u ? <Globe size={13} className="bf-tab-ico" /> : <Compass size={13} className="bf-tab-ico" />}
                <span className="bf-tab-title">{t.title}</span>
                <button
                  type="button"
                  className="bf-tab-close"
                  aria-label={`Fechar aba ${t.title}`}
                  onClick={(e) => { e.stopPropagation(); closeTab(t.id); }}
                >
                  <X size={13} />
                </button>
              </div>
            );
          })}
        </div>
        <button type="button" className="bf-tab-new" title="Nova aba (Ctrl+T)" aria-label="Nova aba" onClick={() => addTab()}>
          <Plus size={16} />
        </button>
      </div>

      {/* barra de navegação */}
      <div className="bf-bar">
        <button type="button" className="bf-nav" aria-label="Voltar" title="Voltar" onClick={() => stepHistory(-1)}><ArrowLeft size={16} /></button>
        <button type="button" className="bf-nav" aria-label="Avançar" title="Avançar" onClick={() => stepHistory(1)}><ArrowRight size={16} /></button>
        <button type="button" className="bf-nav" aria-label="Recarregar" title="Recarregar" disabled={!activeUrl} onClick={reloadTab}><RotateCw size={15} /></button>
        <button type="button" className="bf-nav" aria-label="Início" title="Página inicial" onClick={goHome}><Home size={16} /></button>

        <label className="bf-url">
          {activeUrl.startsWith('https://') ? <Lock size={13} /> : <Search size={13} />}
          <input
            ref={urlRef}
            value={draft}
            spellCheck={false}
            placeholder="Pesquisar no Google ou digitar um URL"
            aria-label="Barra de endereço"
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => { if (e.key === 'Enter') navigate(draft); }}
          />
        </label>
        <button type="button" className="bf-nav bf-go" aria-label="Ir" title="Ir" onClick={() => navigate(draft)}><ArrowRight size={16} /></button>
        <button
          type="button"
          className={`bf-nav bf-star${isFav ? ' on' : ''}`}
          aria-label={isFav ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
          aria-pressed={isFav}
          title={isFav ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}
          onClick={toggleFavorite}
        >
          <Star size={16} fill={isFav ? 'currentColor' : 'none'} />
        </button>
        <button type="button" className="bf-nav" aria-label="Favoritos" title="Favoritos" aria-expanded={panel === 'fav'} disabled={!favorites.length} onClick={() => setPanel(panel === 'fav' ? null : 'fav')}><Bookmark size={16} /></button>
        <button type="button" className="bf-nav" aria-label="Histórico" title="Histórico" aria-expanded={panel === 'hist'} disabled={!history.length} onClick={() => setPanel(panel === 'hist' ? null : 'hist')}><HistoryIcon size={16} /></button>
        <button type="button" className="bf-nav" aria-label="Abrir externamente" title="Abrir externamente" disabled={!activeUrl} onClick={openExternal}><ExternalLink size={15} /></button>
      </div>

      {/* barra de favoritos */}
      {!!favorites.length && (
        <div className="bf-favbar" aria-label="Favoritos">
          <span className="bf-favbar-label"><Star size={12} /> Favoritos</span>
          {favorites.map((f) => (
            <span key={f.url} className="bf-chip">
              <button type="button" className="bf-chip-main" title={f.url} onClick={() => navigate(f.url)}>{f.title || titleOf(f.url)}</button>
              <button type="button" className="bf-chip-x" aria-label={`Remover ${f.title || f.url} dos favoritos`} onClick={() => removeFavorite(f.url)}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}

      {/* painéis: favoritos / histórico */}
      {panel && (
        <div className="bf-panel">
          <div className="bf-panel-head">
            <strong>{panel === 'fav' ? 'Favoritos' : 'Histórico'}</strong>
            {panel === 'hist' && (
              <button type="button" className="bf-panel-action" onClick={clearHistory}><Trash2 size={14} /> Limpar</button>
            )}
            <button type="button" className="bf-nav bf-panel-close" aria-label="Fechar painel" onClick={() => setPanel(null)}><X size={15} /></button>
          </div>
          <div className="bf-panel-list">
            {panel === 'fav' && favorites.map((f) => row(f, (
              <span className="bf-row-x" role="button" tabIndex={0} aria-label={`Remover ${f.title || f.url} dos favoritos`}
                onClick={(e) => { e.stopPropagation(); removeFavorite(f.url); }}
                onKeyDown={(e) => { if (e.key === 'Enter') removeFavorite(f.url); }}><Trash2 size={14} /></span>
            )))}
            {panel === 'fav' && !favorites.length && <p className="bf-empty">Nenhum favorito ainda. Use a estrela na barra de endereço.</p>}
            {panel === 'hist' && history.map((h, i) => row(h, <span className="bf-row-time">{fmtTime(h.at)}</span>, `${h.at}-${i}`))}
            {panel === 'hist' && !history.length && <p className="bf-empty">Nenhum histórico ainda.</p>}
          </div>
        </div>
      )}

      {/* conteúdo das abas (iframes mantidos montados, como no legado) */}
      <div className="bf-frames">
        {tabs.map((t) => {
          const u = tabUrl(t);
          const active = t.id === activeId;
          return (
            <div key={t.id} className={`bf-frame-wrap${active ? ' active' : ''}`}>
              {u ? (
                <iframe
                  key={`${t.id}-${t.reload}`}
                  ref={(el) => { framesRef.current.set(t.id, el); }}
                  className="bf-frame"
                  title="Browser"
                  src={u}
                  sandbox={SANDBOX}
                  allow={ALLOW}
                  onLoad={onFrameLoad(t.id)}
                />
              ) : active ? (
                <div className="bf-home">
                  <div className="bf-home-logo">
                    <span className="bf-home-badge"><Compass size={26} /></span>
                    <div>
                      <h3>VessieOS</h3>
                      <p>Nova aba</p>
                    </div>
                  </div>
                  <form
                    className="bf-home-form"
                    onSubmit={(e) => { e.preventDefault(); navigate(homeQuery); }}
                  >
                    <Search size={16} className="bf-home-search-ico" />
                    <input
                      value={homeQuery}
                      autoFocus
                      spellCheck={false}
                      placeholder="Pesquisar no Google ou digitar um URL"
                      aria-label="Pesquisar ou digitar um URL"
                      onChange={(e) => setHomeQuery(e.target.value)}
                    />
                    <button type="submit" className="bf-home-go">Ir</button>
                  </form>
                  <div className="bf-shortcuts">
                    {SHORTCUTS.map(({ name, url, Icon }) => (
                      <button key={url} type="button" className="bf-shortcut" title={url} onClick={() => navigate(url)}>
                        <span className="bf-shortcut-icon"><Icon size={22} /></span>
                        <span>{name}</span>
                      </button>
                    ))}
                  </div>
                  {!!favorites.length && (
                    <div className="bf-section">
                      <h4><Star size={14} /> Favoritos</h4>
                      <div className="bf-section-list">
                        {favorites.slice(0, 6).map((f) => row(f))}
                      </div>
                    </div>
                  )}
                  {!!history.length && (
                    <div className="bf-section">
                      <h4><HistoryIcon size={14} /> Recente</h4>
                      <div className="bf-section-list">
                        {history.slice(0, 5).map((h, i) => row(h, <span className="bf-row-time">{fmtTime(h.at)}</span>, `${h.at}-${i}`))}
                      </div>
                    </div>
                  )}
                  <p className="bf-home-hint">Endereços sem https:// são normalizados automaticamente; textos viram pesquisa no Google.</p>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* aviso discreto (some ao dispensar) */}
      {showNote && !!activeUrl && (
        <p className="bf-note" role="note">
          <Info size={13} className="bf-note-ico" />
          <span>Alguns sites bloqueiam a incorporação (X-Frame-Options/CSP) e podem aparecer em branco — use o ícone de abrir externamente nesses casos.</span>
          <button type="button" className="bf-note-x" aria-label="Dispensar aviso" onClick={() => setShowNote(false)}><X size={13} /></button>
        </p>
      )}
    </div>
  );
}
