import { useEffect, useRef, useState } from 'react';
import {
  Gamepad2, Hash, Headphones, Info, Megaphone, Mic, MicOff, Send, Settings, Smile, Users,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AppApi } from '../types';
import { backendApiUrl } from '../os/backendConfig';
import '../styles/discord-full.css';

/** Discord-style community chat with WebSocket relay and per-channel browser history. */

interface ChatMessage {
  id: string;
  author: string;
  authorId?: string;
  content: string;
  ts: number;
  mine?: boolean;
  bot?: boolean;
}

interface RemoteChannel { id: string; name: string; topic: string; type?: string }
interface CommunityCatalog {
  source?: string;
  servers?: Array<{ id: string; name: string; initials?: string; color?: string; memberCount?: number }>;
  channels?: RemoteChannel[];
  categories?: Array<{ id: string; name: string; channels: RemoteChannel[] }>;
  memberCount?: number | null;
}

function dmRoomFor(a: string, b: string): string {
  const [x, y] = [a, b].sort();
  return `dm-${x}-${y}`;
}

interface Member {
  id: string;
  name: string;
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
  for (const s of SERVERS) {
    for (const c of CHANNELS) {
      const key = keyOf(s.id, c.id);
      let msgs: ChatMessage[] | null = null;
      try {
        const raw = localStorage.getItem(storageKey(s.id, c.id));
        if (raw != null) msgs = sanitize(JSON.parse(raw) as unknown);
      } catch { msgs = null; }
      all[key] = msgs ?? [];
    }
  }
  return all;
}

