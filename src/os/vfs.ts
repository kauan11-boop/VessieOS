/**
 * VFS — sistema de arquivos virtual tipado do VessieOS (kernel, sem React).
 *
 * Contrato:
 * - Caminhos canônicos `C:/...` (ex.: `C:/Documentos/x.txt`); `\`, caminhos
 *   relativos e prefixos legados (`Usuários/<nome>/...`, `Desktop`, `Sistema`)
 *   são normalizados para essa forma — ver {@link normalizePath}.
 * - Pastas padrão (Área de Trabalho, Documentos, Imagens, Downloads) são
 *   semeadas apenas num estado novo; estado carregado/inicial é respeitado.
 * - Toda mutação persiste no storage (padrão: localStorage, chave
 *   `vessieos_vfs_v2`) e notifica assinantes. Leituras devolvem cópias:
 *   mutar o retorno não altera o filesystem.
 * - `delete`/`remove` = permanente; `trash`/`moveToTrash` = lixeira
 *   (lista separada da árvore); `restore` traz de volta pelo id ou pelo
 *   caminho original (item mais recente), sem sobrescrever destino ocupado.
 * - `write` cria pastas ancestrais que faltam (semântica do VFS legado);
 *   `createFile` exige que o pai já exista.
 */

export const VFS_STORAGE_KEY = 'vessieos_vfs_v2';
export const VFS_VERSION = 2 as const;
export const ROOT_NAME = 'C:';
export const DEFAULT_FOLDERS = ['Área de Trabalho', 'Documentos', 'Imagens', 'Downloads'] as const;
/** Teto da lixeira (mesmo limite do recyclebin.js legado). */
export const MAX_TRASH_ITEMS = 1000;

/* ------------------------------------------------------------------ tipos */

export interface VFile {
  kind: 'file';
  name: string;
  content: string;
  createdAt: number;
  modifiedAt: number;
}

export interface VDir {
  kind: 'dir';
  name: string;
  /** Filhos indexados pelo próprio nome (invariante: chave === filho.name). */
  children: Record<string, VNode>;
  createdAt: number;
  modifiedAt: number;
}

export type VNode = VDir | VFile;

export interface TrashItem {
  id: string;
  name: string;
  /** Caminho canônico de onde o item foi excluído. */
  originalPath: string;
  deletedAt: number;
  /** Soma dos tamanhos dos arquivos da subárvore. */
  size: number;
  /** Subárvore destacada da árvore viva. */
  node: VNode;
}

export interface VFSState {
  version: typeof VFS_VERSION;
  root: VDir;
  trash: TrashItem[];
}

export interface VStat {
  path: string;
  name: string;
  kind: 'file' | 'dir';
  isDir: boolean;
  ext: string;
  /** Arquivo: comprimento do conteúdo. Pasta: soma recursiva dos arquivos. */
  size: number;
  childCount: number;
  createdAt: number;
  modifiedAt: number;
}

export interface VSearchHit {
  path: string;
  name: string;
  kind: 'file' | 'dir';
  size: number;
  modifiedAt: number;
  matchedIn: 'name' | 'content';
}

export interface VSearchOptions {
  /** Pasta (ou arquivo) de onde buscar. Padrão: raiz `C:`. */
  from?: string;
  /** Também casar contra o conteúdo dos arquivos. Padrão: false. */
  includeContent?: boolean;
  limit?: number;
}

/** Subconjunto estrutural de `localStorage` usado para persistir o estado. */
export interface VFSStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface VFSOptions {
  /** Persistência. Padrão: localStorage se disponível, senão memória da instância. `null` força memória. */
  storage?: VFSStorage | null;
  storageKey?: string;
  /** Estado inicial (sanitizado; formatos legados são aceitos). Tem precedência sobre o storage. */
  initialState?: VFSState | unknown;
  /** Relógio injetável (testes determinísticos). */
  now?: () => number;
  /** Semear pastas padrão num estado novo. Padrão: true. Não afeta estado carregado/inicial. */
  seedDefaults?: boolean;
}

export type VFSListener = (state: VFSState) => void;

export interface VFS {
  resolve(path: string): VNode | null;
  exists(path: string): boolean;
  stat(path: string): VStat | null;
  /** Filhos diretos (ordem de inserção); lista vazia se não for pasta/pasta inexistente. */
  list(path?: string): VNode[];

