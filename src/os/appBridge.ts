import type { ComponentType } from 'react';

/**
 * App Bridge — registro dinâmico de apps externos em runtime.
 *
 * Equivalente TS de `JS/apps/app-bridge/app-bridge.js` (registerHandler por
 * id, com upsert) + `JS/kernel/module-system.js` (registerModule/listModules),
 * sem UI e sem globais de window: quem consome decide onde renderizar.
 *
 * @example
 * ```ts
 * import { registerApp, listApps, subscribe } from './appBridge';
 *
 * const off = subscribe((e) => console.log(e.type, e.appId));
 * registerApp({ id: 'meu-app', name: 'Meu App', version: '1.0.0', component: MeuApp });
 * listApps(); // [{ id: 'meu-app', ... }]
 * off();
 * ```
 *
 * Manifestos persistem em localStorage SEM `component`/`open` (funções não
 * são serializáveis): após reload, `loadPersistedApps()` restaura só os
 * metadados — o app precisa ser registrado de novo para ganhar componente.
 */

export interface ExternalAppManifest {
  /** Identidade única (slug): letras, números, `-`, `_`, `.`. */
  id: string;
  name: string;
  /** Semver: `MAJOR.MINOR.PATCH` (sufixos `-pre`/`+build` opcionais). */
  version: string;
  description?: string;
  /** Nome de ícone/class CSS do host — o bridge não renderiza nada. */
  icon?: string;
  category?: string;
  /** Extensões que o app abre (ex.: `['txt', 'md']`), como no legacy. */
  exts?: string[];
  /** Tamanho inicial sugerido da janela, se o host respeitar. */
  defaultW?: number;
  defaultH?: number;
  /** Componente React do app; omitido ao persistir. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  component?: ComponentType<any>;
  /** Abertura programática alternativa (equivalente a `handler.open`). */
  open?: (path?: string) => boolean | void;
}

export type AppBridgeEventType = 'registered' | 'updated' | 'unregistered' | 'loaded';

export interface AppBridgeEvent {
  type: AppBridgeEventType;
  appId: string;
  /** Cópia do manifesto (presente exceto em `unregistered`). */
  manifest?: ExternalAppManifest;
}

export type AppBridgeListener = (event: AppBridgeEvent) => void;

export interface RegisterAppOptions {
  /** Persiste o manifesto (sem componente) em localStorage. Default: true. */
  persist?: boolean;
}

export type RegisterAppResult =
  | { ok: true; app: ExternalAppManifest }
  | { ok: false; errors: string[] };

const STORAGE_KEY = 'vessieos.external-apps.v1';
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

const registry = new Map<string, ExternalAppManifest>();
const persistedIds = new Set<string>();
const listeners = new Set<AppBridgeListener>();
let loadedFromStorage = false;

/** Valida um manifesto sem registrá-lo. Retorna a lista de problemas. */
export function validateManifest(manifest: unknown): string[] {
  if (!manifest || typeof manifest !== 'object') return ['manifest deve ser um objeto'];
  const m = manifest as Partial<ExternalAppManifest>;
  const errors: string[] = [];

  if (typeof m.id !== 'string' || !ID_RE.test(m.id.trim()) || m.id.trim().length > 64) {
    errors.push('id inválido: use letras/números/-/_/. (máx. 64), começando por letra ou número');
  }
  if (typeof m.name !== 'string' || !m.name.trim() || m.name.trim().length > 80) {
    errors.push('name é obrigatório (máx. 80 caracteres)');
  }
  if (typeof m.version !== 'string' || !VERSION_RE.test(m.version.trim())) {
    errors.push('version inválida: esperado semver MAJOR.MINOR.PATCH');
  }
  if (m.description !== undefined && typeof m.description !== 'string') {
    errors.push('description deve ser string');
  }
  if (m.exts !== undefined && (!Array.isArray(m.exts) || m.exts.some((e) => typeof e !== 'string' || !e.trim()))) {
    errors.push('exts deve ser uma lista de strings não vazias');
  }
  for (const key of ['defaultW', 'defaultH'] as const) {
    const v = m[key];
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) {
      errors.push(`${key} deve ser número positivo`);
    }
  }
  if (m.component !== undefined && typeof m.component !== 'function') {
    errors.push('component deve ser um componente React (função)');
  }
  if (m.open !== undefined && typeof m.open !== 'function') {
    errors.push('open deve ser função');
  }
  return errors;
}

