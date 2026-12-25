/**
 * Configuração do sistema — fonte única: OSSettings persistidas pelo app
 * Configurações (chave `vessieos_react_v1`). O antigo sistema .env /
 * VITE_BACKEND_URL foi removido: a URL do backend é editável em
 * Configurações > Sistema e vale para todo o OS (Vessie IA, VessieChat, MCP).
 * (Secrets de servidor nos containers seguem em variáveis de ambiente do
 * servidor — nunca no navegador.)
 */
export const OS_SETTINGS_KEY = 'vessieos_react_v1';
const LEGACY_BACKEND_KEY = 'vessieos_backend_base_url';

interface PersistedShape { settings?: Record<string, unknown>; pinned?: string[]; recent?: string[] }

export function readPersistedOsSettings(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(OS_SETTINGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedShape;
    return parsed.settings ?? {};
  } catch { return {}; }
}

/** Grava um patch nas settings persistidas (mesma chave do App.tsx) e avisa o OS. */
export function patchPersistedOsSettings(patch: Record<string, unknown>): void {
  try {
    const raw = localStorage.getItem(OS_SETTINGS_KEY);
    const parsed: PersistedShape = raw ? (JSON.parse(raw) as PersistedShape) : {};
    parsed.settings = { ...(parsed.settings ?? {}), ...patch };
    localStorage.setItem(OS_SETTINGS_KEY, JSON.stringify(parsed));
    window.dispatchEvent(new CustomEvent('vessieos:settings-changed', { detail: patch }));
  } catch { /* sessão sem persistência: estado em memória continua via React */ }
}

function normalize(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
}

export function getBackendBaseUrl(): string {
  const fromSettings = normalize(readPersistedOsSettings().backendUrl);
  if (fromSettings) return fromSettings;
  try { return normalize(localStorage.getItem(LEGACY_BACKEND_KEY)); }
  catch { return ''; }
}

export function saveBackendBaseUrl(value: string): void {
  const base = normalize(value);
  patchPersistedOsSettings({ backendUrl: base });
  try {
    if (base) localStorage.setItem(LEGACY_BACKEND_KEY, base);
    else localStorage.removeItem(LEGACY_BACKEND_KEY);
  } catch { /* best-effort */ }
}

/** Builds a relative same-origin API URL locally or an absolute URL for Pages. */
export function backendApiUrl(path: string): string {
  const route = path.startsWith('/') ? path : `/${path}`;
  const base = getBackendBaseUrl();
  return base ? `${base}${route}` : route;
}

export function backendIsRequired(): boolean {
  return typeof location !== 'undefined' && location.hostname === 'kauan11-boop.github.io' && !getBackendBaseUrl();
}
