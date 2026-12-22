const STORAGE_KEY = 'vessieos_backend_base_url';

function readStoredBase(): string {
  try { return localStorage.getItem(STORAGE_KEY)?.trim().replace(/\/+$/, '') ?? ''; }
  catch { return ''; }
}

export function getBackendBaseUrl(): string {
  const stored = readStoredBase();
  if (stored) return stored;
  const configured = import.meta.env.VITE_BACKEND_URL?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  return '';
}

export function saveBackendBaseUrl(value: string): void {
  const base = value.trim().replace(/\/+$/, '');
  try {
    if (base) localStorage.setItem(STORAGE_KEY, base);
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* configuração desta sessão continua editável */ }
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
