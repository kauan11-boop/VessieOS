import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers HLE de arquivo (KERNEL32) sobre o VFS do `Win32Runtime` montado
 * por `mountFiles(...)` — módulo isolado, no padrão de `unity-stubs.ts`.
 * Fiado pelo runtime em `runtime.ts` (`wire('files')` no install); estes
 * handlers substituem os stubs inline de CreateFile/ReadFile/SetFilePointer/
 * Find* porque registram por cima nas mesmas chaves `KERNEL32.DLL!Função`.
 *
 * Acesso ao VFS: o runtime guarda `vfs`/`vfsNames`/`fileHandles` e
 * `lookupVfs`/`normalizeVfsPath`/`allocHandle`/`setLastError` como privados
 * de TS (campos comuns em JS). Este módulo NÃO edita o runtime: lê esses
 * membros via cast estrutural, a cada chamada (assim um `mountFiles`
 * posterior ao registro é enxergado), e replica a semântica quando o
 * membro não existe (runtime falso de teste, por exemplo). Os handles de
 * arquivo vivem no MESMO `fileHandles` do runtime quando ele existe:
 * `pos` é por handle, e o `CloseHandle` pré-existente continua válido.
 *
 * ABI: segue `unity-stubs.ts` — x64 lê RCX/RDX/R8/R9 (+pilha) e faz o
 * retorno manual de 8 bytes; x86 usa `retStdcall(bytes)` corretos por
 * função. Divergência deliberada de `lerArg`: no x64 o argumento 4+ está
 * em `[rsp+8(ret)+32(shadow)+8*(i-4)]` (como no shim de runtime); o
 * `lerArg` de unity-stubs omite os 32 bytes do shadow space (inócuo lá,
 * pois os stubs não têm 5º argumento; aqui CreateFile/FindFirstFileExW têm).
 *
 * Semântica Win32 implementada (escopo mínimo p/ o alvo Unity):
 * - CreateFileW/A: lookup no VFS (direto, sufixo de caminho ou basename,
 *   como o `lookupVfs` do runtime), disposições CREATE_NEW/CREATE_ALWAYS/
 *   OPEN_EXISTING/OPEN_ALWAYS/TRUNCATE_EXISTING, truncagem e criação no VFS,
 *   `ERROR_ALREADY_EXISTS` em OPEN_ALWAYS/CREATE_ALWAYS sobre existente.
 *   Diretório (prefixo de chaves do VFS, raiz ou barra final) abre como
 *   handle de diretório SOMENTE com FILE_FLAG_BACKUP_SEMANTICS; sem a flag
 *   falha com ERROR_ACCESS_DENIED; Read/Write em handle de diretório falham.
 * - ReadFile/WriteFile: `lpNumberOfBytesRead/Written` sempre escrito
 *   (inclusive 0 em falha) quando não-nulo; EOF de leitura é sucesso com
 *   0 bytes; WriteFile cresce o arquivo no VFS (zeros no buraco de seek),
 *   espelhando stdout/stderr em `__stdout.txt`/`__stderr.txt` como o runtime.
 *   Acesso negado só quando dwDesiredAccess é explicitamente só-leitura ou
 *   só-escrita (access=0 é permissivo, p/ não bloquear o guest). OVERLAPPED
 *   é ignorado (handles síncronos).
 * - SetFilePointer/SetFilePointerEx: posição REAL por handle nos três
 *   métodos (BEGIN/CURRENT/END), distância de 64 bits assinada (par
 *   low/high no x86; SetFilePointerEx no x64 lê o par RCX/RDX completo, pois
 *   a LARGE_INTEGER por valor ocupa um registrador inteiro), erro 131 em
 *   seek negativo sem mover a posição.
 * - FindFirstFileExW/FindNextFileW/FindClose: enumera o VFS deduplicado
 *   (chaves normais + aliases basename gerados pelo `mountFiles`), com
 *   entradas de subdiretório sintetizadas, glob `*`/`?` case-insensitive no
 *   basename e WIN32_FIND_DATAW completo (592 bytes, nome em +44). Sem
 *   match exato de diretório, cai para casamento tolerante (diretório por
 *   sufixo -> raiz dos dois lados -> qualquer diretório), porque a montagem
 *   pode vir plana (só basenames) ou com prefixo diferente do caminho do guest.
 * - GetFileAttributesExW/A (WIN32_FILE_ATTRIBUTE_DATA, 36 bytes),
 *   GetFileSize/GetFileSizeEx, GetCompressedFileSizeW/A (+ alias sem
 *   sufixo) = tamanho do VFS (sem compressão), FlushFileBuffers no-op de
 *   sucesso para handle válido. CloseHandle é registrado como companheiro
 *   (fecha handle deste módulo e handle de busca) — sem ele os handles
 *   abertos aqui não teriam fechamento próprio.
 */

export type LogLevelFiles = 'info' | 'warn' | 'error' | 'api' | 'ok';

