import express from 'express';
import { ChannelType, Client, GatewayIntentBits, PermissionFlagsBits } from 'discord.js';
import fs from 'node:fs';
import path from 'node:path';

const app = express();
app.use(express.json({ limit: '1mb' }));

const token = process.env.DISCORD_BOT_TOKEN;
const guildId = process.env.DISCORD_GUILD_ID;
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

const stateDir = process.env.STATE_DIR || '/app/state';
const identityFile = path.join(stateDir, 'identity.json');
fs.mkdirSync(stateDir, { recursive: true });
let identityId = process.env.DISCORD_OWNER_ID || '';
try {
  const stored = JSON.parse(fs.readFileSync(identityFile, 'utf8'));
  if (!identityId && /^\d{15,22}$/.test(String(stored.id || ''))) identityId = String(stored.id);
} catch { /* estado ainda não existe */ }
let lastError = '';
const adminToken = process.env.ADMIN_BRIDGE_TOKEN || '';

client.on('ready', () => console.log(`Discord bot ready as ${client.user?.tag}`));
client.on('error', (error) => { lastError = error.message; });

app.get('/api/discord/status', async (_req, res) => {
  const guild = guildId ? client.guilds.cache.get(guildId) : client.guilds.cache.first();
  res.json({
    connected: client.isReady(),
    guildId: guild?.id || null,
    guildName: guild?.name || null,
    isOwner: Boolean(identityId && guild && identityId === guild.ownerId),
    error: lastError || null,
  });
});

app.post('/api/discord/identity', (req, res) => {
  if (!adminToken || req.get('X-Admin-Token') !== adminToken) {
    return res.status(401).json({ error: 'Token administrativo inválido.' });
  }
  const id = String(req.body?.id || '').trim();
  if (!/^\d{15,22}$/.test(id)) return res.status(400).json({ error: 'Discord ID inválido.' });
  identityId = id;
  try { fs.writeFileSync(identityFile, JSON.stringify({ id }, null, 2)); } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
  }
  res.json({ ok: true, id });
});

app.post('/api/discord/trainer/rebuild', async (req, res) => {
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

app.listen(Number(process.env.PORT || 3001), () => console.log('Discord bridge listening'));
if (token) client.login(token).catch((error) => { lastError = error.message; });
