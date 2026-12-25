import { useEffect, useState } from 'react';
import type { ComponentType } from 'react';
import {
  Coins, Store, Search, Sparkles, Tv, Gem, Zap, MousePointer2, CircleDot,
  Star, Palette, Layers, Box, Droplets, Wallet, Trophy, Play, Gamepad2,
  Check, Info, Package, Trash2, ShoppingBag, Gift,
} from 'lucide-react';
import type { AppApi } from '../types';
import { APPS, CAT_LABEL } from '../data/apps';
import '../styles/stores-full.css';

/* ================================================================
   Lojas — Loja VessieCoin + Vessie-Store (port React das fontes
   JS/apps/coin-store, JS/apps/vessie-store e do kernel
   JS/kernel/modules/vessiecoin/index.js).

   Compra 100% simulada: nenhum pagamento real é processado.
   A carteira usa as MESMA chaves do legado (vessiecoin_wallet,
   vessiecoin_history, vessiecoin_unlocks), com saldo inicial de
   250 VC apenas quando a chave ainda não existe.
   ================================================================ */

const WALLET_KEY = 'vessiecoin_wallet';
const HISTORY_KEY = 'vessiecoin_history';
const COIN_OWNED_KEY = 'vessiecoin_unlocks';
const COIN_ACTIVE_KEY = 'vessiecoin_active';
const APP_OWNED_KEY = 'vessieos_store_installed';
const INITIAL_BALANCE = 250;

/** Apps essenciais do sistema (legado: nunca desinstaláveis). */
const CORE_APP_IDS = ['vstore', 'settings', 'explorer', 'terminal'];

interface Tx {
  type: 'earn' | 'spend';
  amount: number;
  reason: string;
  itemId?: string;
  at: number;
}

interface WalletState {
  balance: number;
  coinOwned: string[];
  activeCoins: string[];
  appOwned: string[];
  history: Tx[];
}

/* ------------------------- persistência ------------------------- */

function readStringArray(key: string): string[] | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((x): x is string => typeof x === 'string');
  } catch { /* armazenamento indisponível — usa defaults */ }
  return null;
}

function writeStringArray(key: string, value: string[]) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota */ }
}

function readHistory(): Tx[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is Tx =>
        typeof x === 'object' && x !== null &&
        (x as Tx).type !== undefined && typeof (x as Tx).amount === 'number',
    ).slice(0, 100);
  } catch {
    return [];
  }
}

function readAll(): WalletState {
  let balance = INITIAL_BALANCE;
  try {
    const raw = localStorage.getItem(WALLET_KEY);
    if (raw === null) {
      // Primeiro acesso: semeia o saldo inicial de 250 VC.
      try { localStorage.setItem(WALLET_KEY, JSON.stringify(INITIAL_BALANCE)); } catch { /* quota */ }
      balance = INITIAL_BALANCE;
    } else {
      const parsed: unknown = JSON.parse(raw);
      balance = typeof parsed === 'number' && Number.isFinite(parsed) && parsed >= 0
        ? Math.floor(parsed)
        : INITIAL_BALANCE;
    }
  } catch { /* mantém o saldo inicial */ }

  const storedApps = readStringArray(APP_OWNED_KEY);
  return {
    balance,
    coinOwned: readStringArray(COIN_OWNED_KEY) ?? [],
    activeCoins: readStringArray(COIN_ACTIVE_KEY) ?? [],
    // Sem registro explícito, só os essenciais nascem na coleção.
    appOwned: storedApps ?? [...CORE_APP_IDS],
    history: readHistory(),
  };
}

function emitChange() {
  window.dispatchEvent(new CustomEvent('vessiecoin:change'));
}

function pushHistory(entry: Omit<Tx, 'at'>) {
  const history = readHistory();
  history.unshift({ ...entry, at: Date.now() });
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 100))); } catch { /* quota */ }
}

function writeBalance(value: number) {
  try { localStorage.setItem(WALLET_KEY, JSON.stringify(value)); } catch { /* quota */ }
}

/** Normaliza para busca sem acentos/caixa (pt-BR). */
const norm = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const fmtVC = (n: number) => `${n.toLocaleString('pt-BR')} VC`;