type HandlerFiles = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle` (padrão unity-stubs). */
export type RegistroFiles =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerFiles): void }
  | { hle: HleRegistry };

/**
 * Superfície pública mínima do runtime. `Win32Runtime` é atribuível (todos
 * os membros são opcionais); os privados do VFS são lidos via cast interno.
 */
export interface FileHandlersRuntime {
  engine?: { addressSpace?: unknown; hle?: unknown } | null;
  log?(level: LogLevelFiles, message: string): void;
  readStringA?(ptr: number): string;
  readStringW?(ptr: number): string;
  lastErrorCode?: number;
  stdoutBytes?: number[];
  stderrBytes?: number[];
  STD_INPUT_HANDLE?: number;
  STD_OUTPUT_HANDLE?: number;
  STD_ERROR_HANDLE?: number;
}

type RegistrarInterno = (dll: string, fn: string, handler: HandlerFiles) => void;

function resolverRegistro(registry: RegistroFiles): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerFiles) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerFiles) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerFiles) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[FILES] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

// ---- ABI (adaptado de unity-stubs.ts; ver nota sobre shadow space no cabeçalho) ----

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

function lerArg(ctx: HleContext, i: number): number {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) return Number(cpu.regs[regsIdx[i]] & 0xffffffffn) >>> 0;
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const addr = (rsp + 8 + 32 + 8 * (i - 4)) >>> 0; // ret addr + shadow space de 32 bytes
      if (cpu.readU64) return Number(cpu.readU64(addr) & 0xffffffffn) >>> 0;
    } catch { /* cai para 0 abaixo */ }
    return 0;
  }
  return ctx.getArg(i) >>> 0;
}

/** Argumento de 64 bits assinado (distância do SetFilePointerEx). */
function lerArg64Assinado(ctx: HleContext, i: number): bigint {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; readU64?: (a: number) => bigint };
  const montar = (lo: number, hi: number): bigint => (BigInt(hi | 0) << 32n) + BigInt(lo >>> 0);
  if (ehX64(ctx) && cpu.regs) {
    const regsIdx = [1, 2, 8, 9];
    if (i < 4) {
      const v = cpu.regs[regsIdx[i]] & 0xffffffffffffffffn;
      return v >= 0x8000000000000000n ? v - 0x10000000000000000n : v;
    }
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const addr = (rsp + 8 + 32 + 8 * (i - 4)) >>> 0;
      if (cpu.readU64) {
        const v = cpu.readU64(addr) & 0xffffffffffffffffn;
        return v >= 0x8000000000000000n ? v - 0x10000000000000000n : v;
      }
    } catch { /* fallback pilha 32 bits abaixo */ }
    return montar(lerArg(ctx, i), lerArg(ctx, i + 1));
  }
  return montar(lerArg(ctx, i), lerArg(ctx, i + 1));
}

function definirRetorno(ctx: HleContext, valor: number, argBytes: number): void {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; rip?: bigint; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    cpu.regs[0] = BigInt(valor >>> 0) & 0xffffffffffffffffn; // RAX
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const retAddr = cpu.readU64 ? cpu.readU64(rsp) : BigInt(ctx.readU32(rsp));
      cpu.regs[4] = (cpu.regs[4] + 8n) & 0xffffffffffffffffn;
      if (cpu.rip !== undefined) cpu.rip = retAddr;
      else (cpu as unknown as { rip: bigint }).rip = retAddr;
    } catch { /* deferReturn abaixo evita ret duplicado */ }
    ctx.deferReturn();
    return;
  }
  ctx.setReturn(valor >>> 0);
  ctx.retStdcall(argBytes);
}

// ---- constantes Win32 ----
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PATH_NOT_FOUND = 3;
const ERROR_ACCESS_DENIED = 5;
const ERROR_INVALID_HANDLE = 6;
const ERROR_NO_MORE_FILES = 18;
const ERROR_FILE_EXISTS = 80;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_NEGATIVE_SEEK = 131;
const ERROR_ALREADY_EXISTS = 183;
const ERROR_INVALID_ADDRESS = 487;
const ERROR_INSUFFICIENT_BUFFER = 122;

const INVALID_HANDLE_VALUE = 0xffffffff;
const GENERIC_READ = 0x80000000;
const GENERIC_WRITE = 0x40000000;
const FILE_READ_DATA = 0x0001;
const FILE_WRITE_DATA = 0x0002;
const FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
const FILE_ATTRIBUTE_DIRECTORY = 0x10;
const FILE_ATTRIBUTE_NORMAL = 0x80;

const CREATE_NEW = 1;
const CREATE_ALWAYS = 2;
const OPEN_EXISTING = 3;
const OPEN_ALWAYS = 4;
const TRUNCATE_EXISTING = 5;

const FIND_DATAW_SIZE = 592; // WIN32_FIND_DATAW: 44 + 260*2 (nome) + 14*2 (alternativo)
const FIND_NAME_OFF = 44;
const ATTR_DATA_SIZE = 36; // WIN32_FILE_ATTRIBUTE_DATA

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const FILE_HANDLERS_ESPERADOS: string[] = [
  'KERNEL32.DLL!CreateFileW',
  'KERNEL32.DLL!CreateFileA',
  'KERNEL32.DLL!ReadFile',
  'KERNEL32.DLL!WriteFile',
  'KERNEL32.DLL!CloseHandle',
  'KERNEL32.DLL!SetFilePointer',
  'KERNEL32.DLL!SetFilePointerEx',
  'KERNEL32.DLL!FindFirstFileExW',
  'KERNEL32.DLL!FindNextFileW',
  'KERNEL32.DLL!FindClose',
  'KERNEL32.DLL!GetFileAttributesExW',
  'KERNEL32.DLL!GetFileAttributesExA',
  'KERNEL32.DLL!GetFileSize',
  'KERNEL32.DLL!GetFileSizeEx',
  'KERNEL32.DLL!GetCompressedFileSizeW',
  'KERNEL32.DLL!GetCompressedFileSizeA',
  'KERNEL32.DLL!GetCompressedFileSize',
  'KERNEL32.DLL!GetFileInformationByHandleEx',
  'KERNEL32.DLL!GetFileInformationByHandle',
  'KERNEL32.DLL!DuplicateHandle',
  'KERNEL32.DLL!CreateFileMappingW',
  'KERNEL32.DLL!CreateFileMappingA',
  'KERNEL32.DLL!MapViewOfFile',
  'KERNEL32.DLL!UnmapViewOfFile',
  'KERNEL32.DLL!FlushFileBuffers',
  'KERNEL32.DLL!GetFileAttributesW',
  'KERNEL32.DLL!GetFileAttributesA',
  'KERNEL32.DLL!CreateDirectoryW',
  'KERNEL32.DLL!CreateDirectoryA',
  'KERNEL32.DLL!DeleteFileW',
  'KERNEL32.DLL!DeleteFileA',
  'KERNEL32.DLL!CopyFileW',
  'KERNEL32.DLL!CopyFileA',
  'KERNEL32.DLL!MoveFileW',
  'KERNEL32.DLL!MoveFileA',
  'KERNEL32.DLL!MoveFileExW',
  'KERNEL32.DLL!MoveFileExA',
  'KERNEL32.DLL!GetCurrentDirectoryW',
  'KERNEL32.DLL!GetCurrentDirectoryA',
  'KERNEL32.DLL!SetCurrentDirectoryW',
  'KERNEL32.DLL!SetCurrentDirectoryA',
  'KERNEL32.DLL!GetFullPathNameW',
  'KERNEL32.DLL!GetFullPathNameA',
  'KERNEL32.DLL!GetEnvironmentVariableW',
  'KERNEL32.DLL!GetEnvironmentVariableA',
  'KERNEL32.DLL!SetEnvironmentVariableW',
  'KERNEL32.DLL!SetEnvironmentVariableA',
  'KERNEL32.DLL!ExpandEnvironmentStringsW',
  'KERNEL32.DLL!ExpandEnvironmentStringsA',
  'KERNEL32.DLL!GetEnvironmentStringsW',
  'KERNEL32.DLL!GetEnvironmentStringsA',
  'KERNEL32.DLL!FreeEnvironmentStringsW',
  'KERNEL32.DLL!FreeEnvironmentStringsA',
  'KERNEL32.DLL!GetWindowsDirectoryW',
  'KERNEL32.DLL!GetWindowsDirectoryA',
  'KERNEL32.DLL!GetSystemDirectoryW',
  'KERNEL32.DLL!GetSystemDirectoryA',
  'KERNEL32.DLL!GetTempPathW',
  'KERNEL32.DLL!GetTempPathA',
  'KERNEL32.DLL!OutputDebugStringW',
  'KERNEL32.DLL!OutputDebugStringA',
];

interface MemLike {
  readU8(addr: number): number;
  writeU8(addr: number, v: number): void;
  readU16?(addr: number): number;
  writeU16?(addr: number, v: number): void;
  readU32(addr: number): number;
  writeU32(addr: number, v: number): void;
  readBytes?(addr: number, n: number): Uint8Array;
  writeBytes?(addr: number, data: Uint8Array): void;
  readCString?(addr: number, maxLen?: number): string;
}

interface FileHandleState {
  name: string;
  /** Buffer de capacidade (>= size); escritas in-place quando cabe. */
  data: Uint8Array;
  /** Tamanho lógico (EOF) — data.length pode ser maior (capacidade). */
  size: number;
  pos: number;
  isDir?: boolean;
  access?: number;
}

interface FindState {
  entries: Array<{ name: string; isDir: boolean; size: number }>;
  idx: number;
}

/** Registra os handlers de arquivo KERNEL32 sobre o VFS do runtime. Retorna as chaves canônicas registradas. */
export function registerFileHandlers(registry: RegistroFiles, runtime: FileHandlersRuntime): string[] {
  if (!runtime || typeof runtime !== 'object') {
    throw new TypeError('[FILES] runtime obrigatório — passe a instância de Win32Runtime (ele detém o VFS montado por mountFiles).');
  }
  const registrar = resolverRegistro(registry);
  const rtAny = runtime as unknown as Record<string, any>; // privados TS do runtime (vfs/fileHandles/lookupVfs/...)

  const log = (level: LogLevelFiles, message: string): void => {
    try {
      if (typeof runtime.log === 'function') runtime.log(level, message);
      else console.warn(message);
    } catch { /* log nunca derruba o guest */ }
  };
  const setLastError = (code: number): void => {
    try {
      if (typeof rtAny.setLastError === 'function') rtAny.setLastError(code >>> 0);
      else runtime.lastErrorCode = code >>> 0;
    } catch { /* idem */ }
  };

  // Estado próprio só é usado quando o runtime não expõe os mapas (teste com runtime falso mínimo).
  const ownHandles = new Map<number, FileHandleState>();
  const findHandles = new Map<number, FindState>();
  let ownHandleSeq = 0x60000000;
  let nextFindHandle = 0x5f000001;

  const handles = (): Map<number, FileHandleState> => {
    const h = rtAny.fileHandles;
    return h instanceof Map ? (h as Map<number, FileHandleState>) : ownHandles;
  };
  const vfs = (): Map<string, Uint8Array> | null => (rtAny.vfs instanceof Map ? (rtAny.vfs as Map<string, Uint8Array>) : null);
  const vfsNames = (): Map<string, string> | null => (rtAny.vfsNames instanceof Map ? (rtAny.vfsNames as Map<string, string>) : null);

  const allocHandle = (): number => {
    try {
      if (typeof rtAny.allocHandle === 'function') {
        const h = Number(rtAny.allocHandle.call(runtime)) >>> 0;
        if (h && h !== INVALID_HANDLE_VALUE) return h;
      }
    } catch { /* cai para o contador próprio */ }
    ownHandleSeq = (ownHandleSeq + 0x10) >>> 0;
    return ownHandleSeq;
  };

  const stdHandle = (qual: 'STD_INPUT_HANDLE' | 'STD_OUTPUT_HANDLE' | 'STD_ERROR_HANDLE', padrao: number): number => {
    const v = rtAny[qual];
    return typeof v === 'number' ? v >>> 0 : padrao;
  };
  const STD_IN = stdHandle('STD_INPUT_HANDLE', 0xfffffff6);
  const STD_OUT = stdHandle('STD_OUTPUT_HANDLE', 0xfffffff5);
  const STD_ERR = stdHandle('STD_ERROR_HANDLE', 0xffffffF4);

  // ---- memória do guest ----
  function getMem(ctx: HleContext): MemLike | null {
    const c = ctx as unknown as Record<string, any>;
    if (c.mem && typeof c.mem.readU8 === 'function') return c.mem as MemLike;
    const as = (runtime.engine?.addressSpace ?? null) as MemLike | null;
    if (as && typeof as.readU8 === 'function') return as;
    if (typeof c.readU8 === 'function' && typeof c.writeU8 === 'function') return c as unknown as MemLike;
    return null;
  }
  function writeU32Out(ctx: HleContext, mem: MemLike | null, ptr: number, v: number): void {
    if (!ptr) return;
    try {
      if (mem) mem.writeU32(ptr >>> 0, v >>> 0);
      else ctx.writeU32(ptr >>> 0, v >>> 0);
    } catch { /* ponteiro de saída inválido: não derruba o guest */ }
  }
  function writeU64Out(ctx: HleContext, mem: MemLike | null, ptr: number, v: bigint): void {
    if (!ptr) return;
    writeU32Out(ctx, mem, ptr, Number(v & 0xffffffffn));
    writeU32Out(ctx, mem, (ptr + 4) >>> 0, Number((v >> 32n) & 0xffffffffn));
  }
  function writeBytesGuest(ctx: HleContext, mem: MemLike, addr: number, data: Uint8Array): void {
    if (data.length === 0) return;
    if (typeof mem.writeBytes === 'function') mem.writeBytes(addr >>> 0, data);
    else for (let i = 0; i < data.length; i++) mem.writeU8((addr + i) >>> 0, data[i]);
    void ctx;
  }
  function readBytesGuest(mem: MemLike, addr: number, n: number): Uint8Array {
    if (typeof mem.readBytes === 'function') return mem.readBytes(addr >>> 0, n);
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = mem.readU8((addr + i) >>> 0) & 0xff;
    return out;
  }
  function readStrA(ctx: HleContext, mem: MemLike | null, ptr: number): string {
    if (!ptr) return '';
    try {
      if (typeof runtime.readStringA === 'function') return runtime.readStringA(ptr);
    } catch { /* fallback abaixo */ }
    try {
      if (mem && typeof mem.readCString === 'function') return mem.readCString(ptr >>> 0, 4096);
      return ctx.readCString(ptr >>> 0, 4096);
    } catch { return ''; }
  }
  function readStrW(ctx: HleContext, mem: MemLike | null, ptr: number): string {
    if (!ptr) return '';
    try {
      if (typeof runtime.readStringW === 'function') return runtime.readStringW(ptr);
    } catch { /* fallback manual abaixo */ }
    if (!mem || typeof mem.readU16 !== 'function') return '';
    let out = '';
    for (let i = 0; i < 4096; i++) {
      const ch = mem.readU16((ptr + i * 2) >>> 0) & 0xffff;
      if (ch === 0) break;
      out += String.fromCharCode(ch);
    }
    return out;
  }

  // ---- caminhos / VFS (semântica do runtime + tolerância de montagem) ----
  function basenameDe(norm: string): string {
    const p = norm.split('/');
    return p[p.length - 1] || norm;
  }
  function dirnameDe(norm: string): string {
    const i = norm.lastIndexOf('/');
    return i >= 0 ? norm.slice(0, i) : '';
  }
  /** Normaliza como o runtime (bridge p/ `/`, minúsculo) + tira drive, `\\?\`, barras repetidas e segmentos `.`/`..`. */
  function normalizePath(raw: string): string {
    let s = (raw ?? '').trim().replace(/\\/g, '/');
    s = s.replace(/^\/\/\?\/+/, '').replace(/^[a-zA-Z]:\//, '').replace(/^[a-zA-Z]:$/, '');
    s = s.replace(/^\/+/, '').replace(/\/{2,}/g, '/');
    const partes: string[] = [];
    for (const seg of s.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') { partes.pop(); continue; }
      partes.push(seg);
    }
    return partes.join('/').toLowerCase();
  }
  function runtimeNormalize(raw: string): string {
    try {
      if (typeof rtAny.normalizeVfsPath === 'function') return String(rtAny.normalizeVfsPath.call(runtime, raw));
    } catch { /* segue com normalizePath */ }
    return normalizePath(raw);
  }
  interface LookupHit { name: string; data: Uint8Array; key: string }
  function lookupArquivo(rawPath: string): LookupHit | null {
    const m = vfs();
    try {
      if (typeof rtAny.lookupVfs === 'function') {
        const r = rtAny.lookupVfs.call(runtime, rawPath);
        if (r && r.data instanceof Uint8Array) {
          return { name: String(r.name ?? rawPath), data: r.data as Uint8Array, key: runtimeNormalize(String(r.name ?? rawPath)) };
        }
      }
    } catch { /* lookup próprio abaixo */ }
    if (!m) return null;
    const norm = normalizePath(rawPath);
    if (!norm) return null;
    const nomes = vfsNames();
    const direto = m.get(norm);
    if (direto) return { name: nomes?.get(norm) ?? norm, data: direto, key: norm };
    for (const k of m.keys()) {
      if (norm.endsWith('/' + k)) return { name: nomes?.get(k) ?? k, data: m.get(k)!, key: k };
    }
    const base = basenameDe(norm);
    const porBase = m.get(base);
    if (porBase) return { name: nomes?.get(base) ?? base, data: porBase, key: base };
    return null;
  }
  function existeDiretorio(rawPath: string): boolean {
    const norm = normalizePath(rawPath);
    if (!norm) return true; // raiz
    const m = vfs();
    if (!m) return false;
    const prefixos = new Set<string>();
    for (const k of m.keys()) {
      const segs = k.split('/');
      let acc = '';
      for (let i = 0; i < segs.length - 1; i++) {
        acc = acc ? acc + '/' + segs[i] : segs[i];
        if (acc) prefixos.add(acc);
      }
    }
    if (prefixos.has(norm)) return true;
    // Tolerante (como o fallback basename do lookupVfs): o guest pode prefixar
    // o caminho montado (drive/pasta do jogo), ex. "game/<pasta>_Data".
    const segs = norm.split('/');
    for (let i = 1; i < segs.length; i++) {
      if (prefixos.has(segs.slice(i).join('/'))) return true;
    }
    return false;
  }
  function erroNaoEncontrado(rawPath: string): number {
    const dir = dirnameDe(normalizePath(rawPath));
    return dir && !existeDiretorio(dir) ? ERROR_PATH_NOT_FOUND : ERROR_FILE_NOT_FOUND;
  }
  function storeInVfs(displayName: string, data: Uint8Array, keyHint?: string): void {
    const m = vfs();
    if (!m) return;
    const nomes = vfsNames();
    const key = keyHint || runtimeNormalize(displayName);
    // Quota de entradas escritas pelo guest (montados não contam: entram por mountFiles).
    if (key && !m.has(key) && m.size >= 8192) {
      throw new Error(`VFS do guest: limite de 8192 entradas excedido ao gravar "${displayName}"`);
    }
    if (key) {
      m.set(key, data);
      nomes?.set(key, displayName);
      // Persistência do guest: marca sujo p/ snapshot delta (runtime.snapshotGuestVfs).
      (rtAny.guestVfsDirty as Set<string> | undefined)?.add(key);
      (rtAny.guestVfsDeleted as Set<string> | undefined)?.delete(key);
      const base = basenameDe(key);
      if (base && base !== key) {
        m.set(base, data);
        nomes?.set(base, displayName);
      }
    }
  }
  /** Entradas lógicas do VFS (deduplica chave cheia + alias basename do mountFiles). */
  function entradasLogicas(): Array<{ norm: string; display: string; data: Uint8Array }> {
    const m = vfs();
    if (!m) return [];
    const nomes = vfsNames();
    const porNorm = new Map<string, { norm: string; display: string; data: Uint8Array }>();
    for (const [k, data] of m) {
      const display = nomes?.get(k) ?? k;
      const full = normalizePath(display) || k;
      if (!porNorm.has(full)) porNorm.set(full, { norm: full, display, data });
    }
    // Sem vfsNames, um alias basename puro pode sobrar: descarta-o se há chave cheia de mesmo basename.
    const chaves = [...porNorm.keys()];
    return chaves
      .filter((k) => k.includes('/') || !chaves.some((o) => o !== k && basenameDe(o) === k))
      .map((k) => porNorm.get(k)!);
  }

  function filetimeAgora(): bigint {
    return (BigInt(Date.now()) + 11644473600000n) * 10000n;
  }
  function escreverTemposETamanho(ctx: HleContext, mem: MemLike, base: number, size: number): void {
    const ft = filetimeAgora();
    writeU64Out(ctx, mem, (base + 4) >>> 0, ft);
    writeU64Out(ctx, mem, (base + 12) >>> 0, ft);
    writeU64Out(ctx, mem, (base + 20) >>> 0, ft);
    writeU32Out(ctx, mem, (base + 28) >>> 0, Math.floor(size / 0x100000000) >>> 0);
    writeU32Out(ctx, mem, (base + 32) >>> 0, size >>> 0);
  }

  // ---- embrulho padrão: erro interno vira retorno de falha + log error, nunca lança p/ o guest ----
  function envolver(failRet: number, argBytes: number, corpo: (ctx: HleContext) => number): HandlerFiles {
    return (ctx) => {
      let ret = failRet;
      try {
        ret = corpo(ctx) >>> 0;
      } catch (erro) {
        setLastError(ERROR_INVALID_PARAMETER);
        log('error', `[FILES] handler falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno ${failRet >>> 0}`);
      }
      try { definirRetorno(ctx, ret, argBytes); } catch { /* retorno manual falhou: nada mais a fazer */ }
    };
  }
  const reg = (fn: string, failRet: number, argBytes: number, corpo: (ctx: HleContext) => number): void => {
    registrar('KERNEL32.DLL', fn, envolver(failRet, argBytes, corpo));
  };

  const podeLer = (access: number | undefined): boolean =>
    access === undefined || access === 0 || (access & GENERIC_READ) !== 0 || (access & FILE_READ_DATA) !== 0;
  const podeEscrever = (access: number | undefined): boolean =>
    access === undefined || access === 0 || (access & GENERIC_WRITE) !== 0 || (access & FILE_WRITE_DATA) !== 0;

  // ---------------- CreateFileW/A ----------------
  const criarArquivo = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const nomePtr = lerArg(ctx, 0);
    const name = wide ? readStrW(ctx, mem, nomePtr) : readStrA(ctx, mem, nomePtr);
    const access = lerArg(ctx, 1);
    const dispositionRaw = lerArg(ctx, 4);
    const disposition = dispositionRaw === 0 ? OPEN_EXISTING : dispositionRaw; // 0 é inválido no Win32; permissivo
    const flags = lerArg(ctx, 5);
    const tag = wide ? 'CreateFileW' : 'CreateFileA';
    if (!name || !name.trim()) {
      setLastError(ERROR_FILE_NOT_FOUND);
      log('warn', `[KERNEL32] ${tag}("") -> INVALID_HANDLE_VALUE`);
      return INVALID_HANDLE_VALUE;
    }
    const found = lookupArquivo(name);
    const backupSemantics = (flags & FILE_FLAG_BACKUP_SEMANTICS) !== 0;
    const bitDiretorio = (flags & FILE_ATTRIBUTE_DIRECTORY) !== 0;
    const barraFinal = /[\\/]\s*$/.test(name);
    const ehDirDoVfs = !found && existeDiretorio(name);

    if (found) {
      if (disposition === CREATE_NEW) {
        setLastError(ERROR_FILE_EXISTS);
        log('warn', `[KERNEL32] ${tag}("${name}", CREATE_NEW) -> INVALID_HANDLE_VALUE (já existe)`);
        return INVALID_HANDLE_VALUE;
      }
      const truncar = disposition === CREATE_ALWAYS || disposition === TRUNCATE_EXISTING;
      if (truncar && access !== 0 && !podeEscrever(access)) {
        setLastError(ERROR_ACCESS_DENIED);
        log('warn', `[KERNEL32] ${tag}("${name}") truncar sem acesso de escrita -> INVALID_HANDLE_VALUE`);
        return INVALID_HANDLE_VALUE;
      }
      const data = truncar ? new Uint8Array(0) : found.data;
      if (truncar) storeInVfs(found.name, data, found.key);
      const handle = allocHandle();
      handles().set(handle, { name: found.name, data, size: data.length, pos: 0, access });
      // OPEN_ALWAYS/CREATE_ALWAYS sobre existente sinalizam ERROR_ALREADY_EXISTS (semântica Win32).
      setLastError(disposition === OPEN_ALWAYS || disposition === CREATE_ALWAYS ? ERROR_ALREADY_EXISTS : 0);
      log('api', `[KERNEL32] ${tag}("${name}") -> ${handle >>> 0} (${data.length} bytes)`);
      return handle;
    }

    if (ehDirDoVfs || barraFinal || bitDiretorio) {
      if (!ehDirDoVfs) {
        const erro = erroNaoEncontrado(name);
        setLastError(erro);
        log('warn', `[KERNEL32] ${tag}("${name}") -> INVALID_HANDLE_VALUE (diretório não encontrado, erro ${erro})`);
        return INVALID_HANDLE_VALUE;
      }
      if (disposition === CREATE_NEW) {
        setLastError(ERROR_FILE_EXISTS);
        return INVALID_HANDLE_VALUE;
      }
      if (disposition === CREATE_ALWAYS || disposition === TRUNCATE_EXISTING) {
        setLastError(ERROR_ACCESS_DENIED);
        log('warn', `[KERNEL32] ${tag}("${name}") CREATE_ALWAYS/TRUNCATE em diretório -> INVALID_HANDLE_VALUE`);
        return INVALID_HANDLE_VALUE;
      }
      if (!backupSemantics) {
        setLastError(ERROR_ACCESS_DENIED);
        log('warn', `[KERNEL32] ${tag}("${name}") diretório sem FILE_FLAG_BACKUP_SEMANTICS -> INVALID_HANDLE_VALUE`);
        return INVALID_HANDLE_VALUE;
      }
      const handle = allocHandle();
      handles().set(handle, { name: name.trim(), data: new Uint8Array(0), size: 0, pos: 0, isDir: true, access });
      setLastError(0);
      log('api', `[KERNEL32] ${tag}("${name}") -> ${handle >>> 0} (diretório)`);
      return handle;
    }

    if (disposition === OPEN_EXISTING || disposition === TRUNCATE_EXISTING) {
      const erro = erroNaoEncontrado(name);
      setLastError(erro);
      log('warn', `[KERNEL32] ${tag}("${name}") -> INVALID_HANDLE_VALUE (erro ${erro})`);
      return INVALID_HANDLE_VALUE;
    }
    // CREATE_NEW / CREATE_ALWAYS / OPEN_ALWAYS: cria vazio no VFS.
    const display = name.trim();
    const data = new Uint8Array(0);
    storeInVfs(display, data);
    const handle = allocHandle();
    handles().set(handle, { name: display, data, size: 0, pos: 0, access });
    setLastError(0);
    log('api', `[KERNEL32] ${tag}("${name}") -> ${handle >>> 0} (criado no VFS)`);
    return handle;
  };
  reg('CreateFileW', INVALID_HANDLE_VALUE, 28, criarArquivo(true));
  reg('CreateFileA', INVALID_HANDLE_VALUE, 28, criarArquivo(false));

  // ---------------- ReadFile / WriteFile ----------------
  reg('ReadFile', 0, 20, (ctx) => {
    const mem = getMem(ctx);
    const hFile = lerArg(ctx, 0);
    const buf = lerArg(ctx, 1);
    const nToRead = lerArg(ctx, 2);
    const lpRead = lerArg(ctx, 3);
    const falhar = (code: number): number => { writeU32Out(ctx, mem, lpRead, 0); setLastError(code); return 0; };
    if (!mem) return falhar(ERROR_INVALID_PARAMETER);
    if (hFile === STD_IN || hFile === STD_OUT || hFile === STD_ERR) {
      writeU32Out(ctx, mem, lpRead, 0); // EOF imediato (sem console no VFS)
      setLastError(0);
      return 1;
    }
    const fh = handles().get(hFile);
    if (!fh) return falhar(ERROR_INVALID_HANDLE);
    if (fh.isDir) return falhar(ERROR_ACCESS_DENIED);
    if (!podeLer(fh.access)) return falhar(ERROR_ACCESS_DENIED);
    if (nToRead > 0 && !buf) return falhar(ERROR_INVALID_PARAMETER);
    const avail = Math.max(0, fh.size - fh.pos);
    const n = Math.min(nToRead, avail);
    try {
      if (n > 0) writeBytesGuest(ctx, mem, buf, fh.data.subarray(fh.pos, fh.pos + n));
    } catch {
      return falhar(ERROR_INVALID_ADDRESS);
    }
    fh.pos += n;
    writeU32Out(ctx, mem, lpRead, n);
    setLastError(0);
    log('api', `[KERNEL32] ReadFile(${hFile >>> 0}, ${nToRead}) -> ${n} bytes`);
    return 1;
  });

  reg('WriteFile', 0, 20, (ctx) => {
    const mem = getMem(ctx);
    const hFile = lerArg(ctx, 0);
    const buf = lerArg(ctx, 1);
    const nToWrite = lerArg(ctx, 2);
    const lpWritten = lerArg(ctx, 3);
    const falhar = (code: number): number => { writeU32Out(ctx, mem, lpWritten, 0); setLastError(code); return 0; };
    if (!mem) return falhar(ERROR_INVALID_PARAMETER);
    const isStdOut = hFile === STD_OUT;
    const isStdErr = hFile === STD_ERR;
    if (isStdOut || isStdErr || hFile === STD_IN) {
      if (nToWrite > 0 && !buf) return falhar(ERROR_INVALID_PARAMETER);
      let bytes: Uint8Array;
      try { bytes = nToWrite > 0 ? readBytesGuest(mem, buf, nToWrite) : new Uint8Array(0); }
      catch { return falhar(ERROR_INVALID_ADDRESS); }
      const alvo = isStdErr ? runtime.stderrBytes : runtime.stdoutBytes;
      if (Array.isArray(alvo)) {
        // Sem storeInVfs a cada escrita: copiar o buffer inteiro por chamada
        // tornava a saída verbosa O(n^2). O buffer do runtime acumula tudo.
        for (const b of bytes) alvo.push(b);
      }
      let texto = '';
      for (const b of bytes) texto += (b >= 0x20 && b < 0x7f) || b === 10 || b === 13 || b === 9 ? String.fromCharCode(b) : '.';
      writeU32Out(ctx, mem, lpWritten, nToWrite);
      setLastError(0);
      log('api', `[KERNEL32] WriteFile(${hFile >>> 0}, ${nToWrite}) -> ${JSON.stringify(texto).slice(0, 120)}`);
      return 1;
    }
    const fh = handles().get(hFile);
    if (!fh) return falhar(ERROR_INVALID_HANDLE);
    if (fh.isDir) return falhar(ERROR_ACCESS_DENIED);
    if (!podeEscrever(fh.access)) return falhar(ERROR_ACCESS_DENIED);
    if (nToWrite > 0 && !buf) return falhar(ERROR_INVALID_PARAMETER);
    let bytes: Uint8Array;
    try { bytes = nToWrite > 0 ? readBytesGuest(mem, buf, nToWrite) : new Uint8Array(0); }
    catch { return falhar(ERROR_INVALID_ADDRESS); }
    // Capacidade separada do tamanho lógico: escrita in-place quando cabe;
    // crescimento amortizado (dobra) só quando estende o arquivo. Antes, toda
    // escrita realocava e copiava o arquivo inteiro — O(n^2) para o guest que
    // escreve caches/logs em blocos pequenos (travamento observado ~3M steps).
    const need = fh.pos + bytes.length;
    if (need > fh.data.length) {
      const newCap = Math.max(need, fh.data.length * 2, 64);
      const out = new Uint8Array(newCap);
      out.set(fh.data.subarray(0, fh.size), 0);
      fh.data = out;
    }
    fh.data.set(bytes, fh.pos);
    fh.size = Math.max(fh.size, need);
    fh.pos = need;
    storeInVfs(fh.name, fh.data.subarray(0, fh.size));
    writeU32Out(ctx, mem, lpWritten, bytes.length);
    setLastError(0);
    log('api', `[KERNEL32] WriteFile(${hFile >>> 0}, ${bytes.length}) -> vfs:${fh.name}`);
    return 1;
  });

  // ---------------- SetFilePointer(Ex) ----------------
  const aplicarSeek = (fh: FileHandleState, dist: bigint, method: number): bigint | null => {
    let base: bigint;
    if (method === 0) base = 0n;
    else if (method === 1) base = BigInt(fh.pos);
    else if (method === 2) base = BigInt(fh.size);
    else return null;
    const novo = base + dist;
    if (novo < 0n) return null;
    fh.pos = Number(novo);
    return novo;
  };

  reg('SetFilePointer', INVALID_HANDLE_VALUE, 16, (ctx) => {
    const mem = getMem(ctx);
    const h = lerArg(ctx, 0);
    const distLo = lerArg(ctx, 1);
    const lpHigh = lerArg(ctx, 2);
    const method = lerArg(ctx, 3);
    const fh = handles().get(h);
    if (!fh) { setLastError(ERROR_INVALID_HANDLE); return INVALID_HANDLE_VALUE; }
    if (fh.isDir) { setLastError(ERROR_ACCESS_DENIED); return INVALID_HANDLE_VALUE; }
    let dist: bigint;
    if (lpHigh) {
      if (!mem) { setLastError(ERROR_INVALID_PARAMETER); return INVALID_HANDLE_VALUE; }
      let hi: number;
      try { hi = mem.readU32(lpHigh >>> 0) | 0; } catch { setLastError(ERROR_INVALID_ADDRESS); return INVALID_HANDLE_VALUE; }
      dist = (BigInt(hi) << 32n) + BigInt(distLo >>> 0);
    } else {
      dist = BigInt(distLo | 0);
    }
    const novo = aplicarSeek(fh, dist, method);
    if (novo === null) {
      setLastError(method > 2 ? ERROR_INVALID_PARAMETER : ERROR_NEGATIVE_SEEK);
      return INVALID_HANDLE_VALUE;
    }
    if (lpHigh) writeU32Out(ctx, mem, lpHigh, Number((novo >> 32n) & 0xffffffffn));
    setLastError(0);
    log('api', `[KERNEL32] SetFilePointer(${h >>> 0}, method=${method}) -> pos=${fh.pos}`);
    return Number(novo & 0xffffffffn) >>> 0;
  });

  reg('SetFilePointerEx', 0, 20, (ctx) => {
    const mem = getMem(ctx);
    const x64 = ehX64(ctx);
    const h = lerArg(ctx, 0);
    const dist = lerArg64Assinado(ctx, 1);
    const lpNew = x64 ? lerArg(ctx, 2) : lerArg(ctx, 3); // x86: LARGE_INTEGER ocupa 2 slots (args 1 e 2)
    const method = x64 ? lerArg(ctx, 3) : lerArg(ctx, 4);
    const fh = handles().get(h);
    if (!fh) { setLastError(ERROR_INVALID_HANDLE); return 0; }
    if (fh.isDir) { setLastError(ERROR_ACCESS_DENIED); return 0; }
    if (!lpNew) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    const novo = aplicarSeek(fh, dist, method);
    if (novo === null) {
      setLastError(method > 2 ? ERROR_INVALID_PARAMETER : ERROR_NEGATIVE_SEEK);
      return 0;
    }
    writeU64Out(ctx, mem, lpNew, novo);
    setLastError(0);
    log('api', `[KERNEL32] SetFilePointerEx(${h >>> 0}, method=${method}) -> pos=${fh.pos}`);
    return 1;
  });

  // ---------------- FindFirstFileExW / FindNextFileW / FindClose ----------------
  function globRegex(padraoBase: string): RegExp {
    let out = '';
    for (const ch of padraoBase) {
      if (ch === '*') out += '.*';
      else if (ch === '?') out += '.';
      else out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp('^' + out + '$', 'i');
  }
  function enumerarParaPadrao(padraoRaw: string, soDiretorios: boolean): FindState['entries'] {
    const padrao = normalizePath(padraoRaw);
    const dirPadrao = dirnameDe(padrao);
    const basePadrao = basenameDe(padrao);
    const rx = globRegex(basePadrao);
    const temWildcard = basePadrao.includes('*') || basePadrao.includes('?');

    interface Cand { norm: string; name: string; isDir: boolean; size: number }
    const cands: Cand[] = [];
    const dirsVistos = new Set<string>();
    for (const e of entradasLogicas()) {
      const nomeVista = (e.display.split(/[\\/]/).pop() || '').trim();
      cands.push({ norm: e.norm, name: nomeVista || basenameDe(e.norm), isDir: false, size: e.data.length });
      // Subdiretórios sintetizados a partir dos prefixos do caminho montado
      // (nome de exibição com a caixa original, via nome montado em vfsNames).
      let acc = '';
      const segs = e.norm.split('/');
      const segsDisp = e.display.replace(/\\/g, '/').split('/').filter((s) => s.length > 0);
      for (let i = 0; i < segs.length - 1; i++) {
        acc = acc ? acc + '/' + segs[i] : segs[i];
        if (acc && !dirsVistos.has(acc)) {
          dirsVistos.add(acc);
          cands.push({ norm: acc, name: segsDisp[i] ?? segs[i], isDir: true, size: 0 });
        }
      }
    }
    const lista = soDiretorios ? cands.filter((c) => c.isDir) : cands;
    const casaBase = (c: Cand): boolean => rx.test(c.name.toLowerCase());
    const sufixoSeEncaixa = (a: string, b: string): boolean =>
      !!a && !!b && (a.endsWith('/' + b) || b.endsWith('/' + a));
    const tiers: Cand[][] = [[], [], [], []];
    for (const c of lista) {
      const dirC = dirnameDe(c.norm);
      const literalDir = !temWildcard && c.norm === padrao;
      if (literalDir || (dirC === dirPadrao && casaBase(c))) tiers[0].push(c);
      else if (sufixoSeEncaixa(dirC, dirPadrao) && casaBase(c)) tiers[1].push(c);
      else if ((dirC === '' || dirPadrao === '') && casaBase(c)) tiers[2].push(c);
      else if (casaBase(c)) tiers[3].push(c); // tolerante: qualquer diretório (montagem plana/divergente)
    }
    const escolhidos = tiers.find((t) => t.length > 0) ?? [];
    // Deduplica por nome de exibição (arquivo e diretório homônimos no mesmo nível não coexistem).
    const vistos = new Set<string>();
    const out: FindState['entries'] = [];
    for (const c of [...escolhidos].sort((a, b) => a.norm.localeCompare(b.norm))) {
      if (vistos.has(c.norm)) continue;
      vistos.add(c.norm);
      out.push({ name: c.name, isDir: c.isDir, size: c.size });
    }
    return out;
  }
  function escreverFindData(ctx: HleContext, mem: MemLike, ptr: number, e: FindState['entries'][number]): void {
    writeBytesGuest(ctx, mem, ptr, new Uint8Array(FIND_DATAW_SIZE));
    writeU32Out(ctx, mem, ptr, e.isDir ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL);
    escreverTemposETamanho(ctx, mem, ptr, e.isDir ? 0 : e.size);
    const nome = e.name.slice(0, 259);
    for (let i = 0; i < nome.length; i++) {
      if (typeof mem.writeU16 === 'function') mem.writeU16((ptr + FIND_NAME_OFF + i * 2) >>> 0, nome.charCodeAt(i) & 0xffff);
    }
  }

  reg('FindFirstFileExW', INVALID_HANDLE_VALUE, 24, (ctx) => {
    const mem = getMem(ctx);
    const patPtr = lerArg(ctx, 0);
    // arg1 = fInfoLevel (Standard/Basic têm o mesmo WIN32_FIND_DATAW aqui)
    const dataPtr = lerArg(ctx, 2);
    const searchOp = lerArg(ctx, 3); // 1 = FindExSearchLimitToDirectories
    if (!mem) { setLastError(ERROR_INVALID_PARAMETER); return INVALID_HANDLE_VALUE; }
    const padrao = readStrW(ctx, mem, patPtr);
    if (!padrao || !dataPtr) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', '[KERNEL32] FindFirstFileExW(padrão/dados nulo) -> INVALID_HANDLE_VALUE');
      return INVALID_HANDLE_VALUE;
    }
    const entries = enumerarParaPadrao(padrao, searchOp === 1);
    if (entries.length === 0) {
      const erro = erroNaoEncontrado(padrao);
      setLastError(erro);
      log('warn', `[KERNEL32] FindFirstFileExW("${padrao}") -> INVALID_HANDLE_VALUE (erro ${erro})`);
      return INVALID_HANDLE_VALUE;
    }
    const handle = nextFindHandle;
    nextFindHandle = (nextFindHandle + 0x10) >>> 0;
    findHandles.set(handle, { entries, idx: 0 });
    try { escreverFindData(ctx, mem, dataPtr, entries[0]); }
    catch { findHandles.delete(handle); setLastError(ERROR_INVALID_ADDRESS); return INVALID_HANDLE_VALUE; }
    setLastError(0);
    log('api', `[KERNEL32] FindFirstFileExW("${padrao}") -> ${handle >>> 0} (${entries.length} entradas, 1ª: ${entries[0].name})`);
    return handle;
  });

  reg('FindNextFileW', 0, 8, (ctx) => {
    const mem = getMem(ctx);
    const h = lerArg(ctx, 0);
    const dataPtr = lerArg(ctx, 1);
    const st = findHandles.get(h);
    if (!st) { setLastError(ERROR_INVALID_HANDLE); return 0; }
    if (!mem || !dataPtr) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    st.idx++;
    if (st.idx >= st.entries.length) {
      setLastError(ERROR_NO_MORE_FILES);
      log('api', `[KERNEL32] FindNextFileW(${h >>> 0}) -> FALSE (sem mais arquivos)`);
      return 0;
    }
    try { escreverFindData(ctx, mem, dataPtr, st.entries[st.idx]); }
    catch { setLastError(ERROR_INVALID_ADDRESS); return 0; }
    setLastError(0);
    log('api', `[KERNEL32] FindNextFileW(${h >>> 0}) -> ${st.entries[st.idx].name}`);
    return 1;
  });

  reg('FindClose', 0, 4, (ctx) => {
    const h = lerArg(ctx, 0);
    if (findHandles.delete(h)) {
      setLastError(0);
      log('api', `[KERNEL32] FindClose(${h >>> 0}) -> TRUE`);
      return 1;
    }
    setLastError(ERROR_INVALID_HANDLE);
    log('warn', `[KERNEL32] FindClose(${h >>> 0}) -> FALSE (handle inválido)`);
    return 0;
  });

  // ---------------- GetFileAttributesExW/A ----------------
  const atributos = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const namePtr = lerArg(ctx, 0);
    const infoPtr = lerArg(ctx, 2);
    const tag = wide ? 'GetFileAttributesExW' : 'GetFileAttributesExA';
    if (!mem || !infoPtr) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    const name = wide ? readStrW(ctx, mem, namePtr) : readStrA(ctx, mem, namePtr);
    if (!name) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    const found = lookupArquivo(name);
    const isDir = !found && existeDiretorio(name);
    if (!found && !isDir) {
      const erro = erroNaoEncontrado(name);
      setLastError(erro);
      log('warn', `[KERNEL32] ${tag}("${name}") -> FALSE (erro ${erro})`);
      return 0;
    }
    try {
      writeBytesGuest(ctx, mem, infoPtr, new Uint8Array(ATTR_DATA_SIZE));
      writeU32Out(ctx, mem, infoPtr, isDir ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL);
      escreverTemposETamanho(ctx, mem, infoPtr, found ? found.data.length : 0);
    } catch {
      setLastError(ERROR_INVALID_ADDRESS);
      return 0;
    }
    setLastError(0);
    log('api', `[KERNEL32] ${tag}("${name}") -> TRUE (attrs=0x${(isDir ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL).toString(16)})`);
    return 1;
  };
  reg('GetFileAttributesExW', 0, 12, atributos(true));
  reg('GetFileAttributesExA', 0, 12, atributos(false));

  // ---------------- GetFileSize / GetFileSizeEx / GetCompressedFileSize ----------------
  reg('GetFileSize', INVALID_HANDLE_VALUE, 8, (ctx) => {
    const mem = getMem(ctx);
    const h = lerArg(ctx, 0);
    const lpHigh = lerArg(ctx, 1);
    const fh = handles().get(h);
    if (!fh) { setLastError(ERROR_INVALID_HANDLE); return INVALID_HANDLE_VALUE; }
    if (fh.isDir) { setLastError(ERROR_ACCESS_DENIED); return INVALID_HANDLE_VALUE; }
    if (lpHigh) writeU32Out(ctx, mem, lpHigh, Math.floor(fh.size / 0x100000000) >>> 0);
    setLastError(0);
    return fh.size >>> 0;
  });

  reg('GetFileSizeEx', 0, 8, (ctx) => {
    const mem = getMem(ctx);
    const h = lerArg(ctx, 0);
    const lpSize = lerArg(ctx, 1);
    if (!lpSize) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    const fh = handles().get(h);
    if (!fh) { setLastError(ERROR_INVALID_HANDLE); return 0; }
    if (fh.isDir) { setLastError(ERROR_ACCESS_DENIED); return 0; }
    writeU64Out(ctx, mem, lpSize, BigInt(fh.size));
    setLastError(0);
    return 1;
  });

  const comprimido = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const namePtr = lerArg(ctx, 0);
    const lpHigh = lerArg(ctx, 1);
    const tag = wide ? 'GetCompressedFileSizeW' : 'GetCompressedFileSizeA';
    const name = wide ? readStrW(ctx, mem, namePtr) : readStrA(ctx, mem, namePtr);
    if (!name) { setLastError(ERROR_INVALID_PARAMETER); return INVALID_HANDLE_VALUE; }
    const found = lookupArquivo(name);
    if (!found && existeDiretorio(name)) { setLastError(ERROR_ACCESS_DENIED); return INVALID_HANDLE_VALUE; }
    if (!found) {
      const erro = erroNaoEncontrado(name);
      setLastError(erro);
      log('warn', `[KERNEL32] ${tag}("${name}") -> INVALID_FILE_SIZE (erro ${erro})`);
      return INVALID_HANDLE_VALUE;
    }
    if (lpHigh) writeU32Out(ctx, mem, lpHigh, Math.floor(found.data.length / 0x100000000) >>> 0);
    setLastError(0);
    log('api', `[KERNEL32] ${tag}("${name}") -> ${found.data.length} (sem compressão no VFS)`);
    return found.data.length >>> 0;
  };
  reg('GetCompressedFileSizeW', INVALID_HANDLE_VALUE, 8, comprimido(true));
  reg('GetCompressedFileSizeA', INVALID_HANDLE_VALUE, 8, comprimido(false));
  reg('GetCompressedFileSize', INVALID_HANDLE_VALUE, 8, comprimido(true)); // alias sem sufixo (chamadas legadas/testes)

  // ---------------- GetFileInformationByHandleEx / ByHandle ----------------
  // Evidência FNAF: IL2CPP abre global-metadata.dat e consulta
  // GetFileInformationByHandleEx p/ tamanho; sem handler retornava FALSE e a
  // init abortava (teardown + ExitProcess(1)).
  reg('GetFileInformationByHandleEx', 0, 16, (ctx) => {
    const mem = getMem(ctx);
    if (!mem) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    const h = lerArg(ctx, 0);
    const cls = lerArg(ctx, 1);
    const infoPtr = lerArg(ctx, 2);
    const bufSize = lerArg(ctx, 3);
    const fh = handles().get(h);
    if (!fh) { setLastError(ERROR_INVALID_HANDLE); return 0; }
    if (!infoPtr) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    const size = fh.isDir ? 0 : fh.size;
    const ft = filetimeAgora();
    try {
      if (cls === 0) { // FileBasicInfo (36B): 4x FILETIME + FileAttributes
        if (bufSize < 36) { setLastError(ERROR_INSUFFICIENT_BUFFER); return 0; }
        writeU64Out(ctx, mem, infoPtr, ft);
        writeU64Out(ctx, mem, (infoPtr + 8) >>> 0, ft);
        writeU64Out(ctx, mem, (infoPtr + 16) >>> 0, ft);
        writeU64Out(ctx, mem, (infoPtr + 24) >>> 0, ft);
        writeU32Out(ctx, mem, (infoPtr + 32) >>> 0, fh.isDir ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL);
      } else if (cls === 1) { // FileStandardInfo (24B): EndOfFile, AllocationSize, DeletePending, Directory
        if (bufSize < 24) { setLastError(ERROR_INSUFFICIENT_BUFFER); return 0; }
        writeU64Out(ctx, mem, infoPtr, BigInt(size));
        writeU64Out(ctx, mem, (infoPtr + 8) >>> 0, BigInt(size));
        writeBytesGuest(ctx, mem, (infoPtr + 16) >>> 0, new Uint8Array(8));
      } else if (cls === 2) { // FileIdInfo (20B): VolumeSerialNumber + FileId(16B)
        if (bufSize < 20) { setLastError(ERROR_INSUFFICIENT_BUFFER); return 0; }
        writeU32Out(ctx, mem, infoPtr, 1);
        writeBytesGuest(ctx, mem, (infoPtr + 4) >>> 0, new Uint8Array(16));
      } else {
        setLastError(ERROR_INVALID_PARAMETER);
        log('warn', `[KERNEL32] GetFileInformationByHandleEx classe ${cls} não suportada -> FALSE`);
        return 0;
      }
    } catch {
      setLastError(ERROR_INVALID_ADDRESS);
      return 0;
    }
    setLastError(0);
    log('api', `[KERNEL32] GetFileInformationByHandleEx(handle=${h >>> 0}, class=${cls}) -> TRUE (size=${size})`);
    return 1;
  });

  reg('GetFileInformationByHandle', 0, 8, (ctx) => {
    const mem = getMem(ctx);
    if (!mem) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    const h = lerArg(ctx, 0);
    const infoPtr = lerArg(ctx, 1);
    const fh = handles().get(h);
    if (!fh) { setLastError(ERROR_INVALID_HANDLE); return 0; }
    if (!infoPtr) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    const size = fh.isDir ? 0 : fh.size;
    try {
      const ft = filetimeAgora();
      writeBytesGuest(ctx, mem, infoPtr, new Uint8Array(52));
      writeU32Out(ctx, mem, infoPtr, fh.isDir ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL);
      writeU64Out(ctx, mem, (infoPtr + 4) >>> 0, ft);
      writeU64Out(ctx, mem, (infoPtr + 12) >>> 0, ft);
      writeU64Out(ctx, mem, (infoPtr + 20) >>> 0, ft);
      writeU32Out(ctx, mem, (infoPtr + 28) >>> 0, 1); // VolumeSerialNumber
      writeU32Out(ctx, mem, (infoPtr + 32) >>> 0, Math.floor(size / 0x100000000) >>> 0);
      writeU32Out(ctx, mem, (infoPtr + 36) >>> 0, size >>> 0);
      writeU32Out(ctx, mem, (infoPtr + 40) >>> 0, 1); // NumberOfLinks
    } catch {
      setLastError(ERROR_INVALID_ADDRESS);
      return 0;
    }
    setLastError(0);
    log('api', `[KERNEL32] GetFileInformationByHandle(handle=${h >>> 0}) -> TRUE (size=${size})`);
    return 1;
  });

  // ---------------- DuplicateHandle ----------------
  const processHandlesDuplicados = new Set<number>();
  reg('DuplicateHandle', 0, 24, (ctx) => {
    const mem = getMem(ctx);
    const hSrc = lerArg(ctx, 1);
    const lpTarget = lerArg(ctx, 3);
    if (!lpTarget) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    const fh = handles().get(hSrc);
    if (fh) {
      const nh = allocHandle();
      handles().set(nh, fh); // mesmo objeto: posição compartilhada, como no Windows
      writeU32Out(ctx, mem, lpTarget, nh);
      setLastError(0);
      log('api', `[KERNEL32] DuplicateHandle(${hSrc >>> 0}) -> novo handle ${nh} (arquivo VFS compartilhado)`);
      return 1;
    }
    if (hSrc === 0xffffffff || hSrc === 0xfffffffe) { // pseudo-handles de processo/thread atual
      const nh = allocHandle();
      processHandlesDuplicados.add(nh);
      writeU32Out(ctx, mem, lpTarget, nh);
      setLastError(0);
      log('api', `[KERNEL32] DuplicateHandle(pseudo=0x${hSrc.toString(16)}) -> novo handle ${nh}`);
      return 1;
    }
    setLastError(ERROR_INVALID_HANDLE);
    log('warn', `[KERNEL32] DuplicateHandle(${hSrc >>> 0}) -> FALSE (handle inválido)`);
    return 0;
  });

  // ---------------- CreateFileMappingW/A + MapViewOfFile/UnmapViewOfFile ----------------
  // Evidência FNAF: após abrir global-metadata.dat, o loader IL2CPP mapeia o
  // arquivo (CreateFileMappingW -> MapViewOfFile); sem handlers retornavam 0
  // e a init abortava. A view é uma região alocada no AddressSpace com o
  // conteúdo do arquivo copiado (leitura via view enxerga o VFS).
  interface FileMappingState { fh: FileHandleState; size: number }
  interface FileViewState { mapping: FileMappingState; offset: number; size: number; va: number }
  const fileMappings = new Map<number, FileMappingState>();
  const fileViews = new Map<number, FileViewState>();

  const criarMapping = (wide: boolean) => (ctx: HleContext): number => {
    const h = lerArg(ctx, 0);
    const maxSize = lerArg(ctx, 3) * 0x100000000 + lerArg(ctx, 4);
    const fh = handles().get(h);
    const tag = wide ? 'CreateFileMappingW' : 'CreateFileMappingA';
    if (!fh || fh.isDir) {
      setLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32] ${tag}(${h >>> 0}) -> NULL (handle inválido)`);
      return 0;
    }
    const size = maxSize > 0 ? maxSize : fh.size;
    const mh = allocHandle();
    fileMappings.set(mh, { fh, size });
    setLastError(0);
    log('api', `[KERNEL32] ${tag}(${h >>> 0}) -> handle ${mh} (size=${size}, ${fh.name})`);
    return mh;
  };
  reg('CreateFileMappingW', 0, 24, criarMapping(true));
  reg('CreateFileMappingA', 0, 24, criarMapping(false));

  reg('MapViewOfFile', 0, 20, (ctx) => {
    const mem = getMem(ctx);
    const mh = lerArg(ctx, 0);
    const offset = lerArg(ctx, 2) * 0x100000000 + lerArg(ctx, 3);
    const numBytes = lerArg(ctx, 4);
    const mapping = fileMappings.get(mh);
    if (!mapping) {
      setLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32] MapViewOfFile(${mh >>> 0}) -> NULL (mapping inválido)`);
      return 0;
    }
    if (offset > mapping.size || (mapping.size > 0 && offset >= mapping.size)) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', `[KERNEL32] MapViewOfFile(${mh >>> 0}, offset=${offset}) -> NULL (além do fim)`);
      return 0;
    }
    const viewSize = numBytes > 0 ? numBytes : mapping.size - offset;
    const as = runtime.engine?.addressSpace as unknown as {
      virtualAlloc?: (a: number, s: number, t: number, p: number, n?: string) => number;
    } | null;
    if (!as || typeof as.virtualAlloc !== 'function') {
      log('warn', '[KERNEL32] MapViewOfFile: AddressSpace sem virtualAlloc');
      return 0;
    }
    const allocSize = Math.max(0x1000, Math.ceil(viewSize / 0x1000) * 0x1000);
    let va = 0;
    try {
      va = as.virtualAlloc(0, allocSize, 0x1000 | 0x2000, 0x04, 'fileview') >>> 0; // MEM_COMMIT|RESERVE, PAGE_READWRITE
    } catch {
      setLastError(8); // ERROR_NOT_ENOUGH_MEMORY
      return 0;
    }
    if (!va) { setLastError(8); return 0; }
    const avail = Math.max(0, Math.min(viewSize, mapping.fh.size - offset));
    if (avail > 0 && mem) {
      try { writeBytesGuest(ctx, mem, va, mapping.fh.data.subarray(offset, offset + avail)); } catch { /* view fica zerada */ }
    }
    fileViews.set(va, { mapping, offset, size: viewSize, va });
    setLastError(0);
    log('api', `[KERNEL32] MapViewOfFile(${mh >>> 0}, offset=${offset}, size=${viewSize}) -> 0x${va.toString(16)}`);
    return va;
  });

  reg('UnmapViewOfFile', 0, 4, (ctx) => {
    const va = lerArg(ctx, 0) >>> 0;
    let view = fileViews.get(va);
    if (!view) {
      for (const v of fileViews.values()) {
        if (va >= v.va && va < v.va + v.size) { view = v; break; }
      }
    }
    if (!view) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', `[KERNEL32] UnmapViewOfFile(0x${va.toString(16)}) -> FALSE (view não encontrada)`);
      return 0;
    }
    fileViews.delete(view.va);
    try {
      const as = runtime.engine?.addressSpace as unknown as { virtualFree?: (a: number, s: number, t: number) => boolean } | null;
      as?.virtualFree?.(view.va, 0, 0x8000); // MEM_RELEASE
    } catch { /* libera é best-effort */ }
    setLastError(0);
    log('api', `[KERNEL32] UnmapViewOfFile(0x${view.va.toString(16)}) -> TRUE`);
    return 1;
  });

  // ---------------- FlushFileBuffers / CloseHandle ----------------
  reg('FlushFileBuffers', 0, 4, (ctx) => {
    const h = lerArg(ctx, 0);
    if (h === STD_IN || h === STD_OUT || h === STD_ERR || handles().has(h)) {
      setLastError(0); // VFS em memória: nada a descarregar
      log('api', `[KERNEL32] FlushFileBuffers(${h >>> 0}) -> TRUE`);
      return 1;
    }
    setLastError(ERROR_INVALID_HANDLE);
    log('warn', `[KERNEL32] FlushFileBuffers(${h >>> 0}) -> FALSE (handle inválido)`);
    return 0;
  });

  reg('CloseHandle', 0, 4, (ctx) => {
    const h = lerArg(ctx, 0);
    if (handles().delete(h) || findHandles.delete(h) || processHandlesDuplicados.delete(h) || fileMappings.delete(h)) {
      setLastError(0);
      log('api', `[KERNEL32] CloseHandle(${h >>> 0}) -> TRUE`);
      return 1;
    }
    setLastError(ERROR_INVALID_HANDLE);
    log('warn', `[KERNEL32] CloseHandle(${h >>> 0}) -> FALSE (handle inválido)`);
    return 0;
  });

  // ---------------- Ambiente, cwd e operações de path (rodada PM) ----------------
  // Antes ausentes: guest Unity/baselib lê env, canonicaliza paths de assets
  // e savegames fazem rename/delete — sem estes handlers o retorno era o
  // dispatch sem handler (0 silencioso).
  const ERROR_ALREADY_EXISTS_ARQ = 183;
  const ERROR_ENVVAR_NOT_FOUND = 203;
  const INVALID_FILE_ATTRIBUTES_VAL = 0xffffffff;
  const envVars = new Map<string, string>([
    ['PATH', 'C:\\Windows\\system32;C:\\Windows;C:\\Windows\\System32\\Wbem'],
    ['PATHEXT', '.COM;.EXE;.BAT;.CMD'],
    ['SYSTEMROOT', 'C:\\Windows'],
    ['WINDIR', 'C:\\Windows'],
    ['TEMP', 'C:\\Windows\\Temp'],
    ['TMP', 'C:\\Windows\\Temp'],
    ['USERNAME', 'Default'],
    ['USERPROFILE', 'C:\\Users\\Default'],
    ['COMSPEC', 'C:\\Windows\\system32\\cmd.exe'],
    ['PROCESSOR_ARCHITECTURE', 'AMD64'],
    ['NUMBER_OF_PROCESSORS', String((() => { try { return navigator.hardwareConcurrency || 4; } catch { return 4; } })())],
  ]);
  let cwdDisplay = 'C:\\';

  function escreverTexto(ctx: HleContext, mem: MemLike | null, ptr: number, texto: string, wide: boolean, maxChars: number): number {
    if (!ptr) return -1;
    const n = Math.min(texto.length, Math.max(0, maxChars - 1));
    const trecho = texto.slice(0, n);
    if (wide) {
      const bytes = new Uint8Array((trecho.length + 1) * 2);
      for (let i = 0; i < trecho.length; i++) {
        const c = trecho.charCodeAt(i);
        bytes[i * 2] = c & 0xff;
        bytes[i * 2 + 1] = (c >> 8) & 0xff;
      }
      writeBytesGuest(ctx, mem as MemLike, ptr, bytes);
    } else {
      writeBytesGuest(ctx, mem as MemLike, ptr, new TextEncoder().encode(trecho + '\0'));
    }
    return n;
  }
  /** Semântica Win32 de cópia p/ buffer: sucesso = length sem NUL; pequeno/ausente = length+1 (requerido). */
  function copiarTexto(ctx: HleContext, mem: MemLike | null, texto: string, wide: boolean, bufPtr: number, bufChars: number): number {
    const needed = texto.length + 1;
    if (!bufPtr || bufChars < needed) return needed;
    escreverTexto(ctx, mem, bufPtr, texto, wide, bufChars);
    return texto.length;
  }
  function excluirDoVfs(key: string): void {
    const m = vfs();
    if (!m) return;
    const nomes = vfsNames();
    m.delete(key);
    nomes?.delete(key);
    // Tombstone: o snapshot carrega a deleção p/ ela não ressuscitar no restore.
    (rtAny.guestVfsDeleted as Set<string> | undefined)?.add(key);
    (rtAny.guestVfsDirty as Set<string> | undefined)?.delete(key);
    const base = basenameDe(key);
    if (base && base !== key) { m.delete(base); nomes?.delete(base); }
  }
  function expandirEnv(s: string): string {
    return s.replace(/%([^%]+)%/g, (whole, name: string) => envVars.get(name.toUpperCase()) ?? whole);
  }

  const attrsDe = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const name = wide ? readStrW(ctx, mem, lerArg(ctx, 0)) : readStrA(ctx, mem, lerArg(ctx, 0));
    if (lookupArquivo(name)) return 0x80; // FILE_ATTRIBUTE_NORMAL
    if (existeDiretorio(name)) return FILE_ATTRIBUTE_DIRECTORY;
    const erro = erroNaoEncontrado(name);
    setLastError(erro);
    return INVALID_FILE_ATTRIBUTES_VAL;
  };
  reg('GetFileAttributesW', INVALID_FILE_ATTRIBUTES_VAL, 4, attrsDe(true));
  reg('GetFileAttributesA', INVALID_FILE_ATTRIBUTES_VAL, 4, attrsDe(false));

  const criarDir = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const name = wide ? readStrW(ctx, mem, lerArg(ctx, 0)) : readStrA(ctx, mem, lerArg(ctx, 0));
    const norm = normalizePath(name);
    const tag = wide ? 'CreateDirectoryW' : 'CreateDirectoryA';
    if (!norm || lookupArquivo(name) || existeDiretorio(name)) {
      setLastError(ERROR_ALREADY_EXISTS_ARQ);
      log('warn', `[KERNEL32] ${tag}("${name}") -> FALSE (já existe)`);
      return 0;
    }
    const parent = dirnameDe(norm);
    if (parent && !existeDiretorio(parent)) {
      setLastError(ERROR_PATH_NOT_FOUND);
      log('warn', `[KERNEL32] ${tag}("${name}") -> FALSE (pai não encontrado)`);
      return 0;
    }
    // Diretórios são implícitos (prefixos); marcador com '/' final os materializa.
    storeInVfs(name.trim(), new Uint8Array(0), norm + '/');
    setLastError(0);
    log('api', `[KERNEL32] ${tag}("${name}") -> criado no VFS`);
    return 1;
  };
  reg('CreateDirectoryW', 0, 8, criarDir(true));
  reg('CreateDirectoryA', 0, 8, criarDir(false));

  const apagarArq = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const name = wide ? readStrW(ctx, mem, lerArg(ctx, 0)) : readStrA(ctx, mem, lerArg(ctx, 0));
    const found = lookupArquivo(name);
    const tag = wide ? 'DeleteFileW' : 'DeleteFileA';
    if (!found) {
      const erro = existeDiretorio(name) ? ERROR_ACCESS_DENIED : erroNaoEncontrado(name);
      setLastError(erro);
      log('warn', `[KERNEL32] ${tag}("${name}") -> FALSE (erro ${erro})`);
      return 0;
    }
    excluirDoVfs(found.key);
    setLastError(0);
    log('api', `[KERNEL32] ${tag}("${name}") -> removido do VFS`);
    return 1;
  };
  reg('DeleteFileW', 0, 4, apagarArq(true));
  reg('DeleteFileA', 0, 4, apagarArq(false));

  const copiarArq = (wide: boolean, mover: boolean, ex: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const tag = `${mover ? 'MoveFile' : 'CopyFile'}${ex ? 'Ex' : ''}${wide ? 'W' : 'A'}`;
    const src = wide ? readStrW(ctx, mem, lerArg(ctx, 0)) : readStrA(ctx, mem, lerArg(ctx, 0));
    const dst = wide ? readStrW(ctx, mem, lerArg(ctx, 1)) : readStrA(ctx, mem, lerArg(ctx, 1));
    const arg2 = lerArg(ctx, 2);
    const found = lookupArquivo(src);
    if (!found) {
      const erro = erroNaoEncontrado(src);
      setLastError(erro);
      log('warn', `[KERNEL32] ${tag}("${src}", ...) -> FALSE (origem, erro ${erro})`);
      return 0;
    }
    const substituir = mover ? ex && (arg2 & 1) !== 0 : arg2 !== 0;
    if (lookupArquivo(dst) && !substituir) {
      setLastError(ERROR_ALREADY_EXISTS_ARQ);
      log('warn', `[KERNEL32] ${tag}("${src}", "${dst}") -> FALSE (destino existe)`);
      return 0;
    }
    const parent = dirnameDe(normalizePath(dst));
    if (parent && !existeDiretorio(parent)) {
      setLastError(ERROR_PATH_NOT_FOUND);
      log('warn', `[KERNEL32] ${tag}("${src}", "${dst}") -> FALSE (pai do destino não encontrado)`);
      return 0;
    }
    storeInVfs(dst.trim(), new Uint8Array(found.data));
    if (mover) excluirDoVfs(found.key);
    setLastError(0);
    log('api', `[KERNEL32] ${tag}("${src}", "${dst}") -> TRUE`);
    return 1;
  };
  reg('CopyFileW', 0, 12, copiarArq(true, false, false));
  reg('CopyFileA', 0, 12, copiarArq(false, false, false));
  reg('MoveFileW', 0, 8, copiarArq(true, true, false));
  reg('MoveFileA', 0, 8, copiarArq(false, true, false));
  reg('MoveFileExW', 0, 12, copiarArq(true, true, true));
  reg('MoveFileExA', 0, 12, copiarArq(false, true, true));

  const dirAtual = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    return copiarTexto(ctx, mem, cwdDisplay, wide, lerArg(ctx, 1), lerArg(ctx, 0));
  };
  reg('GetCurrentDirectoryW', 0, 8, dirAtual(true));
  reg('GetCurrentDirectoryA', 0, 8, dirAtual(false));

  const setDirAtual = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const name = wide ? readStrW(ctx, mem, lerArg(ctx, 0)) : readStrA(ctx, mem, lerArg(ctx, 0));
    const norm = normalizePath(name);
    if (norm === '') { cwdDisplay = 'C:\\'; setLastError(0); return 1; }
    if (!existeDiretorio(name)) {
      const erro = erroNaoEncontrado(name);
      setLastError(erro);
      return 0;
    }
    cwdDisplay = 'C:\\' + norm.split('/').join('\\');
    setLastError(0);
    return 1;
  };
  reg('SetCurrentDirectoryW', 0, 4, setDirAtual(true));
  reg('SetCurrentDirectoryA', 0, 4, setDirAtual(false));

  const caminhoCompleto = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const name = wide ? readStrW(ctx, mem, lerArg(ctx, 0)) : readStrA(ctx, mem, lerArg(ctx, 0));
    const len = lerArg(ctx, 1);
    const buf = lerArg(ctx, 2);
    const parte = lerArg(ctx, 3);
    const ehAbsoluto = /^[a-zA-Z]:[\\/]/.test(name) || name.startsWith('\\');
    const baseSegs = ehAbsoluto ? [] : cwdDisplay.replace(/^[a-zA-Z]:\\?/, '').split('\\').filter(Boolean);
    const segs: string[] = [...baseSegs];
    for (const seg of name.replace(/^[a-zA-Z]:/, '').split(/[\\/]+/)) {
      if (!seg || seg === '.') continue;
      if (seg === '..') segs.pop();
      else segs.push(seg);
    }
    const full = segs.length ? 'C:\\' + segs.join('\\') : 'C:\\';
    const ret = copiarTexto(ctx, mem, full, wide, buf, len);
    if (buf && len >= full.length + 1) {
      if (parte) {
        const idx = full.lastIndexOf('\\');
        writeU32Out(ctx, mem, parte, (buf + (idx + 1) * (wide ? 2 : 1)) >>> 0);
      }
      return full.length;
    }
    return ret;
  };
  reg('GetFullPathNameW', 0, 16, caminhoCompleto(true));
  reg('GetFullPathNameA', 0, 16, caminhoCompleto(false));

  // Página de código ANSI/OEM do processo (CRT/Unity consultam via GetProcAddress).
  // Sem handler o GetProcAddress devolvia NULL e o guest pulava o caminho ANSI.
  reg('AreFileApisANSI', 0, 0, () => 1);
  reg('SetFileApisToOEM', 0, 0, () => 0); // sem efeito observável no VFS UTF-8
  reg('SetFileApisToANSI', 0, 0, () => 0); // no-op

  const envGet = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const name = wide ? readStrW(ctx, mem, lerArg(ctx, 0)) : readStrA(ctx, mem, lerArg(ctx, 0));
    const val = envVars.get((name ?? '').toUpperCase());
    if (val === undefined) {
      setLastError(ERROR_ENVVAR_NOT_FOUND);
      return 0;
    }
    const bufChars = lerArg(ctx, 1);
    return copiarTexto(ctx, mem, val, wide, lerArg(ctx, 2), bufChars);
  };
  reg('GetEnvironmentVariableW', 0, 12, envGet(true));
  reg('GetEnvironmentVariableA', 0, 12, envGet(false));

  const envSet = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const name = wide ? readStrW(ctx, mem, lerArg(ctx, 0)) : readStrA(ctx, mem, lerArg(ctx, 0));
    const valPtr = lerArg(ctx, 1);
    const val = valPtr === 0 ? '' : (wide ? readStrW(ctx, mem, valPtr) : readStrA(ctx, mem, valPtr));
    if (!name) { setLastError(ERROR_INVALID_PARAMETER); return 0; }
    if (val === '') envVars.delete(name.toUpperCase());
    else envVars.set(name.toUpperCase(), val);
    setLastError(0);
    return 1;
  };
  reg('SetEnvironmentVariableW', 0, 8, envSet(true));
  reg('SetEnvironmentVariableA', 0, 8, envSet(false));

  const envExpand = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const src = wide ? readStrW(ctx, mem, lerArg(ctx, 0)) : readStrA(ctx, mem, lerArg(ctx, 0));
    return copiarTexto(ctx, mem, expandirEnv(src ?? ''), wide, lerArg(ctx, 2), lerArg(ctx, 1));
  };
  reg('ExpandEnvironmentStringsW', 0, 12, envExpand(true));
  reg('ExpandEnvironmentStringsA', 0, 12, envExpand(false));

  const envStrings = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const bloco = [...envVars.entries()].map(([k, v]) => `${k}=${v}`).join('\0') + '\0\0';
    try {
      const alloc = (rtAny as { allocBytes?: (size: number, align?: number) => number }).allocBytes;
      if (typeof alloc !== 'function') return 0;
      const ptr = alloc.call(runtime, (bloco.length + 1) * (wide ? 2 : 1) + 2, 8);
      if (!ptr) return 0;
      if (wide) {
        const bytes = new Uint8Array((bloco.length + 1) * 2);
        for (let i = 0; i < bloco.length; i++) {
          const c = bloco.charCodeAt(i);
          bytes[i * 2] = c & 0xff;
          bytes[i * 2 + 1] = (c >> 8) & 0xff;
        }
        writeBytesGuest(ctx, mem as MemLike, ptr, bytes);
      } else {
        writeBytesGuest(ctx, mem as MemLike, ptr, new TextEncoder().encode(bloco + '\0'));
      }
      return ptr >>> 0;
    } catch {
      return 0;
    }
  };
  reg('GetEnvironmentStringsW', 0, 0, envStrings(true));
  reg('GetEnvironmentStringsA', 0, 0, envStrings(false));
  const envStringsFree = (wide: boolean) => (ctx: HleContext): number => {
    void wide; void ctx;
    // Alocação do guest vive até o unload da sessão; liberar é no-op seguro aqui.
    return 1;
  };
  reg('FreeEnvironmentStringsW', 0, 4, envStringsFree(true));
  reg('FreeEnvironmentStringsA', 0, 4, envStringsFree(false));

  const dirFixa = (texto: string, wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    return copiarTexto(ctx, mem, texto, wide, lerArg(ctx, 1), lerArg(ctx, 0));
  };
  reg('GetWindowsDirectoryW', 0, 8, dirFixa('C:\\Windows', true));
  reg('GetWindowsDirectoryA', 0, 8, dirFixa('C:\\Windows', false));
  reg('GetSystemDirectoryW', 0, 8, dirFixa('C:\\Windows\\System32', true));
  reg('GetSystemDirectoryA', 0, 8, dirFixa('C:\\Windows\\System32', false));
  reg('GetTempPathW', 0, 8, dirFixa('C:\\Windows\\Temp\\', true));
  reg('GetTempPathA', 0, 8, dirFixa('C:\\Windows\\Temp\\', false));

  const debugStr = (wide: boolean) => (ctx: HleContext): number => {
    const mem = getMem(ctx);
    const s = wide ? readStrW(ctx, mem, lerArg(ctx, 0)) : readStrA(ctx, mem, lerArg(ctx, 0));
    if (s) log('api', `[debug] ${s}`);
    return 0;
  };
  reg('OutputDebugStringW', 0, 4, debugStr(true));
  reg('OutputDebugStringA', 0, 4, debugStr(false));

  return [...FILE_HANDLERS_ESPERADOS];
}