  read(path: string): string | null;
  readFile(path: string): string | null;
  /** Cria ou sobrescreve arquivo, criando pastas ancestrais que faltam. */
  write(path: string, content: string): boolean;
  writeFile(path: string, content: string): boolean;
  /** Cria arquivo novo (falha se já existir ou se o pai não existir). */
  createFile(path: string, content?: string): boolean;
  /** Cria a pasta e ancestrais que faltam; idempotente se já existir como pasta. */
  mkdir(path: string): boolean;
  createFolder(path: string): boolean;

  /** Renomeia dentro da mesma pasta; `newName` pode ser nome ou caminho completo na mesma pasta. */
  rename(path: string, newName: string): boolean;

  /** Move para a lixeira. */
  trash(path: string): boolean;
  moveToTrash(path: string): boolean;
  /** Exclusão permanente da árvore viva. */
  delete(path: string): boolean;
  remove(path: string): boolean;

  listTrash(): TrashItem[];
  /** Restaura pelo id da lixeira ou pelo caminho original (mais recente). Falha se o destino estiver ocupado. */
  restore(idOrPath: string): boolean;
  restoreTrash(idOrPath: string): boolean;
  deletePermanently(id: string): boolean;
  /** Esvazia a lixeira; retorna quantos itens foram removidos. */
  emptyTrash(): number;
  emptyRecycleBin(): number;

  search(query: string, options?: VSearchOptions | string): VSearchHit[];

  getState(): VFSState;
  snapshot(): VFSState;
  getRoot(): VDir;
  save(): boolean;
  load(): boolean;
  reset(): void;
  subscribe(listener: VFSListener): () => void;
}

/* ---------------------------------------------------------- nós e estado */

export function makeFile(name: string, content = '', at: number = Date.now()): VFile {
  return { kind: 'file', name, content: String(content), createdAt: at, modifiedAt: at };
}

export function makeDir(name: string, at: number = Date.now()): VDir {
  return { kind: 'dir', name, children: {}, createdAt: at, modifiedAt: at };
}

export function isVFile(node: VNode | null | undefined): node is VFile {
  return !!node && node.kind === 'file';
}

export function isVDir(node: VNode | null | undefined): node is VDir {
  return !!node && node.kind === 'dir';
}

function emptyState(at: number, seedDefaults: boolean): VFSState {
  const root = makeDir(ROOT_NAME, at);
  if (seedDefaults) {
    for (const folder of DEFAULT_FOLDERS) root.children[folder] = makeDir(folder, at);
  }
  return { version: VFS_VERSION, root, trash: [] };
}

/** Estado novo, com as pastas padrão semeadas e a lixeira vazia. */
export function createDefaultState(at: number = Date.now()): VFSState {
  return emptyState(at, true);
}

function cloneNode(node: VNode): VNode {
  if (node.kind === 'file') {
    return { kind: 'file', name: node.name, content: node.content, createdAt: node.createdAt, modifiedAt: node.modifiedAt };
  }
  const children: Record<string, VNode> = {};
  for (const [name, child] of Object.entries(node.children)) children[name] = cloneNode(child);
  return { kind: 'dir', name: node.name, children, createdAt: node.createdAt, modifiedAt: node.modifiedAt };
}

function cloneState(state: VFSState): VFSState {
  return {
    version: VFS_VERSION,
    root: cloneNode(state.root) as VDir,
    trash: state.trash.map((item) => ({ ...item, node: cloneNode(item.node) })),
  };
}

function nodeSize(node: VNode): number {
  if (node.kind === 'file') return node.content.length;
  let total = 0;
  for (const child of Object.values(node.children)) total += nodeSize(child);
  return total;
}

/* --------------------------------------------------------------- caminhos */

