import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers WS2_32 mínimos e honestos.
 *
 * Antes desta rodada WS2_32 tinha ZERO handlers: o módulo nem constava de
 * `KNOWN_SYSTEM_MODULES`, então `LoadLibraryW("ws2_32")`/import estático não
 * resolviam e o dispatch sem handler devolvia 0 silencioso (um `socket()`
 * "bem-sucedido" com fd 0!).
 *
 * Escopo real implementado:
 * - `WSAStartup`/`WSACleanup`: negociação de versão com WSADATA preenchido;
 * - `htons/htonl/ntohs/ntohl`: conversão de ordem de bytes (pura);
 * - `inet_addr`/`inet_ntoa`: conversão dotted-quad <-> u32 (pura);
 * - `WSAGetLastError`/`WSASetLastError`: erro da sessão winsock.
 * Tudo que exige socket de verdade (`socket/connect/send/recv/bind/listen/
 * accept/select/getaddrinfo/...`) retorna SOCKET_ERROR/INVALID_SOCKET/
 * WSAENOTSUP (10045) de forma explícita e logada — o navegador não tem
 * sockets TCP crus (só Fetch/WebSocket com semântica distinta), então
 * fingir sucesso seria pior que falhar de forma definida.
 */

export type LogLevelWinsock = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface OpcoesWinsockHandlers {
  log?: (level: LogLevelWinsock, message: string) => void;
  setLastError?: (code: number) => void;
  readStringA?: (ptr: number) => string;
  allocBytes?: (size: number, align?: number) => number;
}

type HandlerWinsock = (ctx: HleContext) => void;
export type RegistroWinsockHandlers =
  | HleRegistry
  | { register(dll: string, functionName: string, handler: HandlerWinsock): void }
  | { registerHle(dll: string, functionName: string, handler: HandlerWinsock): void }
  | { hle: { register(dll: string, functionName: string, handler: HandlerWinsock): void } };

export const WINSOCK_HANDLERS_ESPERADOS: string[] = [
  'WS2_32.DLL!WSAStartup',
  'WS2_32.DLL!WSACleanup',
  'WS2_32.DLL!WSAGetLastError',
  'WS2_32.DLL!WSASetLastError',
  'WS2_32.DLL!socket',
  'WS2_32.DLL!closesocket',
  'WS2_32.DLL!bind',
  'WS2_32.DLL!listen',
  'WS2_32.DLL!accept',
  'WS2_32.DLL!connect',
  'WS2_32.DLL!send',
  'WS2_32.DLL!recv',
  'WS2_32.DLL!sendto',
  'WS2_32.DLL!recvfrom',
  'WS2_32.DLL!select',
  'WS2_32.DLL!getaddrinfo',
  'WS2_32.DLL!freeaddrinfo',
  'WS2_32.DLL!inet_addr',
  'WS2_32.DLL!inet_ntoa',
  'WS2_32.DLL!htons',
  'WS2_32.DLL!htonl',
  'WS2_32.DLL!ntohs',
  'WS2_32.DLL!ntohl',
];

const WSAENOTSUP = 10045;
const INVALID_SOCKET = 0xffffffff;

function resolverRegistro(registry: RegistroWinsockHandlers): (dll: string, fn: string, h: HandlerWinsock) => void {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerWinsock) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerWinsock) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerWinsock) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[winsock] registry sem register/registerHle/hle.register.');
}

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

/** Arg i sem truncar VA de 64 bits (mesmo padrão de com.ts/files.ts). */
function lerArg(ctx: HleContext, i: number): number {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    const regsIdx = [1, 2, 8, 9];
    if (i < 4) return Number(cpu.regs[regsIdx[i]]);
    try {
      const rsp = Number(cpu.regs[4]);
      const addr = rsp + 40 + 8 * (i - 4); // ret addr (8) + shadow space (32)
      if (cpu.readU64) return Number(cpu.readU64(addr));
    } catch { /* cai para 0 */ }
    return 0;
  }
  return ctx.getArg(i) >>> 0;
}

