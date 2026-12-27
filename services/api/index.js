/**
 * VessieOS API (gateway unificado).
 *
 * Expõe uma superfície única sobre os serviços do ecossistema (VessieChat,
 * Vessie IA, MCP gateway):
 *   GET  /health, /api/health        — liveness desta API
 *   GET  /api/status                 — sonda chat+ia+mcp (paralelo, timeout curto)
 *   GET  /api/openapi.json           — especificação OpenAPI 3.1 completa
 *   POST /api/jobs                   — executa função/sistema (ver KINDS)
 *   GET  /api/jobs                   — lista jobs (mais recentes primeiro)
 *   GET  /api/jobs/:id               — detalhe + resultado do job
 *
 * Auth: produção exige API_TOKEN no startup. Todas as rotas /api/jobs
 * (leitura, detalhe e execução) exigem Bearer token ou X-Api-Token.
 * Bypass sem token só existe com opt-in explícito fora de produção.
 * Nenhum segredo fica no cliente: o operador configura o token no servidor.
 */
import express from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));

const PORT = Number(process.env.PORT || 3004);
const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PRODUCTION = NODE_ENV === 'production';
const API_TOKEN = process.env.API_TOKEN || '';
const ALLOW_UNAUTHENTICATED_DEV = !IS_PRODUCTION
  && process.env.API_AUTH_ALLOW_UNAUTHENTICATED_DEV === '1';

if (IS_PRODUCTION && !API_TOKEN) {
  throw new Error('API_TOKEN é obrigatório quando NODE_ENV=production. Configure um segredo forte antes de iniciar a API.');
}

function tokensMatch(expected, received) {
  if (!expected || !received) return false;
  const expectedBytes = Buffer.from(expected, 'utf8');
  const receivedBytes = Buffer.from(received, 'utf8');
  return expectedBytes.length === receivedBytes.length
    && timingSafeEqual(expectedBytes, receivedBytes);
}
const UPSTREAMS = {
  chat: (process.env.CHAT_URL || 'http://chat-bridge:3001').replace(/\/+$/, ''),
  ai: (process.env.AI_URL || 'http://ai:3002').replace(/\/+$/, ''),
  mcp: (process.env.MCP_URL || 'http://mcp-gateway:3003').replace(/\/+$/, ''),
};
const TIMEOUT_MS = 8000;
const JOB_TTL_MS = 30 * 60 * 1000;
const MAX_JOBS = 200;

async function callUpstream(url, init = {}) {
  const started = Date.now();
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 2000) }; }
  return { status: res.status, ms: Date.now() - started, body };
}
function probe(name, url) {
  return callUpstream(url)
    .then((r) => ({ name, ok: r.status < 500, status: r.status, ms: r.ms, detail: r.body }))
    .catch((e) => ({ name, ok: false, status: 0, ms: null, detail: String(e?.message || e) }));
}
const probes = () => Promise.all([
  probe('chat', `${UPSTREAMS.chat}/api/chat/status`),
  probe('ai', `${UPSTREAMS.ai}/health`),
  probe('mcp', `${UPSTREAMS.mcp}/health`),
]);

// CORS mínimo (mesma allowlist dos outros serviços do ecossistema).
const allowedOrigins = new Set((process.env.CORS_ORIGINS || 'https://kauan11-boop.github.io,http://localhost:5173,http://127.0.0.1:5173').split(',').map((o) => o.trim()).filter(Boolean));
app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Api-Token');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(origin && !allowedOrigins.has(origin) ? 403 : 204);
  next();
});

function requireToken(req, res, next) {
  if (!API_TOKEN) {
    if (ALLOW_UNAUTHENTICATED_DEV) return next();
    return res.status(503).json({ error: 'API_TOKEN não configurado. Configure um token ou habilite explicitamente o bypass somente em desenvolvimento.' });
  }
  const authorization = req.get('Authorization') || '';
  const given = authorization.startsWith('Bearer ')
    ? authorization.slice(7)
    : (req.get('X-Api-Token') || '');
  if (!tokensMatch(API_TOKEN, given)) {
    return res.status(401).json({ error: 'Token de API inválido ou ausente.' });
  }
  return next();
}