/** Dobra texto para comparação: remove acentos e baixa a caixa. */
export function foldText(value: string): string {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

const LEGACY_DIR_ALIAS: Record<string, string> = {
  desktop: 'Área de Trabalho',
  videos: 'Vídeos',
  musica: 'Música',
};
const KNOWN_DIR_FOLDED = new Set(['area de trabalho', 'documentos', 'downloads', 'imagens', 'musica', 'videos', 'desktop']);

/**
 * Segmentos de um caminho, sem a unidade: `C:/Documentos/x.txt` →
 * `['Documentos', 'x.txt']`; raiz → `[]`. Resolve `.`/`..` (sem sair da raiz),
 * aceita `\` e caminhos relativos, e mapeia prefixos legados para a árvore
 * plana atual: `C:/Usuários/<nome>/Documentos/...` → `Documentos/...`,
 * `Desktop` → `Área de Trabalho`, `Sistema/...`/`SystemDrive/...` → raiz.
 */
export function parsePath(path: unknown): string[] {
  const raw = String(path ?? '').trim().replace(/\\/g, '/');
  if (!raw) return [];
  const stack: string[] = [];
  let firstToken = true;
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (firstToken && /^c:$/i.test(segment)) {
      firstToken = false;
      continue;
    }
    firstToken = false;
    if (segment === '..') {
      stack.pop();
      continue;
    }
    stack.push(segment);
  }

  // Perfil legado C:/Usuários/<nome>/<pasta padrão>/... → /<pasta padrão>/...
  if (stack.length >= 2 && ['usuarios', 'users'].includes(foldText(stack[0]))) {
    if (stack.length === 2) return [];
    if (KNOWN_DIR_FOLDED.has(foldText(stack[2]))) stack.splice(0, 2);
  } else if (stack.length === 1 && foldText(stack[0]) === 'usuarios') {
    return [];
  }
  if (stack.length && (foldText(stack[0]) === 'systemdrive' || foldText(stack[0]) === 'sistema')) stack.shift();
  if (stack.length) {
    const alias = LEGACY_DIR_ALIAS[foldText(stack[0])];
    if (alias) stack[0] = alias;
  }
  return stack;
}

/** Forma canônica `C:/...` (raiz = `C:`). */
export function normalizePath(path: unknown): string {
  const segments = parsePath(path);
  return segments.length ? `${ROOT_NAME}/${segments.join('/')}` : ROOT_NAME;
}

export function joinPath(...parts: string[]): string {
  return normalizePath(parts.filter(Boolean).join('/'));
}

export function baseName(path: string): string {
  const segments = parsePath(path);
  return segments.length ? segments[segments.length - 1] : ROOT_NAME;
}

export function dirName(path: string): string {
  const segments = parsePath(path).slice(0, -1);
  return segments.length ? `${ROOT_NAME}/${segments.join('/')}` : ROOT_NAME;
}

export function getExtension(name: string): string {
  const match = /\.([^./\\]+)$/.exec(String(name ?? ''));
  return match ? match[1].toLowerCase() : '';
}

/** Nome de nó válido: sem separadores/controles, não vazio, até 255 caracteres. */
export function isValidName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.trim().length > 0 &&
    name.length <= 255 &&
    name !== '.' &&
    name !== '..' &&
    !/[\\/]/.test(name) &&
    !/[\u0000-\u001f\u007f]/.test(name)
  );
}

/* ------------------------------------------------- sanitização (legado) */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Nome utilizável a partir de qualquer entrada legada (último segmento). */
function cleanName(name: unknown, fallback: string): string | null {
  const last = String(name ?? '').trim().split(/[\\/]/).filter(Boolean).pop() ?? fallback;
  if (!last || last === '.' || last === '..' || /[\u0000-\u001f]/.test(last)) return null;
  return last;
}

function sanitizeChildrenRecord(input: unknown, at: number): Record<string, VNode> {
  const children: Record<string, VNode> = {};
  if (Array.isArray(input)) {
    // Legado do Explorador em React: children como array de nós.
    for (const entry of input) {
      const fallback = isRecord(entry) && typeof entry.name === 'string' ? entry.name : '';
      const child = sanitizeNode(entry, fallback, at);
      if (child) children[child.name] = child;
    }
    return children;
  }
  if (!isRecord(input)) return children;
  for (const [key, value] of Object.entries(input)) {
    if (key.startsWith('__')) continue; // marcadores internos do legado (ex.: __locked)
    const child = sanitizeNode(value, key, at);
    if (child) children[child.name] = child;
  }
  return children;
}

/**
 * Reconstrói um nó válido a partir do formato atual ou dos legados:
 * `{kind}` (atual), `{type:'folder'|'file', value, children}` (kernel antigo),
 * `{dir:boolean, children?: []|{}, content}` (Explorer React) e objeto puro
 * aninhado com strings como arquivos (VFS do JS/core/main.js).
 */
