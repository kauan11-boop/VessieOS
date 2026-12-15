import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers GDI (x64 ABI) do runtime principal — módulo isolado, fiado pelo
 * `runtime.ts` (`wire('gdi')` no install, depois do shim de ABI).
 *
 * Evidência:
 * - Rodada 1 (inventário PE): `UnityPlayer.dll` importa de GDI32 exatamente
 *   `GetDeviceCaps`, `SetPixelFormat`, `ChoosePixelFormat`, `SwapBuffers`.
 * - `runtime.ts` atual: `registerGdi32()` cobre só TextOutA/W, SetBkMode,
 *   SetTextColor, GetStockObject, CreateSolidBrush, DeleteObject,
 *   SelectObject (-> 0) e Rectangle; GetDC/ReleaseDC existem como uNoop de
 *   USER32 (`GetDC -> 0`, `ReleaseDC -> 1`). Este módulo supre o miolo
 *   OpenGL/GDI que falta com retornos plausíveis x64; NÃO desenha nada.
 *
 * Padrão `unity-stubs.ts`: registry aceito em 3 formas (HleRegistry puro,
 * engine com `registerHle`, ou objeto com `.hle`); handlers detectam x64 em
 * runtime (`regs[]`/`rip` na CPU) e fazem o retorno de 8 bytes manualmente
 * + `deferReturn()`; em x86 usam `setReturn`+`retCdecl()`. Handles
 * sintéticos ficam < 2^32 (AddressSpace trunca endereços em 32 bits).
 * Única correção ao padrão: args x64 na pilha a partir do 5º ficam em
 * `rsp+40+8*(i-4)` (retaddr 8 + shadow space 32), como no shim do runtime
 * (runtime.ts:383) — unity-stubs lê `rsp+8+...`, dentro do shadow space.
 *
 * `GetDC`/`ReleaseDC` são registrados em GDI32.DLL e USER32.DLL: o canônico
 * Win32 é USER32 (onde o runtime os tem hoje), mas imports OpenGL/GDI os
 * pedem também via GDI32. `DescribePixelFormat` entra como apoio do par
 * Set/ChoosePixelFormat: iPixelFormat=0/query retorna o maior formato (1)
 * e preenche o PIXELFORMATDESCRIPTOR quando há ponteiro válido.
 */

export type LogLevelGdiHandlers = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface OpcoesGdiHandlers {
  /** Log das chamadas (ex.: repassar ao `Win32Runtime.log`). Default: console.warn. */
  log?: (level: LogLevelGdiHandlers, message: string) => void;
  /** HORZRES/DESKTOPHORZRES/PHYSICALWIDTH. Default: 1280. */
  width?: number;
  /** VERTRES/DESKTOPVERTRES/PHYSICALHEIGHT. Default: 720. */
  height?: number;
  /** BITSPIXEL/COLORRES. Default: 32. */
  bitsPixel?: number;
  /** LOGPIXELSX/Y. Default: 96. */
  dpi?: number;
  /** VREFRESH. Default: 60. */
  refreshHz?: number;
  /**
   * Desenha texto na superfície resolvida a partir do HDC (o runtime resolve
   * dcs->surfaces->textOut). Sem ele, TextOut vira no-op logado — regressão:
   * o inline do runtime desenhava, mas este módulo registra depois e vencia.
   */
  drawTextOut?: (hdc: number, x: number, y: number, text: string, wide: boolean) => void;
}

type HandlerGdiHandlers = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroGdiHandlers =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerGdiHandlers): void }
  | { hle: HleRegistry };

type RegistrarInterno = (dll: string, fn: string, handler: HandlerGdiHandlers) => void;

function resolverRegistro(registry: RegistroGdiHandlers): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerGdiHandlers) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerGdiHandlers) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerGdiHandlers) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[GDI] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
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
      const addr = (rsp + 40 + 8 * (i - 4)) >>> 0; // retaddr(8) + shadow space(32)
      if (cpu.readU64) return Number(cpu.readU64(addr) & 0xffffffffn) >>> 0;
    } catch { /* cai para 0 abaixo */ }
    return 0;
  }
  return ctx.getArg(i) >>> 0;
}

function definirRetorno(ctx: HleContext, valor: number, argBytesX86 = 0): void {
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
  ctx.retStdcall(argBytesX86);
}

