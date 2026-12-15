/**
 * Plugins de API — conectores HTTP externos registrados (LM Studio, Steam
 * Store, FreeToGame...), com fetch JSON com timeout e erros tratados.
 * Novos conectores entram com `registerApiConnector` (persistido).
 */

export interface ApiConnector {
  id: string;
  name: string;
  baseUrl: string;
  headers?: Record<string, string>;
  enabled: boolean;
}

const STORE_KEY = 'vessieos_plugins_api_v1';

const BUILTINS: ApiConnector[] = [
  { id: 'lmstudio', name: 'LM Studio (IA local)', baseUrl: 'http://localhost:1234/v1', enabled: true },
  { id: 'steam-store', name: 'Steam Store API', baseUrl: 'https://store.steampowered.com/api', enabled: true },
  { id: 'freetogame', name: 'FreeToGame', baseUrl: 'https://www.freetogame.com/api', enabled: true },
];

function loadConnectors(): ApiConnector[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return [...BUILTINS.filter((b) => !(parsed as ApiConnector[]).some((c) => c.id === b.id)), ...(parsed as ApiConnector[])];
    }
  } catch { /* ignore */ }
  return [...BUILTINS];
}

function saveConnectors(list: ApiConnector[]): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch { /* quota */ }
}

export function listApiConnectors(): ApiConnector[] {
  return loadConnectors();
}

export function registerApiConnector(connector: Omit<ApiConnector, 'enabled'> & { enabled?: boolean }): ApiConnector {
  const list = loadConnectors();
  const def: ApiConnector = { enabled: true, ...connector };
  const ix = list.findIndex((c) => c.id === def.id);
  if (ix >= 0) list[ix] = { ...list[ix], ...def };
  else list.push(def);
  saveConnectors(list);
  return def;
}

export function setApiConnectorEnabled(id: string, enabled: boolean): void {
  saveConnectors(loadConnectors().map((c) => (c.id === id ? { ...c, enabled } : c)));
}

/** GET JSON em `<baseUrl><path>` com timeout; lança Error com mensagem honesta. */
export async function apiFetchJson<T>(connectorId: string, path: string, timeoutMs = 10000): Promise<T> {
  const conn = loadConnectors().find((c) => c.id === connectorId);
  if (!conn || !conn.enabled) throw new Error(`Conector indisponível: ${connectorId}`);
  const url = conn.baseUrl.replace(/\/+$/, '') + (path.startsWith('/') ? path : `/${path}`);
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json', ...(conn.headers ?? {}) } });
    if (!res.ok) throw new Error(`HTTP ${res.status} em ${conn.name}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(to);
  }
}