function sanitizeNode(input: unknown, fallbackName: string, at: number): VNode | null {
  if (typeof input === 'string') {
    const name = cleanName(fallbackName, '');
    return name ? makeFile(name, input, at) : null;
  }
  if (!isRecord(input)) return null;

  const name = cleanName(input.name, fallbackName);
  if (!name) return null;
  const createdAt = finiteNumber(input.createdAt) ?? at;
  const modifiedAt = finiteNumber(input.modifiedAt) ?? createdAt;
  const asFile = (content: unknown): VFile => ({
    kind: 'file',
    name,
    content: typeof content === 'string' ? content : '',
    createdAt,
    modifiedAt,
  });
  const asDir = (children: unknown): VDir => ({
    kind: 'dir',
    name,
    children: sanitizeChildrenRecord(children, at),
    createdAt,
    modifiedAt,
  });

  if (input.kind === 'file') return asFile(input.content);
  if (input.kind === 'dir') return asDir(input.children);
  if (input.type === 'file') return asFile(typeof input.value === 'string' ? input.value : input.content);
  if (input.type === 'folder' || input.type === 'dir') return asDir(input.children);
  if (typeof input.dir === 'boolean') return input.dir ? asDir(input.children) : asFile(input.content);
  return asDir(input); // objeto puro legado: chaves são os filhos
}

function sanitizeTrashItem(input: unknown, at: number): TrashItem | null {
  if (!isRecord(input)) return null;
  const fallback = typeof input.name === 'string' ? input.name : '';
  const node = sanitizeNode(input.node, fallback, at);
  if (!node) return null;
  const deletedAt = finiteNumber(input.deletedAt) ?? at;
  let originalPath = typeof input.originalPath === 'string' ? normalizePath(input.originalPath) : ROOT_NAME;
  if (parsePath(originalPath).length === 0) originalPath = joinPath(ROOT_NAME, node.name);
  return {
    id: typeof input.id === 'string' && input.id ? input.id : genTrashId(deletedAt),
    name: node.name,
    originalPath,
    deletedAt,
    size: nodeSize(node),
    node,
  };
}

/**
 * Valida/reconstrói um estado a partir de dado não confiável (localStorage,
 * save legado, estado inicial). Aceita o estado atual, a raiz `{ 'C:': ... }`
 * do legado e nós soltos. Retorna null se nada for aproveitável. Não semeia
 * pastas padrão: estado existente é respeitado como está.
 */
export function sanitizeVFSState(input: unknown, at: number = Date.now()): VFSState | null {
  if (!isRecord(input)) return null;

  if ('root' in input) {
    const root = sanitizeNode(input.root, ROOT_NAME, at);
    if (!root || root.kind !== 'dir') return null;
    root.name = ROOT_NAME;
    const trash = Array.isArray(input.trash)
      ? input.trash.map((item) => sanitizeTrashItem(item, at)).filter((item): item is TrashItem => item !== null)
      : [];
    return { version: VFS_VERSION, root, trash: trash.slice(0, MAX_TRASH_ITEMS) };
  }

  let root: VNode | null = null;
  if (isRecord(input[ROOT_NAME])) {
    root = sanitizeNode(input[ROOT_NAME], ROOT_NAME, at);
  } else {
    const candidate = sanitizeNode(input, ROOT_NAME, at);
    root = candidate && candidate.kind === 'dir' ? candidate : null;
  }
  if (!root || root.kind !== 'dir') return null;
  root.name = ROOT_NAME;
  return { version: VFS_VERSION, root, trash: [] };
}

/* ------------------------------------------------------------ persistência */

export function createMemoryStorage(): VFSStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
  };
}

function defaultStorage(): VFSStorage {
  try {
    const local = (globalThis as { localStorage?: VFSStorage }).localStorage;
    if (local) return local;
  } catch {
    /* localStorage inacessível neste contexto */
  }
  return createMemoryStorage();
}

