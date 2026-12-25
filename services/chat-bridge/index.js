import express from 'express';
import { ChannelType, Client, GatewayIntentBits, PermissionFlagsBits } from 'discord.js';
import { WebSocket, WebSocketServer } from 'ws';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const app = express();
app.disable('x-powered-by');
const allowedOrigins = new Set((process.env.CORS_ORIGINS || 'https://kauan11-boop.github.io,http://localhost:5173,http://127.0.0.1:5173').split(',').map((origin) => origin.trim()).filter(Boolean));
app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Token, X-Chat-Session');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(origin && !allowedOrigins.has(origin) ? 403 : 204);
  next();
});
app.use(express.json({ limit: '1mb' }));

// Credenciais do provedor externo de chat (OAuth/bot). Nomes CHAT_* são os
// canônicos do VessieChat; DISCORD_* seguem aceitos por compatibilidade.
const token = process.env.CHAT_BOT_TOKEN || process.env.DISCORD_BOT_TOKEN;
const guildId = process.env.CHAT_GUILD_ID || process.env.DISCORD_GUILD_ID;
// RAM: sem cache de membros (intent ausente) e sem MessageContent (bot nao le texto).
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
});

// --- Sync persistente: historico em JSONL no volume bot_state (sobrevive a restart) ---
const HISTORY_PER_ROOM = 200;
const HISTORY_FILE_MAX = 5 * 1024 * 1024;
function roomValid(room, userId) {
  if (/^[a-z0-9_-]{1,40}:[a-z0-9_-]{1,40}$/.test(room)) return true;
  const dm = /^dm-(\d{15,22})-(\d{15,22})$/.exec(room);
  return Boolean(dm && userId && (dm[1] === userId || dm[2] === userId) && dm[1] < dm[2]);
}
function dmRoomFor(a, b) {
  const [x, y] = [String(a), String(b)].sort();
  return `dm-${x}-${y}`;
}

const stateDir = process.env.STATE_DIR || '/app/state';
const identityFile = path.join(stateDir, 'identity.json');
fs.mkdirSync(stateDir, { recursive: true });
let identityId = process.env.CHAT_OWNER_ID || process.env.DISCORD_OWNER_ID || '';
try {
  const stored = JSON.parse(fs.readFileSync(identityFile, 'utf8'));
  if (!identityId && /^\d{15,22}$/.test(String(stored.id || ''))) identityId = String(stored.id);
} catch { /* estado ainda não existe */ }
let lastError = '';
const adminToken = process.env.ADMIN_BRIDGE_TOKEN || '';