function escreverBytesSeguro(ctx: HleContext, addr: number, bytes: Uint8Array): boolean {
  if (!addr) return false;
  try {
    ctx.writeBytes(addr >>> 0, bytes);
    return true;
  } catch {
    return false;
  }
}

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const GDI_HANDLERS_ESPERADOS: string[] = [
  'GDI32.DLL!GetDeviceCaps',
  'GDI32.DLL!SetPixelFormat',
  'GDI32.DLL!ChoosePixelFormat',
  'GDI32.DLL!DescribePixelFormat',
  'GDI32.DLL!SwapBuffers',
  'GDI32.DLL!GetDC',
  'GDI32.DLL!ReleaseDC',
  'GDI32.DLL!DeleteDC',
  'GDI32.DLL!CreateCompatibleDC',
  'GDI32.DLL!BitBlt',
  'GDI32.DLL!TextOutW',
  'GDI32.DLL!TextOutA',
  'GDI32.DLL!SelectObject',
  'USER32.DLL!GetDC',
  'USER32.DLL!ReleaseDC',
];

/**
 * Registra os handlers GDI neste registry. Idempotente na prática
 * (registrar de novo sobrescreve o handler anterior, como no HleRegistry).
 * Nunca lança por chamada do guest: erro interno vira retorno 0 + log
 * `error`. Retorna as chaves canônicas registradas.
 */
