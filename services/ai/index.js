import express from 'express';

const app = express();
const allowedOrigins = new Set((process.env.CORS_ORIGINS || 'https://kauan11-boop.github.io,http://localhost:5173,http://127.0.0.1:5173').split(',').map((origin) => origin.trim()).filter(Boolean));
app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(origin && !allowedOrigins.has(origin) ? 403 : 204);
  next();
});
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb', strict: true }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// RAM brutal: o modelo local (@huggingface/transformers) NAO entra no caminho
// padrao. Sem ele a imagem cai de ~1,38GB para ~70MB e o servico roda em ~25MB.
// Para reativar: reinstale a dependencia e defina AI_ENABLED=1 (+ limite maior).
const model = process.env.AI_MODEL || 'Xenova/flan-t5-small';
const aiEnabled = process.env.AI_ENABLED === '1';
let generatorPromise;
let generationQueue = Promise.resolve();
let activeRequests = 0;
const MAX_CONCURRENT_REQUESTS = 1;
const MAX_PROMPT_CHARS = 6000;

const getGenerator = async () => {
  generatorPromise ||= (async () => {
    const { pipeline } = await import('@huggingface/transformers');
    return pipeline('text2text-generation', model);
  })();
  return generatorPromise;
};

const enqueueGeneration = (task) => {
  const result = generationQueue.then(task, task);
  generationQueue = result.then(() => undefined, () => undefined);
  return result;
};

const modelDisabled = (res) => res.status(503).json({
  error: 'Modelo local desativado (AI_ENABLED=0) para economizar RAM. Use /optimize ou ative AI_ENABLED=1.',
  code: 'AI_DISABLED',
});

const hfToken = process.env.HF_TOKEN || ''; // fallback opcional de servidor; o preferido é o token enviado pelo navegador (Authorization / X-HF-Token)

function resolveHfToken(req) {
  const fromHeader = String(req.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
    || String(req.get('X-HF-Token') || '').trim();
  return (hfToken || fromHeader).trim();
}

app.get('/health', (_req, res) => res.json({ status: aiEnabled && generatorPromise ? 'ready' : 'idle', mode: aiEnabled ? 'model' : 'light', model, activeRequests, huggingface: !!hfToken }));

// Proxy Hugging Face Inference API (OpenAI-compatible router). O token fica no
// servidor (HF_TOKEN); o cliente nunca precisa expô-lo. Sem HF_TOKEN devolve
// 503 honesto, sem simular resposta.
app.post('/hf/chat', async (req, res) => {
  const token = resolveHfToken(req);
  if (!token) return res.status(503).json({ error: 'HF_TOKEN não configurado no backend e nenhum token no header Authorization.', code: 'HF_DISABLED' });
  const messages = req.body?.messages;
  if (!Array.isArray(messages) || !messages.length) return res.status(400).json({ error: 'messages vazio ou inválido.' });
  const modelId = String(req.body?.model || process.env.HF_MODEL || 'Qwen/Qwen2.5-7B-Instruct').slice(0, 200);
  const safeMessages = messages.slice(0, 20).map((m) => ({
    role: m?.role === 'assistant' ? 'assistant' : m?.role === 'system' ? 'system' : 'user',
    content: String(m?.content ?? '').slice(0, MAX_PROMPT_CHARS),
  })).filter((m) => m.content);
  if (!safeMessages.length) return res.status(400).json({ error: 'mensagens sem conteúdo.' });
  try {
    const upstream = await fetch('https://router.huggingface.co/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: modelId,
        messages: safeMessages,
        max_tokens: Math.min(Math.max(Number(req.body?.max_tokens || 512), 16), 2048),
        temperature: Number.isFinite(Number(req.body?.temperature)) ? Number(req.body.temperature) : 0.4,
      }),
    });
    const bodyText = await upstream.text();
    if (!upstream.ok) return res.status(upstream.status).json({ error: `Hugging Face HTTP ${upstream.status}`, detail: bodyText.slice(0, 300) });
    let data;
    try { data = JSON.parse(bodyText); } catch { return res.status(502).json({ error: 'Resposta inválida do Hugging Face.' }); }
    res.json({ text: data?.choices?.[0]?.message?.content ?? data?.generated_text ?? '', model: modelId });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

// Advisory-only local agent: bounded, deterministic recommendations; it never mutates runtime settings.
app.post('/optimize', (req, res) => {
  const metrics = req.body?.metrics;
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) {
    return res.status(400).json({ error: 'Objeto metrics inválido.' });
  }

  const numberOrNull = (value) => Number.isFinite(Number(value)) ? Number(value) : null;
  const fps = numberOrNull(metrics.fps);
  const memoryMb = numberOrNull(metrics.memoryMb);
  const cpuPercent = numberOrNull(metrics.cpuPercent);
  const recommendations = [];

  if (fps !== null && fps < 30) recommendations.push({ area: 'renderização', action: 'Reduza efeitos visuais e resolução do canvas; mantenha a taxa de quadros limitada.' });
  if (memoryMb !== null && memoryMb > 700) recommendations.push({ area: 'memória', action: 'Feche abas/emuladores ociosos e reduza o tamanho de caches voláteis.' });
  if (cpuPercent !== null && cpuPercent > 80) recommendations.push({ area: 'CPU', action: 'Reduza tarefas em segundo plano e frequência de atualização de telemetria.' });
  if (!recommendations.length) recommendations.push({ area: 'estado atual', action: 'Mantenha a configuração; as métricas fornecidas não indicam sobrecarga relevante.' });

  res.json({ agent: 'vessie-performance-advisor', mode: 'advisory', applied: false, recommendations });
});