const historyFile = path.join(stateDir, 'messages.jsonl');
const roomHistory = new Map(); // room -> ChatMessage[] (ultimas HISTORY_PER_ROOM)
try {
  for (const line of fs.readFileSync(historyFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line);
      if (!m.room || !m.id || typeof m.content !== 'string') continue;
      if (!roomHistory.has(m.room)) roomHistory.set(m.room, []);
      const arr = roomHistory.get(m.room);
      arr.push(m);
      if (arr.length > HISTORY_PER_ROOM) arr.splice(0, arr.length - HISTORY_PER_ROOM);
    } catch { /* linha corrompida: ignora */ }
  }
} catch { /* historico ainda nao existe */ }
// Perf: escrita em lote (fila + flush assíncrono) em vez de appendFileSync+
// statSync por mensagem; teto de tamanho controlado por contador em memória.
let historyBytes = 0;
try { historyBytes = fs.statSync(historyFile).size; } catch { historyBytes = 0; }
const pendingWrites = [];
let flushTimer = null;
function flushHistory() {
  if (!pendingWrites.length) return;
  const batch = pendingWrites.splice(0, pendingWrites.length).map((e) => JSON.stringify(e)).join('\n') + '\n';
  historyBytes += Buffer.byteLength(batch);
  fs.appendFile(historyFile, batch, (error) => {
    if (error) { lastError = error.message; return; }
    if (historyBytes > HISTORY_FILE_MAX) {
      const all = [...roomHistory.values()].flat().sort((a, b) => a.ts - b.ts);
      const compacted = all.map((m) => JSON.stringify(m)).join('\n') + '\n';
      historyBytes = Buffer.byteLength(compacted);
      fs.writeFile(historyFile, compacted, (err) => { if (err) lastError = err.message; });
    }
  });
}
function appendHistory(entry) {
  const arr = roomHistory.get(entry.room) || [];
  arr.push(entry);
  if (arr.length > HISTORY_PER_ROOM) arr.splice(0, arr.length - HISTORY_PER_ROOM);
  roomHistory.set(entry.room, arr);
  pendingWrites.push(entry);
  if (pendingWrites.length >= 32) flushHistory();
  else if (!flushTimer) {
    flushTimer = setTimeout(() => { flushTimer = null; flushHistory(); }, 250);
    flushTimer.unref?.();
  }
}
function sessionFrom(req) {
  const t = req.get('X-Chat-Session') || '';
  const s = t ? chatSessions.get(t) : null;
  return s && s.expiresAt > Date.now() ? s : null;
}
const VIRTUAL_CATALOG = {
  servers: [
    { id: 'vessie', name: 'VessieOS', initials: 'V', color: '#7c3aed' },
    { id: 'dev', name: 'Dev BR', initials: 'DB', color: '#2d8f4e' },
    { id: 'hub', name: 'Game Hub', initials: 'GH', color: '#b35309' },
  ],
  channels: [
    { id: 'geral', name: 'geral', topic: 'Conversa geral da comunidade VessieOS', type: 'text' },
    { id: 'novidades', name: 'novidades', topic: 'Lançamentos e atualizações do VessieOS', type: 'text' },
    { id: 'jogos', name: 'jogos', topic: 'Partidas, Game Hub e joguinhos', type: 'text' },
  ],
};
function communityCatalog() {
  const guild = client.isReady() ? (guildId ? client.guilds.cache.get(guildId) : client.guilds.cache.first()) : null;
  if (!guild) return { source: 'virtual', ...VIRTUAL_CATALOG, memberCount: null };
  const cats = guild.channels.cache
    .filter((c) => c.type === ChannelType.GuildCategory)
    .sort((a, b) => a.position - b.position)
    .map((cat) => ({
      id: cat.id, name: cat.name,
      channels: cat.children.cache
        .filter((c) => c.type === ChannelType.GuildText || c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildAnnouncement)
        .sort((a, b) => a.position - b.position)
        .map((c) => ({ id: c.id, name: c.name, topic: c.topic || '', type: c.type === ChannelType.GuildVoice ? 'voice' : 'text' })),
    }));
  const loose = guild.channels.cache
    .filter((c) => !c.parentId && (c.type === ChannelType.GuildText || c.type === ChannelType.GuildVoice))
    .sort((a, b) => a.position - b.position)
    .map((c) => ({ id: c.id, name: c.name, topic: c.topic || '', type: c.type === ChannelType.GuildVoice ? 'voice' : 'text' }));
  if (loose.length) cats.unshift({ id: 'geral-cat', name: 'Canais', channels: loose });
  return {
    source: 'synced-guild',
    generatedAt: new Date().toISOString(),
    servers: [{ id: 'guild', name: guild.name, initials: guild.name.slice(0, 2).toUpperCase(), color: '#7c3aed', memberCount: guild.memberCount }],
    memberCount: guild.memberCount,
    categories: cats,
  };
}
const providerApiBaseUrl = (process.env.CHAT_PROVIDER_API_URL || process.env.DISCORD_API_BASE_URL || 'https://discord.com/api').replace(/\/+$/, '');
const chatSessions = new Map();
const sessionRequests = new Map();
const CHAT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const sessionCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [sessionToken, session] of chatSessions) {
    if (session.expiresAt <= now) chatSessions.delete(sessionToken);
  }
}, 60 * 60 * 1000);
sessionCleanupTimer.unref();

client.on('ready', () => console.log(`VessieChat bridge ready as ${client.user?.tag}`));
client.on('error', (error) => { lastError = error.message; });

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', chat: client.isReady() ? 'connected' : 'disconnected' });
});

