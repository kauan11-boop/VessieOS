/**
 * Memória de correções do emulador (aprendizado persistente, por executável).
 *
 * Cada executável é identificado por um fingerprint (nome + tamanho + FNV dos
 * primeiros 64 KiB). Para cada um, guardamos resultados reais de execução,
 * últimas linhas de log e correções (manuais ou refinadas por IA).
 *
 * Persistência dupla: localStorage (leitura síncrona) + espelho em IndexedDB
 * (assíncrono, mais espaço). Nada aqui altera o código da engine por conta
 * própria — as correções são conhecimento aplicado mostrado ao usuário e
 * enviado como contexto à IA; nunca fingimos uma execução bem-sucedida.
 */

export type FixSource = 'user' | 'ai';

export interface EmuFix {
  id: string;
  title: string;
  detail: string;
  source: FixSource;
  createdAt: number;
}

export interface EmuKnowledgeEntry {
  fingerprint: string;
  name: string;
  arch: string;
  backend: string;
  attempts: number;
  loadedCount: number;
  lastOutcome: 'loaded' | 'stopped' | 'failed' | 'unsupported';
  lastReason: string;
  logTail: string[];
  fixes: EmuFix[];
  createdAt: number;
  updatedAt: number;
}

const STORAGE_KEY = 'vessieos_emu_knowledge_v1';
const IDB_NAME = 'vessieos-emu';
const IDB_STORE = 'knowledge';
const MAX_ENTRIES = 200;
const MAX_FIXES = 40;
const MAX_LOG_LINES = 30;

type Store = Record<string, EmuKnowledgeEntry>;