function normalize(manifest: ExternalAppManifest): ExternalAppManifest {
  const exts = manifest.exts?.map((e) => e.trim().toLowerCase().replace(/^\./, '')).filter(Boolean);
  return {
    ...manifest,
    id: manifest.id.trim(),
    name: manifest.name.trim(),
    version: manifest.version.trim(),
    ...(exts?.length ? { exts: [...new Set(exts)] } : {}),
  };
}

function emit(event: AppBridgeEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Listener com erro não derruba o registro (isolamento do legacy).
    }
  }
}

function toPersistable(app: ExternalAppManifest): Omit<ExternalAppManifest, 'component' | 'open'> {
  const { component: _component, open: _open, ...rest } = app;
  return rest;
}

function savePersisted(): void {
  try {
    const data = [...persistedIds]
      .map((id) => registry.get(id))
      .filter((a): a is ExternalAppManifest => Boolean(a))
      .map(toPersistable);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // localStorage indisponível (modo privado/quota): segue só em memória.
  }
}

function ensureLoaded(): void {
  if (loadedFromStorage) return;
  loadedFromStorage = true;
  loadPersistedApps();
}

/**
 * Restaura manifestos persistidos (sem componente). Entradas inválidas são
 * descartadas silenciosamente. Retorna quantos apps foram restaurados.
 * Chamado automaticamente na primeira operação pública.
 */
export function loadPersistedApps(): number {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return 0;
  }
  if (!raw) return 0;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return 0;
  }
  if (!Array.isArray(parsed)) return 0;

  let restored = 0;
  for (const entry of parsed) {
    if (validateManifest(entry).length > 0) continue;
    const app = normalize(entry as ExternalAppManifest);
    if (registry.has(app.id)) continue;
    registry.set(app.id, app);
    persistedIds.add(app.id);
    restored++;
    emit({ type: 'loaded', appId: app.id, manifest: { ...app } });
  }
  return restored;
}

/**
 * Registra (ou atualiza, se o id já existir) um app externo.
 * Falha de validação retorna `{ ok: false, errors }` sem tocar no registro.
 */
export function registerApp(manifest: ExternalAppManifest, options: RegisterAppOptions = {}): RegisterAppResult {
  ensureLoaded();
  const errors = validateManifest(manifest);
  if (errors.length > 0) return { ok: false, errors };

  const app = normalize(manifest);
  const existed = registry.has(app.id);
  registry.set(app.id, app);

  if (options.persist ?? true) {
    persistedIds.add(app.id);
    savePersisted();
  } else if (persistedIds.delete(app.id)) {
    savePersisted();
  }

  emit({ type: existed ? 'updated' : 'registered', appId: app.id, manifest: { ...app } });
  return { ok: true, app: { ...app } };
}

/** Remove um app do registro (e da persistência). Retorna se existia. */
export function unregisterApp(id: string): boolean {
  ensureLoaded();
  const key = typeof id === 'string' ? id.trim() : '';
  if (!registry.delete(key)) return false;
  if (persistedIds.delete(key)) savePersisted();
  emit({ type: 'unregistered', appId: key });
  return true;
}

/** Lista os apps registrados (cópias rasas — mutar não afeta o registro). */
export function listApps(): ExternalAppManifest[] {
  ensureLoaded();
  return [...registry.values()].map((app) => ({ ...app }));
}

/** Busca um app pelo id exato (com trim). `undefined` se não registrado. */
export function getApp(id: string): ExternalAppManifest | undefined {
  ensureLoaded();
  const app = registry.get(typeof id === 'string' ? id.trim() : '');
  return app ? { ...app } : undefined;
}

/**
 * Assina eventos de registro (`registered`/`updated`/`unregistered`/`loaded`).
 * Retorna a função de cancelamento.
 */
export function subscribe(listener: AppBridgeListener): () => void {
  ensureLoaded();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
