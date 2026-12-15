import type { HleContext } from '../../cpu';
import type { HleRegistry } from '../../loader/iat-resolver';

/**
 * Handlers HLE de registro (ADVAPI32) para o runtime principal — módulo
 * isolado no padrão de `unity-stubs.ts`: quem integra chama
 * `registerRegistryHandlers(engine.hle /* ou registry *\/, opts)`; este
 * arquivo não fia nada sozinho (runtime.ts não é tocado aqui).
 *
 * Store: árvore de chaves em memória (closure por registro), persistida em
 * localStorage na chave `vessieos_reg_store_v1` (sobrescrevível via
 * `opts.storageKey`) a cada mutação (create/set/delete). Sem localStorage
 * (ex.: Node/teste) usa `opts.storage` ou um shim em memória descartável.
 * Carrega do storage uma vez, na criação do closure — use uma instância
 * por runtime.
 *
 * Handles: sintéticos e estáveis — FNV-1a do caminho completo normalizado
 * mapeado para a faixa 0x72xxxxxx (mesma chave aberta de novo => mesmo
 * handle, inclusive após reload). HKEY_* pré-definidos são resolvidos
 * direto. Fechar um handle sintético o invalida (uso posterior =>
 * ERROR_INVALID_HANDLE); fechar pré-definido é no-op de sucesso.
 *
 * Valores: bytes crus por tipo (REG_SZ/REG_BINARY/demais), sem transcodificação
 * A<->W — Set/Query na mesma variante fazem round-trip exato. Nomes de chave
 * e valor são case-insensitive (preserva-se a caixa original na enumeração).
 *
 * Retornos de erro Win32 reais: SUCCESS=0, FILE_NOT_FOUND=2,
 * INVALID_HANDLE=6, INVALID_PARAMETER=87, MORE_DATA=234, NO_MORE_ITEMS=259.
 */

export type LogLevelRegistryHandlers = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface RegistryStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface RegistryHandlersOptions {
  /** Log das chamadas. Default: console.warn. */
  log?: (level: LogLevelRegistryHandlers, message: string) => void;
  /** Storage de persistência (default: localStorage; fallback: memória). */
  storage?: RegistryStorageLike;
  /** Chave no storage. Default: 'vessieos_reg_store_v1'. */
  storageKey?: string;
  /**
   * RegOpenKeyEx* de chave inexistente: false (default, semântica Win32) =>
   * ERROR_FILE_NOT_FOUND; true => cria a cadeia e abre (sonda tolerante).
   */
  autoCreateOnOpen?: boolean;
}

type HandlerRegistryHandlers = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroRegistryHandlers =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerRegistryHandlers): void }
  | { hle: HleRegistry };

type RegistrarInterno = (dll: string, fn: string, handler: HandlerRegistryHandlers) => void;

function resolverRegistro(registry: RegistroRegistryHandlers): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerRegistryHandlers) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerRegistryHandlers) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerRegistryHandlers) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[REGISTRY] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

/** Lê o argumento i (0-based) na ABI certa: x64 → RCX,RDX,R8,R9 + pilha; x86 → pilha (getArg). */
function lerArg(ctx: HleContext, i: number): number {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) return Number(cpu.regs[regsIdx[i]] & 0xffffffffn) >>> 0;
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const addr = (rsp + 40 + 8 * (i - 4)) >>> 0; // ret addr (8) + shadow space (32) = +40
      if (cpu.readU64) return Number(cpu.readU64(addr) & 0xffffffffn) >>> 0;
    } catch { /* cai para 0 abaixo */ }
    return 0;
  }
  return ctx.getArg(i) >>> 0;
}

/**
 * Retorno: x64 manual (RCX.. são lidos direto de regs; pop de 8 bytes + rip),
 * como em unity-stubs; x86 via retStdcall(argBytes) — padrão do runtime
 * principal (o shim x64 dele sobrescreve retStdcall quando aplicado).
 */