const now = (): number => Date.now();
const uid = (): string => `fx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Mesmo fingerprint do frame: nome + tamanho + FNV-1a dos primeiros 64 KiB. */
export function fingerprintOf(bytes: ArrayBuffer, name: string): string {
  const u8 = new Uint8Array(bytes);
  const n = Math.min(u8.length, 65536);
  let h = 0x811c9dc5;
  for (let i = 0; i < n; i++) {
    h ^= u8[i];
    h = Math.imul(h, 0x01000193);
  }
  return `${name.toLowerCase()}:${u8.length}:${(h >>> 0).toString(16)}`;
}

function readStore(): Store {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Store;
  } catch {
    return {};
  }
}

function writeStore(store: Store): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch { /* quota/privado: leitura em memória desta sessão continua */ }
  void mirrorToIdb(store);
}

let idbReady: Promise<IDBDatabase | null> | null = null;
function openIdb(): Promise<IDBDatabase | null> {
  if (idbReady) return idbReady;
  idbReady = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return idbReady;
}

async function mirrorToIdb(store: Store): Promise<void> {
  const db = await openIdb();
  if (!db) return;
  try {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const os = tx.objectStore(IDB_STORE);
    os.clear();
    for (const [k, v] of Object.entries(store)) os.put(v, k);
  } catch { /* espelho best-effort */ }
}

/** Carrega o espelho mais recente do IndexedDB quando o localStorage está vazio. */
export async function hydrateKnowledge(): Promise<void> {
  if (Object.keys(readStore()).length > 0) return;
  const db = await openIdb();
  if (!db) return;
  try {
    const rows = await new Promise<EmuKnowledgeEntry[]>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result ?? []) as EmuKnowledgeEntry[]);
      req.onerror = () => resolve([]);
    });
    if (!rows.length) return;
    const store: Store = {};
    for (const r of rows) if (r?.fingerprint) store[r.fingerprint] = r;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)); } catch { /* segue em memória */ }
  } catch { /* sem IndexedDB */ }
}

export function listKnowledge(): EmuKnowledgeEntry[] {
  return Object.values(readStore()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getKnowledge(fingerprint: string): EmuKnowledgeEntry | null {
  return readStore()[fingerprint] ?? null;
}

export interface OutcomeInput {
  fingerprint: string;
  name: string;
  arch: string;
  backend: string;
  outcome: EmuKnowledgeEntry['lastOutcome'];
  reason?: string;
  logTail?: string[];
}

/** Registra um resultado real de execução/carga para o executável. */
export function recordOutcome(input: OutcomeInput): EmuKnowledgeEntry {
  const store = readStore();
  const t = now();
  const prev = store[input.fingerprint];
  const entry: EmuKnowledgeEntry = prev
    ? { ...prev }
    : {
        fingerprint: input.fingerprint,
        name: input.name,
        arch: input.arch,
        backend: input.backend,
        attempts: 0,
        loadedCount: 0,
        lastOutcome: 'loaded',
        lastReason: '',
        logTail: [],
        fixes: [],
        createdAt: t,
        updatedAt: t,
      };
  entry.name = input.name || entry.name;
  if (input.arch) entry.arch = input.arch;
  if (input.backend) entry.backend = input.backend;
  entry.attempts += 1;
  if (input.outcome === 'loaded') entry.loadedCount += 1;
  entry.lastOutcome = input.outcome;
  entry.lastReason = String(input.reason ?? '').slice(0, 500);
  if (input.logTail) {
    entry.logTail = input.logTail
      .filter((l) => typeof l === 'string' && l.trim())
      .slice(-MAX_LOG_LINES)
      .map((l) => l.slice(0, 400));
  }
  entry.updatedAt = t;
  store[input.fingerprint] = entry;
  // Poda: mantém as entradas mais recentes dentro do teto.
  const all = Object.values(store).sort((a, b) => b.updatedAt - a.updatedAt);
  if (all.length > MAX_ENTRIES) {
    for (const old of all.slice(MAX_ENTRIES)) delete store[old.fingerprint];
  }
  writeStore(store);
  return entry;
}

export function addFix(fingerprint: string, title: string, detail: string, source: FixSource = 'user'): EmuKnowledgeEntry | null {
  const store = readStore();
  const entry = store[fingerprint];
  if (!entry) return null;
  const cleanTitle = title.trim().slice(0, 120);
  const cleanDetail = detail.trim().slice(0, 2000);
  if (!cleanTitle && !cleanDetail) return entry;
  const fix: EmuFix = {
    id: uid(),
    title: cleanTitle || cleanDetail.slice(0, 60),
    detail: cleanDetail,
    source,
    createdAt: now(),
  };
  entry.fixes = [...entry.fixes, fix].slice(-MAX_FIXES);
  entry.updatedAt = now();
  writeStore(store);
  return entry;
}

export function removeFix(fingerprint: string, fixId: string): EmuKnowledgeEntry | null {
  const store = readStore();
  const entry = store[fingerprint];
  if (!entry) return null;
  entry.fixes = entry.fixes.filter((f) => f.id !== fixId);
  entry.updatedAt = now();
  writeStore(store);
  return entry;
}

export function clearKnowledge(): void {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
  void mirrorToIdb({});
}

export function exportKnowledge(): string {
  return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), entries: listKnowledge() }, null, 2);
}

/** Importa correções exportadas; valida formato e mescla por fingerprint. */
export function importKnowledge(json: string): { added: number; updated: number } {
  const parsed = JSON.parse(json) as { entries?: unknown } | unknown[];
  const entries = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { entries?: unknown }).entries)
      ? (parsed as { entries: unknown[] }).entries
      : null;
  if (!entries) throw new Error('JSON inválido: esperado { entries: [...] }.');
  const store = readStore();
  let added = 0;
  let updated = 0;
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue;
    const e = raw as Partial<EmuKnowledgeEntry>;
    if (typeof e.fingerprint !== 'string' || !e.fingerprint) continue;
    const prev = store[e.fingerprint];
    const fixes = Array.isArray(e.fixes)
      ? e.fixes
          .filter((f): f is EmuFix => !!f && typeof f === 'object' && typeof (f as EmuFix).title === 'string')
          .map((f) => ({
            id: typeof f.id === 'string' ? f.id : uid(),
            title: String(f.title).slice(0, 120),
            detail: String(f.detail ?? '').slice(0, 2000),
            source: f.source === 'ai' ? 'ai' as const : 'user' as const,
            createdAt: typeof f.createdAt === 'number' ? f.createdAt : now(),
          }))
      : [];
    const mergedFixes = prev
      ? [...prev.fixes, ...fixes.filter((f) => !prev.fixes.some((p) => p.id === f.id))].slice(-MAX_FIXES)
      : fixes.slice(-MAX_FIXES);
    store[e.fingerprint] = {
      fingerprint: e.fingerprint,
      name: typeof e.name === 'string' && e.name ? e.name : prev?.name ?? e.fingerprint,
      arch: typeof e.arch === 'string' ? e.arch : prev?.arch ?? 'unknown',
      backend: typeof e.backend === 'string' ? e.backend : prev?.backend ?? 'unknown',
      attempts: typeof e.attempts === 'number' ? Math.max(0, Math.floor(e.attempts)) : prev?.attempts ?? 0,
      loadedCount: typeof e.loadedCount === 'number' ? Math.max(0, Math.floor(e.loadedCount)) : prev?.loadedCount ?? 0,
      lastOutcome: e.lastOutcome === 'loaded' || e.lastOutcome === 'stopped' || e.lastOutcome === 'failed' || e.lastOutcome === 'unsupported' ? e.lastOutcome : prev?.lastOutcome ?? 'loaded',
      lastReason: typeof e.lastReason === 'string' ? e.lastReason.slice(0, 500) : prev?.lastReason ?? '',
      logTail: Array.isArray(e.logTail) ? e.logTail.filter((l): l is string => typeof l === 'string').slice(-MAX_LOG_LINES) : prev?.logTail ?? [],
      fixes: mergedFixes,
      createdAt: typeof e.createdAt === 'number' ? e.createdAt : prev?.createdAt ?? now(),
      updatedAt: now(),
    };
    if (prev) updated++; else added++;
  }
  writeStore(store);
  return { added, updated };
}

/** Prompt enviado à IA para refinar/corrigir o conhecimento de um executável. */
export function buildRefinePrompt(entry: EmuKnowledgeEntry): string {
  const fixes = entry.fixes.map((f, i) => `${i + 1}. [${f.source}] ${f.title}: ${f.detail}`).join('\n') || '(sem correções ainda)';
  const logs = entry.logTail.join('\n') || '(sem log)';
  return [
    'Você é um engenheiro de compatibilidade de emuladores PE/DOS no navegador.',
    'Analise o histórico REAL abaixo e proponha correções objetivas e verificáveis em português.',
    'Não invente que executou o programa. Não sugira comandos executáveis no host. Foque em diagnóstico, dependências, configuração do emulador e causas prováveis.',
    'Responda SOMENTE com um array JSON: [{"title":"...","detail":"..."}] com 1 a 5 itens.',
    '',
    `Executável: ${entry.name}`,
    `Fingerprint: ${entry.fingerprint}`,
    `Arquitetura: ${entry.arch} | Backend: ${entry.backend}`,
    `Tentativas: ${entry.attempts} | Cargas OK: ${entry.loadedCount}`,
    `Último estado: ${entry.lastOutcome} ${entry.lastReason ? `(${entry.lastReason})` : ''}`,
    '',
    'Correções já registradas:',
    fixes,
    '',
    'Últimas linhas de log:',
    logs,
  ].join('\n');
}

/** Converte a resposta da IA em correções estruturadas e grava na memória. */
export function applyRefinement(fingerprint: string, aiText: string): { applied: number; entry: EmuKnowledgeEntry | null } {
  const raw = aiText.trim();
  let items: Array<{ title?: unknown; detail?: unknown }> = [];
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown;
      if (Array.isArray(parsed)) items = parsed as Array<{ title?: unknown; detail?: unknown }>;
    } catch { /* cai no fallback de texto único abaixo */ }
  }
  let applied = 0;
  if (items.length) {
    for (const it of items.slice(0, 5)) {
      const title = String(it?.title ?? '').trim();
      const detail = String(it?.detail ?? '').trim();
      if (title || detail) {
        addFix(fingerprint, title || detail.slice(0, 60), detail || title, 'ai');
        applied++;
      }
    }
  } else if (raw) {
    addFix(fingerprint, 'Refinamento da IA', raw.slice(0, 2000), 'ai');
    applied = 1;
  }
  return { applied, entry: getKnowledge(fingerprint) };
}