function persistChannel(key: string, messages: ChatMessage[]): void {
  const [serverId, channelId] = key.split(':');
  const storageId = serverId && channelId ? storageKey(serverId, channelId) : `${STORAGE_PREFIX}${key.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  try { localStorage.setItem(storageId, JSON.stringify(messages.slice(-500))); }
  catch { /* armazenamento indisponível: o chat segue em memória */ }
}

function mergeMessages(incoming: ChatMessage[], selfId: string, selfName: string): ChatMessage[] {
  return incoming.map((m) => ({ ...m, mine: m.authorId ? m.authorId === selfId : m.author === selfName }));
}

function readChatSession(): { token: string; expiresAt: number } {
  try {
    const token = sessionStorage.getItem('vessieos_discord_chat_session') ?? '';
    const expiresAt = Number(sessionStorage.getItem('vessieos_discord_chat_session_expires') || 0);
    return expiresAt > Date.now() ? { token, expiresAt } : { token: '', expiresAt: 0 };
  } catch { return { token: '', expiresAt: 0 }; }
}

function memberOf(members: Member[], name: string): Member | undefined {
  return members.find((member) => member.name === name);
}

function avatarColor(members: Member[], msg: ChatMessage): string {
  if (msg.mine) return '#5865F2';
  const known = memberOf(members, msg.author);
  if (known) {
    let hash = 0;
    for (const char of known.id) hash = (hash * 31 + char.codePointAt(0)!) | 0;
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]!;
  }
  let hash = 0;
  for (const char of msg.author) hash = (hash * 31 + char.codePointAt(0)!) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]!;
}

export function DiscordFull({ api }: { api: AppApi }) {
  const [serverId, setServerId] = useState('vessie');
  const [channelId, setChannelId] = useState('geral');
  const [messages, setMessages] = useState<Record<string, ChatMessage[]>>(loadAllMessages);
  const [input, setInput] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [showMembers, setShowMembers] = useState(true);
  const [muted, setMuted] = useState(false);
  const [members, setMembers] = useState<Member[]>([]);
  const [liveConnected, setLiveConnected] = useState(false);
  const [socketAttempt, setSocketAttempt] = useState(0);
  const socketRef = useRef<WebSocket | null>(null);
  const [botStatus, setBotStatus] = useState<{ connected?: boolean; guildName?: string; ownerId?: string; isOwner?: boolean; error?: string } | null>(null);
  const [discordClientId, setDiscordClientId] = useState(() => {
    try { return localStorage.getItem('vessieos_discord_client_id') ?? ''; } catch { return ''; }
  });
  const [discordUser, setDiscordUser] = useState<{ id?: string; username?: string; avatar?: string | null } | null>(() => {
    try { const raw = localStorage.getItem('VessieOS_Discord_User'); return raw ? JSON.parse(raw) as { id?: string; username?: string; avatar?: string | null } : null; } catch { return null; }
  });
  const discordUserRef = useRef(discordUser);
  const [catalog, setCatalog] = useState<CommunityCatalog | null>(null);
  const [dmRoom, setDmRoom] = useState<string | null>(null);
  const [dmPeer, setDmPeer] = useState('');
  const [typingUser, setTypingUser] = useState('');
  const [sessionToken, setSessionToken] = useState(() => readChatSession().token);
  const sessionExpiresAtRef = useRef(readChatSession().expiresAt);
  const sessionRequestRef = useRef(false);
  const authWindowRef = useRef<Window | null>(null);
  const me = discordUser?.username?.trim() || api.userName.trim() || 'Você';

  useEffect(() => {
    let active = true;
    const handleAuth = (authResult: { type?: string; ok?: boolean; accessToken?: string } | null) => {
      if (authResult?.type !== 'vessieos-discord-auth' || !authResult.ok) return;
      try {
        const raw = localStorage.getItem('VessieOS_Discord_User');
        const parsedUser = raw ? JSON.parse(raw) as { id?: string; username?: string; avatar?: string | null } : null;
        discordUserRef.current = parsedUser;
        setDiscordUser(parsedUser);
        const accessToken = authResult.accessToken || '';
        if (accessToken && !sessionRequestRef.current) {
          sessionRequestRef.current = true;
          void fetch(backendApiUrl('/api/discord/session'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accessToken }),
          }).then(async (response) => {
            if (!response.ok) throw new Error('Discord não validou a sessão.');
            const session = await response.json() as { sessionToken: string; expiresAt: number; user: { id: string; username: string } };
            sessionStorage.setItem('vessieos_discord_chat_session', session.sessionToken);
            sessionStorage.setItem('vessieos_discord_chat_session_expires', String(session.expiresAt));
            sessionExpiresAtRef.current = session.expiresAt;
            setSessionToken(session.sessionToken);
            const verifiedUser = { id: session.user.id, username: session.user.username };
            discordUserRef.current = verifiedUser;
            setDiscordUser(verifiedUser);
            api.notify('Discord', `Sessão autenticada como ${session.user.username}.`, 'success');
          }).catch((error: unknown) => api.notify('Discord', error instanceof Error ? error.message : 'Falha ao autenticar.', 'error'))
            .finally(() => { sessionRequestRef.current = false; });
        }
      } catch { setDiscordUser(null); }
    };
    const onAuth = (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== authWindowRef.current) return;
      authWindowRef.current = null;
      handleAuth(event.data as { type?: string; ok?: boolean; accessToken?: string } | null);
    };
    window.addEventListener('message', onAuth);
    const refresh = async () => {
      try {
        if (!sessionToken || sessionExpiresAtRef.current <= Date.now()) {
          sessionStorage.removeItem('vessieos_discord_chat_session');
          sessionStorage.removeItem('vessieos_discord_chat_session_expires');
          sessionExpiresAtRef.current = 0;
          setSessionToken('');
        }
        const response = await fetch(backendApiUrl('/api/discord/status'));
        if (!response.ok) return;
        const status = await response.json() as { connected?: boolean; guildName?: string; ownerId?: string; isOwner?: boolean; error?: string };
        if (active) setBotStatus(status);
      } catch {
        if (active) setBotStatus(null);
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('message', onAuth); };
  }, [api, sessionToken]);

  const connectDiscord = () => {
    const appId = discordClientId.trim();
    if (!appId) { api.notify('Discord', 'Informe o App ID do aplicativo Discord.', 'warn'); return; }
    try { localStorage.setItem('vessieos_discord_client_id', appId); } catch { /* ignore */ }
    const redirect = `${location.origin}${location.pathname}`;
    const url = `https://discord.com/oauth2/authorize?response_type=token&scope=identify&redirect_uri=${encodeURIComponent(redirect)}&client_id=${encodeURIComponent(appId)}`;
    const popup = window.open(url, '_blank');
    if (popup) authWindowRef.current = popup;
    else api.notify('Discord', 'Permita pop-ups para concluir o login do Discord.', 'warn');
  };

  const messagesRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const remoteServers = catalog?.servers?.length ? catalog.servers : null;
  const remoteChannels: ChannelDef[] = (() => {
    if (!catalog) return [];
    const flat = catalog.categories?.flatMap((cat) => cat.channels) ?? catalog.channels ?? [];
    return flat.filter((c) => c.type !== 'voice').map((c) => ({ id: String(c.id), name: c.name, topic: c.topic || '', Icon: Hash }));
  })();
  const effectiveServers: ServerDef[] = remoteServers
    ? remoteServers.map((s) => ({ id: s.id, name: s.name, initials: s.initials || s.name.slice(0, 2).toUpperCase(), color: s.color || '#5865F2' }))
    : SERVERS;
  const effectiveChannels: ChannelDef[] = serverId === 'guild' && remoteChannels.length ? remoteChannels : CHANNELS;
  const server = effectiveServers.find((s) => s.id === serverId) ?? effectiveServers[0]!;
  const channel = effectiveChannels.find((c) => c.id === channelId) ?? effectiveChannels[0]!;
  const currentKey = dmRoom ?? keyOf(serverId, channelId);
  const currentMessages = messages[currentKey] ?? [];
  const selfMember: Member = { id: discordUser?.id || '', name: me };
  const visibleMembers = !selfMember.id || members.some((member) => member.id === selfMember.id) ? members : [selfMember, ...members];

  // Persiste somente os canais alterados e limita o histórico local ao mais recente.
  const previousMessagesRef = useRef(messages);
  useEffect(() => {
    const previous = previousMessagesRef.current;
    for (const [key, channelMessages] of Object.entries(messages)) {
      if (channelMessages !== previous[key]) persistChannel(key, channelMessages);
    }
    previousMessagesRef.current = messages;
  }, [messages]);

  // Sync do catalogo (guild real) + historico persistente do servidor.
  useEffect(() => {
    if (!sessionToken) { setCatalog(null); return; }
    let active = true;
    void fetch(backendApiUrl('/api/discord/community'), { headers: { 'X-Chat-Session': sessionToken } })
      .then(async (r) => (r.ok ? (await r.json()) as CommunityCatalog : null))
      .then((data) => { if (active && data) setCatalog(data); })
      .catch(() => { /* catalogo virtual continua */ });
    return () => { active = false; };
  }, [sessionToken]);

  useEffect(() => {
    if (catalog?.source === 'discord-guild' && serverId !== 'guild') {
      setServerId('guild');
      const first = remoteChannels[0];
      if (first) setChannelId(first.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog]);

  useEffect(() => {
    if (!sessionToken) return;
    let active = true;
    const selfId = discordUserRef.current?.id || '';
    void fetch(backendApiUrl(`/api/discord/history?room=${encodeURIComponent(currentKey)}&limit=200`), { headers: { 'X-Chat-Session': sessionToken } })
      .then(async (r) => (r.ok ? (await r.json()) as { messages?: ChatMessage[] } : null))
      .then((data) => {
        if (!active || !data?.messages?.length) return;
        const remote = mergeMessages(data.messages, selfId, me);
        setMessages((previous) => {
          const byId = new Map((previous[currentKey] ?? []).map((m) => [m.id, m]));
          for (const m of remote) byId.set(m.id, m);
          return { ...previous, [currentKey]: [...byId.values()].sort((a, b) => a.ts - b.ts).slice(-500) };
        });
      })
      .catch(() => { /* historico local continua */ });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionToken, currentKey]);

  useEffect(() => {
    if (!sessionToken) {
      setLiveConnected(false);
      setMembers([]);
      return;
    }
    let retryTimer = 0;
    let disposed = false;
    const endpoint = new URL(backendApiUrl('/api/discord/live'), location.href);
    endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(endpoint);
    socketRef.current = socket;
    socket.onopen = () => {
      setLiveConnected(false);
      if (sessionToken) socket.send(JSON.stringify({ type: 'authenticate', sessionToken }));
    };
    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(String(event.data)) as { type?: string; members?: Member[]; message?: ChatMessage; messages?: ChatMessage[]; room?: string; user?: Member & { name?: string } };
        if (data.type === 'authenticated' && data.user) {
          const authenticatedMember = data.user;
          setLiveConnected(true);
          setMembers((previous) => previous.some((member) => member.id === authenticatedMember.id) ? previous : [...previous, authenticatedMember]);
          socket.send(JSON.stringify({ type: 'join', room: currentKey }));
        }
        if (data.type === 'history' && Array.isArray(data.messages) && data.room) {
          const room = data.room;
          const remote = mergeMessages(data.messages, discordUserRef.current?.id || '', me);
          setMessages((previous) => {
            const byId = new Map((previous[room] ?? []).map((m) => [m.id, m]));
            for (const m of remote) byId.set(m.id, m);
            return { ...previous, [room]: [...byId.values()].sort((a, b) => a.ts - b.ts).slice(-500) };
          });
        }
        if (data.type === 'typing' && data.user?.name) {
          setTypingUser(data.user.name);
          window.setTimeout(() => setTypingUser(''), 2500);
        }
        if (data.type === 'community-changed') {
          void fetch(backendApiUrl('/api/discord/community'), { headers: { 'X-Chat-Session': sessionToken } })
            .then(async (r) => (r.ok ? (await r.json()) as CommunityCatalog : null))
            .then((cat) => { if (cat) setCatalog(cat); })
            .catch(() => { /* ignora */ });
        }
        if (data.type === 'presence' && Array.isArray(data.members)) setMembers(data.members);
        if (data.type === 'message' && data.message && typeof data.message.id === 'string') {
          const incoming = { ...data.message, mine: false };
          setMessages((previous) => {
            const roomMessages = previous[currentKey] ?? [];
            if (roomMessages.some((item) => item.id === incoming.id)) return previous;
            return { ...previous, [currentKey]: [...roomMessages, incoming].slice(-500) };
          });
        }
      } catch { /* ignora frames inválidos */ }
    };
    socket.onclose = (event) => {
      setLiveConnected(false);
      setMembers([]);
      if (event.code === 1008) {
        sessionStorage.removeItem('vessieos_discord_chat_session');
        sessionStorage.removeItem('vessieos_discord_chat_session_expires');
        sessionExpiresAtRef.current = 0;
        setSessionToken('');
      } else if (!disposed) retryTimer = window.setTimeout(() => setSocketAttempt((attempt) => attempt + 1), 3000);
    };
    socket.onerror = () => socket.close();
    return () => {
      disposed = true;
      window.clearTimeout(retryTimer);
      socketRef.current = null;
      socket.close();
    };
  }, [currentKey, me, sessionToken, socketAttempt]);

  // Sincroniza entre abas/janelas abertas (como no legado, via evento storage).
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key && e.key.startsWith(STORAGE_PREFIX)) setMessages(loadAllMessages());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [currentKey, currentMessages.length]);

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text) return;

    const id = uid();
    const message: ChatMessage = { id, author: me, content: text, ts: Date.now(), mine: true };
    setMessages((previous) => ({ ...previous, [currentKey]: [...(previous[currentKey] ?? []), message].slice(-500) }));
    setInput('');
    const socket = socketRef.current;
    if (liveConnected && socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'message', id, content: text }));
    } else {
      api.notify('Chat', 'Servidor ao vivo desconectado; mensagem salva apenas neste navegador.', 'warn');
    }
  };

  const lastTypingRef = useRef(0);
  const notifyTyping = () => {
    const now = Date.now();
    if (now - lastTypingRef.current < 2000) return;
    lastTypingRef.current = now;
    const socket = socketRef.current;
    if (liveConnected && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'typing' }));
  };

  const openDm = (member: Member) => {
    const selfId = discordUser?.id || '';
    if (!selfId || !member.id || member.id === selfId) return;
    setDmPeer(member.name);
    setDmRoom(dmRoomFor(selfId, member.id));
    api.notify('Mensagem direta', `Conversa privada com ${member.name}.`, 'info');
  };

  const insertEmoji = (emoji: string) => {
    setInput((v) => `${v}${emoji}`.slice(0, 2000));
    inputRef.current?.focus();
  };

  const openSettingsNote = () => {
    api.notify(
      'Conta Discord',
      discordUser?.username ? `Sessão autenticada como ${discordUser.username}.` : 'Conecte sua conta Discord para entrar no chat ao vivo.',
      'info',
    );
  };

  const renderMemberRow = (member: Member, mineRow = false) => (
    <li key={member.id} className="df-member" title={mineRow ? undefined : 'Clique para enviar mensagem direta'} style={mineRow ? undefined : { cursor: 'pointer' }} onClick={() => openDm(member)}>
      <span className="df-member-avatar-wrap">
        <span className="df-avatar df-avatar-sm" style={{ background: avatarColor(visibleMembers, { id: member.id, author: member.name, content: '', ts: 0 }) }}>{member.name.charAt(0).toUpperCase() || '?'}</span>
        <span className="df-status-dot df-st-online" title="online" />
      </span>
      <span className="df-member-info">
        <span className="df-member-name">{member.name}{mineRow && <span className="df-you-badge">você</span>}</span>
        <span className="df-member-activity">{mineRow ? (muted ? 'microfone mudo' : 'neste canal') : 'conectado'}</span>
      </span>
    </li>
  );

  const ChannelIcon = channel.Icon;
  const myInitial = me.charAt(0).toUpperCase() || '?';

  return (
    <div className="df-root">
      {/* Coluna 1 — servidores */}
      <nav className="df-servers" aria-label="Servidores">
        {effectiveServers.map((s) => (
          <button
            key={s.id}
            type="button"
            className={`df-server-btn${s.id === serverId ? ' on' : ''}`}
            style={{ background: s.color }}
            title={s.name}
            aria-label={`Servidor ${s.name}`}
            aria-current={s.id === serverId ? 'true' : undefined}
            onClick={() => { setServerId(s.id); setDmRoom(null); if (s.id === 'guild' && remoteChannels[0]) setChannelId(remoteChannels[0].id); }}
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
            {effectiveChannels.map((c) => {
              const count = (messages[keyOf(serverId, c.id)] ?? []).length;
              const Icon = c.Icon;
              const active = c.id === channelId;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    className={`df-channel-btn${active ? ' on' : ''}`}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => { setChannelId(c.id); setDmRoom(null); }}
                  >
                    <Icon size={16} className="df-channel-icon" />
                    <span className="df-channel-name">{c.name}</span>
                    {count > 0 && <span className="df-channel-count" title={`${count} mensagens neste canal`}>{count}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="df-channels-hint">{catalog?.source === 'discord-guild' ? `Servidor real do Discord${catalog.memberCount ? ` · ${catalog.memberCount} membros` : ''} — histórico sincronizado do servidor.` : 'Histórico sincronizado no servidor; cópia local neste navegador.'}</p>
          {dmRoom && <button type="button" className="mini-btn" onClick={() => setDmRoom(null)}>Voltar aos canais</button>}
        </div>

        <div className="df-profile-wrap">
          <div className="df-profile">
            <span className="df-member-avatar-wrap">
              <span className="df-avatar df-avatar-sm" style={{ background: '#5865F2' }}>
                {myInitial}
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
            <span>O relay distribui mensagens ao vivo; o histórico fica salvo no navegador. O perfil do chat não é autenticado pelo Discord.</span>
          </p>
          <div className="df-discord-connect">
            <input aria-label="App ID do Discord" placeholder="App ID do Discord" value={discordClientId} onChange={(event) => setDiscordClientId(event.target.value)} />
            <button className="mini-btn" type="button" onClick={connectDiscord}>Entrar com Discord</button>
            <span className="df-discord-status">{discordUser?.username ? `Conectado como ${discordUser.username}` : 'Autenticação Discord necessária para conversar.'}</span>
          </div>
          <p className="df-discord-status">Mensagens ao vivo: {liveConnected ? 'sessão autenticada' : 'desconectado'}.</p>
          <p className="df-discord-status">Integração com bot Discord: {botStatus?.connected ? `conectada${botStatus.guildName ? ` — ${botStatus.guildName}` : ''}` : 'desconectada'}.</p>
        </div>
      </aside>

      {/* Coluna 3 — chat (mensagens + membros) */}
      <section className="df-chat-col" aria-label={`Chat ${dmRoom ? `com ${dmPeer}` : `#${channel.name}`}`}>
        <header className="df-chat-head">
          <ChannelIcon size={20} className="df-head-icon" />
          <strong className="df-head-channel">{dmRoom ? dmPeer : channel.name}</strong>
          <span className="df-topic">{dmRoom ? 'Mensagem direta' : typingUser ? `${typingUser} está digitando…` : channel.topic}</span>
          <span className="df-head-spacer" />
          <span className="df-local-pill" title={liveConnected ? 'Sessão autenticada no relay' : 'Entre com Discord para abrir sessão do relay'}>
            <span className={`df-local-dot${liveConnected ? ' df-live-dot' : ''}`} />{liveConnected ? 'Autenticado' : 'Entre'}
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
                    mensagem para iniciar a conversa neste canal.
                  </p>
                </div>
              ) : (
                currentMessages.map((msg) => {
                  const known = memberOf(visibleMembers, msg.author);
                  return (
                    <div key={msg.id} className={`df-msg${msg.mine ? ' df-mine' : ''}`}>
                      <span className="df-avatar" style={{ background: avatarColor(visibleMembers, msg) }}>
                        {msg.author.charAt(0).toUpperCase() || '?'}
                      </span>
                      <div className="df-msg-main">
                        <div className="df-msg-head">
                          <span className="df-msg-author" style={{ color: msg.mine ? '#9db0ff' : known ? avatarColor(visibleMembers, { ...msg, mine: false, author: known.name }) : '#dbdee1' }}>
                            {msg.author}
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
                  onChange={(e) => { setInput(e.target.value); notifyTyping(); }}
                  placeholder={`Conversar em #${channel.name}`}
                  aria-label={`Mensagem em #${channel.name}`}
                  maxLength={2000}
                  spellCheck={false}
                />
                <button type="submit" className="df-send-btn" aria-label="Enviar mensagem" disabled={!input.trim() || !liveConnected}>
                  <Send size={15} />
                </button>
              </div>
            </form>
          </div>

          {showMembers && (
            <aside className="df-members" aria-label="Membros conectados">
              <p className="df-section-label">Conectados — {visibleMembers.length}</p>
              <ul className="df-member-list">{visibleMembers.map((member) => renderMemberRow(member, Boolean(selfMember.id && member.id === selfMember.id)))}</ul>
              <p className="df-members-note"><Headphones size={11} aria-hidden /> Presença de usuários conectados ao canal.</p>
            </aside>
          )}
        </div>
      </section>
    </div>
  );
}
