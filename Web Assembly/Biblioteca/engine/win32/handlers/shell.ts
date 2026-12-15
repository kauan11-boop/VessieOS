import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers HLE de SHELL32 / VERSION / SHLWAPI para o runtime principal —
 * módulo isolado, sem fiação: quem integra chama
 * `registerShellHandlers(registry, opts)` (padrão de `../unity-stubs.ts`:
 * registro flexível, leitura de args x64/x86, retorno manual no x64).
 * NÃO é chamado pelo runtime hoje; a integração fica para o agente do
 * `runtime.ts` (ver "Integração" abaixo).
 *
 * Escopo (exatamente estas 9 funções):
 * - SHELL32: `SHGetFolderPathW/A`, `SHGetKnownFolderPath`
 * - VERSION: `GetFileVersionInfoSizeW`, `GetFileVersionInfoW`, `VerQueryValueW`
 * - SHLWAPI: `PathFileExistsW/A`, `PathIsDirectoryW`
 *
 * Convenções (iguais às do unity-stubs):
 * - x64 detectado em runtime (`cpu.regs[]` + `rip`): args em RCX/RDX/R8/R9 e
 *   os demais na pilha APÓS ret-addr (8) + shadow space (32) — aqui corrigido
 *   para o 5º argumento (o unity-stubs só precisava de ≤4 args); retorno =
 *   pop de 8 bytes + `deferReturn()`.
 * - x86: args via `getArg` e retorno stdcall (`retStdcall(n*4)`), que o shim
 *   de ABI do runtime também intercepta quando registrado antes dele.
 * - Erro interno de um handler nunca propaga ao guest: log `error` + retorno
 *   de falha da função (fallback por handler).
 *
 * Integração (responsabilidade de quem chama):
 * - `opts.allocStringW`: aloca E já escreve a string W e devolve o endereço
 *   (ex.: `runtime.allocStringW.bind(runtime)`) — é o retorno de
 *   `SHGetKnownFolderPath`, cujo chamador libera com `CoTaskMemFree`.
 *   Sem essa opção, tenta `ctx.mem.virtualAlloc` como fallback; sem nenhum
 *   dos dois, devolve `E_OUTOFMEMORY` (nunca um ponteiro falso).
 * - `opts.pathExists`/`fileExists`/`isDirectory`: callbacks para a VFS real
 *   do runtime. Alternativas estruturais aceitas: `opts.lookupVfs(path)`
 *   (retorno não-nulo = existe, como o `lookupVfs` privado do runtime) e
 *   `opts.vfs` (Map com as chaves já normalizadas do VFS). Sem nenhum deles,
 *   "existe/diretório" vale apenas para as pastas virtuais conhecidas
 *   (e ancestrais), tudo o mais é "não existe". Se o integrador passar o
 *   próprio `Win32Runtime` como `opts`, `log`/`allocStringW`/`setLastError`
 *   já casam estruturalmente (o último é privado em TS, mas existe em JS).
 */

export type ShellLogLevel = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface ShellHandlersOptions {
  /** Log das chamadas. Default: console.warn. */
  log?: (level: ShellLogLevel, message: string) => void;
  /** Espelho de SetLastError do host (ex.: `(c) => { runtime.lastErrorCode = c; }`). */
  setLastError?: (code: number) => void;
  /** Aloca E escreve a string W; devolve o endereço (ex.: runtime.allocStringW). */
  allocStringW?: (value: string) => number;
  /** Perfil virtual. Default: `C:\Users\Visitante`. */
  userProfile?: string;
  /** Sobrescreve pastas por CSIDL (número → caminho). */
  folderPathsByCsidl?: Record<number, string>;
  /** Sobrescreve pastas conhecidas por GUID ("{...}" ou sem chaves). */
  knownFolderPathsByGuid?: Record<string, string>;
  /** Existe no "disco" virtual? (arquivo OU diretório). */
  pathExists?: (path: string) => boolean;
  /** Alias de `pathExists` (mesma semântica). */
  fileExists?: (path: string) => boolean;
  /** É diretório no "disco" virtual? */
  isDirectory?: (path: string) => boolean;
  /** Alternativa: lookup na VFS do runtime (não-nulo = existe), ex.: runtime.lookupVfs. */
  lookupVfs?: (path: string) => unknown;
  /** Alternativa: mapa da VFS do runtime, com chaves já normalizadas (minúsculas, '/'). */
  vfs?: ReadonlyMap<string, unknown>;
  /** Versão fictícia do arquivo: [major, minor, build, revision]. Default [1,2,3,4]. */
  fileVersion?: readonly [number, number, number, number];
  /** Versão fictícia do produto. Default: igual a `fileVersion`. */
  productVersion?: readonly [number, number, number, number];
}