function definirRetorno(ctx: HleContext, valor: number, argBytesX86: number): void {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; rip?: bigint; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    cpu.regs[0] = BigInt(valor >>> 0) & 0xffffffffffffffffn; // RAX
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const retAddr = cpu.readU64 ? cpu.readU64(rsp) : BigInt(ctx.readU32(rsp));
      cpu.regs[4] = (cpu.regs[4] + 8n) & 0xffffffffffffffffn; // consome o ret addr de 8 bytes
      if (cpu.rip !== undefined) cpu.rip = retAddr;
      else (cpu as unknown as { rip: bigint }).rip = retAddr;
    } catch { /* retorno manual falhou: deferReturn evita o retCdecl duplicar */ }
    ctx.deferReturn();
    return;
  }
  ctx.setReturn(valor >>> 0);
  if (typeof ctx.retStdcall === 'function') ctx.retStdcall(argBytesX86);
  else ctx.retCdecl();
}

// --- constantes Win32 (subset registro) ---

export const REG_SZ = 1;
export const REG_EXPAND_SZ = 2;
export const REG_BINARY = 3;
export const REG_DWORD = 4;

export const ERROR_SUCCESS = 0;
export const ERROR_FILE_NOT_FOUND = 2;
export const ERROR_INVALID_HANDLE = 6;
export const ERROR_INVALID_PARAMETER = 87;
export const ERROR_MORE_DATA = 234;
export const ERROR_NO_MORE_ITEMS = 259;

export const REG_CREATED_NEW_KEY = 1;
export const REG_OPENED_EXISTING_KEY = 2;

export const DEFAULT_REGISTRY_STORAGE_KEY = 'vessieos_reg_store_v1';

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const REGISTRY_HANDLERS_ESPERADOS: string[] = [
  'ADVAPI32.DLL!RegOpenKeyExW',
  'ADVAPI32.DLL!RegOpenKeyExA',
  'ADVAPI32.DLL!RegCreateKeyExW',
  'ADVAPI32.DLL!RegQueryValueExW',
  'ADVAPI32.DLL!RegQueryValueExA',
  'ADVAPI32.DLL!RegSetValueExW',
  'ADVAPI32.DLL!RegSetValueExA',
  'ADVAPI32.DLL!RegCloseKey',
  'ADVAPI32.DLL!RegEnumValueW',
  'ADVAPI32.DLL!RegEnumKeyW',
  'ADVAPI32.DLL!RegDeleteValueW',
  'ADVAPI32.DLL!RegEnumKeyExW',
  'ADVAPI32.DLL!RegQueryInfoKeyW',
];

// --- acesso à memória guest (ctx.mem quando existe; senão ctx) ---

interface MemLike {
  readU8?(addr: number): number;
  readU16?(addr: number): number;
  readU32?(addr: number): number;
  readBytes?(addr: number, length: number): Uint8Array;
  writeU8?(addr: number, value: number): void;
  writeU16?(addr: number, value: number): void;
  writeU32?(addr: number, value: number): void;
  writeBytes?(addr: number, data: Uint8Array): void;
  readCString?(addr: number, maxLen?: number): string;
}

function memOf(ctx: HleContext): MemLike {
  return ((ctx as unknown as { mem?: MemLike }).mem ?? {}) as MemLike;
}

function readU32Safe(ctx: HleContext, addr: number): number {
  const m = memOf(ctx);
  if (typeof m.readU32 === 'function') return m.readU32(addr >>> 0) >>> 0;
  return ctx.readU32(addr >>> 0) >>> 0;
}

function writeU32Safe(ctx: HleContext, addr: number, value: number): void {
  if (!addr) return;
  const m = memOf(ctx);
  if (typeof m.writeU32 === 'function') { m.writeU32(addr >>> 0, value >>> 0); return; }
  ctx.writeU32(addr >>> 0, value >>> 0);
}

function readU8Safe(ctx: HleContext, addr: number): number {
  const m = memOf(ctx);
  if (typeof m.readU8 === 'function') return m.readU8(addr >>> 0) & 0xff;
  return ctx.readU32(addr >>> 0) & 0xff; // little-endian: byte baixo da U32
}

function writeU8Safe(ctx: HleContext, addr: number, value: number): void {
  const m = memOf(ctx);
  if (typeof m.writeU8 === 'function') { m.writeU8(addr >>> 0, value & 0xff); return; }
  const a = addr >>> 0;
  const word = ctx.readU32(a & 0xfffffffc) >>> 0;
  const shift = (a & 3) * 8;
  ctx.writeU32(a & 0xfffffffc, ((word & ~(0xff << shift)) | ((value & 0xff) << shift)) >>> 0);
}

