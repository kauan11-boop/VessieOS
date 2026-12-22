import { useEffect, useRef, useState } from 'react';
import {
  Gamepad2, Hash, Headphones, Info, Megaphone, Mic, MicOff, Send, Settings, Smile, Users,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AppApi } from '../types';
import '../styles/discord-full.css';

/**
 * DiscordFull — Discord local do VessieOS (versão completa).
 *
 * Portado de JS/apps/discord/discord.js + view.html, com honestidade sobre
 * os sistemas online legados (systems/online/*, systems/discord/integration.js,
 * systems/social/network.js):
 * - O chat legado já era local (localStorage + sincronização entre abas) e só
 *   espelhava para um Discord real via webhook opcional digitada pelo usuário.
 * - OAuth authorization_code (troca de `code`) exige backend: o `client_secret`
 *   nunca pode viver no navegador. Por isso a conexão opcional usa o fluxo
 *   implicit (token, sem segredo) com callback na página Erro do index único;
 *   o perfil do chat continua a conta local (`api.userName`).
 */

interface ChatMessage {
  id: string;
  author: string;
  content: string;
  ts: number;
  mine?: boolean;
  bot?: boolean;
}

type MemberStatus = 'online' | 'idle' | 'dnd' | 'offline';

interface Member {
  name: string;
  color: string;
  status: MemberStatus;
  activity?: string;
  bot?: boolean;
}

interface ServerDef {
  id: string;
  name: string;
  initials: string;
  color: string;
}

interface ChannelDef {
  id: string;
  name: string;
  topic: string;
  Icon: LucideIcon;
}

const STORAGE_PREFIX = 'vessieos_discord_full_msgs_';

const SERVERS: ServerDef[] = [
  { id: 'vessie', name: 'VessieOS', initials: 'V', color: '#5865F2' },
  { id: 'dev', name: 'Dev BR', initials: 'DB', color: '#2d8f4e' },
  { id: 'hub', name: 'Game Hub', initials: 'GH', color: '#b35309' },
];

/** Canais fixos (os mesmos em todos os servidores; mensagens separadas por servidor+canal). */
const CHANNELS: ChannelDef[] = [
  { id: 'geral', name: 'geral', topic: 'Conversa geral da comunidade VessieOS', Icon: Hash },
  { id: 'novidades', name: 'novidades', topic: 'Lançamentos e atualizações do VessieOS', Icon: Megaphone },
  { id: 'jogos', name: 'jogos', topic: 'Partidas, Game Hub e joguinhos', Icon: Gamepad2 },
];

const MEMBERS: Record<string, Member[]> = {
  vessie: [
    { name: 'Vessie', color: '#7c5cff', status: 'online', activity: 'ajudando no VessieOS', bot: true },
    { name: 'Maya', color: '#db2777', status: 'online', activity: 'jogando Vessie Clicker' },
    { name: 'Rafa', color: '#0ea5e9', status: 'idle', activity: 'ouvindo música' },
    { name: 'Kenji', color: '#16a34a', status: 'online', activity: 'no Game Hub' },
    { name: 'Luna', color: '#9333ea', status: 'offline' },
    { name: 'Tom', color: '#64748b', status: 'dnd', activity: 'não perturbe' },
  ],
  dev: [
    { name: 'Vessie', color: '#7c5cff', status: 'online', activity: 'ajudando no VessieOS', bot: true },
    { name: 'Íris', color: '#0891b2', status: 'online', activity: 'codando em React' },
    { name: 'Breno', color: '#dc2626', status: 'idle', activity: 'revisando um PR' },
    { name: 'Sora', color: '#65a30d', status: 'offline' },
  ],
  hub: [
    { name: 'Vessie', color: '#7c5cff', status: 'online', activity: 'ajudando no VessieOS', bot: true },
    { name: 'Maya', color: '#db2777', status: 'online', activity: 'jogando Vessie Clicker' },
    { name: 'Kenji', color: '#16a34a', status: 'online', activity: 'formando equipe' },
    { name: 'Rafa', color: '#0ea5e9', status: 'idle', activity: 'ouvindo música' },
    { name: 'Luna', color: '#9333ea', status: 'offline' },
  ],
};