type HandlerShell = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type ShellHandlerRegistry =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerShell): void }
  | { hle: HleRegistry };

type RegistrarInterno = (dll: string, fn: string, handler: HandlerShell) => void;

function resolverRegistro(registry: ShellHandlerRegistry): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerShell) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerShell) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerShell) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[SHELL] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

/** Lê o argumento i (0-based) na ABI certa: x64 → RCX,RDX,R8,R9 + pilha; x86 → pilha. */
function lerArg(ctx: HleContext, i: number): number {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) return Number(cpu.regs[regsIdx[i]] & 0xffffffffn) >>> 0;
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      // [rsp]=retaddr(8) + shadow space(32) + args excedentes de 8 bytes
      const addr = (rsp + 8 + 32 + 8 * (i - 4)) >>> 0;
      if (cpu.readU64) return Number(cpu.readU64(addr) & 0xffffffffn) >>> 0;
      return ctx.readU32(addr) >>> 0;
    } catch { /* cai para 0 abaixo */ }
    return 0;
  }
  return ctx.getArg(i) >>> 0;
}

/** Retorno na ABI certa. No x86, stdcall limpa `argBytes` (todas estas são WINAPI). */
function definirRetorno(ctx: HleContext, valor: number, argBytes: number): void {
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
  if (typeof ctx.retStdcall === 'function') ctx.retStdcall(argBytes);
  else ctx.retCdecl();
}

// --- Acesso à memória tolerante (mem tipada, writeBytes/readCString do ctx) ---

type MemLike = {
  readU8?: (a: number) => number;
  readU16?: (a: number) => number;
  readU32?: (a: number) => number;
  writeU8?: (a: number, v: number) => void;
  writeU16?: (a: number, v: number) => void;
  writeU32?: (a: number, v: number) => void;
  writeBytes?: (a: number, d: Uint8Array) => void;
  virtualAlloc?: (address: number, size: number, type: number, protect: number, name?: string) => number;
};

function memDe(ctx: HleContext): MemLike {
  return (ctx.mem ?? {}) as MemLike;
}

function lerU8(ctx: HleContext, addr: number): number {
  const mem = memDe(ctx);
  if (typeof mem.readU8 === 'function') return mem.readU8(addr >>> 0) & 0xff;
  const base = (addr & ~3) >>> 0;
  const shift = (addr & 3) * 8;
  return (ctx.readU32(base) >>> shift) & 0xff;
}

function lerU16(ctx: HleContext, addr: number): number {
  const mem = memDe(ctx);
  if (typeof mem.readU16 === 'function') return mem.readU16(addr >>> 0) & 0xffff;
  return (lerU8(ctx, addr) | (lerU8(ctx, addr + 1) << 8)) & 0xffff;
}

function lerU32(ctx: HleContext, addr: number): number {
  const mem = memDe(ctx);
  if (typeof mem.readU32 === 'function') return mem.readU32(addr >>> 0) >>> 0;
  return ctx.readU32(addr >>> 0) >>> 0;
}

function escreverBytes(ctx: HleContext, addr: number, data: Uint8Array): void {
  if (typeof ctx.writeBytes === 'function') { ctx.writeBytes(addr >>> 0, data); return; }
  const mem = memDe(ctx);
  if (typeof mem.writeBytes === 'function') { mem.writeBytes(addr >>> 0, data); return; }
  for (let i = 0; i < data.length; i++) escreverU8(ctx, (addr + i) >>> 0, data[i]);
}

function escreverU8(ctx: HleContext, addr: number, valor: number): void {
  const mem = memDe(ctx);
  if (typeof mem.writeU8 === 'function') { mem.writeU8(addr >>> 0, valor & 0xff); return; }
  escreverBytes(ctx, addr >>> 0, new Uint8Array([valor & 0xff]));
}

function escreverU16(ctx: HleContext, addr: number, valor: number): void {
  const mem = memDe(ctx);
  if (typeof mem.writeU16 === 'function') { mem.writeU16(addr >>> 0, valor & 0xffff); return; }
  escreverU8(ctx, addr >>> 0, valor & 0xff);
  escreverU8(ctx, (addr + 1) >>> 0, (valor >>> 8) & 0xff);
}

function escreverU32(ctx: HleContext, addr: number, valor: number): void {
  if (typeof ctx.writeU32 === 'function') { ctx.writeU32(addr >>> 0, valor >>> 0); return; }
  const mem = memDe(ctx);
  if (typeof mem.writeU32 === 'function') { mem.writeU32(addr >>> 0, valor >>> 0); return; }
  escreverU16(ctx, addr >>> 0, valor & 0xffff);
  escreverU16(ctx, (addr + 2) >>> 0, (valor >>> 16) & 0xffff);
}