export function registerGdiHandlers(registry: RegistroGdiHandlers, opts: OpcoesGdiHandlers = {}): string[] {
  const registrar = resolverRegistro(registry);
  const log: (level: LogLevelGdiHandlers, message: string) => void =
    opts.log ?? ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  const width = Math.max(1, Math.floor(opts.width ?? 1280));
  const height = Math.max(1, Math.floor(opts.height ?? 720));
  const bitsPixel = Math.max(1, Math.floor(opts.bitsPixel ?? 32));
  const dpi = Math.max(1, Math.floor(opts.dpi ?? 96));
  const refreshHz = Math.max(0, Math.floor(opts.refreshHz ?? 60));

  const chamadas = new Map<string, number>();
  let seqDc = 0;
  let seqObj = 0;
  const novoDC = (): number => (0x0d000100 + (seqDc++) * 0x10) >>> 0;
  const novoObjeto = (): number => (0x0d100100 + (seqObj++) * 0x10) >>> 0;
  const dcPorHwnd = new Map<number, number>(); // GetDC: mesmo HWND -> mesmo DC
  const objPorDc = new Map<number, number>(); // SelectObject: DC -> objeto corrente

  const contar = (chave: string): number => {
    const n = (chamadas.get(chave) ?? 0) + 1;
    chamadas.set(chave, n);
    return n;
  };

  type Fabrica = (ctx: HleContext, chave: string) => number;
  // Bytes de pilha x86 por função (stdcall): nº de args × 4 (antes: retCdecl sempre — vazava pilha).
  const ARG_BYTES_X86: Record<string, number> = {
    GetDeviceCaps: 8, SetPixelFormat: 12, ChoosePixelFormat: 8, DescribePixelFormat: 16,
    SwapBuffers: 4, GetDC: 4, ReleaseDC: 8, CreateCompatibleDC: 4, DeleteDC: 4,
    BitBlt: 36, TextOutW: 20, TextOutA: 20, SelectObject: 8, DeleteObject: 4,
    CreateSolidBrush: 4, GetStockObject: 4, SetBkMode: 8, SetTextColor: 8,
  };
  const handlerGenerico = (fabrica: Fabrica, chavePadrao: string): HandlerGdiHandlers => (ctx) => {
    const imp = (ctx as unknown as { imp?: { displayName?: string } }).imp;
    const chave = (imp?.displayName ?? chavePadrao).toUpperCase();
    const argBytes = ARG_BYTES_X86[chave.split('!')[1] ?? ''] ?? 0;
    const n = contar(chave);
    try {
      const valor = fabrica(ctx, chave);
      log('api', `[GDI] ${chave} -> ${valor >>> 0} (no-op seguro, chamada #${n})`);
      definirRetorno(ctx, valor, argBytes);
    } catch (erro) {
      log('error', `[GDI] ${chave} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno 0`);
      try { definirRetorno(ctx, 0, argBytes); } catch { /* nada mais a fazer */ }
    }
  };

  /** Registra um handler simples cujo retorno é produzido por `fabrica`. */
  const reg = (dll: string, fn: string, fabrica: Fabrica): void => {
    registrar(dll, fn, handlerGenerico(fabrica, `${dll}!${fn}`));
  };

  const i32 = (ctx: HleContext, idx: number): number => lerArg(ctx, idx) | 0;

  // --- GetDeviceCaps(HDC, iCap) -> int (wingdi.h) ---
  const caps = new Map<number, number>([
    [0, 0], // DRIVERVERSION
    [2, 1], // TECHNOLOGY = DT_RASDISPLAY
    [4, Math.round((width * 25.4) / dpi)], // HORZSIZE (mm)
    [6, Math.round((height * 25.4) / dpi)], // VERTSIZE (mm)
    [8, width], // HORZRES
    [10, height], // VERTRES
    [12, bitsPixel], // BITSPIXEL
    [14, 1], // PLANES
    [16, 256], // NUMBRUSHES
    [18, 256], // NUMPENS
    [20, 256], // NUMMARKERS
    [22, 256], // NUMFONTS
    [24, bitsPixel >= 24 ? 0x1000000 : 1 << bitsPixel], // NUMCOLORS
    [26, 0], // PDEVICE
    [28, 36], // ASPECTX
    [30, 36], // ASPECTY
    [32, (36 << 16) | 36], // ASPECTXY
    [88, dpi], // LOGPIXELSX
    [90, dpi], // LOGPIXELSY
    [104, 256], // SIZEPALETTE
    [106, 20], // NUMRESERVED
    [108, bitsPixel], // COLORRES
    [110, width], // PHYSICALWIDTH
    [111, height], // PHYSICALHEIGHT
    [112, 0], // PHYSICALOFFSETX
    [113, 0], // PHYSICALOFFSETY
    [114, 1], // SCALINGFACTORX
    [115, 1], // SCALINGFACTORY
    [116, refreshHz], // VREFRESH
    [117, height], // DESKTOPVERTRES
    [118, width], // DESKTOPHORZRES
  ]);
  reg('GDI32.DLL', 'GetDeviceCaps', (ctx) => caps.get(i32(ctx, 1)) ?? 0);

  // --- Pixel format (OpenGL/WGL): único formato sintético nº 1 ---
  reg('GDI32.DLL', 'SetPixelFormat', () => 1); // BOOL: formato aceito
  reg('GDI32.DLL', 'ChoosePixelFormat', () => 1); // int: índice do formato escolhido
  reg('GDI32.DLL', 'DescribePixelFormat', (ctx) => {
    // (HDC, iPixelFormat, nBytes, PPIXELFORMATDESCRIPTOR) -> UINT (maior formato = 1)
    const iFmt = i32(ctx, 1);
    const ppfd = lerArg(ctx, 3);
    if (ppfd && (iFmt === 0 || iFmt === 1)) {
      const b = new Uint8Array(40); // sizeof(PIXELFORMATDESCRIPTOR)
      const dv = new DataView(b.buffer);
      dv.setUint16(0, 40, true); // nSize
      dv.setUint16(2, 1, true); // nVersion
      dv.setUint32(4, 0x00000004 | 0x00000020 | 0x00000001, true); // PFD_DRAW_TO_WINDOW|SUPPORT_OPENGL|DOUBLEBUFFER
      dv.setUint8(8, 0); // iPixelType = PFD_TYPE_RGBA
      dv.setUint8(9, bitsPixel); // cColorBits
      dv.setUint8(10, 8); // cRedBits
      dv.setUint8(11, 0); // cRedShift
      dv.setUint8(12, 8); // cGreenBits
      dv.setUint8(13, 8); // cGreenShift
      dv.setUint8(14, 8); // cBlueBits
      dv.setUint8(15, 16); // cBlueShift
      dv.setUint8(16, 8); // cAlphaBits
      dv.setUint8(17, 24); // cAlphaShift
      dv.setUint8(18, 0); // cAccumBits
      dv.setUint8(23, 24); // cDepthBits
      dv.setUint8(24, 8); // cStencilBits
      escreverBytesSeguro(ctx, ppfd, b);
    }
    return 1; // maiorPixelFormat = 1 (também quando iFmt > 1 ou query com 0)
  });
  reg('GDI32.DLL', 'SwapBuffers', () => 1); // BOOL: present no-op

  // --- DCs ---
  const fabricaGetDC: Fabrica = (ctx) => {
    const hwnd = lerArg(ctx, 0);
    const existente = dcPorHwnd.get(hwnd);
    if (existente !== undefined) return existente;
    const dc = novoDC();
    dcPorHwnd.set(hwnd, dc);
    return dc;
  };
  const fabricaReleaseDC: Fabrica = (ctx) => {
    // (HWND, HDC) -> int; libera o vínculo HWND->DC quando é o DC corrente.
    const hwnd = lerArg(ctx, 0);
    const hdc = lerArg(ctx, 1);
    if (dcPorHwnd.get(hwnd) === hdc) dcPorHwnd.delete(hwnd);
    return 1;
  };
  reg('GDI32.DLL', 'GetDC', fabricaGetDC);
  reg('USER32.DLL', 'GetDC', fabricaGetDC);
  reg('GDI32.DLL', 'ReleaseDC', fabricaReleaseDC);
  reg('USER32.DLL', 'ReleaseDC', fabricaReleaseDC);
  reg('GDI32.DLL', 'DeleteDC', () => 1); // BOOL: DC de memória esquecido
  reg('GDI32.DLL', 'CreateCompatibleDC', () => novoDC()); // HDC sintético novo

  // --- Desenho no-op (logado, sem superfície) ---
  reg('GDI32.DLL', 'BitBlt', (ctx) => {
    // (HDC dest, x, y, cx, cy, HDC src, xSrc, ySrc, DWORD rop) -> BOOL
    log('api', `[GDI] BitBlt(dest=${hexGdi(lerArg(ctx, 0))}, x=${i32(ctx, 1)}, y=${i32(ctx, 2)}, `
      + `cx=${i32(ctx, 3)}, cy=${i32(ctx, 4)}, src=${hexGdi(lerArg(ctx, 5))}, `
      + `xSrc=${i32(ctx, 6)}, ySrc=${i32(ctx, 7)}, rop=0x${lerArg(ctx, 8).toString(16)}) no-op`);
    return 1;
  });
  const lerTextoSeguro = (ctx: HleContext, ptr: number, cch: number, wide: boolean): string => {
    const mem = (ctx as unknown as { mem?: { readU8?: (a: number) => number; readU16?: (a: number) => number } }).mem;
    if (!ptr || !mem || cch <= 0) return '';
    try {
      let out = '';
      const n = Math.min(4096, cch);
      for (let i = 0; i < n; i++) {
        const ch = wide ? (mem.readU16?.((ptr + i * 2) >>> 0) ?? 0) : (mem.readU8?.((ptr + i) >>> 0) ?? 0);
        if (ch === 0) break;
        out += String.fromCharCode(ch & 0xffff);
      }
      return out.length > 64 ? `${out.slice(0, 64)}…` : out;
    } catch {
      return '';
    }
  };
  const fabricaTextOut = (wide: boolean): Fabrica => (ctx) => {
    // (HDC, x, y, LPCWSTR/LPCSTR, cch) -> BOOL
    const hdc = lerArg(ctx, 0);
    const x = i32(ctx, 1);
    const y = i32(ctx, 2);
    const texto = lerTextoSeguro(ctx, lerArg(ctx, 3), Math.max(0, i32(ctx, 4)), wide);
    let drew = false;
    if (opts.drawTextOut && texto) {
      try { opts.drawTextOut(hdc, x, y, texto, wide); drew = true; } catch { drew = false; }
    }
    log('api', `[GDI] ${wide ? 'TextOutW' : 'TextOutA'}(hdc=${hexGdi(hdc)}, x=${x}, y=${y}, "${texto}")${drew ? '' : ' no-op'}`);
    return 1;
  };
  reg('GDI32.DLL', 'TextOutW', fabricaTextOut(true));
  reg('GDI32.DLL', 'TextOutA', fabricaTextOut(false));

  // --- SelectObject(HDC, HGDIOBJ) -> HGDIOBJ anterior (sintético na 1ª vez) ---
  reg('GDI32.DLL', 'SelectObject', (ctx) => {
    const hdc = lerArg(ctx, 0);
    const novo = lerArg(ctx, 1);
    const anterior = objPorDc.get(hdc) ?? novoObjeto();
    if (novo) objPorDc.set(hdc, novo);
    return anterior;
  });

  return [...GDI_HANDLERS_ESPERADOS];
}

function hexGdi(v: number): string {
  return `0x${(v >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}