function readU16Safe(ctx: HleContext, addr: number): number {
  const m = memOf(ctx);
  if (typeof m.readU16 === 'function') return m.readU16(addr >>> 0) & 0xffff;
  return (readU8Safe(ctx, addr) | (readU8Safe(ctx, addr + 1) << 8)) & 0xffff;
}

function writeU16Safe(ctx: HleContext, addr: number, value: number): void {
  const m = memOf(ctx);
  if (typeof m.writeU16 === 'function') { m.writeU16(addr >>> 0, value & 0xffff); return; }
  writeU8Safe(ctx, addr, value & 0xff);
  writeU8Safe(ctx, addr + 1, (value >>> 8) & 0xff);
}

function readBytesSafe(ctx: HleContext, addr: number, length: number): Uint8Array {
  const m = memOf(ctx);
  if (typeof m.readBytes === 'function') return new Uint8Array(m.readBytes(addr >>> 0, length));
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = readU8Safe(ctx, addr + i);
  return out;
}

function writeBytesSafe(ctx: HleContext, addr: number, data: Uint8Array): void {
  if (!addr || data.length === 0) return;
  const m = memOf(ctx);
  if (typeof ctx.writeBytes === 'function') { ctx.writeBytes(addr >>> 0, data); return; }
  if (typeof m.writeBytes === 'function') { m.writeBytes(addr >>> 0, data); return; }
  for (let i = 0; i < data.length; i++) writeU8Safe(ctx, addr + i, data[i]);
}

function readCStringSafe(ctx: HleContext, addr: number): string {
  if (!addr) return '';
  try {
    if (typeof ctx.readCString === 'function') return ctx.readCString(addr >>> 0);
  } catch { /* cai para leitura manual */ }
  let out = '';
  for (let i = 0; i < 4096; i++) {
    const b = readU8Safe(ctx, addr + i);
    if (b === 0) return out;
    out += String.fromCharCode(b);
  }
  return out;
}

function readUTF16Safe(ctx: HleContext, addr: number): string {
  if (!addr) return '';
  let out = '';
  for (let i = 0; i < 8192; i++) {
    const u = readU16Safe(ctx, addr + i * 2);
    if (u === 0) return out;
    out += String.fromCharCode(u);
  }
  return out;
}

function writeUTF16Safe(ctx: HleContext, addr: number, text: string): void {
  if (!addr) return;
  for (let i = 0; i < text.length; i++) writeU16Safe(ctx, addr + i * 2, text.charCodeAt(i));
  writeU16Safe(ctx, addr + text.length * 2, 0);
}

// --- base64 puro (bytes <-> string; sem depender de btoa/atob) ---

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToB64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? B64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < bytes.length ? B64_ALPHABET[b2 & 63] : '=';
  }
  return out;
}

function b64ToBytes(text: string): Uint8Array {
  const values: number[] = [];
  for (const ch of text) {
    if (ch === '=') break;
    const v = B64_ALPHABET.indexOf(ch);
    if (v >= 0) values.push(v);
  }
  const out = new Uint8Array(Math.floor((values.length * 6) / 8));
  let acc = 0;
  let bits = 0;
  let pos = 0;
  for (const v of values) {
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[pos++] = (acc >> bits) & 0xff;
    }
  }
  return out;
}

// --- store persistido ---

interface StoredValue { name: string; type: number; dataB64: string }
interface StoredKey { subKeys: string[]; values: StoredValue[] }
interface StoreShape { version: 1; keys: Record<string, StoredKey> }

const ROOT_BY_HANDLE = new Map<number, string>([
  [0x80000000, 'hkey_classes_root'],
  [0x80000001, 'hkey_current_user'],
  [0x80000002, 'hkey_local_machine'],
  [0x80000003, 'hkey_users'],
  [0x80000004, 'hkey_performance_data'],
  [0x80000005, 'hkey_current_config'],
  [0x80000006, 'hkey_dyn_data'],
]);

const ROOT_PATHS: string[] = [...ROOT_BY_HANDLE.values()];