app.post('/generate', async (req, res) => {
  if (!aiEnabled) return modelDisabled(res);
  const prompt = String(req.body?.prompt || '').trim().slice(0, MAX_PROMPT_CHARS);
  if (!prompt) return res.status(400).json({ error: 'Prompt vazio.' });
  if (activeRequests >= MAX_CONCURRENT_REQUESTS) return res.status(429).json({ error: 'IA ocupada; tente novamente em instantes.' });
  activeRequests += 1;
  try {
    const result = await enqueueGeneration(async () => {
      const generator = await getGenerator();
      const output = await generator(prompt, {
        max_new_tokens: Math.min(Math.max(Number(req.body?.maxTokens || 128), 16), 512),
      });
      return output?.[0]?.generated_text || '';
    });
    if (!res.headersSent) res.json({ text: result, model });
  } catch (error) {
    if (!res.headersSent) res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    activeRequests -= 1;
  }
});

app.post('/analyze', async (req, res) => {
  if (!aiEnabled) return modelDisabled(res);
  const metrics = req.body?.metrics;
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) {
    return res.status(400).json({ error: 'Objeto metrics inválido.' });
  }
  const snapshot = JSON.stringify(metrics).slice(0, 1600);
  const prompt = `Analise a telemetria agregada de um emulador web. Recomende até 3 ajustes somente de configuração, sem comandos executáveis e sem instruções para alterar memória do processo convidado. Responda em português, curto e baseado nos dados. FPS=${String(req.body?.fps ?? 'desconhecido').slice(0, 32)}; telemetria=${snapshot}`;
  if (activeRequests >= MAX_CONCURRENT_REQUESTS) return res.status(429).json({ error: 'IA ocupada; tente novamente em instantes.' });
  activeRequests += 1;
  try {
    const result = await enqueueGeneration(async () => {
      const generator = await getGenerator();
      const output = await generator(prompt, { max_new_tokens: 180 });
      return output?.[0]?.generated_text || '';
    });
    if (!res.headersSent) res.json({ text: result, model });
  } catch (error) {
    if (!res.headersSent) res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    activeRequests -= 1;
  }
});

app.listen(Number(process.env.PORT || 3002), () => console.log(`AI service listening (${aiEnabled ? model : 'light mode, model off'})`));