// ---------- Jobs executáveis ----------
const jobs = new Map();
function pruneJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) if (now - job.createdAt > JOB_TTL_MS) jobs.delete(id);
  while (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value);
}
const KINDS = {
  'system.health': async () => ({ uptimeSec: Math.round(process.uptime()), memory: process.memoryUsage(), services: await probes() }),
  'system.status': async () => ({ services: await probes() }),
  'ai.health': async () => (await callUpstream(`${UPSTREAMS.ai}/health`)).body,
  'ai.optimize': async (p) => (await callUpstream(`${UPSTREAMS.ai}/optimize`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p ?? {}) })).body,
  'ai.generate': async (p) => (await callUpstream(`${UPSTREAMS.ai}/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p ?? {}) })).body,
  'ai.analyze': async (p) => (await callUpstream(`${UPSTREAMS.ai}/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p ?? {}) })).body,
  'chat.status': async () => (await callUpstream(`${UPSTREAMS.chat}/api/chat/status`)).body,
  'mcp.health': async () => (await callUpstream(`${UPSTREAMS.mcp}/health`)).body,
};

app.get(['/health', '/api/health'], (_req, res) => res.json({ status: 'ok', service: 'vessie-api', version: '1.0.0' }));
app.get('/api/status', async (_req, res) => {
  const services = await probes();
  res.json({ status: services.every((s) => s.ok) ? 'ok' : 'degraded', services });
});
app.get('/api/jobs', requireToken, (_req, res) => {
  pruneJobs();
  res.json({ jobs: [...jobs.values()].reverse().map(({ id, kind, state, createdAt, finishedAt }) => ({ id, kind, state, createdAt, finishedAt })) });
});
app.get('/api/jobs/:id', requireToken, (req, res) => {
  pruneJobs();
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job não encontrado (ou expirado).' });
  return res.json(job);
});
app.post('/api/jobs', requireToken, async (req, res) => {
  const kind = typeof req.body?.kind === 'string' ? req.body.kind : '';
  const fn = KINDS[kind];
  if (!fn) return res.status(400).json({ error: `kind desconhecido. Use um de: ${Object.keys(KINDS).join(', ')}` });
  pruneJobs();
  const job = { id: randomUUID(), kind, state: 'running', createdAt: Date.now(), finishedAt: null, payload: req.body?.payload ?? null, result: null, error: null };
  jobs.set(job.id, job);
  try {
    job.result = await fn(job.payload);
    job.state = 'done';
  } catch (error) {
    job.state = 'error';
    job.error = String(error?.message || error);
  }
  job.finishedAt = Date.now();
  return res.status(job.state === 'done' ? 200 : 502).json(job);
});

// ---------- OpenAPI ----------
app.get('/api/openapi.json', (_req, res) => {
  res.json({
    openapi: '3.1.0',
    info: { title: 'VessieOS API', version: '1.0.0', description: 'Gateway unificado: status, jobs executáveis (IA, chat, MCP, sistema) e descoberta de serviços.' },
    servers: [{ url: '/' }],
    components: { securitySchemes: { BearerAuth: { type: 'http', scheme: 'bearer' } } },
    paths: {
      '/health': { get: { summary: 'Liveness', responses: { 200: { description: 'OK' } } } },
      '/api/status': { get: { summary: 'Sonda chat, IA e MCP em paralelo', responses: { 200: { description: 'Estado dos serviços' } } } },
      '/api/jobs': {
        get: {
          summary: 'Lista jobs recentes (autenticado)',
          security: [{ BearerAuth: [] }],
          responses: { 200: { description: 'Jobs' }, 401: { description: 'Token inválido ou ausente' }, 503: { description: 'Token não configurado' } },
        },
        post: {
          summary: 'Executa um job (função/sistema)',
          security: [{ BearerAuth: [] }],
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['kind'], properties: { kind: { type: 'string', enum: Object.keys(KINDS) }, payload: { type: 'object' } } } } } },
          responses: { 200: { description: 'Job concluído com result' }, 401: { description: 'Token inválido ou ausente' }, 503: { description: 'Token não configurado' }, 400: { description: 'kind desconhecido' }, 502: { description: 'Upstream falhou (ver error)' } },
        },
      },
      '/api/jobs/{id}': {
        get: {
          summary: 'Detalhe + resultado do job (autenticado)',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'Job' }, 401: { description: 'Token inválido ou ausente' }, 503: { description: 'Token não configurado' }, 404: { description: 'Não encontrado' } },
        },
      },
    },
  });
});

app.use((_req, res) => res.status(404).json({ error: 'Rota não encontrada. Veja /api/openapi.json.' }));
app.listen(PORT, () => console.log(`VessieOS API listening on ${PORT}`));