/** Escreve um ponteiro: 8 bytes no x64, 4 no x86. */
function escreverPonteiro(ctx: HleContext, addr: number, valor: number): void {
  escreverU32(ctx, addr >>> 0, valor >>> 0);
  if (ehX64(ctx)) escreverU32(ctx, (addr + 4) >>> 0, 0);
}

function lerStringA(ctx: HleContext, ptr: number, max = 4096): string {
  if (!ptr) return '';
  let out = '';
  for (let i = 0; i < max; i++) {
    const b = lerU8(ctx, (ptr + i) >>> 0);
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out;
}

function lerStringW(ctx: HleContext, ptr: number, max = 4096): string {
  if (!ptr) return '';
  let out = '';
  for (let i = 0; i < max; i++) {
    const ch = lerU16(ctx, (ptr + i * 2) >>> 0);
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out;
}

function escreverStringA(ctx: HleContext, addr: number, valor: string): void {
  for (let i = 0; i < valor.length; i++) escreverU8(ctx, (addr + i) >>> 0, valor.charCodeAt(i) & 0xff);
  escreverU8(ctx, (addr + valor.length) >>> 0, 0);
}

function escreverStringW(ctx: HleContext, addr: number, valor: string): void {
  for (let i = 0; i < valor.length; i++) escreverU16(ctx, (addr + i * 2) >>> 0, valor.charCodeAt(i) & 0xffff);
  escreverU16(ctx, (addr + valor.length * 2) >>> 0, 0);
}

/** Lê um GUID da memória guest e devolve a forma canônica "{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}". */
function lerGuidCanonico(ctx: HleContext, ptr: number): string | null {
  if (!ptr) return null;
  const b: number[] = [];
  for (let i = 0; i < 16; i++) b.push(lerU8(ctx, (ptr + i) >>> 0));
  const hex = (bytes: number[]): string => bytes.map((x) => (x & 0xff).toString(16).padStart(2, '0')).join('');
  // Data1/2/3 são little-endian na memória; o restante é cru.
  const d1 = hex([b[3], b[2], b[1], b[0]]);
  const d2 = hex([b[5], b[4]]);
  const d3 = hex([b[7], b[6]]);
  const d4 = hex([b[8], b[9]]);
  const d5 = hex(b.slice(10, 16));
  return `{${d1}-${d2}-${d3}-${d4}-${d5}}`.toUpperCase();
}

function normalizarChaveGuid(bruto: string): string {
  const sem = bruto.trim().replace(/^\{/, '').replace(/\}$/, '').toUpperCase();
  if (/^[0-9A-F]{32}$/.test(sem)) {
    return `{${sem.slice(0, 8)}-${sem.slice(8, 12)}-${sem.slice(12, 16)}-${sem.slice(16, 20)}-${sem.slice(20)}}`;
  }
  return `{${sem}}`;
}

// --- Constantes públicas ---

export const DEFAULT_USER_PROFILE = 'C:\\Users\\Visitante';

/** Tamanho do VS_FIXEDFILEINFO (13 DWORDs). */
export const VS_FIXEDFILEINFO_SIZE_BYTES = 52;
/** Deslocamento do VS_FIXEDFILEINFO dentro do VS_VERSION_INFO mínimo (6 header + 32 chave + 2 padding). */
export const VS_FIXEDFILEINFO_OFFSET_BYTES = 40;
/** Tamanho total do bloco mínimo: header(6) + "VS_VERSION_INFO\0"(32) + padding(2) + fixed(52) = 92. */
export const VERSION_INFO_SIZE_BYTES = VS_FIXEDFILEINFO_OFFSET_BYTES + VS_FIXEDFILEINFO_SIZE_BYTES;

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const SHELL_HANDLERS_ESPERADOS: string[] = [
  'SHELL32.DLL!SHGetFolderPathW',
  'SHELL32.DLL!SHGetFolderPathA',
  'SHELL32.DLL!SHGetKnownFolderPath',
  'VERSION.DLL!GetFileVersionInfoSizeW',
  'VERSION.DLL!GetFileVersionInfoW',
  'VERSION.DLL!VerQueryValueW',
  'SHLWAPI.DLL!PathFileExistsW',
  'SHLWAPI.DLL!PathFileExistsA',
  'SHLWAPI.DLL!PathIsDirectoryW',
];

const S_OK = 0;
const E_FAIL = 0x80004005;
const E_INVALIDARG = 0x80070057;
const E_OUTOFMEMORY = 0x8007000e;
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;
const ERROR_NOT_ENOUGH_MEMORY = 8;

function montarBlocoVersao(
  fileVersion: readonly [number, number, number, number],
  productVersion: readonly [number, number, number, number],
): Uint8Array {
  const u16 = (v: number): number => v & 0xffff;
  const versaoMs = (v: readonly [number, number, number, number]): number => ((u16(v[0]) << 16) | u16(v[1])) >>> 0;
  const versaoLs = (v: readonly [number, number, number, number]): number => ((u16(v[2]) << 16) | u16(v[3])) >>> 0;
  const buf = new Uint8Array(VERSION_INFO_SIZE_BYTES);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  dv.setUint16(0, VERSION_INFO_SIZE_BYTES, true); // wLength
  dv.setUint16(2, VS_FIXEDFILEINFO_SIZE_BYTES, true); // wValueLength
  dv.setUint16(4, 0, true); // wType = 0 (binário)
  const chave = 'VS_VERSION_INFO';
  for (let i = 0; i < chave.length; i++) dv.setUint16(6 + i * 2, chave.charCodeAt(i), true);
  // [36..38) = NUL da chave, [38..40) = padding p/ alinhar em DWORD: já zerados.
  const f = VS_FIXEDFILEINFO_OFFSET_BYTES;
  dv.setUint32(f + 0, 0xfeef04bd, true); // dwSignature
  dv.setUint32(f + 4, 0x00010000, true); // dwStrucVersion 1.0
  dv.setUint32(f + 8, versaoMs(fileVersion), true); // dwFileVersionMS
  dv.setUint32(f + 12, versaoLs(fileVersion), true); // dwFileVersionLS
  dv.setUint32(f + 16, versaoMs(productVersion), true); // dwProductVersionMS
  dv.setUint32(f + 20, versaoLs(productVersion), true); // dwProductVersionLS
  dv.setUint32(f + 24, 0x3f, true); // dwFileFlagsMask
  dv.setUint32(f + 28, 0, true); // dwFileFlags
  dv.setUint32(f + 32, 0x00040004, true); // dwFileOS = VOS_NT_WINDOWS32
  dv.setUint32(f + 36, 1, true); // dwFileType = VFT_APP
  dv.setUint32(f + 40, 0, true); // dwFileSubtype
  dv.setUint32(f + 44, 0, true); // dwFileDateMS
  dv.setUint32(f + 48, 0, true); // dwFileDateLS
  return buf;
}

function chavePathNormalizada(path: string): string {
  let p = path.trim().replace(/\//g, '\\').replace(/\\+/g, '\\');
  if (p.length > 3) p = p.replace(/\\+$/, '');
  return p.toLowerCase();
}

/**
 * Registra os handlers shell/version/shlwapi neste registry.
 * Retorna as chaves canônicas registradas. Nunca lança por chamada do guest:
 * erro interno vira o retorno de falha da função + log `error`.
 */
export function registerShellHandlers(registry: ShellHandlerRegistry, opts: ShellHandlersOptions = {}): string[] {
  const registrar = resolverRegistro(registry);
  const log: (level: ShellLogLevel, message: string) => void =
    opts.log ?? ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  const setLastError = (code: number): void => {
    try { opts.setLastError?.(code >>> 0); } catch { /* host sem last-error: ignora */ }
  };

  const profile = (opts.userProfile ?? DEFAULT_USER_PROFILE).replace(/[\\/]+$/, '') || DEFAULT_USER_PROFILE;
  const roaming = `${profile}\\AppData\\Roaming`;
  const localAppData = `${profile}\\AppData\\Local`;
  const programData = 'C:\\ProgramData';
  const winDir = 'C:\\Windows';
  const publicProfile = 'C:\\Users\\Public';

  const csidlMap = new Map<number, string>([
    [0x0000, `${profile}\\Desktop`], // CSIDL_DESKTOP (mapeado p/ o diretório)
    [0x0005, `${profile}\\Documents`], // CSIDL_PERSONAL
    [0x0006, `${profile}\\Favorites`],
    [0x0007, `${roaming}\\Microsoft\\Windows\\Start Menu\\Programs\\Startup`],
    [0x0008, `${roaming}\\Microsoft\\Windows\\Recent`],
    [0x0009, `${roaming}\\Microsoft\\Windows\\SendTo`],
    [0x000b, `${roaming}\\Microsoft\\Windows\\Start Menu`],
    [0x000c, `${profile}\\Documents`], // CSIDL_MYDOCUMENTS
    [0x000d, `${profile}\\Music`], // CSIDL_MYMUSIC/CSIDL_MUSIC
    [0x000e, `${profile}\\Videos`], // CSIDL_MYVIDEO/CSIDL_VIDEOS
    [0x0010, `${profile}\\Desktop`], // CSIDL_DESKTOPDIRECTORY
    [0x0013, `${roaming}\\Microsoft\\Windows\\Network Shortcuts`], // CSIDL_NETHOOD
    [0x0014, `${winDir}\\Fonts`],
    [0x0015, `${roaming}\\Microsoft\\Windows\\Templates`],
    [0x0016, `${programData}\\Microsoft\\Windows\\Start Menu`], // CSIDL_COMMON_STARTMENU
    [0x0017, `${programData}\\Microsoft\\Windows\\Start Menu\\Programs`],
    [0x0018, `${programData}\\Microsoft\\Windows\\Start Menu\\Programs\\StartUp`],
    [0x0019, `${publicProfile}\\Desktop`], // CSIDL_COMMON_DESKTOPDIRECTORY
    [0x001a, roaming], // CSIDL_APPDATA
    [0x001b, `${roaming}\\Microsoft\\Windows\\Printer Shortcuts`], // CSIDL_PRINTHOOD
    [0x001c, localAppData], // CSIDL_LOCAL_APPDATA
    [0x0020, `${localAppData}\\Microsoft\\Windows\\Temporary Internet Files`], // CSIDL_INTERNET_CACHE
    [0x0021, `${roaming}\\Microsoft\\Windows\\Cookies`],
    [0x0022, `${localAppData}\\Microsoft\\Windows\\History`],
    [0x0023, programData], // CSIDL_COMMON_APPDATA
    [0x0024, winDir], // CSIDL_WINDOWS
    [0x0025, `${winDir}\\System32`], // CSIDL_SYSTEM
    [0x0026, 'C:\\Program Files'], // CSIDL_PROGRAM_FILES
    [0x0027, `${profile}\\Pictures`], // CSIDL_MYPICTURES
    [0x0028, profile], // CSIDL_PROFILE
    [0x0029, `${winDir}\\System32`], // CSIDL_SYSTEMX86
    [0x002a, 'C:\\Program Files (x86)'], // CSIDL_PROGRAM_FILESX86
    [0x002b, 'C:\\Program Files\\Common Files'], // CSIDL_COMMON_FILES
    [0x002c, 'C:\\Program Files (x86)\\Common Files'], // CSIDL_COMMON_FILESX86
    [0x002e, `${publicProfile}\\Documents`], // CSIDL_COMMON_DOCUMENTS
    [0x0030, `${roaming}\\Microsoft\\Windows\\Start Menu\\Programs\\Administrative Tools`], // CSIDL_ADMINTOOLS
    [0x0038, `${winDir}\\Resources`], // CSIDL_RESOURCES
    [0x003b, `${localAppData}\\Microsoft\\Windows\\Burn\\Burn`], // CSIDL_CDBURN_AREA
  ]);
  for (const [k, v] of Object.entries(opts.folderPathsByCsidl ?? {})) {
    const n = Number(k);
    if (Number.isFinite(n) && v) csidlMap.set(n >>> 0, v);
  }

  // GUIDs conferidos na doc oficial de KNOWNFOLDERID (Microsoft Learn).
  const knownMap = new Map<string, string>([
    ['{B4BFCC3A-DB2C-424C-B029-7FE99A87C641}', `${profile}\\Desktop`], // Desktop
    ['{FDD39AD0-238F-46AF-ADB4-6C85480369C7}', `${profile}\\Documents`], // Documents
    ['{374DE290-123F-4565-9164-39C4925E467B}', `${profile}\\Downloads`], // Downloads
    ['{4BD8D571-6D19-48D3-BE97-422220080E43}', `${profile}\\Music`], // Music
    ['{33E28130-4E1E-4676-835A-98395C3BC3BB}', `${profile}\\Pictures`], // Pictures
    ['{18989B1D-99B5-455B-841C-AB7C74E4DDFC}', `${profile}\\Videos`], // Videos
    ['{4C5C32FF-BB9D-43B0-B5B4-2D72E54EAAA4}', `${profile}\\Saved Games`], // SavedGames
    ['{1777F761-68AD-4D8A-87BD-30B759FA33DD}', `${profile}\\Favorites`], // Favorites
    ['{56784854-C6CB-462B-8169-88E350ACB882}', `${profile}\\Contacts`], // Contacts
    ['{7D1D3A04-DEBB-4115-95CF-2F29DA2920DA}', `${profile}\\Searches`], // SavedSearches
    ['{BFB9D5E0-C6A9-404C-B2B2-AE6DB6AF4968}', `${profile}\\Links`], // Links
    ['{31C0DD25-9439-4F12-BF41-7FF4EDA38722}', `${profile}\\3D Objects`], // Objects3D
    ['{A52BBA46-E9E1-435F-B3D9-28DAA648C0F6}', `${profile}\\OneDrive`], // SkyDrive/OneDrive
    ['{AE50C081-EBD2-438A-8655-8A092E34987A}', `${roaming}\\Microsoft\\Windows\\Recent`], // Recent
    ['{3EB685DB-65F9-4CF6-A03A-E3EF65729F3D}', roaming], // RoamingAppData
    ['{F1B32785-6FBA-4FCF-9D55-7B8E7F157091}', localAppData], // LocalAppData
    ['{A520A1A4-1780-4FF6-BD18-167343C5AF16}', `${profile}\\AppData\\LocalLow`], // LocalAppDataLow
    ['{5E6C858F-0E22-4760-9AFE-EA3317B67173}', profile], // Profile
    ['{625B53C3-AB48-4EC1-BA1F-A1EF4146FC19}', `${roaming}\\Microsoft\\Windows\\Start Menu`], // StartMenu
    ['{A77F5D77-2E2B-44C3-A6A2-ABA601054A51}', `${roaming}\\Microsoft\\Windows\\Start Menu\\Programs`], // Programs
    ['{B97D20BB-F46A-4C97-BA10-5E3608430854}', `${roaming}\\Microsoft\\Windows\\Start Menu\\Programs\\Startup`], // Startup
    ['{8983036C-27C0-404B-8F08-102D10DCFD74}', `${roaming}\\Microsoft\\Windows\\SendTo`], // SendTo
    ['{A63293E8-664E-48DB-A079-DF759E0509F7}', `${roaming}\\Microsoft\\Windows\\Templates`], // Templates
    ['{62AB5D82-FDC1-4DC3-A9DD-070D1D495D97}', programData], // ProgramData
    ['{905E63B6-C1BF-494E-B29C-65B732D3D21A}', 'C:\\Program Files'], // ProgramFiles
    ['{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}', 'C:\\Program Files (x86)'], // ProgramFilesX86
    ['{F7F1ED05-9F6D-47A2-AAAE-29D317C6F066}', 'C:\\Program Files\\Common Files'], // ProgramFilesCommon
    ['{F38BF404-1D43-42F2-9305-67DE0B28FC23}', winDir], // Windows
    ['{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}', `${winDir}\\System32`], // System
    ['{D65231B0-B2F1-4857-A4CE-A8E7C6EA7D27}', `${winDir}\\System32`], // SystemX86
    ['{FD228CB7-AE11-4AE3-864C-16F3910AB8FE}', `${winDir}\\Fonts`], // Fonts
    ['{DFDF76A2-C82A-4D63-906A-5644AC457385}', publicProfile], // Public
    ['{0762D272-C50A-4BB0-A382-697DCD729B80}', 'C:\\Users'], // UserProfiles
  ]);
  for (const [k, v] of Object.entries(opts.knownFolderPathsByGuid ?? {})) {
    if (v) knownMap.set(normalizarChaveGuid(k), v);
  }

  // Pastas virtuais que "existem" sem callback: valores dos mapas + ancestrais + raízes.
  const knownDirs = new Set<string>();
  const addComAncestrais = (path: string): void => {
    const chave = chavePathNormalizada(path);
    if (!chave) return;
    knownDirs.add(chave);
    const partes = chave.split('\\').filter((p) => p.length > 0);
    let acc = '';
    for (const parte of partes) {
      acc = acc ? `${acc}\\${parte}` : parte;
      knownDirs.add(acc);
      knownDirs.add(`${acc}\\`);
    }
  };
  addComAncestrais('C:\\');
  addComAncestrais('C:\\Users');
  for (const p of [...csidlMap.values(), ...knownMap.values()]) addComAncestrais(p);

  const callbackExiste = (path: string): boolean => {
    try {
      if (opts.pathExists?.(path)) return true;
      if (opts.fileExists?.(path)) return true;
      if (opts.lookupVfs?.(path) != null) return true;
      if (opts.vfs) {
        const norm = path.replace(/\\/g, '/').replace(/^\.\/+/, '').trim().toLowerCase();
        const base = norm.split('/').filter((p) => p.length > 0).pop() ?? norm;
        if (opts.vfs.has(norm) || opts.vfs.has(base)) return true;
      }
    } catch { /* callback do host falhou: cai para o heurístico */ }
    return false;
  };
  const callbackEhDiretorio = (path: string): boolean => {
    try { return !!opts.isDirectory?.(path); } catch { return false; }
  };
  const pathExisteVirtual = (path: string): boolean =>
    !!path && (callbackExiste(path) || knownDirs.has(chavePathNormalizada(path)));
  const pathEhDiretorioVirtual = (path: string): boolean =>
    !!path && (callbackEhDiretorio(path) || knownDirs.has(chavePathNormalizada(path)));

  const blocoVersao = montarBlocoVersao(opts.fileVersion ?? [1, 2, 3, 4], opts.productVersion ?? opts.fileVersion ?? [1, 2, 3, 4]);

  const chamadas = new Map<string, number>();
  type Fabrica = (ctx: HleContext) => number;
  const reg = (dll: string, fn: string, argBytes: number, fabrica: Fabrica, fallback = 0): void => {
    registrar(dll, fn, (ctx) => {
      const imp = (ctx as unknown as { imp?: { displayName?: string } }).imp;
      const chave = (imp?.displayName ?? `${dll.toUpperCase()}!${fn}`).toUpperCase();
      const n = (chamadas.get(chave) ?? 0) + 1;
      chamadas.set(chave, n);
      try {
        const valor = fabrica(ctx);
        log('api', `[SHELL] ${chave} -> 0x${(valor >>> 0).toString(16)} (chamada #${n})`);
        definirRetorno(ctx, valor, argBytes);
      } catch (erro) {
        log('error', `[SHELL] ${chave} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno 0x${(fallback >>> 0).toString(16)}`);
        try { definirRetorno(ctx, fallback, argBytes); } catch { /* nada mais a fazer */ }
      }
    });
  };

  const fabricaFolderPath = (wide: boolean): Fabrica => (ctx) => {
    // (hwnd, csidl, hToken, dwFlags, pszPath) -> HRESULT; buffer presumido MAX_PATH.
    const csidl = (lerArg(ctx, 1) & ~0xff00) >>> 0; // remove CSIDL_FLAG_CREATE/DONT_VERIFY
    const pszPath = lerArg(ctx, 4) >>> 0;
    if (!pszPath) { setLastError(ERROR_INVALID_PARAMETER); return E_INVALIDARG; }
    const path = csidlMap.get(csidl);
    if (path === undefined) {
      try { if (wide) escreverStringW(ctx, pszPath, ''); else escreverStringA(ctx, pszPath, ''); } catch { /* buffer inválido */ }
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', `[SHELL] CSIDL 0x${csidl.toString(16)} sem pasta virtual mapeada -> E_FAIL`);
      return E_FAIL;
    }
    if (wide) escreverStringW(ctx, pszPath, path);
    else escreverStringA(ctx, pszPath, path);
    setLastError(0);
    return S_OK;
  };
  reg('SHELL32.DLL', 'SHGetFolderPathW', 20, fabricaFolderPath(true), E_FAIL);
  reg('SHELL32.DLL', 'SHGetFolderPathA', 20, fabricaFolderPath(false), E_FAIL);

  reg('SHELL32.DLL', 'SHGetKnownFolderPath', 16, (ctx) => {
    // (rfid, dwFlags, hToken, ppszPath) -> HRESULT; *ppszPath alocado (CoTaskMemFree do chamador).
    const rfidPtr = lerArg(ctx, 0) >>> 0;
    const ppszPath = lerArg(ctx, 3) >>> 0;
    if (!ppszPath) { setLastError(ERROR_INVALID_PARAMETER); return E_INVALIDARG; }
    escreverPonteiro(ctx, ppszPath, 0);
    if (!rfidPtr) { setLastError(ERROR_INVALID_PARAMETER); return E_INVALIDARG; }
    let guid: string | null = null;
    try { guid = lerGuidCanonico(ctx, rfidPtr); } catch { guid = null; }
    const path = guid ? knownMap.get(guid) : undefined;
    if (path === undefined) {
      setLastError(ERROR_INVALID_PARAMETER);
      log('warn', `[SHELL] SHELL32.DLL!SHGetKnownFolderPath GUID ${guid ?? '(ilegível)'} desconhecido -> E_INVALIDARG`);
      return E_INVALIDARG;
    }
    let addr = 0;
    if (opts.allocStringW) {
      try { addr = opts.allocStringW(path) >>> 0; } catch { addr = 0; }
    }
    if (!addr) {
      // Fallback sem alocador do host: tenta alocar na memória do guest via VirtualAlloc.
      const mem = memDe(ctx);
      if (typeof mem.virtualAlloc === 'function') {
        try {
          addr = mem.virtualAlloc(0, (path.length + 1) * 2, 0x1000, 0x04, 'shgetknownfolderpath') >>> 0;
          if (addr) escreverStringW(ctx, addr, path);
        } catch { addr = 0; }
      }
    }
    if (!addr) {
      setLastError(ERROR_NOT_ENOUGH_MEMORY);
      log('warn', '[SHELL] SHGetKnownFolderPath sem alocador (opts.allocStringW/virtualAlloc) -> E_OUTOFMEMORY');
      return E_OUTOFMEMORY;
    }
    escreverPonteiro(ctx, ppszPath, addr);
    setLastError(0);
    return S_OK;
  }, E_FAIL);

  reg('VERSION.DLL', 'GetFileVersionInfoSizeW', 8, (ctx) => {
    // (lptstrFilename, lpdwHandle) -> DWORD (bytes); 0 = sem informação de versão.
    const filenamePtr = lerArg(ctx, 0) >>> 0;
    const handlePtr = lerArg(ctx, 1) >>> 0;
    if (handlePtr) escreverU32(ctx, handlePtr, 0); // handle reservado/não usado
    const nome = filenamePtr ? lerStringW(ctx, filenamePtr) : '';
    if (!nome) { setLastError(ERROR_FILE_NOT_FOUND); return 0; }
    setLastError(0);
    return VERSION_INFO_SIZE_BYTES;
  });

  reg('VERSION.DLL', 'GetFileVersionInfoW', 16, (ctx) => {
    // (lptstrFilename, dwHandle, dwLen, lpData) -> BOOL
    const filenamePtr = lerArg(ctx, 0) >>> 0;
    const dwLen = lerArg(ctx, 2) >>> 0;
    const lpData = lerArg(ctx, 3) >>> 0;
    if (!lpData || dwLen < VERSION_INFO_SIZE_BYTES) { setLastError(ERROR_INSUFFICIENT_BUFFER); return 0; }
    const nome = filenamePtr ? lerStringW(ctx, filenamePtr) : '';
    if (!nome) { setLastError(ERROR_FILE_NOT_FOUND); return 0; }
    escreverBytes(ctx, lpData, blocoVersao);
    setLastError(0);
    return 1;
  });

  reg('VERSION.DLL', 'VerQueryValueW', 16, (ctx) => {
    // (pBlock, lpSubBlock, lplpBuffer, puLength) -> BOOL.
    // Bloco mínimo: só a raiz "\" é servida (VS_FIXEDFILEINFO, puLength em BYTES);
    // \StringFileInfo\... e \VarFileInfo\Translation -> FALSE (sem filhos no bloco).
    const pBlock = lerArg(ctx, 0) >>> 0;
    const subPtr = lerArg(ctx, 1) >>> 0;
    const outPtr = lerArg(ctx, 2) >>> 0;
    const lenPtr = lerArg(ctx, 3) >>> 0;
    if (!pBlock || !subPtr || !outPtr) return 0;
    const sub = lerStringW(ctx, subPtr);
    if (sub !== '\\') {
      log('warn', `[SHELL] VerQueryValueW sub-block "${sub}" não servido (bloco mínimo só tem a raiz) -> FALSE`);
      return 0;
    }
    let wLength = 0;
    let wValueLength = 0;
    let assinatura = 0;
    try {
      wLength = lerU16(ctx, pBlock);
      wValueLength = lerU16(ctx, (pBlock + 2) >>> 0);
      assinatura = lerU32(ctx, (pBlock + VS_FIXEDFILEINFO_OFFSET_BYTES) >>> 0);
    } catch { return 0; }
    if (wLength < VERSION_INFO_SIZE_BYTES || wValueLength < VS_FIXEDFILEINFO_SIZE_BYTES || assinatura !== 0xfeef04bd) return 0;
    escreverPonteiro(ctx, outPtr, (pBlock + VS_FIXEDFILEINFO_OFFSET_BYTES) >>> 0);
    if (lenPtr) escreverU32(ctx, lenPtr, VS_FIXEDFILEINFO_SIZE_BYTES);
    return 1;
  });

  const fabricaPathExists = (wide: boolean): Fabrica => (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return 0;
    const path = wide ? lerStringW(ctx, ptr) : lerStringA(ctx, ptr);
    return pathExisteVirtual(path) ? 1 : 0;
  };
  reg('SHLWAPI.DLL', 'PathFileExistsW', 4, fabricaPathExists(true));
  reg('SHLWAPI.DLL', 'PathFileExistsA', 4, fabricaPathExists(false));

  reg('SHLWAPI.DLL', 'PathIsDirectoryW', 4, (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return 0;
    return pathEhDiretorioVirtual(lerStringW(ctx, ptr)) ? 1 : 0;
  });

  return [...SHELL_HANDLERS_ESPERADOS];
}