interface SeedMsg { author: string; content: string; minutesAgo: number; bot?: boolean }

const SEEDS: Record<string, SeedMsg[]> = {
  'vessie:geral': [
    { author: 'Vessie', content: 'Bem-vindo ao servidor do VessieOS! 💜 Este chat é local: as mensagens ficam só neste navegador.', minutesAgo: 65, bot: true },
    { author: 'Maya', content: 'Oi, gente! Alguém já abriu o Discord novo? Ficou com três colunas igual ao original 😄', minutesAgo: 41 },
    { author: 'Rafa', content: 'Abri sim. O #jogos tá cheio de ideia boa hoje, viu', minutesAgo: 12 },
  ],
  'vessie:novidades': [
    { author: 'Vessie', content: 'Novidade: reconstruímos o VessieOS em React 19 + Vite + TypeScript. O legado em JS vanilla ficou arquivado nas pastas JS/ e systems/.', minutesAgo: 180, bot: true },
    { author: 'Kenji', content: 'E cada canal agora guarda as próprias mensagens no localStorage. Troca de canal pra ver 👀', minutesAgo: 95 },
  ],
  'vessie:jogos': [
    { author: 'Maya', content: 'Partida de Vessie Clicker às 20h, quem topa?', minutesAgo: 30 },
    { author: 'Kenji', content: 'Topo! Depois a gente emenda no Game Hub pra testar os joguinhos novos 🎮', minutesAgo: 9 },
  ],
  'dev:geral': [
    { author: 'Íris', content: 'Bom dia, devs! Hoje é dia de portar mais um app do legado pro React ☕', minutesAgo: 50 },
    { author: 'Breno', content: 'Bora. Começando pelo Discord completo, com canais persistidos.', minutesAgo: 20 },
  ],
  'hub:geral': [
    { author: 'Kenji', content: 'Galera do Game Hub: fila pra partida amistosa aberta 🎮', minutesAgo: 25 },
    { author: 'Maya', content: 'Entro na próxima rodada!', minutesAgo: 7 },
  ],
};

const EMOJIS = ['😊', '😂', '❤️', '🔥', '🎉', '💜', '✨', '👀', '🚀', '🎮', '😎', '🍕'];

const AVATAR_COLORS = ['#5865F2', '#db2777', '#0ea5e9', '#16a34a', '#9333ea', '#dc2626', '#0891b2', '#b45309'];

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function keyOf(serverId: string, channelId: string): string {
  return `${serverId}:${channelId}`;
}

function storageKey(serverId: string, channelId: string): string {
  return `${STORAGE_PREFIX}${serverId}_${channelId}`;
}

function sanitize(parsed: unknown): ChatMessage[] | null {
  if (!Array.isArray(parsed)) return null;
  const out: ChatMessage[] = [];
  for (const m of parsed as ChatMessage[]) {
    if (m && typeof m.author === 'string' && typeof m.content === 'string') {
      out.push({
        id: typeof m.id === 'string' ? m.id : uid(),
        author: m.author,
        content: m.content,
        ts: typeof m.ts === 'number' ? m.ts : Date.now(),
        mine: m.mine === true,
        bot: m.bot === true,
      });
    }
  }
  return out;
}

function loadAllMessages(): Record<string, ChatMessage[]> {
  const all: Record<string, ChatMessage[]> = {};
  const now = Date.now();
  for (const s of SERVERS) {
    for (const c of CHANNELS) {
      const key = keyOf(s.id, c.id);
      let msgs: ChatMessage[] | null = null;
      try {
        const raw = localStorage.getItem(storageKey(s.id, c.id));
        if (raw != null) msgs = sanitize(JSON.parse(raw) as unknown);
      } catch { msgs = null; }
      if (!msgs) {
        msgs = (SEEDS[key] ?? []).map((m) => ({
          id: uid(),
          author: m.author,
          content: m.content,
          ts: now - m.minutesAgo * 60_000,
          bot: m.bot === true,
        }));
      }
      all[key] = msgs;
    }
  }
  return all;
}