/* ------------------------------ hook ------------------------------ */

export function useVessieCoin(api: AppApi) {
  const [state, setState] = useState<WalletState>(readAll);

  useEffect(() => {
    const sync = () => setState(readAll());
    window.addEventListener('vessiecoin:change', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('vessiecoin:change', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const refresh = () => { setState(readAll()); emitChange(); };

  const earn = (amount: number, reason: string) => {
    if (!amount || amount <= 0) return;
    const current = readAll().balance;
    writeBalance(current + amount);
    pushHistory({ type: 'earn', amount, reason });
    refresh();
    api.notify('VessieCoin', `+${amount} VC — ${reason} (simulado)`, 'success');
  };

  /** Debita o saldo e registra a compra. Retorna false se não der. */
  const spend = (amount: number, reason: string, itemId: string): boolean => {
    const current = readAll().balance;
    if (amount < 0 || current < amount) {
      api.notify('Loja', `Saldo insuficiente: você tem ${current} VC e precisa de ${amount} VC.`, 'error');
      return false;
    }
    if (amount > 0) {
      writeBalance(current - amount);
      pushHistory({ type: 'spend', amount, reason, itemId });
    }
    return true;
  };

  const buyCoin = (itemId: string, name: string, price: number) => {
    const current = readAll();
    if (current.coinOwned.includes(itemId)) return;
    if (!spend(price, `Comprou ${name}`, itemId)) return;
    writeStringArray(COIN_OWNED_KEY, [...current.coinOwned, itemId]);
    refresh();
    api.notify('Compra simulada', `${name} entrou na sua coleção. Nenhum pagamento real foi feito.`, 'success');
  };

  const buyApp = (appId: string, name: string, price: number) => {
    const current = readAll();
    if (current.appOwned.includes(appId)) return;
    if (!spend(price, `Instalou ${name}`, appId)) return;
    writeStringArray(APP_OWNED_KEY, [...current.appOwned, appId]);
    refresh();
    api.notify(
      'Compra simulada',
      price > 0
        ? `${name} foi instalado por ${price} VC (simulação, sem pagamento real).`
        : `${name} foi instalado gratuitamente.`,
      'success',
    );
  };

  const toggleCoinActive = (itemId: string, name: string) => {
    const current = readAll();
    const active = current.activeCoins.includes(itemId)
      ? current.activeCoins.filter((id) => id !== itemId)
      : [...current.activeCoins, itemId];
    writeStringArray(COIN_ACTIVE_KEY, active);
    refresh();
    api.notify('Loja VessieCoin', active.includes(itemId) ? `${name} ativado.` : `${name} desativado.`, 'info');
  };

  const uninstallApp = (appId: string, name: string) => {
    if (CORE_APP_IDS.includes(appId)) {
      api.notify('Vessie-Store', 'Esse aplicativo é essencial do sistema e não pode ser desinstalado.', 'error');
      return;
    }
    const current = readAll();
    writeStringArray(APP_OWNED_KEY, current.appOwned.filter((id) => id !== appId));
    refresh();
    api.notify('Vessie-Store', `${name} desinstalado. O valor gasto não é devolvido nesta simulação.`, 'info');
  };

  return { ...state, earn, buyCoin, buyApp, toggleCoinActive, uninstallApp };
}

/* --------------------------- partes comuns --------------------------- */

type LucideGlyph = ComponentType<{ size?: number | string; color?: string; strokeWidth?: number | string; fill?: string }>;

function WalletPill({ balance }: { balance: number }) {
  return (
    <span className="stf-balance-pill" title="Saldo VessieCoin (simulado)">
      <Coins size={16} /> {balance.toLocaleString('pt-BR')} VC
    </span>
  );
}

function SimNotice() {
  return (
    <div className="stf-notice" role="note">
      <Info size={15} />
      <span>
        <strong>Compra simulada.</strong> Os preços são em VessieCoin (VC), uma moeda fictícia
        do VessieOS — nenhum pagamento real é processado.
      </span>
    </div>
  );
}

interface EarnAction { label: string; amount: number; Icon: LucideGlyph }

const EARN_ACTIONS: EarnAction[] = [
  { label: 'Concluiu uma missão simulada', amount: 25, Icon: Trophy },
  { label: 'Jogou no Game Hub (simulado)', amount: 15, Icon: Gamepad2 },
  { label: 'Assistiu a um anúncio simulado', amount: 10, Icon: Play },
];

function EarnBar({ earn, api }: { earn: (amount: number, reason: string) => void; api: AppApi }) {
  return (
    <section className="stf-wallet" aria-label="Carteira VessieCoin">
      <div className="stf-wallet-info">
        <span className="stf-wallet-label"><Wallet size={15} /> Carteira VessieCoin</span>
        <span className="stf-wallet-hint">Ganhe VC com ações simuladas — sem custo real:</span>
      </div>
      <div className="stf-earn-actions">
        {EARN_ACTIONS.map(({ label, amount, Icon }) => (
          <button
            key={label}
            type="button"
            className="stf-earn-btn"
            onClick={() => earn(amount, label)}
            title={`Ganhar ${amount} VC (simulado)`}
          >
            <Icon size={15} /> +{amount} VC
            <span className="stf-earn-label">{label}</span>
          </button>
        ))}
        <button
          type="button"
          className="stf-earn-btn stf-earn-btn--ghost"
          onClick={() => api.openApp('games')}
          title="Abrir o Game Hub"
        >
          <Gamepad2 size={15} /> Abrir Game Hub
        </button>
      </div>
    </section>
  );
}

function HistoryList({ history }: { history: Tx[] }) {
  if (history.length === 0) return null;
  return (
    <section className="stf-history" aria-label="Movimentações recentes">
      <h3 className="stf-history-title">Movimentações recentes</h3>
      <ul>
        {history.slice(0, 5).map((tx, i) => (
          <li key={`${tx.at}-${i}`} className={tx.type === 'earn' ? 'stf-tx earn' : 'stf-tx spend'}>
            <span className="stf-tx-dot">{tx.type === 'earn' ? '+' : '−'}{tx.amount} VC</span>
            <span className="stf-tx-reason">{tx.reason}</span>
            <time className="stf-tx-time">
              {new Date(tx.at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
            </time>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <label className="stf-search">
      <Search size={15} />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        spellCheck={false}
      />
    </label>
  );
}

function Chips({ options, value, onChange }: { options: string[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="stf-chips" role="tablist" aria-label="Categorias">
      {options.map((opt) => (
        <button
          key={opt}
          type="button"
          role="tab"
          aria-selected={value === opt}
          className={`stf-chip${value === opt ? ' ac' : ''}`}
          onClick={() => onChange(opt)}
        >
          {opt}
        </button>
      ))}
    </div>
  );
}

/* ================================================================
   LOJA VESSIECoin — cosméticos (catálogo do legado coin-store.js)
   ================================================================ */

interface CoinItem {
  id: string;
  name: string;
  desc: string;
  price: number;
  cat: string;
  Icon: LucideGlyph;
}

const COIN_CATALOG: CoinItem[] = [
  { id: 'visual.crt', name: 'Modo CRT', desc: 'Monitor antigo com scanlines.', price: 40, cat: 'Tela e fundo', Icon: Tv },
  { id: 'visual.holographic-shimmer', name: 'Brilho Holográfico', desc: 'Reflexo iridescente nas janelas.', price: 60, cat: 'Efeitos', Icon: Gem },
  { id: 'visual.neon-boost', name: 'Neon Intensificado', desc: 'Glows mais fortes na UI.', price: 35, cat: 'Efeitos', Icon: Zap },
  { id: 'visual.cursor-trail', name: 'Trilha do Cursor', desc: 'Rastro de partículas no mouse.', price: 25, cat: 'Cursor', Icon: MousePointer2 },
  { id: 'visual.cursor-glow-ring', name: 'Anel de Luz do Cursor', desc: 'Anel neon acompanhando o cursor.', price: 25, cat: 'Cursor', Icon: CircleDot },
  { id: 'visual.particles-overlay', name: 'Partículas Ambiente', desc: 'Partículas flutuantes no desktop.', price: 45, cat: 'Efeitos', Icon: Star },
  { id: 'visual.animated-gradient-bg', name: 'Gradiente Animado', desc: 'Papel de parede com gradiente vivo.', price: 50, cat: 'Tela e fundo', Icon: Palette },
  { id: 'visual.parallax-wallpaper', name: 'Paralaxe do Papel de Parede', desc: 'Profundidade ao mover o mouse.', price: 30, cat: 'Tela e fundo', Icon: Layers },
  { id: 'visual.window-shadow-depth', name: 'Sombras Profundas', desc: 'Janelas com mais profundidade visual.', price: 20, cat: 'Janelas', Icon: Box },
  { id: 'visual.chromatic-aberration', name: 'Aberração Cromática', desc: 'Efeito sutil nas janelas em foco.', price: 30, cat: 'Janelas', Icon: Droplets },
];

const COIN_CATS = ['Todos', ...Array.from(new Set(COIN_CATALOG.map((i) => i.cat)))];

export function CoinStoreFull({ api }: { api: AppApi }) {
  const wallet = useVessieCoin(api);
  const [tab, setTab] = useState<'loja' | 'colecao'>('loja');
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('Todos');

  const q = norm(query);
  const visible = COIN_CATALOG.filter((item) => {
    if (tab === 'colecao' && !wallet.coinOwned.includes(item.id)) return false;
    if (cat !== 'Todos' && item.cat !== cat) return false;
    if (!q) return true;
    return norm(`${item.name} ${item.desc} ${item.cat}`).includes(q);
  });

  return (
    <div className="stf-root stf-root--gold">
      <header className="stf-head">
        <div className="stf-title">
          <span className="stf-title-icon"><Coins size={26} /></span>
          <div>
            <strong>Loja VessieCoin</strong>
            <span>Ganhe moedas jogando e troque por cosméticos para o seu desktop.</span>
          </div>
        </div>
        <WalletPill balance={wallet.balance} />
      </header>

      <SimNotice />
      <EarnBar earn={wallet.earn} api={api} />

      <div className="stf-toolbar">
        <div className="stf-tabs" role="tablist" aria-label="Visão da loja">
          <button type="button" role="tab" aria-selected={tab === 'loja'} className={tab === 'loja' ? 'ac' : ''} onClick={() => setTab('loja')}>
            <ShoppingBag size={15} /> Loja
          </button>
          <button type="button" role="tab" aria-selected={tab === 'colecao'} className={tab === 'colecao' ? 'ac' : ''} onClick={() => setTab('colecao')}>
            <Package size={15} /> Minha coleção ({wallet.coinOwned.length})
          </button>
        </div>
        <SearchBox value={query} onChange={setQuery} placeholder="Buscar cosméticos…" />
      </div>

      <Chips options={COIN_CATS} value={cat} onChange={setCat} />

      <div className="stf-grid">
        {visible.length === 0 ? (
          <div className="stf-empty">
            {tab === 'colecao' && wallet.coinOwned.length === 0
              ? 'Sua coleção está vazia. Compre um cosmético na aba Loja para ele aparecer aqui.'
              : 'Nenhum cosmético encontrado para esse filtro.'}
          </div>
        ) : visible.map((item) => {
          const owned = wallet.coinOwned.includes(item.id);
          const active = wallet.activeCoins.includes(item.id);
          const lacking = wallet.balance < item.price;
          const { Icon } = item;
          return (
            <article key={item.id} className="stf-card">
              <span className="stf-ic stf-ic--gold"><Icon size={22} /></span>
              <div className="stf-card-cat">{item.cat}</div>
              <strong className="stf-card-name">{item.name}</strong>
              <p className="stf-card-desc">{item.desc}</p>
              {owned ? (
                <div className="stf-actions">
                  <button
                    type="button"
                    className={`stf-btn stf-btn-owned${active ? ' active' : ''}`}
                    onClick={() => wallet.toggleCoinActive(item.id, item.name)}
                  >
                    {active ? <><Check size={14} /> Ativado</> : 'Ativar'}
                  </button>
                </div>
              ) : (
                <div className="stf-actions">
                  <button
                    type="button"
                    className="stf-btn stf-btn-buy"
                    disabled={lacking}
                    onClick={() => wallet.buyCoin(item.id, item.name, item.price)}
                    title={lacking ? 'Saldo insuficiente — ganhe VC nas ações simuladas acima' : 'Comprar (simulação)'}
                  >
                    <Coins size={14} /> {item.price} VC{lacking ? ' · saldo insuficiente' : ''}
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </div>

      <HistoryList history={wallet.history} />
    </div>
  );
}

/* ================================================================
   VESSIE-STORE — catálogo de aplicativos (src/data/apps.tsx)
   Comprar = instalar com VC (simulado); essenciais já vêm na coleção.
   ================================================================ */

export const APP_DESC: Record<string, string> = {
  vessie: 'Assistente de IA do sistema.',
  vessielang: 'Ambiente para programar em VessieLang.',
  painel: 'Painel de comando e hubs do sistema.',
  dashboard: 'Visão geral e estatísticas.',
  edu: 'Conteúdo educacional.',
  automation: 'Automações e fluxos.',
  explorer: 'Gerenciador de arquivos (essencial).',
  chrome: 'Navegador web do sistema.',
  nvidia: 'Painel de GPU VessieGPU.',
  games: 'Loja e biblioteca de jogos (Steam).',
  framework: 'Ferramentas do Vessie Framework.',
  vm: 'Gerenciador de máquinas virtuais.',
  notepad: 'Bloco de notas.',
  calc: 'Calculadora.',
  music: 'Reprodutor de música.',
  terminal: 'Terminal do sistema (essencial).',
  settings: 'Configurações do sistema (essencial).',
  discord: 'Chat da comunidade VessieChat.',
  camera: 'Câmera e captura.',
  word: 'Editor de texto.',
  vcoinstore: 'Loja de cosméticos VessieCoin.',
  errorcenter: 'Central de erros do sistema.',
  vstore: 'Loja de aplicativos (essencial).',
  taskmanager: 'Processos e desempenho do sistema.',
  about: 'Informações sobre o VessieOS.',
  trash: 'Itens excluídos, prontos para restaurar ou esvaziar.',
};

/** Preço em VC por aplicativo (0 = instalação gratuita). Essenciais: sem preço. */
const APP_PRICES: Record<string, number> = {
  vessie: 80, vessielang: 40, painel: 60, dashboard: 30, edu: 0, automation: 70,
  chrome: 0, nvidia: 40, games: 0, framework: 50, vm: 90, notepad: 0, calc: 0,
  music: 20, discord: 30, camera: 20, word: 40, errorcenter: 20,
  taskmanager: 10, about: 0, trash: 0, vcoinstore: 0,
};

export const appPrice = (id: string): number | null =>
  CORE_APP_IDS.includes(id) ? null : (APP_PRICES[id] ?? 50);

export const APP_CATS = ['Todos', ...Array.from(new Set(APPS.map((a) => CAT_LABEL[a.cat] ?? a.cat)))];
export { CORE_APP_IDS };

export function VessieStoreFull({ api }: { api: AppApi }) {
  const wallet = useVessieCoin(api);
  const [tab, setTab] = useState<'loja' | 'colecao'>('loja');
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState('Todos');

  const q = norm(query);
  const visible = APPS.filter((app) => {
    const owned = wallet.appOwned.includes(app.id);
    if (tab === 'colecao' && !owned) return false;
    const label = CAT_LABEL[app.cat] ?? app.cat;
    if (cat !== 'Todos' && label !== cat) return false;
    if (!q) return true;
    return norm(`${app.name} ${app.id} ${label} ${APP_DESC[app.id] ?? ''}`).includes(q);
  });

  return (
    <div className="stf-root stf-root--violet">
      <header className="stf-head">
        <div className="stf-title">
          <span className="stf-title-icon"><Store size={26} /></span>
          <div>
            <strong>Vessie-Store</strong>
            <span>Compre (simulado), instale e gerencie os aplicativos do sistema.</span>
          </div>
        </div>
        <div className="stf-head-actions">
          <WalletPill balance={wallet.balance} />
          <button
            type="button"
            className="stf-earn-mini"
            onClick={() => wallet.earn(10, 'Recompensa simulada na Vessie-Store')}
            title="Ganhar 10 VC (simulado)"
          >
            <Gift size={14} /> Ganhar 10 VC
          </button>
        </div>
      </header>

      <SimNotice />

      <div className="stf-toolbar">
        <div className="stf-tabs" role="tablist" aria-label="Visão da loja">
          <button type="button" role="tab" aria-selected={tab === 'loja'} className={tab === 'loja' ? 'ac' : ''} onClick={() => setTab('loja')}>
            <ShoppingBag size={15} /> Loja
          </button>
          <button type="button" role="tab" aria-selected={tab === 'colecao'} className={tab === 'colecao' ? 'ac' : ''} onClick={() => setTab('colecao')}>
            <Package size={15} /> Minha coleção ({wallet.appOwned.length})
          </button>
        </div>
        <SearchBox value={query} onChange={setQuery} placeholder="Buscar aplicativos…" />
      </div>

      <Chips options={APP_CATS} value={cat} onChange={setCat} />

      <div className="stf-grid">
        {visible.length === 0 ? (
          <div className="stf-empty">
            {tab === 'colecao'
              ? 'Nenhum aplicativo nesse filtro dentro da sua coleção.'
              : 'Nenhum aplicativo encontrado para esse filtro.'}
          </div>
        ) : visible.map((app) => {
          const owned = wallet.appOwned.includes(app.id);
          const core = CORE_APP_IDS.includes(app.id);
          const price = appPrice(app.id);
          const lacking = price !== null && price > 0 && wallet.balance < price;
          const { Icon } = app;
          const label = CAT_LABEL[app.cat] ?? app.cat;
          return (
            <article key={app.id} className="stf-card">
              <div className="stf-card-top">
                <span className="stf-ic" style={{ background: app.tile, color: app.color }}>
                  <Icon size={22} color={app.color} />
                </span>
                <div className="stf-card-head">
                  <strong className="stf-card-name">{app.name}</strong>
                  <small>{label} · v1.0 · Integrado</small>
                </div>
                {core && <span className="stf-tag">Essencial</span>}
                {!core && price === 0 && <span className="stf-tag stf-tag--free">Grátis</span>}
              </div>
              <p className="stf-card-desc">{APP_DESC[app.id] ?? 'Aplicativo do VessieOS.'}</p>
              <div className="stf-meta">
                {core ? 'Instalado · essencial do sistema' : owned ? 'Instalado' : `Não instalado · ${fmtVC(price ?? 0)}`}
              </div>
              <div className="stf-actions">
                {core ? (
                  <button type="button" className="stf-btn stf-btn-open" onClick={() => api.openApp(app.id)}>
                    <Play size={14} /> Abrir
                  </button>
                ) : owned ? (
                  <>
                    <button type="button" className="stf-btn stf-btn-open" onClick={() => api.openApp(app.id)}>
                      <Play size={14} /> Abrir
                    </button>
                    <button
                      type="button"
                      className="stf-btn stf-btn-ghost"
                      onClick={() => wallet.uninstallApp(app.id, app.name)}
                      title="Desinstalar (sem reembolso nesta simulação)"
                    >
                      <Trash2 size={14} /> Desinstalar
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="stf-btn stf-btn-buy-violet"
                    disabled={lacking}
                    onClick={() => wallet.buyApp(app.id, app.name, price ?? 0)}
                    title={lacking ? 'Saldo insuficiente — use "Ganhar 10 VC" ou a Loja VessieCoin' : 'Comprar/instalar (simulação)'}
                  >
                    {price === 0
                      ? <><Sparkles size={14} /> Instalar grátis</>
                      : <><Coins size={14} /> Comprar · {price} VC{lacking ? ' · saldo insuficiente' : ''}</>}
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <HistoryList history={wallet.history} />
    </div>
  );
}
