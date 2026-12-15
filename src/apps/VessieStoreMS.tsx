import { useState } from 'react';
import {
  Home, LayoutGrid, Gamepad2, Package, Info, Search, Coins, Star, Play,
  Gift, ChevronRight, Trash2, Trophy, Download,
} from 'lucide-react';
import type { AppApi } from '../types';
import { APPS, CAT_LABEL } from '../data/apps';
import { useVessieCoin, APP_DESC, appPrice, APP_CATS, CORE_APP_IDS } from './StoresFull';
import '../styles/vessie-store-ms.css';

/**
 * Vessie-Store — vitrine no estilo Microsoft Store da referência:
 * barra de busca no topo, rail (Início/Apps/Jogos/Biblioteca/Ajuda),
 * hero escuro com colagem de tiles, fileira de destaques e grade
 * "Em alta" com avaliações. Tema claro, como na print.
 * Compras simuladas em VessieCoin (carteira compartilhada com a Loja VC).
 */

type Page = 'home' | 'apps' | 'jogos' | 'biblioteca' | 'ajuda';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const starsFor = (id: string) => 4 + (id.split('').reduce((a, c) => a + c.charCodeAt(0), 0) % 2);

export function VessieStoreMS({ api }: { api: AppApi }) {
  const wallet = useVessieCoin(api);
  const [page, setPage] = useState<Page>('home');
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('Todos');
  const q = norm(query);

  const match = (appId: string, name: string, c: string) => {
    const label = CAT_LABEL[c] ?? c;
    if (cat !== 'Todos' && label !== cat) return false;
    if (!q) return true;
    return norm(`${name} ${appId} ${label} ${APP_DESC[appId] ?? ''}`).includes(q);
  };
  const visible = APPS.filter((a) => match(a.id, a.name, a.cat));
  const trending = APPS.filter((a) => !CORE_APP_IDS.includes(a.id)).slice().sort((x, y) => (appPrice(y.id) ?? 0) - (appPrice(x.id) ?? 0)).slice(0, 6);
  const featured = APPS.filter((a) => !wallet.appOwned.includes(a.id)).slice(0, 6);
  const collage = APPS.slice(0, 8);

  const stars = (id: string) => {
    const n = starsFor(id);
    return (
      <span className="ms-stars" aria-label={`${n} de 5 estrelas`}>
        {[1, 2, 3, 4, 5].map((s) => <Star key={s} size={12} fill={s <= n ? '#ffb900' : 'none'} color={s <= n ? '#ffb900' : '#bdbdbd'} />)}
      </span>
    );
  };

  const appCard = (app: (typeof APPS)[number]) => {
    const owned = wallet.appOwned.includes(app.id);
    const core = CORE_APP_IDS.includes(app.id);
    const price = appPrice(app.id);
    const lacking = price !== null && price > 0 && wallet.balance < price;
    const Icon = app.Icon;
    return (
      <article key={app.id} className="ms-card">
        <span className="ms-card-icon" style={{ background: app.tile }}><Icon size={34} color={app.color} /></span>
        <b className="ms-card-name">{app.name}</b>
        <small className="ms-card-cat">{CAT_LABEL[app.cat] ?? app.cat}</small>
        {stars(app.id)}
        <p className="ms-card-desc">{APP_DESC[app.id] ?? 'Aplicativo do VessieOS.'}</p>
        <div className="ms-card-actions">
          {core ? (
            <><span className="ms-installed-tag">Instalado</span><button className="ms-btn ghost" onClick={() => api.openApp(app.id)}><Play size={13} /> Abrir</button></>
          ) : owned ? (
            <><button className="ms-btn primary" onClick={() => api.openApp(app.id)}><Play size={13} /> Abrir</button><button className="ms-btn icon" title="Desinstalar (sem reembolso)" aria-label={`Desinstalar ${app.name}`} onClick={() => wallet.uninstallApp(app.id, app.name)}><Trash2 size={14} /></button></>
          ) : (
            <button className="ms-btn primary" disabled={lacking} onClick={() => wallet.buyApp(app.id, app.name, price ?? 0)}
              title={lacking ? 'Saldo insuficiente — ganhe VC na Ajuda ou no Game Hub' : 'Comprar/instalar (simulação)'}>
              {price === 0 ? 'Obter' : `Comprar · ${price} VC`}
            </button>
          )}
        </div>
      </article>
    );
  };

  const rail: { id: Page; label: string; Icon: typeof Home }[] = [
    { id: 'home', label: 'Início', Icon: Home },
    { id: 'apps', label: 'Apps', Icon: LayoutGrid },
    { id: 'jogos', label: 'Jogos', Icon: Gamepad2 },
    { id: 'biblioteca', label: 'Biblioteca', Icon: Package },
    { id: 'ajuda', label: 'Ajuda', Icon: Info },
  ];

  return (
    <div className="ms-root">
      <div className="ms-topbar">
        <span className="ms-logo"><Download size={17} color="#0067c0" /> Vessie-Store</span>
        <label className="ms-search"><Search size={15} color="#605e5c" /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Pesquisar apps, jogos, conteúdo" /></label>
        <span className="ms-wallet" title="Saldo VessieCoin (simulado)"><Coins size={15} color="#8a6d00" /> {wallet.balance.toLocaleString('pt-BR')} VC</span>
        <button className="ms-earn" onClick={() => wallet.earn(10, 'Recompensa simulada na Vessie-Store')} title="Ganhar 10 VC (simulado)"><Gift size={14} /> Ganhar 10 VC</button>
      </div>

      <div className="ms-body">
        <nav className="ms-rail" aria-label="Seções da loja">
          {rail.map(({ id, label, Icon }) => (
            <button key={id} className={`ms-rail-item${page === id ? ' ac' : ''}`} onClick={() => setPage(id)} aria-current={page === id || undefined}>
              <Icon size={20} /><span>{label}</span>
            </button>
          ))}
        </nav>

        <main className="ms-main">
          {page === 'home' && (
            <>
              <section className="ms-hero">
                <div className="ms-hero-text">
                  <h2>Apps em destaque no seu PC</h2>
                  <p>Seus aplicativos favoritos do VessieOS, agora com instalação em um clique.</p>
                  <button className="ms-btn light" onClick={() => setPage('apps')}>Explorar apps <ChevronRight size={14} /></button>
                </div>
                <div className="ms-hero-collage" aria-hidden="true">
                  {collage.map((a) => { const Icon = a.Icon; return <span key={a.id} className="ms-collage-tile" style={{ background: a.tile }}><Icon size={30} color={a.color} /></span>; })}
                </div>
              </section>

              <div className="ms-sec-head"><h3>Destaques para você</h3></div>
              <div className="ms-feat-row">
                {featured.map((a) => {
                  const Icon = a.Icon;
                  return (
                    <button key={a.id} className="ms-feat-card" onClick={() => setPage('apps')}>
                      <span className="ms-feat-icon" style={{ background: a.tile }}><Icon size={40} color={a.color} /></span>
                      <b>{a.name}</b>
                      <small>{appPrice(a.id) === 0 ? 'Grátis' : slotPrice(a.id)}</small>
                    </button>
                  );
                })}
              </div>

              <div className="ms-sec-head">
                <h3>Em alta</h3>
                <button className="ms-link" onClick={() => setPage('apps')}>Ver tudo <ChevronRight size={13} /></button>
              </div>
              <div className="ms-grid">{trending.map(appCard)}</div>
            </>
          )}

          {page === 'apps' && (
            <>
              <h2 className="ms-page-title">Aplicativos</h2>
              <p className="ms-page-sub">Compre (simulado), instale e gerencie os aplicativos do sistema.</p>
              <div className="ms-chips">
                {APP_CATS.map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}
              </div>
              <div className="ms-grid">
                {visible.length ? visible.map(appCard) : <p className="ms-empty">Nenhum aplicativo encontrado para esse filtro.</p>}
              </div>
            </>
          )}

          {page === 'jogos' && (
            <>
              <h2 className="ms-page-title">Jogos</h2>
              <p className="ms-page-sub">Tudo do Game Hub, em um só lugar.</p>
              <button className="ms-gamehub-banner" onClick={() => api.openApp('games')}>
                <Gamepad2 size={30} color="#fff" />
                <span><b>Game Hub</b><small>Abra sua biblioteca completa de jogos e jogue em janela própria</small></span>
                <ChevronRight size={18} />
              </button>
              <div className="ms-grid">
                {visible.filter((a) => a.cat === 'game' || a.id === 'games').map(appCard)}
              </div>
            </>
          )}

          {page === 'biblioteca' && (
            <>
              <h2 className="ms-page-title">Biblioteca</h2>
              <p className="ms-page-sub">Seus aplicativos instalados ({wallet.appOwned.length})</p>
              <div className="ms-grid">
                {APPS.filter((a) => wallet.appOwned.includes(a.id) && match(a.id, a.name, a.cat)).map(appCard)}
              </div>
              <h3 className="ms-sec-title-sm">Compras e ganhos recentes</h3>
              {wallet.history.length ? (
                <ul className="ms-history">
                  {wallet.history.slice(0, 8).map((h, i) => (
                    <li key={i}><span>{h.reason}</span><b className={h.type === 'earn' ? 'earn' : 'spend'}>{h.type === 'earn' ? '+' : '−'}{h.amount} VC</b></li>
                  ))}
                </ul>
              ) : <p className="ms-empty">Nenhuma movimentação ainda.</p>}
            </>
          )}

          {page === 'ajuda' && (
            <div className="ms-help">
              <h2 className="ms-page-title">Ajuda e suporte</h2>
              <div className="ms-notice"><Info size={16} /><p><strong>Compra simulada.</strong> Os preços são em VessieCoin (VC), moeda fictícia do VessieOS — nenhum pagamento real é processado e nada sai do navegador.</p></div>
              <h3 className="ms-sec-title-sm">Ganhar VessieCoin (simulado)</h3>
              <div className="ms-earn-grid">
                <button onClick={() => wallet.earn(25, 'Concluiu uma missão simulada')}><Trophy size={16} /> Missão concluída <b>+25 VC</b></button>
                <button onClick={() => wallet.earn(15, 'Jogou no Game Hub (simulado)')}><Gamepad2 size={16} /> Jogou no Game Hub <b>+15 VC</b></button>
                <button onClick={() => wallet.earn(10, 'Assistiu a um anúncio simulado')}><Play size={16} /> Assistiu a um anúncio <b>+10 VC</b></button>
              </div>
              <h3 className="ms-sec-title-sm">Suporte</h3>
              <p className="ms-help-text">Problemas com compras simuladas? Abra a <b>Central de Erros</b> no Menu Iniciar ou fale com a Vessie IA — ela responde na hora.</p>
              <div className="ms-help-actions">
                <button className="ms-btn primary" onClick={() => api.openApp('errorcenter')}>Central de Erros</button>
                <button className="ms-btn ghost" onClick={() => api.openApp('vessie')}>Perguntar à Vessie IA</button>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

function slotPrice(id: string): string {
  const p = appPrice(id);
  return p === null ? 'Instalado' : p === 0 ? 'Grátis' : `${p} VC`;
}