app.post(['/api/chat/session', '/api/discord/session'], async (req, res) => {
  const origin = req.get('Origin');
  if (origin && !allowedOrigins.has(origin)) return res.status(403).json({ error: 'Origem não permitida.' });
  const source = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  for (const [ip, times] of sessionRequests) {
    const recent = times.filter((time) => now - time < 60_000);
    if (recent.length) sessionRequests.set(ip, recent);
    else sessionRequests.delete(ip);
  }
  const attempts = sessionRequests.get(source) || [];
  if (attempts.length >= 20) return res.status(429).json({ error: 'Muitas tentativas de autenticação; tente novamente em breve.' });
  attempts.push(now);
  sessionRequests.set(source, attempts);
  const accessToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken : '';
  if (!accessToken || accessToken.length > 4096) return res.status(400).json({ error: 'Token OAuth inválido.' });
  try {
    const response = await fetch(`${providerApiBaseUrl}/users/@me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return res.status(401).json({ error: 'A sessão do provedor expirou; conecte-se novamente.' });
    const user = await response.json();
    if (!/^\d{15,22}$/.test(String(user.id || '')) || typeof user.username !== 'string') {
      return res.status(401).json({ error: 'Resposta de identidade do provedor inválida.' });
    }
    for (const [existingToken, session] of chatSessions) {
      if (session.id === String(user.id)) chatSessions.delete(existingToken);
    }
    const sessionToken = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + CHAT_SESSION_TTL_MS;
    chatSessions.set(sessionToken, { id: String(user.id), name: user.username.slice(0, 48), expiresAt });
    res.json({ sessionToken, expiresAt, user: { id: String(user.id), username: user.username } });
  } catch {
    res.status(503).json({ error: 'Não foi possível validar a sessão com o provedor.' });
  }
});

app.get(['/api/chat/status', '/api/discord/status'], async (_req, res) => {
  const guild = guildId ? client.guilds.cache.get(guildId) : client.guilds.cache.first();
  res.json({
    connected: client.isReady(),
    guildId: guild?.id || null,
    guildName: guild?.name || null,
    isOwner: Boolean(identityId && guild && identityId === guild.ownerId),
    error: lastError || null,
  });
});

// Catalogo sincronizado (comunidade real do provedor quando a ponte esta conectada).
app.get(['/api/chat/community', '/api/discord/community'], (req, res) => {
  if (!sessionFrom(req)) return res.status(401).json({ error: 'Sessão inválida; entre no VessieChat.' });
  res.json(communityCatalog());
});

// Historico persistente por sala (servidor/canal ou DM entre dois usuarios).
app.get(['/api/chat/history', '/api/discord/history'], (req, res) => {
  const session = sessionFrom(req);
  if (!session) return res.status(401).json({ error: 'Sessão inválida; entre no VessieChat.' });
  const room = typeof req.query.room === 'string' ? req.query.room : '';
  if (!roomValid(room, session.id)) return res.status(400).json({ error: 'Sala inválida.' });
  const limit = Math.min(Math.max(Number(req.query.limit || 100), 1), HISTORY_PER_ROOM);
  const messages = (roomHistory.get(room) || []).slice(-limit);
  // ETag barato (última msg + total): polling do cliente vira 304 sem corpo.
  const last = messages[messages.length - 1];
  const etag = `"${room}-${messages.length}-${last ? `${last.id}:${last.ts}` : 'empty'}"`;
  if (req.get('If-None-Match') === etag) return res.status(304).end();
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'private, no-cache');
  res.json({ room, messages });
});

app.post(['/api/chat/identity', '/api/discord/identity'], (req, res) => {
  if (!adminToken || req.get('X-Admin-Token') !== adminToken) {
    return res.status(401).json({ error: 'Token administrativo inválido.' });
  }
  const id = String(req.body?.id || '').trim();
  if (!/^\d{15,22}$/.test(id)) return res.status(400).json({ error: 'ID de conta inválido.' });
  identityId = id;
  try { fs.writeFileSync(identityFile, JSON.stringify({ id }, null, 2)); } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
  }
  res.json({ ok: true, id });
});

app.post(['/api/chat/trainer/rebuild', '/api/discord/trainer/rebuild'], async (req, res) => {
  if (!adminToken || req.get('X-Admin-Token') !== adminToken) {
    return res.status(401).json({ error: 'Token administrativo inválido.' });
  }
  if (!client.isReady()) return res.status(503).json({ error: 'Bot não está conectado.' });
  const guild = guildId ? client.guilds.cache.get(guildId) : client.guilds.cache.first();
  if (!guild) return res.status(404).json({ error: 'Servidor não encontrado.' });
  if (!identityId || identityId !== guild.ownerId) return res.status(403).json({ error: 'Somente o dono do servidor.' });
  if (!guild.members.me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    return res.status(403).json({ error: 'O bot precisa da permissão Gerenciar canais.' });
  }

  const categories = Array.isArray(req.body?.categories) ? req.body.categories : [];
  const voiceCategory = req.body?.voiceCategory || null;
  try {
    for (const categoryDef of categories) {
      if (!categoryDef?.name) continue;
      const existing = guild.channels.cache.find((c) => c.type === ChannelType.GuildCategory && c.name === categoryDef.name);
      const category = existing || await guild.channels.create({ name: categoryDef.name, type: ChannelType.GuildCategory });
      for (const channelDef of categoryDef.channels || []) {
        if (!channelDef?.name) continue;
        const type = channelDef.type === 'voice' ? ChannelType.GuildVoice : ChannelType.GuildText;
        const found = guild.channels.cache.find((c) => c.name === channelDef.name && c.parentId === category.id);
        if (!found) await guild.channels.create({ name: channelDef.name, type, parent: category.id });
      }
    }
    if (voiceCategory) {
      const category = guild.channels.cache.find((c) => c.type === ChannelType.GuildCategory && c.name === voiceCategory)
        || await guild.channels.create({ name: voiceCategory, type: ChannelType.GuildCategory });
      if (!guild.channels.cache.find((c) => c.name === 'voz-geral' && c.parentId === category.id)) {
        await guild.channels.create({ name: 'voz-geral', type: ChannelType.GuildVoice, parent: category.id });
      }
    }
    res.json({ ok: true });
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: lastError });
  }
});

app.get('/api/ai/health', async (_req, res) => {
  try {
    const response = await fetch(process.env.AI_URL || 'http://ai:3002/health');
    res.status(response.status).send(await response.text());
  } catch (error) {
    res.status(503).json({ error: 'Serviço de IA indisponível.' });
  }
});

const server = app.listen(Number(process.env.PORT || 3001), () => console.log('VessieChat bridge listening'));
const chatRooms = new Map();
const socketState = new WeakMap();
const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 8192,
  perMessageDeflate: false,
});

function publishPresence(room) {
  const members = [...(chatRooms.get(room) || [])]
    .filter((socket) => socket.readyState === WebSocket.OPEN)
    .map((socket) => socketState.get(socket))
    .filter(Boolean)
    .map(({ id, name }) => ({ id, name }));
  const payload = JSON.stringify({ type: 'presence', members });
  for (const socket of chatRooms.get(room) || []) {
    if (socket.readyState === WebSocket.OPEN) socket.send(payload);
  }
}

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  const origin = request.headers.origin;
  if (!/^\/api\/(chat|discord)\/live$/.test(url.pathname) || (origin && !allowedOrigins.has(origin))) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (webSocket) => wss.emit('connection', webSocket, request));
});

wss.on('connection', (socket) => {
  const state = { id: '', name: '', room: '', authenticated: false, sentAt: [] };
  state.authTimeout = setTimeout(() => socket.close(1008, 'Authentication required'), 10000);
  state.authTimeout.unref?.();
  socketState.set(socket, state);
  socket.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw.toString()); } catch { return; }
    if (data?.type === 'authenticate' && typeof data.sessionToken === 'string') {
      const session = chatSessions.get(data.sessionToken);
      if (!session || session.expiresAt <= Date.now()) {
        chatSessions.delete(data.sessionToken);
        socket.close(1008, 'Authentication required');
        return;
      }
      if (state.authenticated) { socket.close(1008, 'Already authenticated'); return; }
      state.id = session.id;
      state.name = session.name;
      state.expiresAt = session.expiresAt;
      state.authenticated = true;
      clearTimeout(state.authTimeout);
      state.expiryTimer = setTimeout(() => socket.close(1008, 'Session expired'), Math.max(0, session.expiresAt - Date.now()));
      state.expiryTimer.unref?.();
      socket.send(JSON.stringify({ type: 'authenticated', user: { id: state.id, name: state.name }, expiresAt: session.expiresAt }));
      return;
    }
    if (data?.type === 'join') {
      if (!state.authenticated || state.expiresAt <= Date.now()) { socket.close(1008, 'Authentication required'); return; }
      const room = typeof data.room === 'string' ? data.room.slice(0, 120) : '';
      if (!roomValid(room, state.id)) return;
      if (state.room && chatRooms.has(state.room)) {
        const previousRoom = state.room;
        const previousPeers = chatRooms.get(previousRoom);
        previousPeers.delete(socket);
        if (!previousPeers.size) chatRooms.delete(previousRoom);
        else publishPresence(previousRoom);
      }
      state.room = room;
      if (!chatRooms.has(room)) chatRooms.set(room, new Set());
      chatRooms.get(room).add(socket);
      socket.send(JSON.stringify({ type: 'history', room, messages: roomHistory.get(room) || [] }));
      publishPresence(room);
      return;
    }
    if (data?.type === 'typing') {
      if (!state.room || !state.authenticated) return;
      const nowT = Date.now();
      if (state.lastTyping && nowT - state.lastTyping < 2000) return;
      state.lastTyping = nowT;
      const payload = JSON.stringify({ type: 'typing', user: { id: state.id, name: state.name } });
      for (const peer of chatRooms.get(state.room) || []) {
        if (peer !== socket && peer.readyState === WebSocket.OPEN) peer.send(payload);
      }
      return;
    }
    if (data?.type !== 'message' || !state.room || !state.authenticated || state.expiresAt <= Date.now() || typeof data.id !== 'string'
        || typeof data.content !== 'string' || !data.content.trim() || data.content.length > 2000) return;
    const now = Date.now();
    state.sentAt = state.sentAt.filter((time) => now - time < 5000);
    if (state.sentAt.length >= 10) return;
    state.sentAt.push(now);
    const entry = {
      id: data.id.slice(0, 100),
      room: state.room,
      authorId: state.id,
      author: state.name,
      content: data.content.trim(),
      ts: now,
    };
    appendHistory(entry);
    const message = JSON.stringify({ type: 'message', message: { ...entry, mine: false } });
    for (const peer of chatRooms.get(state.room) || []) {
      if (peer !== socket && peer.readyState === WebSocket.OPEN) peer.send(message);
    }
  });
  socket.on('close', () => {
    clearTimeout(state.authTimeout);
    clearTimeout(state.expiryTimer);
    const room = state.room;
    if (room && chatRooms.has(room)) {
      const peers = chatRooms.get(room);
      peers.delete(socket);
      if (!peers.size) chatRooms.delete(room);
      else publishPresence(room);
    }
  });
  socket.on('error', (error) => { lastError = error.message; });
  socket.on('pong', () => { state.alive = true; });
});

// Heartbeat: detecta socket morto (aba fechada sem FIN) e libera a sala.
const heartbeat = setInterval(() => {
  for (const [socket, state] of socketState) {
    if (socket.readyState !== WebSocket.OPEN) continue;
    if (state.alive === false) { socket.terminate(); continue; }
    state.alive = false;
    try { socket.ping(); } catch { socket.terminate(); }
  }
}, 30_000);
heartbeat.unref?.();

// Mudancas na estrutura da guild (canal criado/apagado/renomeado) -> clientes refazem o sync.
function broadcastCommunityChanged() {
  const payload = JSON.stringify({ type: 'community-changed' });
  for (const peers of chatRooms.values()) {
    for (const peer of peers) if (peer.readyState === WebSocket.OPEN) peer.send(payload);
  }
}
for (const ev of ['channelCreate', 'channelDelete', 'channelUpdate']) client.on(ev, broadcastCommunityChanged);
client.on('guildCreate', broadcastCommunityChanged);

if (token) client.login(token).catch((error) => { lastError = error.message; });