export function saveVFSState(state: VFSState, storage: VFSStorage, storageKey: string = VFS_STORAGE_KEY): boolean {
  try {
    storage.setItem(storageKey, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function loadVFSState(
  storage: VFSStorage,
  storageKey: string = VFS_STORAGE_KEY,
  at: number = Date.now(),
): VFSState | null {
  try {
    const raw = storage.getItem(storageKey);
    if (raw === null) return null;
    return sanitizeVFSState(JSON.parse(raw) as unknown, at);
  } catch {
    return null;
  }
}

let trashSeq = 0;
function genTrashId(at: number): string {
  return `${at.toString(36)}-${(++trashSeq).toString(36)}`;
}

/* ------------------------------------------------------- helpers internos */

function resolveLive(root: VDir, segments: string[]): VNode | null {
  let current: VNode = root;
  for (const segment of segments) {
    if (current.kind !== 'dir') return null;
    const next: VNode | undefined = current.children[segment];
    if (!next) return null;
    current = next;
  }
  return current;
}

function resolveDirLive(root: VDir, segments: string[]): VDir | null {
  const node = resolveLive(root, segments);
  return node && node.kind === 'dir' ? node : null;
}

function ensureDirLive(root: VDir, segments: string[], at: number): { dir: VDir | null; changed: boolean } {
  let current = root;
  let changed = false;
  for (const segment of segments) {
    const next: VNode | undefined = current.children[segment];
    if (!next) {
      const dir = makeDir(segment, at);
      current.children[segment] = dir;
      current.modifiedAt = at;
      current = dir;
      changed = true;
    } else if (next.kind === 'dir') {
      current = next;
    } else {
      return { dir: null, changed };
    }
  }
  return { dir: current, changed };
}

function detachLive(root: VDir, segments: string[]): { parent: VDir; node: VNode } | null {
  if (!segments.length) return null;
  const parent = resolveDirLive(root, segments.slice(0, -1));
  const name = segments[segments.length - 1];
  const node = parent?.children[name];
  if (!parent || !node) return null;
  return { parent, node };
}

function canonicalOf(segments: string[]): string {
  return segments.length ? `${ROOT_NAME}/${segments.join('/')}` : ROOT_NAME;
}

/* ----------------------------------------------------------------- createVFS */

/**
 * Cria uma instância do VFS. Sem argumentos: carrega de `localStorage`
 * (chave `vessieos_vfs_v2`) ou semeia um estado novo com as pastas padrão.
 * Também aceita um `VFSState` direto como estado inicial.
 */
export function createVFS(options?: VFSOptions): VFS;
export function createVFS(initialState: VFSState): VFS;
export function createVFS(arg?: VFSOptions | VFSState): VFS {
  const isStateArg =
    !!arg &&
    typeof arg === 'object' &&
    'root' in (arg as Record<string, unknown>) &&
    !('storage' in (arg as Record<string, unknown>)) &&
    !('initialState' in (arg as Record<string, unknown>));
  const options: VFSOptions = isStateArg ? { initialState: arg as VFSState } : ((arg as VFSOptions) ?? {});

  const nowFn = options.now ?? (() => Date.now());
  const storageKey = options.storageKey ?? VFS_STORAGE_KEY;
  const storage: VFSStorage =
    options.storage === undefined ? defaultStorage() : options.storage === null ? createMemoryStorage() : options.storage;

  let current: VFSState;
  let loadedFromStorage = false;
  if (options.initialState !== undefined) {
    current = sanitizeVFSState(options.initialState, nowFn()) ?? emptyState(nowFn(), options.seedDefaults ?? true);
  } else {
    const stored = loadVFSState(storage, storageKey, nowFn());
    if (stored) {
      current = stored;
      loadedFromStorage = true;
    } else {
      current = emptyState(nowFn(), options.seedDefaults ?? true);
    }
  }
  if (!loadedFromStorage) saveVFSState(current, storage, storageKey);

  const listeners = new Set<VFSListener>();
  const notify = (): void => {
    for (const listener of listeners) {
      try {
        listener(cloneState(current));
      } catch {
        /* ouvinte com erro não derruba a operação */
      }
    }
  };
  const commit = (): void => {
    saveVFSState(current, storage, storageKey);
    notify();
  };

  const resolve = (path: string): VNode | null => {
    const node = resolveLive(current.root, parsePath(path));
    return node ? cloneNode(node) : null;
  };

  const exists = (path: string): boolean => resolveLive(current.root, parsePath(path)) !== null;

  const stat = (path: string): VStat | null => {
    const segments = parsePath(path);
    const node = resolveLive(current.root, segments);
    if (!node) return null;
    const isDir = node.kind === 'dir';
    return {
      path: canonicalOf(segments),
      name: segments.length ? segments[segments.length - 1] : ROOT_NAME,
      kind: node.kind,
      isDir,
      ext: isDir ? '' : getExtension(node.name),
      size: nodeSize(node),
      childCount: isDir ? Object.keys(node.children).length : 0,
      createdAt: node.createdAt,
      modifiedAt: node.modifiedAt,
    };
  };

  const list = (path = ROOT_NAME): VNode[] => {
    const node = resolveDirLive(current.root, parsePath(path));
    return node ? Object.values(node.children).map(cloneNode) : [];
  };

  const read = (path: string): string | null => {
    const node = resolveLive(current.root, parsePath(path));
    return node && node.kind === 'file' ? node.content : null;
  };

  const write = (path: string, content: string): boolean => {
    const segments = parsePath(path);
    if (!segments.length) return false;
    const existing = resolveLive(current.root, segments);
    if (existing && existing.kind === 'dir') return false;
    const at = nowFn();
    const { dir: parent } = ensureDirLive(current.root, segments.slice(0, -1), at);
    if (!parent) return false;
    const name = segments[segments.length - 1];
    if (existing && existing.kind === 'file') {
      existing.content = String(content);
      existing.modifiedAt = at;
    } else {
      parent.children[name] = makeFile(name, String(content), at);
      parent.modifiedAt = at;
    }
    commit();
    return true;
  };

  const createFile = (path: string, content = ''): boolean => {
    const segments = parsePath(path);
    if (!segments.length) return false;
    const parent = resolveDirLive(current.root, segments.slice(0, -1));
    const name = segments[segments.length - 1];
    if (!parent || parent.children[name]) return false;
    const at = nowFn();
    parent.children[name] = makeFile(name, String(content), at);
    parent.modifiedAt = at;
    commit();
    return true;
  };

  const mkdir = (path: string): boolean => {
    const segments = parsePath(path);
    if (!segments.length) return true;
    const at = nowFn();
    const { dir, changed } = ensureDirLive(current.root, segments, at);
    if (!dir) return false;
    if (changed) commit();
    return true;
  };

  const rename = (path: string, newName: string): boolean => {
    const segments = parsePath(path);
    if (!segments.length) return false;
    const rawNew = String(newName ?? '').trim().replace(/\\/g, '/');
    let targetName = rawNew;
    if (rawNew.includes('/')) {
      const newSegments = parsePath(rawNew);
      const sameParent =
        newSegments.length === segments.length &&
        newSegments.slice(0, -1).every((segment, i) => segment === segments[i]);
      if (!newSegments.length || !sameParent) return false;
      targetName = newSegments[newSegments.length - 1];
    }
    if (!isValidName(targetName)) return false;
    const oldName = segments[segments.length - 1];
    if (targetName === oldName) return true;
    const parent = resolveDirLive(current.root, segments.slice(0, -1));
    const node = parent?.children[oldName];
    if (!parent || !node || parent.children[targetName]) return false;
    const at = nowFn();
    const rebuilt: Record<string, VNode> = {};
    for (const [key, child] of Object.entries(parent.children)) {
      if (key === oldName) {
        child.name = targetName;
        child.modifiedAt = at;
        rebuilt[targetName] = child;
      } else {
        rebuilt[key] = child;
      }
    }
    parent.children = rebuilt;
    parent.modifiedAt = at;
    commit();
    return true;
  };

  const trashNode = (path: string): boolean => {
    const segments = parsePath(path);
    const detached = detachLive(current.root, segments);
    if (!detached) return false;
    const at = nowFn();
    const { parent, node } = detached;
    delete parent.children[node.name];
    parent.modifiedAt = at;
    current.trash.unshift({
      id: genTrashId(at),
      name: node.name,
      originalPath: canonicalOf(segments),
      deletedAt: at,
      size: nodeSize(node),
      node,
    });
    while (current.trash.length > MAX_TRASH_ITEMS) current.trash.pop();
    commit();
    return true;
  };

  const deleteNode = (path: string): boolean => {
    const detached = detachLive(current.root, parsePath(path));
    if (!detached) return false;
    delete detached.parent.children[detached.node.name];
    detached.parent.modifiedAt = nowFn();
    commit();
    return true;
  };

  const listTrash = (): TrashItem[] =>
    current.trash.map((item) => ({ ...item, node: cloneNode(item.node) }));

  const restore = (idOrPath: string): boolean => {
    let index = current.trash.findIndex((item) => item.id === idOrPath);
    if (index < 0) {
      const wanted = normalizePath(idOrPath);
      index = current.trash.findIndex((item) => item.originalPath === wanted);
    }
    if (index < 0) return false;
    const item = current.trash[index];
    const segments = parsePath(item.originalPath);
    if (!segments.length || resolveLive(current.root, segments)) return false;
    const at = nowFn();
    const { dir: parent } = ensureDirLive(current.root, segments.slice(0, -1), at);
    if (!parent) return false;
    const name = segments[segments.length - 1];
    item.node.name = name;
    item.node.modifiedAt = at;
    parent.children[name] = item.node;
    parent.modifiedAt = at;
    current.trash.splice(index, 1);
    commit();
    return true;
  };

  const deletePermanently = (id: string): boolean => {
    const index = current.trash.findIndex((item) => item.id === id);
    if (index < 0) return false;
    current.trash.splice(index, 1);
    commit();
    return true;
  };

  const emptyTrash = (): number => {
    const count = current.trash.length;
    if (!count) return 0;
    current.trash = [];
    commit();
    return count;
  };

  const search = (query: string, searchOptions?: VSearchOptions | string): VSearchHit[] => {
    const opts: VSearchOptions =
      typeof searchOptions === 'string' ? { from: searchOptions } : (searchOptions ?? {});
    const needle = foldText(query);
    if (!needle) return [];
    const fromNode = resolveLive(current.root, parsePath(opts.from ?? ROOT_NAME));
    if (!fromNode) return [];
    const limit =
      typeof opts.limit === 'number' && Number.isFinite(opts.limit) && opts.limit > 0
        ? Math.floor(opts.limit)
        : Number.POSITIVE_INFINITY;
    const hits: VSearchHit[] = [];
    const walk = (node: VNode, segments: string[], isStart: boolean): void => {
      if (hits.length >= limit) return;
      if (!isStart || node.kind === 'file') {
        const nameHit = foldText(node.name).includes(needle);
        const contentHit =
          !nameHit && !!opts.includeContent && node.kind === 'file' && foldText(node.content).includes(needle);
        if (nameHit || contentHit) {
          hits.push({
            path: canonicalOf(segments),
            name: node.name,
            kind: node.kind,
            size: nodeSize(node),
            modifiedAt: node.modifiedAt,
            matchedIn: nameHit ? 'name' : 'content',
          });
          if (hits.length >= limit) return;
        }
      }
      if (node.kind === 'dir') {
        for (const child of Object.values(node.children)) {
          walk(child, [...segments, child.name], false);
          if (hits.length >= limit) return;
        }
      }
    };
    walk(fromNode, parsePath(opts.from ?? ROOT_NAME), true);
    return hits;
  };

  const getState = (): VFSState => cloneState(current);

  const save = (): boolean => saveVFSState(current, storage, storageKey);

  const load = (): boolean => {
    const stored = loadVFSState(storage, storageKey, nowFn());
    if (!stored) return false;
    current = stored;
    notify();
    return true;
  };

  const reset = (): void => {
    current = emptyState(nowFn(), true);
    saveVFSState(current, storage, storageKey);
    notify();
  };

  const subscribe = (listener: VFSListener): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    resolve,
    exists,
    stat,
    list,
    read,
    readFile: read,
    write,
    writeFile: write,
    createFile,
    mkdir,
    createFolder: mkdir,
    rename,
    trash: trashNode,
    moveToTrash: trashNode,
    delete: deleteNode,
    remove: deleteNode,
    listTrash,
    restore,
    restoreTrash: restore,
    deletePermanently,
    emptyTrash,
    emptyRecycleBin: emptyTrash,
    search,
    getState,
    snapshot: getState,
    getRoot: () => cloneNode(current.root) as VDir,
    save,
    load,
    reset,
    subscribe,
  };
}
