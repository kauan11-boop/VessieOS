/**
 * Cliente real da Hugging Face Inference API (OpenAI-compatible router).
 *
 * Configuração unificada: o token/modelo podem vir das Configurações do
 * VessieOS (`vessieos_react_v1.settings.hfToken/hfModel`) ou da chave legada
 * `vessieos_hf_config_v1`. Sem token, nenhuma chamada é feita — a função lança
 * um erro claro em vez de devolver uma resposta simulada.
 */
import { getBackendBaseUrl } from './backendConfig';

export interface HfConfig {
  token: string;
  model: string;
}

export interface HfMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface HfChatOptions {
  model?: string;
  token?: string;
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

const CONFIG_KEY = 'vessieos_hf_config_v1';
const OS_SETTINGS_KEY = 'vessieos_react_v1';
export const HF_CHAT_URL = 'https://router.huggingface.co/v1/chat/completions';
export const HF_DEFAULT_MODEL = 'Qwen/Qwen2.5-7B-Instruct';

function readOsSettings(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(OS_SETTINGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { settings?: Record<string, unknown> };
    return parsed.settings ?? {};
  } catch { return {}; }
}

export function loadHfConfig(): HfConfig {
  let legacy: Partial<HfConfig> = {};
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (raw) legacy = JSON.parse(raw) as Partial<HfConfig>;
  } catch { /* corrompido: ignora */ }
  const os = readOsSettings();
  const token = (typeof os.hfToken === 'string' && os.hfToken.trim())
    ? os.hfToken.trim()
    : (typeof legacy.token === 'string' ? legacy.token.trim() : '');
  const model = (typeof os.hfModel === 'string' && os.hfModel.trim())
    ? os.hfModel.trim()
    : (typeof legacy.model === 'string' && legacy.model.trim() ? legacy.model.trim() : HF_DEFAULT_MODEL);
  return { token, model };
}

/** Grava no espelho legado e nas Configurações do OS (fonte preferida). */
export function saveHfConfig(patch: Partial<HfConfig>): HfConfig {
  const next = { ...loadHfConfig(), ...patch };
  next.token = next.token.trim();
  next.model = next.model.trim() || HF_DEFAULT_MODEL;
  try { localStorage.setItem(CONFIG_KEY, JSON.stringify(next)); } catch { /* quota/privado */ }
  try {
    const raw = localStorage.getItem(OS_SETTINGS_KEY);
    const parsed = raw ? (JSON.parse(raw) as { settings?: Record<string, unknown> }) : {};
    parsed.settings = { ...(parsed.settings ?? {}), hfToken: next.token, hfModel: next.model };
    localStorage.setItem(OS_SETTINGS_KEY, JSON.stringify(parsed));
    window.dispatchEvent(new CustomEvent('vessieos:settings-changed', { detail: { hfToken: next.token, hfModel: next.model } }));
  } catch { /* sem persistência: configuração desta sessão continua */ }
  return next;
}

export function hfIsConfigured(): boolean {
  return loadHfConfig().token.length > 0;
}

function endpoint(): string {
  // Backend próprio configurado (Configurações > Sistema): usa o proxy
  // /api/ai/hf/chat do serviço de IA. Sem backend, chama a HF direto.
  const base = getBackendBaseUrl();
  if (base) return `${base}/api/ai/hf/chat`;
  return HF_CHAT_URL;
}

/** Envia uma conversa ao modelo selecionado. Lança erro em qualquer falha. */
export async function hfChat(messages: HfMessage[], opts: HfChatOptions = {}): Promise<string> {
  const cfg = loadHfConfig();
  const token = (opts.token ?? cfg.token ?? '').trim();
  const model = (opts.model ?? cfg.model ?? HF_DEFAULT_MODEL).trim();
  if (!token) {
    throw new Error('Token do Hugging Face ausente. Configure o token em Configurações > Sistema ou Vessie IA (ou HF_TOKEN no backend).');
  }
  const url = endpoint();
  const isProxy = url !== HF_CHAT_URL;
  const res = await fetch(url, {
    method: 'POST',
    signal: opts.signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: Math.min(Math.max(opts.maxTokens ?? 512, 16), 2048),
      temperature: opts.temperature ?? 0.4,
    }),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 300); } catch { /* corpo indisponível */ }
    throw new Error(`Hugging Face HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  const j = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    text?: string;
    generated_text?: string;
    error?: string;
  };
  const text = (j.choices?.[0]?.message?.content ?? j.text ?? j.generated_text ?? '').trim();
  if (!text) {
    throw new Error(j.error ? `Hugging Face: ${j.error}` : 'Hugging Face respondeu sem texto.');
  }
  return text;
}

export function _isProxyUrl(url: string): boolean {
  return url !== HF_CHAT_URL;
}