function definirRetorno(ctx: HleContext, valor: number, argBytes: number): void {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; rip?: bigint; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    cpu.regs[0] = BigInt(valor >>> 0) & 0xffffffffffffffffn;
    try {
      const rsp = Number(cpu.regs[4]);
      const retAddr = cpu.readU64 ? cpu.readU64(rsp) : BigInt(ctx.readU32(rsp));
      cpu.regs[4] = (cpu.regs[4] + 8n) & 0xffffffffffffffffn;
      if (cpu.rip !== undefined) cpu.rip = retAddr;
    } catch { /* deferReturn evita ret duplicado */ }
    ctx.deferReturn();
    return;
  }
  ctx.setReturn(valor >>> 0);
  if (typeof ctx.retStdcall === 'function') ctx.retStdcall(argBytes);
}

function swap16(v: number): number { return ((v & 0xff) << 8) | ((v >> 8) & 0xff); }
function swap32(v: number): number {
  return ((((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >> 8) & 0xff00) | ((v >> 24) & 0xff)) >>> 0);
}

export function registerWinsockHandlers(registry: RegistroWinsockHandlers, opts: OpcoesWinsockHandlers = {}): string[] {
  const reg = resolverRegistro(registry);
  const log = opts.log ?? (() => {});
  let lastError = 0;
  let started = false;
  let ntoaBuffer = 0;
  const setErr = (code: number): void => {
    lastError = code;
    try { opts.setLastError?.(code); } catch { /* ignore */ }
  };
  const unsupported = (nome: string, ctx: HleContext, argBytes: number, retorno: number): void => {
    setErr(WSAENOTSUP);
    log('warn', `[WS2_32] ${nome}: rede não suportada no navegador (WSAENOTSUP)`);
    definirRetorno(ctx, retorno, argBytes);
  };

  reg('WS2_32.DLL', 'WSAStartup', (ctx) => {
    const requested = lerArg(ctx, 0) & 0xffff;
    const dataPtr = lerArg(ctx, 1);
    if (!dataPtr) {
      definirRetorno(ctx, 10022, 8); // WSAEINVAL
      return;
    }
    // WSADATA: wVersion(2) wHighVersion(2) iMaxUdpDg(2) iMaxSockets(2)
    // szDescription[257] szSystemStatus[129] iVendorInfo(2) = 398 bytes.
    const version = requested === 0x0101 ? 0x0101 : 0x0202;
    ctx.writeBytes(dataPtr, new Uint8Array(398));
    ctx.writeU32(dataPtr, version | (0x0202 << 16));
    ctx.writeU32(dataPtr + 4, 512 | (64 << 16));
    const desc = 'VessieOS Winsock 2.2 (sem rede real)';
    const enc = new TextEncoder();
    ctx.writeBytes(dataPtr + 8, enc.encode(desc));
    ctx.writeBytes(dataPtr + 8 + 257, enc.encode('VessieOS'));
    started = true;
    log('api', `[WS2_32] WSAStartup(0x${requested.toString(16)}) -> 0 (versão 2.2)`);
    definirRetorno(ctx, 0, 8);
  });

  reg('WS2_32.DLL', 'WSACleanup', (ctx) => {
    started = false;
    definirRetorno(ctx, 0, 0);
  });

  reg('WS2_32.DLL', 'WSAGetLastError', (ctx) => {
    definirRetorno(ctx, lastError, 0);
  });

  reg('WS2_32.DLL', 'WSASetLastError', (ctx) => {
    setErr(lerArg(ctx, 0) | 0);
    definirRetorno(ctx, 0, 4);
  });

  reg('WS2_32.DLL', 'socket', (ctx) => { void started; unsupported('socket', ctx, 12, INVALID_SOCKET); });
  reg('WS2_32.DLL', 'closesocket', (ctx) => { unsupported('closesocket', ctx, 4, 0xffffffff); });
  reg('WS2_32.DLL', 'bind', (ctx) => { unsupported('bind', ctx, 12, 0xffffffff); });
  reg('WS2_32.DLL', 'listen', (ctx) => { unsupported('listen', ctx, 8, 0xffffffff); });
  reg('WS2_32.DLL', 'accept', (ctx) => { unsupported('accept', ctx, 12, INVALID_SOCKET); });
  reg('WS2_32.DLL', 'connect', (ctx) => { unsupported('connect', ctx, 12, 0xffffffff); });
  reg('WS2_32.DLL', 'send', (ctx) => { unsupported('send', ctx, 16, 0xffffffff); });
  reg('WS2_32.DLL', 'recv', (ctx) => { unsupported('recv', ctx, 16, 0xffffffff); });
  reg('WS2_32.DLL', 'sendto', (ctx) => { unsupported('sendto', ctx, 24, 0xffffffff); });
  reg('WS2_32.DLL', 'recvfrom', (ctx) => { unsupported('recvfrom', ctx, 24, 0xffffffff); });
  reg('WS2_32.DLL', 'select', (ctx) => { unsupported('select', ctx, 20, 0xffffffff); });
  reg('WS2_32.DLL', 'getaddrinfo', (ctx) => { unsupported('getaddrinfo', ctx, 16, WSAENOTSUP); });
  reg('WS2_32.DLL', 'freeaddrinfo', (ctx) => { definirRetorno(ctx, 0, 4); });

  reg('WS2_32.DLL', 'htons', (ctx) => { definirRetorno(ctx, swap16(lerArg(ctx, 0) & 0xffff), 4); });
  reg('WS2_32.DLL', 'ntohs', (ctx) => { definirRetorno(ctx, swap16(lerArg(ctx, 0) & 0xffff), 4); });
  reg('WS2_32.DLL', 'htonl', (ctx) => { definirRetorno(ctx, swap32(lerArg(ctx, 0)), 4); });
  reg('WS2_32.DLL', 'ntohl', (ctx) => { definirRetorno(ctx, swap32(lerArg(ctx, 0)), 4); });

  reg('WS2_32.DLL', 'inet_addr', (ctx) => {
    const ptr = lerArg(ctx, 0);
    let s = '';
    try { s = (opts.readStringA ? opts.readStringA(ptr) : ctx.readCString(ptr)) ?? ''; } catch { s = ''; }
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s.trim());
    if (!m) { definirRetorno(ctx, INVALID_SOCKET, 4); return; }
    const parts = m.slice(1).map((p) => Number(p));
    if (parts.some((p) => p > 255)) { definirRetorno(ctx, INVALID_SOCKET, 4); return; }
    // Ordem de rede na memória: primeiro octeto no menor endereço.
    const val = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
    definirRetorno(ctx, swap32(val), 4);
  });

  reg('WS2_32.DLL', 'inet_ntoa', (ctx) => {
    const ptr = lerArg(ctx, 0);
    let dotted = '0.0.0.0';
    try {
      const v = ctx.readU32(ptr) >>> 0;
      dotted = `${v & 0xff}.${(v >> 8) & 0xff}.${(v >> 16) & 0xff}.${(v >> 24) & 0xff}`;
    } catch { /* mantém 0.0.0.0 */ }
    try {
      if (!ntoaBuffer && opts.allocBytes) ntoaBuffer = opts.allocBytes(16, 8);
      if (ntoaBuffer) {
        ctx.writeBytes(ntoaBuffer, new TextEncoder().encode(dotted + '\0'));
        definirRetorno(ctx, ntoaBuffer, 4);
        return;
      }
    } catch { /* cai para retorno 0 honesto abaixo */ }
    definirRetorno(ctx, 0, 4);
  });

  return [...WINSOCK_HANDLERS_ESPERADOS];
}