function persistAll(messages: Record<string, ChatMessage[]>): void {
  for (const s of SERVERS) {
    for (const c of CHANNELS) {
      try {
        localStorage.setItem(storageKey(s.id, c.id), JSON.stringify(messages[keyOf(s.id, c.id)] ?? []));
      } catch { /* armazenamento cheio/indisponível: o chat segue em memória */ }
    }
  }
}

function memberOf(serverId: string, name: string): Member | undefined {
  return (MEMBERS[serverId] ?? []).find((m) => m.name === name);
}

function avatarColor(serverId: string, msg: ChatMessage): string {
  if (msg.mine) return '#5865F2';
  const known = memberOf(serverId, msg.author);
  if (known) return known.color;
  let h = 0;
  for (const ch of msg.author) h = (h * 31 + ch.codePointAt(0)!) | 0;
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length]!;
}

function stripAccents(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function pick(pool: string[]): string {
  return pool[Math.floor(Math.random() * pool.length)]!;
}

function fill(template: string, userName: string): string {
  return template.split('{user}').join(userName);
}

/** Resposta automática local, por palavra-chave + repertório do canal. */
function replyFor(channel: ChannelDef, text: string, userName: string): string {
  const t = stripAccents(text);
  if (/\b(oi|ola|eae|salve|opa)\b/.test(t)) {
    return pick([
      `Oii, {user}! 👋 Tudo bem?`,
      `Oi, {user}! Chegou no #{canal} — fala aí 😄`,
      `Eae, {user}! Bem-vindo(a) ao papo.`,
    ]).replace('{canal}', channel.name);
  }
  if (/obrigad/.test(t)) return pick(['De nada, {user}! 💜', 'Imagina, {user} — foi um prazer!', 'Por nada! 😊']);
  if (/\b(tchau|ate logo|vou sair|fui)\b/.test(t)) return pick(['Tchau, {user}! 👋 Até logo!', 'Até mais, {user}! Não some 😄']);
  if (/ajuda|como (faco|funciona|usa|uso)|o que (e|é) isso/.test(t)) {
    return `Posso ajudar, {user}! Este é um Discord local: mande uma mensagem nos canais #geral, #novidades ou #jogos que alguém responde na hora. As conversas ficam salvas só neste navegador.`;
  }
  if (/online|oauth|login real|discord real|backend|entrar com discord/.test(t)) {
    return 'Boa pergunta, {user}: o OAuth real do Discord exigia um backend para trocar o código e guardar o client_secret com segurança (nunca no navegador). Por isso este chat roda 100% local — sem login falso e sem nada saindo desta máquina.';
  }
  if (/\bjog/.test(t) || /game hub|partida|clicker/.test(t)) {
    return pick([
      'Falou em jogo, falou comigo 🎮 Bora pro #jogos!',
      'Joguinho é com a gente, {user}! Abre o Game Hub pelo Menu Iniciar.',
      'Boa, {user}! Depois dessa, uma partida de Vessie Clicker pra comemorar?',
    ]);
  }
  if (/novidade|atualiza|versao|lanç|react/.test(t)) {
    return pick([
      'A novidade do momento é o VessieOS 2.0 em React 19 + Vite + TypeScript 🚀',
      'Tudo que é novo no VessieOS vai parar no #novidades, {user}!',
      'O legado ficou arquivado e os apps estão sendo portados um a um — este Discord é um deles ✨',
    ]);
  }
  if (t.trim().endsWith('?')) {
    return pick([
      'Boa pergunta, {user}! 🤔 Eu diria que sim — e o pessoal do canal costuma confirmar rapidinho.',
      'Hmm, deixa eu pensar… Acho que a resposta curta é: depende, {user}. Conta mais!',
      'Interessante! No VessieOS local, o caminho mais rápido é testar e ver na hora — manda ver, {user}!',
    ]);
  }
  const pools: Record<string, string[]> = {
    geral: [
      'Boa, {user}! Concordo demais 😄',
      'Chegou bem, {user}! Aqui é o papo geral mesmo — conta mais aí.',
      'Hahaha, clássico! 😂',
      'Isso aí, {user}! O #geral é o lugar certo pra isso.',
      'Recebido, {user} 💜',
    ],
    novidades: [
      'Anotado, {user}! Novidade boa a gente espalha rapidinho por aqui 📣',
      'Boa notícia, {user}! Depois conta no #geral o que achou.',
      'O pessoal daqui adora uma novidade. Valeu por compartilhar, {user}!',
    ],
    jogos: [
      'Partiu partida, {user} 🎮',
      'Boa chamada, {user}! Quem mais topa?',
      'GG antecipado, {user} 😎 Bora pro jogo!',
      'Depois dessa eu já quero entrar no Game Hub, {user}.',
    ],
  };
  return pick(pools[channel.id] ?? pools.geral!);
}

function statusLabel(status: MemberStatus): string {
  switch (status) {
    case 'online': return 'online';
    case 'idle': return 'ausente';
    case 'dnd': return 'não perturbe';
    case 'offline': return 'offline';
  }
}

export function DiscordFull({ api }: { api: AppApi }) {
  const [serverId, setServerId] = useState('vessie');
  const [channelId, setChannelId] = useState('geral');
  const [messages, setMessages] = useState<Record<string, ChatMessage[]>>(loadAllMessages);
  const [input, setInput] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [showMembers, setShowMembers] = useState(true);
  const [muted, setMuted] = useState(false);
  const [typing, setTyping] = useState<{ key: string; author: string } | null>(null);
  // Conexão opcional com conta Discord real via fluxo implicit (response_type=token):
  // NÃO usa client_secret (nunca no navegador) — o callback é a página Erro do
  // index único (components/Erro.tsx), que valida e persiste o token. O chat
  // continua local; conectar só vincula a identidade.
  const [discordClientId, setDiscordClientId] = useState(() => {
    try { return localStorage.getItem('vessieos_discord_client_id') ?? ''; } catch { return ''; }
  });
  const [discordUser, setDiscordUser] = useState<{ id?: string; username?: string; avatar?: string | null } | null>(() => {
    try { const raw = localStorage.getItem('VessieOS_Discord_User'); return raw ? (JSON.parse(raw) as { id?: string; username?: string; avatar?: string | null }) : null; } catch { return null; }
  });
  const [botStatus, setBotStatus] = useState<{ connected?: boolean; guildName?: string; ownerId?: string; isOwner?: boolean; error?: string } | null>(null);
  const [discordIdentityId, setDiscordIdentityId] = useState(() => {
    try { return localStorage.getItem('vessieos_discord_identity_id') || ''; } catch { return ''; }
  });
  const [adminToken, setAdminToken] = useState(() => {
    try { return sessionStorage.getItem('vessieos_admin_bridge_token') || ''; } catch { return ''; }
  });
  const [trainerOpen, setTrainerOpen] = useState(false);
  const [trainerBusy, setTrainerBusy] = useState(false);
  const me = discordUser?.username?.trim() || api.userName.trim() || 'Você';

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch('/api/discord/status');
        if (!response.ok) return;
        const status = await response.json() as { connected?: boolean; guildName?: string; ownerId?: string; isOwner?: boolean; error?: string };
        if (active) setBotStatus(status);
      } catch {
        if (active) setBotStatus(null);
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const registerDiscordIdentity = async () => {
    const id = discordIdentityId.trim();
    if (!/^\d{15,22}$/.test(id)) {
      api.notify('Discord', 'Informe um ID numérico válido do Discord.', 'warn');
      return;
    }
    try {
      const response = await fetch('/api/discord/identity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
        body: JSON.stringify({ id }),
      });
      if (!response.ok) throw new Error('Não foi possível registrar o ID.');
      localStorage.setItem('vessieos_discord_identity_id', id);
      api.notify('Discord', 'ID registrado na ponte do bot.', 'success');
      setTrainerOpen(true);
      const statusResponse = await fetch('/api/discord/status');
      if (statusResponse.ok) setBotStatus(await statusResponse.json() as typeof botStatus);
    } catch (error) {
      api.notify('Discord', error instanceof Error ? error.message : 'Falha ao registrar o ID.', 'error');
    }
  };

  const rebuildServer = async () => {
    setTrainerBusy(true);
    try {
      const response = await fetch('/api/discord/trainer/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Token': adminToken },
        body: JSON.stringify({
          voiceCategory: 'Canais de Voz',
          categories: [
            { name: 'Comunidade', channels: [{ name: 'geral', type: 'text' }, { name: 'novidades', type: 'text' }] },
            { name: 'Jogos', channels: [{ name: 'jogos', type: 'text' }] },
          ],
        }),
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error || 'Falha ao reconstruir.');
      api.notify('Discord', 'Categorias e canais reconstruídos pelo bot.', 'success');
    } catch (error) {
      api.notify('Discord', error instanceof Error ? error.message : 'Falha ao reconstruir.', 'error');
    } finally {
      setTrainerBusy(false);
    }
  };

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== location.origin) return;
      const d = e.data as { type?: string; ok?: boolean } | null;
      if (d?.type !== 'vessieos-discord-auth') return;
      try { const raw = localStorage.getItem('VessieOS_Discord_User'); setDiscordUser(raw ? (JSON.parse(raw) as { id?: string; username?: string; avatar?: string | null }) : null); } catch { /* ignore */ }
      if (d.ok) api.notify('Discord', 'Conta conectada via fluxo implicit.', 'success');
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [api]);

  const connectDiscord = () => {
    const id = discordClientId.trim();
    try { localStorage.setItem('vessieos_discord_client_id', id); } catch { /* ignore */ }
    if (!id) {
      api.notify('Discord', 'Informe o App ID (client_id) do seu app no Discord Developer Portal.', 'warn');
      return;
    }
    const redirect = `${location.origin}${location.pathname}`;
    const url = `https://discord.com/oauth2/authorize?response_type=token&scope=identify&redirect_uri=${encodeURIComponent(redirect)}&client_id=${encodeURIComponent(id)}`;
    window.open(url, '_blank', 'noopener');
  };

  const timersRef = useRef<number[]>([]);
  const messagesRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const server = SERVERS.find((s) => s.id === serverId) ?? SERVERS[0]!;
  const channel = CHANNELS.find((c) => c.id === channelId) ?? CHANNELS[0]!;
  const currentKey = keyOf(serverId, channelId);
  const currentMessages = messages[currentKey] ?? [];
  const typingHere = typing && typing.key === currentKey ? typing : null;

  const members = MEMBERS[serverId] ?? [];
  const others = members.filter((m) => m.name !== me);
  const onlineOthers = others.filter((m) => m.status !== 'offline');
  const offlineOthers = others.filter((m) => m.status === 'offline');

  // Persiste cada canal na sua própria chave do localStorage.
  useEffect(() => { persistAll(messages); }, [messages]);

  // Sincroniza entre abas/janelas abertas (como no legado, via evento storage).
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key && e.key.startsWith(STORAGE_PREFIX)) setMessages(loadAllMessages());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Limpa os temporizadores da resposta automática ao desmontar.
  useEffect(() => {
    const timers = timersRef.current;
    return () => { for (const t of timers) window.clearTimeout(t); };
  }, []);

  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [currentKey, currentMessages.length, typingHere]);

  const appendTo = (key: string, msg: ChatMessage) => {
    setMessages((prev) => ({ ...prev, [key]: [...(prev[key] ?? []), msg] }));
  };

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text) return;

    const key = currentKey;
    const ch = channel;
    appendTo(key, { id: uid(), author: me, content: text, ts: Date.now(), mine: true });
    setInput('');

    const responders = (MEMBERS[serverId] ?? []).filter((m) => m.status !== 'offline' && m.name !== me);
    const replyAuthor = responders.length ? responders[Math.floor(Math.random() * responders.length)]! : null;
    if (!replyAuthor) return;

    setTyping({ key, author: replyAuthor.name });
    const delay = 900 + Math.random() * 900;
    const timer = window.setTimeout(() => {
      appendTo(key, {
        id: uid(),
        author: replyAuthor.name,
        content: fill(replyFor(ch, text, me), me),
        ts: Date.now(),
        bot: replyAuthor.bot === true,
      });
      setTyping((cur) => (cur && cur.key === key && cur.author === replyAuthor.name ? null : cur));
    }, delay);
    timersRef.current.push(timer);
  };

  const insertEmoji = (emoji: string) => {
    setInput((v) => `${v}${emoji}`.slice(0, 2000));
    inputRef.current?.focus();
  };

  const openSettingsNote = () => {
    api.notify(
      'Discord local',
      'Seu perfil é a conta local do VessieOS. O OAuth real exigia backend (client_secret), por isso não há login com Discord aqui.',
      'info',
    );
  };

  const renderMemberRow = (name: string, color: string, status: MemberStatus, activity?: string, bot?: boolean, mineRow = false) => (
    <li key={name} className="df-member">
      <span className="df-member-avatar-wrap">
        <span className="df-avatar df-avatar-sm" style={{ background: color }}>{name.charAt(0).toUpperCase() || '?'}</span>
        <span className={`df-status-dot df-st-${status}`} title={statusLabel(status)} />
      </span>
      <span className="df-member-info">
        <span className="df-member-name">
          {name}
          {bot && <span className="df-bot-badge">BOT</span>}
          {mineRow && <span className="df-you-badge">você</span>}
        </span>
        <span className="df-member-activity">{activity ?? statusLabel(status)}</span>
      </span>
    </li>
  );

  const ChannelIcon = channel.Icon;
  const myInitial = me.charAt(0).toUpperCase() || '?';
  const discordAvatarUrl = discordUser?.id && discordUser.avatar
    ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.${discordUser.avatar.startsWith('a_') ? 'gif' : 'png'}`
    : null;

  return (
    <div className="df-root">
      {/* Coluna 1 — servidores */}
      <nav className="df-servers" aria-label="Servidores">
        {SERVERS.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`df-server-btn${s.id === serverId ? ' on' : ''}`}
            style={{ background: s.color }}
            title={s.name}
            aria-label={`Servidor ${s.name}`}
            aria-current={s.id === serverId ? 'true' : undefined}
            onClick={() => setServerId(s.id)}
          >
            {s.initials}
          </button>
        ))}
      </nav>

      {/* Coluna 2 — canais + perfil */}
      <aside className="df-channels-col">
        <div className="df-server-head">
          <span className="df-server-name">{server.name}</span>
        </div>

        <div className="df-channels">
          <p className="df-section-label">Canais de texto</p>
          <ul className="df-channel-list">
            {CHANNELS.map((c) => {
              const count = (messages[keyOf(serverId, c.id)] ?? []).length;
              const Icon = c.Icon;
              const active = c.id === channelId;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    className={`df-channel-btn${active ? ' on' : ''}`}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setChannelId(c.id)}
                  >
                    <Icon size={16} className="df-channel-icon" />
                    <span className="df-channel-name">{c.name}</span>
                    {count > 0 && <span className="df-channel-count" title={`${count} mensagens neste canal`}>{count}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="df-channels-hint">Cada canal guarda as próprias mensagens neste navegador (localStorage).</p>
        </div>

        <div className="df-profile-wrap">
          <div className="df-profile">
            <span className="df-member-avatar-wrap">
              <span className="df-avatar df-avatar-sm" style={{ background: '#5865F2' }}>
                {discordAvatarUrl ? <img src={discordAvatarUrl} alt="" /> : myInitial}
              </span>
              <span className="df-status-dot df-st-online" title="online" />
            </span>
            <span className="df-profile-info">
              <strong>{me}</strong>
              <small>{muted ? 'Microfone mudo' : 'Online · conta local'}</small>
            </span>
            <button
              type="button"
              className={`df-icon-btn${muted ? ' off' : ''}`}
              aria-label={muted ? 'Ativar microfone' : 'Silenciar microfone'}
              aria-pressed={muted}
              title={muted ? 'Ativar microfone' : 'Silenciar microfone'}
              onClick={() => setMuted((v) => !v)}
            >
              {muted ? <MicOff size={16} /> : <Mic size={16} />}
            </button>
            <button
              type="button"
              className="df-icon-btn"
              aria-label="Informações da conta local"
              title="Conta local do VessieOS"
              onClick={openSettingsNote}
            >
              <Settings size={16} />
            </button>
          </div>
          <p className="df-oauth-note">
            <Info size={11} aria-hidden />
            <span>
              Fluxo implicit (sem <code>client_secret</code> no navegador): conectar vincula sua
              conta Discord; o chat abaixo continua 100% local.
            </span>
          </p>
          <div className="df-discord-connect">
            <input
              aria-label="App ID do Discord (client_id)"
              placeholder="App ID do Discord (client_id)"
              value={discordClientId}
              onChange={(e) => setDiscordClientId(e.target.value)}
            />
            <button className="mini-btn" onClick={connectDiscord}>Conectar com Discord</button>
            {discordUser?.username
              ? <span className="df-discord-status">Conectado como {discordUser.username}</span>
              : <span className="df-discord-status">Registre a redirect URI no portal: {`${location.origin}${location.pathname}`}</span>}
          </div>
          <div className="df-bot-connect">
            <span className="df-discord-status">
              Bot: {botStatus?.connected ? `conectado${botStatus.guildName ? ` — ${botStatus.guildName}` : ''}` : 'não conectado'}
            </span>
            <input
              aria-label="ID do usuário Discord"
              placeholder="Seu ID do Discord"
              value={discordIdentityId}
              onChange={(e) => setDiscordIdentityId(e.target.value)}
            />
            <input
              aria-label="Token administrativo da ponte"
              placeholder="Token administrativo"
              type="password"
              value={adminToken}
              onChange={(e) => {
                setAdminToken(e.target.value);
                try { sessionStorage.setItem('vessieos_admin_bridge_token', e.target.value); } catch { /* ignore */ }
              }}
            />
            <button className="mini-btn" onClick={() => void registerDiscordIdentity()}>
              Registrar ID no bot
            </button>
          </div>
          {(trainerOpen || botStatus?.isOwner) && (
            <div className="df-admin-trainer">
              <strong>Trainer administrativo</strong>
              <span>{botStatus?.isOwner ? 'Dono confirmado pelo servidor.' : 'A confirmação do dono depende do status do bot.'}</span>
              <button className="mini-btn" onClick={() => void rebuildServer()} disabled={trainerBusy}>
                {trainerBusy ? 'Reconstruindo…' : 'Reconstruir categorias e canais'}
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Coluna 3 — chat (mensagens + membros) */}
      <section className="df-chat-col" aria-label={`Chat #${channel.name}`}>
        <header className="df-chat-head">
          <ChannelIcon size={20} className="df-head-icon" />
          <strong className="df-head-channel">{channel.name}</strong>
          <span className="df-topic">{channel.topic}</span>
          <span className="df-head-spacer" />
          <span className="df-local-pill" title="Sem ponte com um Discord real configurada">
            <span className="df-local-dot" />Local
          </span>
          <button
            type="button"
            className={`df-icon-btn${showMembers ? ' on' : ''}`}
            aria-label="Mostrar ou ocultar membros"
            aria-pressed={showMembers}
            title="Membros"
            onClick={() => setShowMembers((v) => !v)}
          >
            <Users size={17} />
          </button>
        </header>

        <div className="df-chat-body">
          <div className="df-messages-col">
            <div className="df-messages" ref={messagesRef} aria-live="polite">
              {currentMessages.length === 0 ? (
                <div className="df-welcome">
                  <span className="df-welcome-icon"><ChannelIcon size={34} /></span>
                  <h3>Bem-vindo ao #{channel.name}!</h3>
                  <p>
                    Este é o começo do canal #{channel.name} em {server.name}. Envie a primeira
                    mensagem — alguém responde na hora.
                  </p>
                </div>
              ) : (
                currentMessages.map((msg) => {
                  const known = memberOf(serverId, msg.author);
                  return (
                    <div key={msg.id} className={`df-msg${msg.mine ? ' df-mine' : ''}`}>
                      <span className="df-avatar" style={{ background: avatarColor(serverId, msg) }}>
                        {msg.author.charAt(0).toUpperCase() || '?'}
                      </span>
                      <div className="df-msg-main">
                        <div className="df-msg-head">
                          <span className="df-msg-author" style={{ color: msg.mine ? '#9db0ff' : known?.color ?? '#dbdee1' }}>
                            {msg.author}
                            {(msg.bot || known?.bot) && <span className="df-bot-badge">BOT</span>}
                          </span>
                          <time
                            className="df-msg-time"
                            dateTime={new Date(msg.ts).toISOString()}
                            title={new Date(msg.ts).toLocaleString('pt-BR')}
                          >
                            {new Date(msg.ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                          </time>
                        </div>
                        <p className="df-msg-body">{msg.content}</p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {typingHere && (
              <p className="df-typing-line" aria-live="polite">
                <span className="df-typing-dots" aria-hidden><i /><i /><i /></span>
                {typingHere.author} está digitando…
              </p>
            )}

            <form className="df-input-wrap" onSubmit={send}>
              {emojiOpen && (
                <div className="df-emoji-bar" aria-label="Emojis">
                  {EMOJIS.map((emoji) => (
                    <button key={emoji} type="button" className="df-emoji-btn" onClick={() => insertEmoji(emoji)} aria-label={`Inserir ${emoji}`}>
                      {emoji}
                    </button>
                  ))}
                </div>
              )}
              <div className="df-input-bar">
                <button
                  type="button"
                  className={`df-icon-btn${emojiOpen ? ' on' : ''}`}
                  aria-label="Inserir emoji"
                  aria-expanded={emojiOpen}
                  title="Emoji"
                  onClick={() => setEmojiOpen((v) => !v)}
                >
                  <Smile size={18} />
                </button>
                <input
                  ref={inputRef}
                  className="df-input"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={`Conversar em #${channel.name}`}
                  aria-label={`Mensagem em #${channel.name}`}
                  maxLength={2000}
                  spellCheck={false}
                />
                <button type="submit" className="df-send-btn" aria-label="Enviar mensagem" disabled={!input.trim()}>
                  <Send size={15} />
                </button>
              </div>
            </form>
          </div>

          {showMembers && (
            <aside className="df-members" aria-label="Membros">
              <p className="df-section-label">Online — {onlineOthers.length + 1}</p>
              <ul className="df-member-list">
                {renderMemberRow(me, '#5865F2', 'online', muted ? 'microfone mudo' : 'neste servidor (local)', false, true)}
                {onlineOthers.map((m) => renderMemberRow(m.name, m.color, m.status, m.activity, m.bot))}
              </ul>
              {offlineOthers.length > 0 && (
                <>
                  <p className="df-section-label df-section-offline">Offline — {offlineOthers.length}</p>
                  <ul className="df-member-list df-offline-list">
                    {offlineOthers.map((m) => renderMemberRow(m.name, m.color, m.status, m.activity, m.bot))}
                  </ul>
                </>
              )}
              <p className="df-members-note">
                <Headphones size={11} aria-hidden /> Voz é só visual aqui: este Discord não abre canais de voz.
              </p>
            </aside>
          )}
        </div>
      </section>
    </div>
  );
}