function normalizePath(path: string): string {
  return path
    .toLowerCase()
    .replace(/\//g, '\\')
    .replace(/\\+/g, '\\')
    .replace(/^\\+/, '')
    .replace(/\\+$/, '');
}

/** Handle sintético estável: mesmo caminho => mesmo handle (também após reload). */
function handleForPath(path: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) {
    h ^= path.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (0x72000000 | (h & 0x0fffffff)) >>> 0;
}

function freshStore(): StoreShape {
  const store: StoreShape = { version: 1, keys: {} };
  for (const root of ROOT_PATHS) store.keys[root] = { subKeys: [], values: [] };
  return store;
}

function sanitizeStore(raw: unknown): StoreShape {
  const store = freshStore();
  if (!raw || typeof raw !== 'object') return store;
  const keys = (raw as { keys?: unknown }).keys;
  if (!keys || typeof keys !== 'object') return store;
  for (const [path, entry] of Object.entries(keys as Record<string, unknown>)) {
    const e = entry as { subKeys?: unknown; values?: unknown } | null;
    if (!e || typeof e !== 'object') continue;
    const subKeys = Array.isArray(e.subKeys) ? e.subKeys.filter((s): s is string => typeof s === 'string') : [];
    const values: StoredValue[] = [];
    if (Array.isArray(e.values)) {
      for (const v of e.values) {
        const val = v as StoredValue | null;
        if (val && typeof val.name === 'string' && typeof val.type === 'number' && typeof val.dataB64 === 'string') {
          values.push({ name: val.name, type: val.type >>> 0, dataB64: val.dataB64 });
        }
      }
    }
    store.keys[normalizePath(path)] = { subKeys, values };
  }
  for (const root of ROOT_PATHS) {
    if (!store.keys[root]) store.keys[root] = { subKeys: [], values: [] };
  }
  return store;
}

function storagePadrao(opts: RegistryHandlersOptions): RegistryStorageLike {
  if (opts.storage) return opts.storage;
  try {
    const ls = (globalThis as unknown as { localStorage?: RegistryStorageLike }).localStorage;
    if (ls && typeof ls.getItem === 'function' && typeof ls.setItem === 'function') return ls;
  } catch { /* localStorage inacessível (ex.: privacidade): usa shim abaixo */ }
  const backing = new Map<string, string>();
  return {
    getItem: (k) => (backing.has(k) ? (backing.get(k) as string) : null),
    setItem: (k, v) => { backing.set(k, String(v)); },
    removeItem: (k) => { backing.delete(k); },
  };
}

/**
 * Registra os handlers ADVAPI32 de registro neste registry.
 * Retorna as chaves canônicas registradas. Nunca lança por chamada do guest:
 * erro interno vira ERROR_INVALID_PARAMETER + log `error`.
 */
export function registerRegistryHandlers(
  registry: RegistroRegistryHandlers,
  opts: RegistryHandlersOptions = {},
): string[] {
  const registrar = resolverRegistro(registry);
  const log: (level: LogLevelRegistryHandlers, message: string) => void =
    opts.log ?? ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  const storage = storagePadrao(opts);
  const storageKey = opts.storageKey && opts.storageKey.length > 0 ? opts.storageKey : DEFAULT_REGISTRY_STORAGE_KEY;
  const autoCreateOnOpen = opts.autoCreateOnOpen === true;

  let store: StoreShape | null = null;
  let warnedSave = false;
  const openHandles = new Map<number, string>(); // handle sintético -> caminho normalizado

  function getStore(): StoreShape {
    if (store) return store;
    let loaded: StoreShape = freshStore();
    try {
      const raw = storage.getItem(storageKey);
      if (raw) loaded = sanitizeStore(JSON.parse(raw) as unknown);
    } catch { /* storage ilegível/corrompido: começa de um store fresco */ }
    store = loaded;
    return store;
  }

  function saveStore(): void {
    try {
      storage.setItem(storageKey, JSON.stringify(getStore()));
    } catch (erro) {
      if (!warnedSave) {
        warnedSave = true;
        log('warn', `[REGISTRY] persistência falhou (${erro instanceof Error ? erro.message : String(erro)}); seguindo só em memória`);
      }
    }
  }

  function ensureKeyRecord(path: string): StoredKey {
    const s = getStore();
    let rec = s.keys[path];
    if (!rec) {
      rec = { subKeys: [], values: [] };
      s.keys[path] = rec;
    }
    return rec;
  }

  /** Cria a cadeia parentPath + subKey (segmento a segmento); retorna o caminho completo. */
  function ensureKeyChain(parentPath: string, subKeyOriginal: string): string {
    ensureKeyRecord(parentPath);
    const segments = subKeyOriginal.split(/[\\/]+/).filter((seg) => seg.length > 0);
    let current = parentPath;
    for (const seg of segments) {
      const parent = ensureKeyRecord(current);
      if (!parent.subKeys.some((existing) => existing.toLowerCase() === seg.toLowerCase())) {
        parent.subKeys.push(seg);
      }
      current = `${current}\\${seg.toLowerCase()}`;
      ensureKeyRecord(current);
    }
    return current;
  }

  function resolveParentPath(hKey: number): string | null {
    const root = ROOT_BY_HANDLE.get(hKey >>> 0);
    if (root) return root;
    return openHandles.get(hKey >>> 0) ?? null;
  }

  function allocHandle(path: string): number {
    const handle = handleForPath(path);
    openHandles.set(handle, path);
    return handle;
  }

  type FullPathResult = { path: string } | { error: number };
  function fullPathFor(hKey: number, subKey: string): FullPathResult {
    const parentPath = resolveParentPath(hKey);
    if (parentPath === null) return { error: ERROR_INVALID_HANDLE };
    const norm = normalizePath(subKey);
    return { path: norm ? `${parentPath}\\${norm}` : parentPath };
  }

  function findValueIndex(rec: StoredKey, nameLower: string): number {
    return rec.values.findIndex((v) => v.name.toLowerCase() === nameLower);
  }

  // --- handlers (cada impl retorna o código de erro Win32) ---

  function implOpenKeyEx(ctx: HleContext, unicode: boolean): number {
    const hKey = lerArg(ctx, 0);
    const subKeyPtr = lerArg(ctx, 1);
    const subKey = subKeyPtr ? (unicode ? readUTF16Safe(ctx, subKeyPtr) : readCStringSafe(ctx, subKeyPtr)) : '';
    const phkResult = lerArg(ctx, 4);
    if (!phkResult) return ERROR_INVALID_PARAMETER;
    const full = fullPathFor(hKey, subKey);
    if ('error' in full) return full.error;
    const exists = !!getStore().keys[full.path];
    if (!exists) {
      if (!autoCreateOnOpen) return ERROR_FILE_NOT_FOUND;
      ensureKeyChain(resolveParentPath(hKey) as string, subKey);
      saveStore();
    } else {
      ensureKeyRecord(full.path);
    }
    writeU32Safe(ctx, phkResult, allocHandle(full.path));
    return ERROR_SUCCESS;
  }

  function implCreateKeyExW(ctx: HleContext): number {
    const hKey = lerArg(ctx, 0);
    const subKeyPtr = lerArg(ctx, 1);
    const subKey = subKeyPtr ? readUTF16Safe(ctx, subKeyPtr) : '';
    const phkResult = lerArg(ctx, 7);
    const lpdwDisposition = lerArg(ctx, 8);
    if (!phkResult) return ERROR_INVALID_PARAMETER;
    const parentPath = resolveParentPath(hKey);
    if (parentPath === null) return ERROR_INVALID_HANDLE;
    const norm = normalizePath(subKey);
    const fullPath = norm ? `${parentPath}\\${norm}` : parentPath;
    const existed = !!getStore().keys[fullPath];
    ensureKeyChain(parentPath, subKey);
    if (!existed) saveStore();
    writeU32Safe(ctx, phkResult, allocHandle(fullPath));
    if (lpdwDisposition) {
      writeU32Safe(ctx, lpdwDisposition, existed ? REG_OPENED_EXISTING_KEY : REG_CREATED_NEW_KEY);
    }
    return ERROR_SUCCESS;
  }

  function implQueryValueEx(ctx: HleContext, unicode: boolean): number {
    const hKey = lerArg(ctx, 0);
    const valueNamePtr = lerArg(ctx, 1);
    const valueName = valueNamePtr ? (unicode ? readUTF16Safe(ctx, valueNamePtr) : readCStringSafe(ctx, valueNamePtr)) : '';
    const lpType = lerArg(ctx, 3);
    const lpData = lerArg(ctx, 4);
    const lpcbData = lerArg(ctx, 5);
    const path = resolveParentPath(hKey);
    if (path === null) return ERROR_INVALID_HANDLE;
    const rec = getStore().keys[path];
    const idx = rec ? findValueIndex(rec, valueName.toLowerCase()) : -1;
    if (!rec || idx < 0) return ERROR_FILE_NOT_FOUND;
    const entry = rec.values[idx];
    const data = b64ToBytes(entry.dataB64);
    if (lpType) writeU32Safe(ctx, lpType, entry.type);
    if (lpcbData) {
      const capacity = lpData ? readU32Safe(ctx, lpcbData) : 0;
      writeU32Safe(ctx, lpcbData, data.length);
      if (!lpData) return ERROR_SUCCESS; // só consulta de tamanho/tipo
      if (capacity < data.length) return ERROR_MORE_DATA;
      writeBytesSafe(ctx, lpData, data);
      return ERROR_SUCCESS;
    }
    if (lpData) writeBytesSafe(ctx, lpData, data);
    return ERROR_SUCCESS;
  }

  function implSetValueEx(ctx: HleContext, unicode: boolean): number {
    const hKey = lerArg(ctx, 0);
    const valueNamePtr = lerArg(ctx, 1);
    const valueName = valueNamePtr ? (unicode ? readUTF16Safe(ctx, valueNamePtr) : readCStringSafe(ctx, valueNamePtr)) : '';
    const type = lerArg(ctx, 3) >>> 0;
    const lpData = lerArg(ctx, 4);
    const cbData = lerArg(ctx, 5) >>> 0;
    const path = resolveParentPath(hKey);
    if (path === null) return ERROR_INVALID_HANDLE;
    const data = lpData && cbData > 0 ? readBytesSafe(ctx, lpData, cbData) : new Uint8Array(0);
    const rec = ensureKeyRecord(path);
    const nameLower = valueName.toLowerCase();
    const idx = findValueIndex(rec, nameLower);
    const stored: StoredValue = { name: valueName, type, dataB64: bytesToB64(data) };
    if (idx >= 0) rec.values[idx] = stored;
    else rec.values.push(stored);
    saveStore();
    return ERROR_SUCCESS;
  }

  function implCloseKey(ctx: HleContext): number {
    const hKey = lerArg(ctx, 0) >>> 0;
    if (ROOT_BY_HANDLE.has(hKey)) return ERROR_SUCCESS; // pré-definido: não fecha
    return openHandles.delete(hKey) ? ERROR_SUCCESS : ERROR_INVALID_HANDLE;
  }

  function implEnumValueW(ctx: HleContext): number {
    const hKey = lerArg(ctx, 0);
    const dwIndex = lerArg(ctx, 1) >>> 0;
    const lpName = lerArg(ctx, 2);
    const lpcchValueName = lerArg(ctx, 3);
    const lpType = lerArg(ctx, 5);
    const lpData = lerArg(ctx, 6);
    const lpcbData = lerArg(ctx, 7);
    const path = resolveParentPath(hKey);
    if (path === null) return ERROR_INVALID_HANDLE;
    const rec = getStore().keys[path];
    if (!rec || dwIndex >= rec.values.length) return ERROR_NO_MORE_ITEMS;
    const entry = rec.values[dwIndex];
    const data = b64ToBytes(entry.dataB64);
    let moreData = false;

    if (lpType) writeU32Safe(ctx, lpType, entry.type);

    if (lpcchValueName) {
      const capacity = readU32Safe(ctx, lpcchValueName);
      if (lpName) {
        if (capacity > entry.name.length) writeUTF16Safe(ctx, lpName, entry.name);
        else moreData = true; // sem espaço p/ nome + NUL
      }
      writeU32Safe(ctx, lpcchValueName, entry.name.length);
    } else if (lpName) {
      writeUTF16Safe(ctx, lpName, entry.name);
    }

    if (lpcbData) {
      const capacity = lpData ? readU32Safe(ctx, lpcbData) : 0;
      writeU32Safe(ctx, lpcbData, data.length);
      if (lpData) {
        if (capacity >= data.length) writeBytesSafe(ctx, lpData, data);
        else moreData = true;
      }
    } else if (lpData) {
      writeBytesSafe(ctx, lpData, data);
    }
    return moreData ? ERROR_MORE_DATA : ERROR_SUCCESS;
  }

  function implEnumKeyW(ctx: HleContext): number {
    const hKey = lerArg(ctx, 0);
    const dwIndex = lerArg(ctx, 1) >>> 0;
    const lpName = lerArg(ctx, 2);
    const cchName = lerArg(ctx, 3) >>> 0; // por valor (sem ponteiro), como na API clássica
    const path = resolveParentPath(hKey);
    if (path === null) return ERROR_INVALID_HANDLE;
    const rec = getStore().keys[path];
    if (!rec || dwIndex >= rec.subKeys.length) return ERROR_NO_MORE_ITEMS;
    const name = rec.subKeys[dwIndex];
    if (lpName) {
      if (cchName <= name.length) return ERROR_MORE_DATA; // sem espaço p/ nome + NUL
      writeUTF16Safe(ctx, lpName, name);
    }
    return ERROR_SUCCESS;
  }

  function implEnumKeyExW(ctx: HleContext): number {
    const hKey = lerArg(ctx, 0);
    const dwIndex = lerArg(ctx, 1) >>> 0;
    const lpName = lerArg(ctx, 2);
    const lpcchName = lerArg(ctx, 3);
    const lpClass = lerArg(ctx, 4);
    const lpcchClass = lerArg(ctx, 5);
    const lpftLastWrite = lerArg(ctx, 6);
    const path = resolveParentPath(hKey);
    if (path === null) return ERROR_INVALID_HANDLE;
    const rec = getStore().keys[path];
    if (!rec || dwIndex >= rec.subKeys.length) return ERROR_NO_MORE_ITEMS;
    const name = rec.subKeys[dwIndex];
    let ret = ERROR_SUCCESS;
    if (lpcchName) {
      const capacity = readU32Safe(ctx, lpcchName);
      if (lpName) {
        if (capacity > name.length) writeUTF16Safe(ctx, lpName, name);
        else ret = ERROR_MORE_DATA;
      }
      writeU32Safe(ctx, lpcchName, name.length);
    } else if (lpName) {
      writeUTF16Safe(ctx, lpName, name);
    }
    if (lpClass) writeUTF16Safe(ctx, lpClass, '');
    if (lpcchClass) writeU32Safe(ctx, lpcchClass, 0);
    if (lpftLastWrite) writeBytesSafe(ctx, lpftLastWrite, new Uint8Array(8));
    return ret;
  }

  function implQueryInfoKeyW(ctx: HleContext): number {
    const hKey = lerArg(ctx, 0);
    const lpClass = lerArg(ctx, 1);
    const lpcchClass = lerArg(ctx, 2);
    const lpReserved = lerArg(ctx, 3);
    const lpcSubKeys = lerArg(ctx, 4);
    const lpcbMaxSubKeyLen = lerArg(ctx, 5);
    const lpcbMaxClassLen = lerArg(ctx, 6);
    const lpcValues = lerArg(ctx, 7);
    const lpcbMaxValueNameLen = lerArg(ctx, 8);
    const lpcbMaxValueLen = lerArg(ctx, 9);
    const lpcbSecurityDescriptor = lerArg(ctx, 10);
    const lpftLastWrite = lerArg(ctx, 11);
    if (lpReserved !== 0) return ERROR_INVALID_PARAMETER;
    const path = resolveParentPath(hKey);
    if (path === null) return ERROR_INVALID_HANDLE;
    const rec = getStore().keys[path];
    const subKeys = rec?.subKeys ?? [];
    const values = rec?.values ?? [];
    let maxSubKeyLen = 0;
    for (const s of subKeys) maxSubKeyLen = Math.max(maxSubKeyLen, s.length);
    let maxValueNameLen = 0;
    let maxValueLen = 0;
    for (const v of values) {
      maxValueNameLen = Math.max(maxValueNameLen, v.name.length);
      maxValueLen = Math.max(maxValueLen, b64ToBytes(v.dataB64).length);
    }
    if (lpClass) writeUTF16Safe(ctx, lpClass, '');
    if (lpcchClass) writeU32Safe(ctx, lpcchClass, 0);
    if (lpcSubKeys) writeU32Safe(ctx, lpcSubKeys, subKeys.length);
    if (lpcbMaxSubKeyLen) writeU32Safe(ctx, lpcbMaxSubKeyLen, maxSubKeyLen);
    if (lpcbMaxClassLen) writeU32Safe(ctx, lpcbMaxClassLen, 0);
    if (lpcValues) writeU32Safe(ctx, lpcValues, values.length);
    if (lpcbMaxValueNameLen) writeU32Safe(ctx, lpcbMaxValueNameLen, maxValueNameLen);
    if (lpcbMaxValueLen) writeU32Safe(ctx, lpcbMaxValueLen, maxValueLen);
    if (lpcbSecurityDescriptor) writeU32Safe(ctx, lpcbSecurityDescriptor, 0);
    if (lpftLastWrite) writeBytesSafe(ctx, lpftLastWrite, new Uint8Array(8));
    return ERROR_SUCCESS;
  }

  function implDeleteValueW(ctx: HleContext): number {
    const hKey = lerArg(ctx, 0);
    const valueNamePtr = lerArg(ctx, 1);
    const valueName = valueNamePtr ? readUTF16Safe(ctx, valueNamePtr) : '';
    const path = resolveParentPath(hKey);
    if (path === null) return ERROR_INVALID_HANDLE;
    const rec = getStore().keys[path];
    const idx = rec ? findValueIndex(rec, valueName.toLowerCase()) : -1;
    if (!rec || idx < 0) return ERROR_FILE_NOT_FOUND;
    rec.values.splice(idx, 1);
    saveStore();
    return ERROR_SUCCESS;
  }

  type Impl = (ctx: HleContext) => number;
  const wrap = (fnName: string, argBytesX86: number, impl: Impl): HandlerRegistryHandlers => (ctx) => {
    let code: number;
    try {
      code = impl(ctx);
      log('api', `[REGISTRY] ADVAPI32.DLL!${fnName} -> ${code}`);
    } catch (erro) {
      code = ERROR_INVALID_PARAMETER;
      log('error', `[REGISTRY] ADVAPI32.DLL!${fnName} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno ERROR_INVALID_PARAMETER`);
    }
    try { definirRetorno(ctx, code, argBytesX86); } catch { /* nada mais a fazer */ }
  };

  const reg = (fn: string, argBytesX86: number, impl: Impl): void => {
    registrar('ADVAPI32.DLL', fn, wrap(fn, argBytesX86, impl));
  };

  // RegOpenKeyExW/A(HKEY, LPCWSTR/LPCSTR, DWORD ulOptions, REGSAM, PHKEY) — 5 args (x86: 20 bytes)
  reg('RegOpenKeyExW', 20, (ctx) => implOpenKeyEx(ctx, true));
  reg('RegOpenKeyExA', 20, (ctx) => implOpenKeyEx(ctx, false));
  // RegCreateKeyExW(HKEY, LPCWSTR, DWORD, LPWSTR, DWORD, REGSAM, LPSECURITY_ATTRIBUTES, PHKEY, LPDWORD) — 9 args (36 bytes)
  reg('RegCreateKeyExW', 36, implCreateKeyExW);
  // RegQueryValueExW/A(HKEY, LPCWSTR/LPCSTR, DWORD*, LPDWORD, LPBYTE, LPDWORD) — 6 args (24 bytes)
  reg('RegQueryValueExW', 24, (ctx) => implQueryValueEx(ctx, true));
  reg('RegQueryValueExA', 24, (ctx) => implQueryValueEx(ctx, false));
  // RegSetValueExW/A(HKEY, LPCWSTR/LPCSTR, DWORD, DWORD, const BYTE*, DWORD) — 6 args (24 bytes)
  reg('RegSetValueExW', 24, (ctx) => implSetValueEx(ctx, true));
  reg('RegSetValueExA', 24, (ctx) => implSetValueEx(ctx, false));
  // RegCloseKey(HKEY) — 1 arg (4 bytes)
  reg('RegCloseKey', 4, implCloseKey);
  // RegEnumValueW(HKEY, DWORD, LPWSTR, LPDWORD, LPDWORD, LPDWORD, LPBYTE, LPDWORD) — 8 args (32 bytes)
  reg('RegEnumValueW', 32, implEnumValueW);
  // RegEnumKeyW(HKEY, DWORD, LPWSTR, DWORD) — 4 args (16 bytes)
  reg('RegEnumKeyW', 16, implEnumKeyW);
  // RegDeleteValueW(HKEY, LPCWSTR) — 2 args (8 bytes)
  reg('RegDeleteValueW', 8, implDeleteValueW);
  // RegEnumKeyExW(HKEY, DWORD, LPWSTR, LPDWORD, LPDWORD, LPDWORD, PFILETIME) — 7 args (28 bytes)
  reg('RegEnumKeyExW', 28, implEnumKeyExW);
  // RegQueryInfoKeyW(...) — 12 args (48 bytes)
  reg('RegQueryInfoKeyW', 48, implQueryInfoKeyW);

  return [...REGISTRY_HANDLERS_ESPERADOS];
}
