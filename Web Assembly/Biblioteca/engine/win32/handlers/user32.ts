import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';
import type {
  Win32Host, Win32Msg, Win32Surface, Win32Window, Win32WndClass,
} from '../types';

/**
 * Handlers HLE mínimos de USER32 sobre o estado do `Win32Runtime` — módulo
 * isolado, sem fiação no runtime (quem integra chama
 * `registerUser32Handlers(registry, runtime)`, ex.: com `engine.hle`).
 *
 * Contrato do runtime (lido de win32/runtime.ts + types.ts): mapas públicos
 * `windows`/`classes`/`surfaces`/`dcs`/`classAtoms`, fila pública `messages`,
 * `host` (Win32Host|null), `log`, `readStringA/W` e `postMessage` opcionais.
 * NÃO usa os métodos privados do runtime (`allocHandle`, `atomForClass`,
 * `destroyWindow`, `callEmulated`): handles/átomos têm sequência local que
 * pula valores já ocupados nos mapas, e DestroyWindow limpa windows/DCs/
 * superfícies/mensagens pendentes (o `destroyWindow` do runtime só posta
 * WM_DESTROY e esconde — deixaria entradas stale).
 *
 * ABI (padrão unity-stubs.ts): alvo Unity x64 — argumentos em
 * RCX/RDX/R8/R9 (+ pilha após shadow space de 32 bytes), structs no layout
 * x64 (WNDCLASSExW de 80 bytes, MSG de 48 bytes, ponteiros de 8 bytes
 * truncados a 32 bits, como no restante da engine) e retorno manual de 8
 * bytes com `deferReturn()`. Sem CPU x64 detectada, usa getArg/retCdecl e
 * os layouts x86. DispatchMessage é mínimo: lê o MSG, loga e retorna 0 —
 * a chamada ao WndProc emulado (`callEmulated`) continua sendo do runtime.
 */

export type LogLevelUser32Handlers = 'info' | 'warn' | 'error' | 'api' | 'ok';
type HandlerUser32Handlers = (ctx: HleContext) => void;

/** Superfície estrutural mínima do Win32Runtime usada por estes handlers. */
export interface User32RuntimeLike {
  readonly windows: Map<number, Win32Window>;
  readonly classes: Map<string, Win32WndClass>;
  readonly messages: Win32Msg[];
  readonly surfaces: Map<number, Win32Surface>;
  readonly dcs: Map<number, { hwnd: number }>;
  /** Nome de classe (lower) -> átomo estável; opcional (mapa local se ausente). */
  readonly classAtoms?: Map<string, number>;
  host: Win32Host | null;
  log?(level: LogLevelUser32Handlers, message: string): void;
  readStringA?(ptr: number): string;
  readStringW?(ptr: number): string;
  postMessage?(hwnd: number, message: number, wParam?: number, lParam?: number): void;
  /** Chama função do guest sincronamente (x64 ABI) — DispatchMessage/WM_CREATE. */
  callGuestFunctionSync?(target: number, args: number[], maxSteps?: number): number;
  /** Estado de teclado do host (frame preenche) p/ GetAsyncKeyState/TranslateMessage. */
  readonly keysDown?: Set<number>;
  /** Gate de sono da thread principal (performance.now ms) — GetMessage vazio bloqueia nele. */
  sleepUntilMs?: number;
  /** Engine (gate espelhado p/ o run() parar dentro da fatia). */
  readonly engine?: { sleepUntilMs: number };
}

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroUser32Handlers =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerUser32Handlers): void }
  | { hle: HleRegistry };

type RegistrarInterno = (dll: string, fn: string, handler: HandlerUser32Handlers) => void;

function resolverRegistro(registry: RegistroUser32Handlers): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerUser32Handlers) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerUser32Handlers) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerUser32Handlers) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[USER32-HANDLERS] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

/** Lê o argumento i (0-based): x64 → RCX,RDX,R8,R9 + pilha (retaddr + shadow 32B); x86 → pilha. */
function lerArg(ctx: HleContext, i: number): number {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) return Number(cpu.regs[regsIdx[i]] & 0xffffffffn) >>> 0;
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const addr = (rsp + 8 + 32 + 8 * (i - 4)) >>> 0;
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
  // WINAPI é stdcall: quem chama espera o callee limpar argBytes (antes: retCdecl sempre — vazava pilha x86).
  ctx.retStdcall(argBytesX86);
}

type Memoria = {
  readU32?(a: number): number; readU16?(a: number): number; readU8?(a: number): number;
  writeU32?(a: number, v: number): void; writeBytes?(a: number, d: Uint8Array): void;
  readCString?(a: number, m?: number): string;
};

function lerU32(ctx: HleContext, addr: number): number {
  try {
    const mem = (ctx as unknown as { mem?: Memoria }).mem;
    if (mem?.readU32) return mem.readU32(addr >>> 0) >>> 0;
    if (typeof ctx.readU32 === 'function') return ctx.readU32(addr >>> 0) >>> 0;
  } catch { /* endereço inválido: campo vira 0 */ }
  return 0;
}

function escreverU32(ctx: HleContext, addr: number, valor: number): void {
  try {
    const mem = (ctx as unknown as { mem?: Memoria }).mem;
    if (mem?.writeU32) { mem.writeU32(addr >>> 0, valor >>> 0); return; }
    if (typeof ctx.writeU32 === 'function') ctx.writeU32(addr >>> 0, valor >>> 0);
  } catch { /* buffer inválido: ignora (handler mínimo não lança) */ }
}

function lerU16(ctx: HleContext, addr: number): number {
  try {
    const mem = (ctx as unknown as { mem?: Memoria }).mem;
    if (mem?.readU16) return mem.readU16(addr >>> 0) & 0xffff;
    return (lerU32(ctx, addr) & 0xffff) >>> 0;
  } catch { return 0; }
}

function lerStringFallback(ctx: HleContext, ptr: number, wide: boolean): string {
  if (!ptr) return '';
  try {
    const mem = (ctx as unknown as { mem?: Memoria }).mem;
    if (!wide && mem?.readCString) return mem.readCString(ptr >>> 0, 4096);
  } catch { /* segue para leitura manual */ }
  let out = '';
  for (let i = 0; i < 4096; i++) {
    const ch = wide ? lerU16(ctx, (ptr + i * 2) >>> 0) : (lerU32(ctx, ptr + i) & 0xff);
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out;
}

// Constantes Win32 locais (subset; types.ts já exporta a maioria, mas
// WM_CREATE etc. são originadas aqui para não depender de re-export).
const WM_CREATE = 0x0001;
const WM_DESTROY = 0x0002;
const WM_PAINT = 0x000f;
const WM_QUIT = 0x0012;
const WM_SHOWWINDOW = 0x0018;
const SW_HIDE = 0;
const WS_VISIBLE = 0x10000000;
const CW_USEDEFAULT_U32 = 0x80000000;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
function hex32(n: number): string { return '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0'); }

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const USER32_HANDLERS_ESPERADOS: string[] = [
  'USER32.DLL!RegisterClassExW',
  'USER32.DLL!RegisterClassExA',
  'USER32.DLL!RegisterClassW',
  'USER32.DLL!RegisterClassA',
  'USER32.DLL!CreateWindowExW',
  'USER32.DLL!CreateWindowExA',
  'USER32.DLL!DestroyWindow',
  'USER32.DLL!ShowWindow',
  'USER32.DLL!UpdateWindow',
  'USER32.DLL!SetWindowPos',
  'USER32.DLL!GetMessageW',
  'USER32.DLL!GetMessageA',
  'USER32.DLL!PeekMessageW',
  'USER32.DLL!PeekMessageA',
  'USER32.DLL!DispatchMessageW',
  'USER32.DLL!DispatchMessageA',
  'USER32.DLL!PostQuitMessage',
  'USER32.DLL!DefWindowProcW',
  'USER32.DLL!DefWindowProcA',
  'USER32.DLL!GetDC',
  'USER32.DLL!ReleaseDC',
  'USER32.DLL!GetSystemMetrics',
  'USER32.DLL!GetWindowRect',
  'USER32.DLL!IsWindow',
  'USER32.DLL!GetWindowTextW',
  'USER32.DLL!GetWindowTextA',
  'USER32.DLL!GetWindowTextLengthW',
  'USER32.DLL!GetWindowTextLengthA',
  'USER32.DLL!GetCursorPos',
  'USER32.DLL!GetAsyncKeyState',
  'USER32.DLL!SetWindowTextW',
  'USER32.DLL!SetWindowTextA',
  'USER32.DLL!InvalidateRect',
  'USER32.DLL!SendMessageW',
  'USER32.DLL!SendMessageA',
  'USER32.DLL!TranslateMessage',
];

/**
 * Registra os handlers mínimos de USER32 neste registry, operando sobre o
 * estado do `runtime` dado (mesmos mapas/fila). Nunca lança por chamada do
 * guest: erro interno vira retorno 0 + log `error`. Registrar de novo
 * sobrescreve o handler anterior (semântica do HleRegistry). Retorna as
 * chaves canônicas registradas.
 */
export function registerUser32Handlers(registry: RegistroUser32Handlers, runtime: User32RuntimeLike): string[] {
  const registrar = resolverRegistro(registry);
  const log: (level: LogLevelUser32Handlers, message: string) => void =
    // bind obrigatório: log() do runtime usa this.host — desvinculado lançava
    // "reading 'host'" e o dispatch devolvia 0 (CreateWindowExW falhava).
    (typeof runtime.log === 'function' ? runtime.log.bind(runtime) : ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } }));

  // Sequências locais (os allocadores do runtime são privados): handles
  // começam onde o runtime começa (0x1000) e átomos em 0xC001, sempre
  // pulando valores já ocupados nos mapas/registro do runtime.
  let nextHandle = 0x1000;
  let nextAtom = 0xc001;
  const atomsLocais = new Map<string, number>();

  const novoHandle = (): number => {
    let h = nextHandle;
    while (runtime.windows.has(h) || runtime.dcs.has(h) || runtime.surfaces.has(h)) h = (h + 1) >>> 0;
    nextHandle = (h + 1) >>> 0;
    return h >>> 0;
  };

  const atomParaClasse = (nameLower: string): number => {
    const mapa = runtime.classAtoms ?? atomsLocais;
    const existente = mapa.get(nameLower);
    if (existente !== undefined) return existente;
    const usados = new Set<number>([...mapa.values(), ...atomsLocais.values()]);
    let atom = nextAtom;
    while (usados.has(atom)) atom = (atom + 1) & 0xffff;
    if (atom < 0xc001) atom = 0xc001;
    nextAtom = (atom + 1) & 0xffff;
    if (nextAtom < 0xc001) nextAtom = 0xc001;
    mapa.set(nameLower, atom);
    return atom;
  };

  const classePorAtom = (atom: number): string | undefined => {
    for (const [nome, valor] of (runtime.classAtoms ?? atomsLocais)) if (valor === (atom & 0xffff)) return nome;
    for (const [nome, valor] of atomsLocais) if (valor === (atom & 0xffff)) return nome;
    return undefined;
  };

  const lerTexto = (ctx: HleContext, ptr: number, wide: boolean): string => {
    if (!ptr) return '';
    const primario = wide ? runtime.readStringW?.bind(runtime) : runtime.readStringA?.bind(runtime);
    if (primario) { try { return primario(ptr >>> 0); } catch { /* fallback manual abaixo */ } }
    return lerStringFallback(ctx, ptr, wide);
  };

  const enfileirar = (hwnd: number, message: number, wParam = 0, lParam = 0): void => {
    if (typeof runtime.postMessage === 'function') { runtime.postMessage(hwnd >>> 0, message >>> 0, wParam >>> 0, lParam >>> 0); return; }
    runtime.messages.push({ hwnd: hwnd >>> 0, message: message >>> 0, wParam: wParam >>> 0, lParam: lParam >>> 0, time: Date.now() >>> 0, pt: { x: 0, y: 0 } });
  };

  const atualizarSuperficie = (hwnd: number, win: Win32Window): void => {
    try { runtime.host?.updateWindowSurface?.(hwnd, win); }
    catch { /* host visual falhou: estado simulado continua válido */ }
  };

  /** Lê WNDCLASS/WNDCLASSEx no layout da ABI detectada (ptr de 8B no x64). */
  const lerClasse = (ctx: HleContext, ptr: number, ex: boolean): Win32WndClass => {
    const x64 = ehX64(ctx);
    const o = x64
      ? (ex
        ? { style: 4, proc: 8, cls: 16, wnd: 20, inst: 24, icon: 32, cursor: 40, br: 48, menu: 56, name: 64, iconSm: 72 }
        : { style: 0, proc: 8, cls: 16, wnd: 20, inst: 24, icon: 32, cursor: 40, br: 48, menu: 56, name: 64, iconSm: -1 })
      : (ex
        ? { style: 4, proc: 8, cls: 12, wnd: 16, inst: 20, icon: 24, cursor: 28, br: 32, menu: 36, name: 40, iconSm: 44 }
        : { style: 0, proc: 4, cls: 8, wnd: 12, inst: 16, icon: 20, cursor: 24, br: 28, menu: 32, name: 36, iconSm: -1 });
    const u = (rel: number): number => (rel < 0 ? 0 : lerU32(ctx, (ptr + rel) >>> 0));
    const cls: Win32WndClass = {
      name: '',
      style: u(o.style),
      lpfnWndProc: u(o.proc),
      cbClsExtra: u(o.cls) | 0,
      cbWndExtra: u(o.wnd) | 0,
      hInstance: u(o.inst),
      hIcon: u(o.icon),
      hCursor: u(o.cursor),
      hbrBackground: u(o.br),
      lpszMenuName: u(o.menu),
      lpszClassName: u(o.name),
    };
    if (o.iconSm >= 0) cls.hIconSm = u(o.iconSm);
    if (ex) cls.cbSize = lerU32(ctx, ptr >>> 0);
    return cls;
  };

  /** Escreve MSG no layout da ABI detectada (x64: 48B com WPARAM/LPARAM de 8B). */
  const escreverMsg = (ctx: HleContext, lpMsg: number, msg: Win32Msg): void => {
    if (ehX64(ctx)) {
      escreverU32(ctx, lpMsg >>> 0, msg.hwnd >>> 0); escreverU32(ctx, (lpMsg + 4) >>> 0, 0);
      escreverU32(ctx, (lpMsg + 8) >>> 0, msg.message >>> 0); escreverU32(ctx, (lpMsg + 12) >>> 0, 0);
      escreverU32(ctx, (lpMsg + 16) >>> 0, msg.wParam >>> 0); escreverU32(ctx, (lpMsg + 20) >>> 0, 0);
      escreverU32(ctx, (lpMsg + 24) >>> 0, msg.lParam >>> 0); escreverU32(ctx, (lpMsg + 28) >>> 0, 0);
      escreverU32(ctx, (lpMsg + 32) >>> 0, msg.time >>> 0);
      escreverU32(ctx, (lpMsg + 36) >>> 0, msg.pt.x >>> 0);
      escreverU32(ctx, (lpMsg + 40) >>> 0, msg.pt.y >>> 0);
    } else {
      escreverU32(ctx, lpMsg >>> 0, msg.hwnd >>> 0);
      escreverU32(ctx, (lpMsg + 4) >>> 0, msg.message >>> 0);
      escreverU32(ctx, (lpMsg + 8) >>> 0, msg.wParam >>> 0);
      escreverU32(ctx, (lpMsg + 12) >>> 0, msg.lParam >>> 0);
      escreverU32(ctx, (lpMsg + 16) >>> 0, msg.time >>> 0);
      escreverU32(ctx, (lpMsg + 20) >>> 0, msg.pt.x >>> 0);
      escreverU32(ctx, (lpMsg + 24) >>> 0, msg.pt.y >>> 0);
    }
  };

  const lerMsg = (ctx: HleContext, lpMsg: number): Win32Msg => ehX64(ctx)
    ? { hwnd: lerU32(ctx, lpMsg >>> 0), message: lerU32(ctx, (lpMsg + 8) >>> 0), wParam: lerU32(ctx, (lpMsg + 16) >>> 0), lParam: lerU32(ctx, (lpMsg + 24) >>> 0), time: lerU32(ctx, (lpMsg + 32) >>> 0), pt: { x: lerU32(ctx, (lpMsg + 36) >>> 0) | 0, y: lerU32(ctx, (lpMsg + 40) >>> 0) | 0 } }
    : { hwnd: lerU32(ctx, lpMsg >>> 0), message: lerU32(ctx, (lpMsg + 4) >>> 0), wParam: lerU32(ctx, (lpMsg + 8) >>> 0), lParam: lerU32(ctx, (lpMsg + 12) >>> 0), time: lerU32(ctx, (lpMsg + 16) >>> 0), pt: { x: lerU32(ctx, (lpMsg + 20) >>> 0) | 0, y: lerU32(ctx, (lpMsg + 24) >>> 0) | 0 } };

  // Bytes de pilha x86 por função (stdcall): nº de args × 4.
  const ARG_BYTES_X86: Record<string, number> = {
    RegisterClassExW: 4, RegisterClassExA: 4, RegisterClassW: 4, RegisterClassA: 4,
    CreateWindowExW: 48, CreateWindowExA: 48,
    DestroyWindow: 4, ShowWindow: 8, UpdateWindow: 4, SetWindowPos: 28,
    GetMessageW: 16, GetMessageA: 16, PeekMessageW: 20, PeekMessageA: 20,
    DispatchMessageW: 4, DispatchMessageA: 4, PostQuitMessage: 4,
    DefWindowProcW: 16, DefWindowProcA: 16, GetDC: 4, ReleaseDC: 8,
    GetSystemMetrics: 4, GetWindowRect: 8, IsWindow: 4,
    GetWindowTextW: 12, GetWindowTextA: 12, GetWindowTextLengthW: 4, GetWindowTextLengthA: 4,
    GetCursorPos: 4, GetAsyncKeyState: 4,
    SetWindowTextW: 8, SetWindowTextA: 8, InvalidateRect: 12, SendMessageW: 16, SendMessageA: 16,
  };
  const reg = (fn: string, fabrica: (ctx: HleContext) => number): void => {
    registrar('USER32.DLL', fn, (ctx) => {
      const chave = `USER32.DLL!${fn}`.toUpperCase();
      const argBytes = ARG_BYTES_X86[fn] ?? 0;
      try {
        const valor = fabrica(ctx);
        log('api', `[USER32] ${chave} -> ${valor >>> 0}`);
        definirRetorno(ctx, valor, argBytes);
      } catch (erro) {
        log('error', `[USER32] ${chave} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno 0`);
        try { definirRetorno(ctx, 0, argBytes); } catch { /* nada mais a fazer */ }
      }
    });
  };

  const registrarClasse = (ex: boolean, wide: boolean) => (ctx: HleContext): number => {
    const ptr = lerArg(ctx, 0);
    const cls = lerClasse(ctx, ptr, ex);
    let name = lerTexto(ctx, cls.lpszClassName, wide);
    if (!name) name = `class_${cls.lpszClassName >>> 0}`;
    cls.name = name;
    runtime.classes.set(name.toLowerCase(), cls);
    const atom = atomParaClasse(name.toLowerCase());
    return atom;
  };

  const criarJanela = (wide: boolean) => (ctx: HleContext): number => {
    const exStyle = lerArg(ctx, 0);
    const lpClassName = lerArg(ctx, 1);
    const lpWindowName = lerArg(ctx, 2);
    const dwStyle = lerArg(ctx, 3);
    let x = lerArg(ctx, 4) | 0;
    let y = lerArg(ctx, 5) | 0;
    let width = lerArg(ctx, 6) | 0;
    let height = lerArg(ctx, 7) | 0;
    const parent = lerArg(ctx, 8);
    const hInstance = lerArg(ctx, 10);

    // lpClassName pode ser átomo (<0x10000) ou ponteiro de string — inclusive
    // ponteiro baixo nesta engine (endereços truncados a 32 bits). Só trata
    // como átomo se ele resolver para uma classe registrada; senão, string.
    let className = '';
    const classeDoAtom = (lpClassName !== 0 && lpClassName < 0x10000) ? classePorAtom(lpClassName) : undefined;
    if (classeDoAtom !== undefined && runtime.classes.has(classeDoAtom.toLowerCase())) {
      className = classeDoAtom;
    } else {
      const comoTexto = lerTexto(ctx, lpClassName, wide);
      className = comoTexto || classeDoAtom || (lpClassName !== 0 ? `[atom:${hex32(lpClassName)}]` : '');
    }
    const title = lerTexto(ctx, lpWindowName, wide);
    const cls = runtime.classes.get(className.toLowerCase());

    if ((x >>> 0) === CW_USEDEFAULT_U32) x = 100;
    if ((y >>> 0) === CW_USEDEFAULT_U32) y = 100;
    if ((width >>> 0) === CW_USEDEFAULT_U32) width = 640;
    if ((height >>> 0) === CW_USEDEFAULT_U32) height = 480;

    const hwnd = novoHandle();
    const hdc = novoHandle();
    const win: Win32Window = {
      hwnd, className, title, x, y, width, height,
      style: dwStyle >>> 0, exStyle: exStyle >>> 0, hInstance: hInstance >>> 0, parent: parent >>> 0,
      visible: (dwStyle & WS_VISIBLE) !== 0, minimized: false,
      wndProc: cls?.lpfnWndProc ?? 0, userData: 0, hdc,
    };
    runtime.windows.set(hwnd, win);
    runtime.dcs.set(hdc, { hwnd });

    // Superfície só se o host existir e oferecer o método (types.ts: host
    // sem createWindowSurface é válido e significa "sem janela visual").
    let surface: Win32Surface | null | undefined;
    try {
      if (runtime.host && typeof runtime.host.createWindowSurface === 'function') {
        surface = runtime.host.createWindowSurface(win);
      }
    } catch (erro) {
      log('warn', `[USER32] CreateWindowEx${wide ? 'W' : 'A'}: host.createWindowSurface falhou (${erro instanceof Error ? erro.message : String(erro)}); janela sem superfície`);
      surface = null;
    }
    if (surface) runtime.surfaces.set(hwnd, surface);

    // WM_CREATE é SÍNCRONO no Windows: lParam=CREATESTRUCT (lpParam do caller);
    // retorno -1 aborta a criação (janela destruída antes de existir).
    const lpParam = lerArg(ctx, 11);
    if (win.wndProc && typeof runtime.callGuestFunctionSync === 'function') {
      const r = runtime.callGuestFunctionSync(win.wndProc, [hwnd, WM_CREATE, 0, lpParam]);
      if ((r >>> 0) === 0xffffffff) {
        runtime.surfaces.delete(hwnd);
        runtime.dcs.delete(hdc);
        runtime.windows.delete(hwnd);
        try { runtime.host?.destroyWindowSurface?.(hwnd); } catch { /* host visual */ }
        log('warn', `[USER32] CreateWindowEx${wide ? 'W' : 'A'}: WndProc retornou -1 em WM_CREATE; criação abortada`);
        return 0;
      }
    } else {
      enfileirar(hwnd, WM_CREATE, 0, lpParam);
    }
    return hwnd;
  };

  const paintPending = new Set<number>();
  const retirarMensagem = (ctx: HleContext, remover: boolean): number => {
    const lpMsg = lerArg(ctx, 0);
    if (!lpMsg) { log('warn', '[USER32] Get/PeekMessage sem lpMsg; retorno 0 sem consumir a fila'); return 0; }
    if (runtime.messages.length === 0 && remover) {
      // Fila vazia NÃO é WM_QUIT: sintetiza WM_PAINT para janela visível sem
      // paint pendente (uma por vez; limpa no DispatchMessage).
      for (const w of runtime.windows.values()) {
        if (w.visible && !paintPending.has(w.hwnd >>> 0)) {
          paintPending.add(w.hwnd >>> 0);
          runtime.messages.push({ hwnd: w.hwnd >>> 0, message: WM_PAINT, wParam: 0, lParam: 0, time: Date.now() >>> 0, pt: { x: 0, y: 0 } });
          break;
        }
      }
    }
    if (runtime.messages.length === 0) {
      if (!remover) return 0; // PeekMessage: não-bloqueante, correto.
      // BOOT-23: GetMessage sem mensagens BLOQUEIA. No modelo cooperativo o
      // bloqueio é o gate de sono (16ms) + WM_NULL entregue ao pump — o laço
      // do frame não executa fatias até o gate expirar (guest ocioso ≈ 0%),
      // em vez de girar sintetizando WM_PAINT ou sair com falso WM_QUIT.
      runtime.sleepUntilMs = Math.max(runtime.sleepUntilMs ?? 0, performance.now() + 16);
      if (runtime.engine) runtime.engine.sleepUntilMs = Math.max(runtime.engine.sleepUntilMs ?? 0, runtime.sleepUntilMs);
      escreverMsg(ctx, lpMsg, { hwnd: 0, message: 0, wParam: 0, lParam: 0, time: Date.now() >>> 0, pt: { x: 0, y: 0 } });
      return 1;
    }
    const msg = remover ? runtime.messages.shift()! : runtime.messages[0];
    escreverMsg(ctx, lpMsg, msg);
    return msg.message === WM_QUIT ? 0 : 1;
  };

  // --- classes ---
  reg('RegisterClassExW', registrarClasse(true, true));
  reg('RegisterClassExA', registrarClasse(true, false));
  reg('RegisterClassW', registrarClasse(false, true));
  reg('RegisterClassA', registrarClasse(false, false));

  // --- janela ---
  reg('CreateWindowExW', criarJanela(true));
  reg('CreateWindowExA', criarJanela(false));

  const destruindo = new Set<number>();
  const destruirJanela = (hwnd: number): boolean => {
    const win = runtime.windows.get(hwnd);
    if (!win) return false;
    // WM_DESTROY SÍNCRONO antes da limpeza (WndProc ainda resolve o HWND).
    if (!destruindo.has(hwnd)) {
      destruindo.add(hwnd);
      try {
        const proc = win.wndProc ?? 0;
        if (proc && typeof runtime.callGuestFunctionSync === 'function') {
          runtime.callGuestFunctionSync(proc, [hwnd, WM_DESTROY, 0, 0]);
        }
      } finally { destruindo.delete(hwnd); }
    }
    for (let i = runtime.messages.length - 1; i >= 0; i--) {
      if ((runtime.messages[i].hwnd >>> 0) === hwnd) runtime.messages.splice(i, 1);
    }
    for (const [hdc, dc] of [...runtime.dcs]) {
      if (dc.hwnd === hwnd || hdc === win.hdc) runtime.dcs.delete(hdc);
    }
    paintPending.delete(hwnd >>> 0);
    runtime.surfaces.delete(hwnd);
    runtime.windows.delete(hwnd);
    try { runtime.host?.destroyWindowSurface?.(hwnd); } catch { /* host visual falhou: estado já limpo */ }
    return true;
  };

  reg('DestroyWindow', (ctx) => {
    const hwnd = lerArg(ctx, 0);
    if (!runtime.windows.has(hwnd)) { log('warn', `[USER32] DestroyWindow(${hex32(hwnd)}): HWND não encontrado`); return 0; }
    return destruirJanela(hwnd) ? 1 : 0;
  });

  reg('ShowWindow', (ctx) => {
    const hwnd = lerArg(ctx, 0);
    const nCmdShow = lerArg(ctx, 1) | 0;
    const win = runtime.windows.get(hwnd);
    if (!win) { log('warn', `[USER32] ShowWindow(${hex32(hwnd)}): HWND não encontrado`); return 0; }
    const wasVisible = win.visible;
    win.visible = nCmdShow !== SW_HIDE;
    win.minimized = nCmdShow === 2 || nCmdShow === 3; // SW_SHOWMINIMIZED / SW_SHOWMINNOACTIVE
    atualizarSuperficie(hwnd, win);
    enfileirar(hwnd, WM_SHOWWINDOW, win.visible ? 1 : 0, 0);
    if (win.visible) enfileirar(hwnd, WM_PAINT, 0, 0);
    return wasVisible ? 1 : 0;
  });

  reg('UpdateWindow', (ctx) => {
    const hwnd = lerArg(ctx, 0);
    const win = runtime.windows.get(hwnd);
    if (!win) { log('warn', `[USER32] UpdateWindow(${hex32(hwnd)}): HWND não encontrado`); return 0; }
    atualizarSuperficie(hwnd, win);
    enfileirar(hwnd, WM_PAINT, 0, 0);
    return 1;
  });

  reg('SetWindowPos', (ctx) => {
    const hwnd = lerArg(ctx, 0);
    const x = lerArg(ctx, 2) | 0;
    const y = lerArg(ctx, 3) | 0;
    const cx = lerArg(ctx, 4) | 0;
    const cy = lerArg(ctx, 5) | 0;
    const flags = lerArg(ctx, 6);
    const win = runtime.windows.get(hwnd);
    if (!win) { log('warn', `[USER32] SetWindowPos(${hex32(hwnd)}): HWND não encontrado`); return 0; }
    if ((flags & SWP_NOMOVE) === 0) { win.x = x; win.y = y; }
    const oldW = win.width;
    const oldH = win.height;
    if ((flags & SWP_NOSIZE) === 0) { win.width = cx; win.height = cy; }
    atualizarSuperficie(hwnd, win);
    if (win.width !== oldW || win.height !== oldH) {
      // WM_SIZE (wParam=SIZE_RESTORED, lParam=pack(cx,cy)) — antes nunca emitido.
      enfileirar(hwnd, 0x0005, 0, (((win.height & 0xffff) << 16) | (win.width & 0xffff)) >>> 0);
    }
    return 1;
  });

  // --- fila de mensagens ---
  const getMessage = (ctx: HleContext): number => retirarMensagem(ctx, true);
  reg('GetMessageW', getMessage);
  reg('GetMessageA', getMessage);
  reg('PeekMessageW', (ctx) => {
    const lpMsg = lerArg(ctx, 0);
    const wRemoveMsg = lerArg(ctx, 4);
    if (!lpMsg || runtime.messages.length === 0) return 0;
    const msg = (wRemoveMsg & 1) !== 0 ? runtime.messages.shift()! : runtime.messages[0];
    escreverMsg(ctx, lpMsg, msg);
    return 1;
  });
  reg('PeekMessageA', (ctx) => {
    const lpMsg = lerArg(ctx, 0);
    const wRemoveMsg = lerArg(ctx, 4);
    if (!lpMsg || runtime.messages.length === 0) return 0;
    const msg = (wRemoveMsg & 1) !== 0 ? runtime.messages.shift()! : runtime.messages[0];
    escreverMsg(ctx, lpMsg, msg);
    return 1;
  });

  const dispatchMessage = (ctx: HleContext): number => {
    // DispatchMessage é SÍNCRONO: chama o WndProc do guest agora (x64 ABI).
    const lpMsg = lerArg(ctx, 0);
    if (!lpMsg) return 0;
    const msg = lerMsg(ctx, lpMsg);
    if ((msg.message >>> 0) === WM_PAINT) paintPending.delete(msg.hwnd >>> 0);
    if ((msg.message >>> 0) === WM_QUIT) return 0;
    const win = msg.hwnd ? runtime.windows.get(msg.hwnd >>> 0) : undefined;
    const proc = win?.wndProc ?? 0;
    if (!proc || typeof runtime.callGuestFunctionSync !== 'function') return 0;
    return runtime.callGuestFunctionSync(proc, [msg.hwnd, msg.message, msg.wParam, msg.lParam]) | 0;
  };
  reg('DispatchMessageW', dispatchMessage);
  reg('DispatchMessageA', dispatchMessage);

  reg('PostQuitMessage', (ctx) => {
    const nExitCode = lerArg(ctx, 0) | 0;
    enfileirar(0, WM_QUIT, nExitCode >>> 0, 0);
    return 0;
  });

  const defWindowProc = (ctx: HleContext): number => {
    // WM_CLOSE (0x0010): padrão destrói a janela.
    if ((lerArg(ctx, 1) >>> 0) === 0x0010) destruirJanela(lerArg(ctx, 0));
    return 0;
  };
  reg('DefWindowProcW', defWindowProc);
  reg('DefWindowProcA', defWindowProc);

  // --- DCs coerentes com windows/surfaces ---
  reg('GetDC', (ctx) => {
    const hwnd = lerArg(ctx, 0);
    if (hwnd === 0) { // DC da área de trabalho: handle próprio, hwnd 0
      const hdcDesktop = novoHandle();
      runtime.dcs.set(hdcDesktop, { hwnd: 0 });
      return hdcDesktop;
    }
    const win = runtime.windows.get(hwnd);
    if (!win) { log('warn', `[USER32] GetDC(${hex32(hwnd)}): HWND não encontrado`); return 0; }
    if (win.hdc && runtime.dcs.has(win.hdc)) return win.hdc;
    const hdc = novoHandle();
    runtime.dcs.set(hdc, { hwnd });
    win.hdc = hdc;
    return hdc;
  });

  reg('ReleaseDC', (ctx) => {
    const hwnd = lerArg(ctx, 0);
    const hdc = lerArg(ctx, 1);
    const dc = runtime.dcs.get(hdc);
    if (!dc) { log('warn', `[USER32] ReleaseDC(${hex32(hwnd)}, ${hex32(hdc)}): HDC não encontrado`); return 0; }
    runtime.dcs.delete(hdc);
    const win = runtime.windows.get(dc.hwnd);
    if (win && win.hdc === hdc) win.hdc = 0;
    return 1;
  });

  // --- Métricas/retângulo/texto (substituem stubs uNoop do inline do runtime) ---
  const METRICAS: Record<number, number> = {
    0: 1280, // SM_CXSCREEN (fake monitor existente)
    1: 720, // SM_CYSCREEN
    2: 16, // SM_CXVSCROLL
    3: 16, // SM_CYHSCROLL
    16: 1280, // SM_CXFULLSCREEN
    17: 720, // SM_CYFULLSCREEN
    20: -1, // SM_MOUSEPRESENT (há ponteiro no host)
    21: 3, // SM_CMOUSEBUTTONS (host tem mouse com 3 botões)
    32: 4, // SM_CXSIZEFRAME
    33: 4, // SM_CYSIZEFRAME
  };
  reg('GetSystemMetrics', (ctx) => {
    const idx = lerArg(ctx, 0) | 0;
    const v = METRICAS[idx];
    if (v === undefined) {
      log('api', `[USER32] GetSystemMetrics(${idx}) -> 0 (não mapeado)`);
      return 0;
    }
    return v;
  });

  reg('GetWindowRect', (ctx) => {
    const hwnd = lerArg(ctx, 0);
    const ptr = lerArg(ctx, 1);
    const win = runtime.windows.get(hwnd);
    if (!win || !ptr) {
      if (!win) log('warn', `[USER32] GetWindowRect(${hex32(hwnd)}): HWND não encontrado`);
      return 0;
    }
    escreverU32(ctx, ptr, win.x | 0);
    escreverU32(ctx, (ptr + 4) >>> 0, win.y | 0);
    escreverU32(ctx, (ptr + 8) >>> 0, (win.x + win.width) | 0);
    escreverU32(ctx, (ptr + 12) >>> 0, (win.y + win.height) | 0);
    return 1;
  });

  reg('IsWindow', (ctx) => (runtime.windows.has(lerArg(ctx, 0)) ? 1 : 0));

  const escreverTextoGuest = (ctx: HleContext, ptr: number, texto: string, wide: boolean, nMax: number): number => {
    const n = Math.min(texto.length, Math.max(0, nMax - 1));
    const trecho = texto.slice(0, n);
    if (wide) {
      const bytes = new Uint8Array((trecho.length + 1) * 2);
      for (let i = 0; i < trecho.length; i++) {
        const c = trecho.charCodeAt(i);
        bytes[i * 2] = c & 0xff;
        bytes[i * 2 + 1] = (c >> 8) & 0xff;
      }
      ctx.writeBytes(ptr, bytes);
    } else {
      ctx.writeBytes(ptr, new TextEncoder().encode(trecho + '\0'));
    }
    return n;
  };
  const janelaTexto = (wide: boolean) => (ctx: HleContext): number => {
    const hwnd = lerArg(ctx, 0);
    const win = runtime.windows.get(hwnd);
    if (!win) return 0;
    const buf = lerArg(ctx, 1);
    const nMax = lerArg(ctx, 2) | 0;
    const titulo = win.title ?? '';
    if (!buf || nMax <= 0) return titulo.length;
    return escreverTextoGuest(ctx, buf, titulo, wide, nMax);
  };
  reg('GetWindowTextW', janelaTexto(true));
  reg('GetWindowTextA', janelaTexto(false));
  const janelaTextoLen = (ctx: HleContext): number => {
    const win = runtime.windows.get(lerArg(ctx, 0));
    return win ? (win.title ?? '').length : 0;
  };
  reg('GetWindowTextLengthW', janelaTextoLen);
  reg('GetWindowTextLengthA', janelaTextoLen);

  reg('GetCursorPos', (ctx) => {
    const ptr = lerArg(ctx, 0);
    if (!ptr) return 0;
    const pos = (runtime as unknown as { cursorPos?: { x: number; y: number } }).cursorPos;
    escreverU32(ctx, ptr, (pos?.x ?? 0) | 0);
    escreverU32(ctx, (ptr + 4) >>> 0, (pos?.y ?? 0) | 0);
    return 1;
  });

  reg('GetAsyncKeyState', (ctx) => {
    const vk = lerArg(ctx, 0) | 0;
    const keys = (runtime as unknown as { keysDown?: Set<number> }).keysDown;
    return keys?.has(vk) ? 0x8001 : 0; // bit15 down agora, bit0 desde a última chamada (aprox.)
  });

  const setWindowText = (wide: boolean) => (ctx: HleContext): number => {
    const hwnd = lerArg(ctx, 0);
    const win = runtime.windows.get(hwnd);
    if (!win) { log('warn', `[USER32] SetWindowText(${hex32(hwnd)}): HWND não encontrado`); return 0; }
    win.title = lerTexto(ctx, lerArg(ctx, 1), wide);
    atualizarSuperficie(hwnd, win);
    return 1;
  };
  reg('SetWindowTextW', setWindowText(true));
  reg('SetWindowTextA', setWindowText(false));

  reg('InvalidateRect', (ctx) => {
    const hwnd = lerArg(ctx, 0);
    if (!runtime.windows.has(hwnd)) return 0;
    enfileirar(hwnd, WM_PAINT, 0, 0);
    return 1;
  });

  const sendMessage = (ctx: HleContext): number => {
    // SendMessage é SÍNCRONO (como DispatchMessage, mas direto ao WndProc).
    const hwnd = lerArg(ctx, 0);
    const win = runtime.windows.get(hwnd);
    const proc = win?.wndProc ?? 0;
    if (!proc || typeof runtime.callGuestFunctionSync !== 'function') {
      log('warn', `[USER32] SendMessage(${hex32(hwnd)}): sem WndProc chamável`);
      return 0;
    }
    return runtime.callGuestFunctionSync(proc, [hwnd, lerArg(ctx, 1), lerArg(ctx, 2), lerArg(ctx, 3)]) | 0;
  };
  reg('SendMessageW', sendMessage);
  reg('SendMessageA', sendMessage);

  reg('TranslateMessage', (ctx) => {
    const lpMsg = lerArg(ctx, 0);
    if (!lpMsg) return 0;
    const msg = lerMsg(ctx, lpMsg);
    const m = msg.message >>> 0;
    if (m !== 0x0100 && m !== 0x0104) return 0; // só WM_KEYDOWN/WM_SYSKEYDOWN geram WM_CHAR
    const vk = msg.wParam >>> 0;
    let ch = 0;
    if (vk >= 0x30 && vk <= 0x39) ch = vk; // 0-9
    else if (vk === 0x20) ch = 0x20;
    else if (vk >= 0x41 && vk <= 0x5a) {
      const shift = runtime.keysDown?.has(0x10) || runtime.keysDown?.has(0xa0) || runtime.keysDown?.has(0xa1);
      ch = shift ? vk : vk + 32;
    }
    if (!ch) return 0;
    enfileirar(msg.hwnd >>> 0, 0x0102, ch >>> 0, msg.lParam >>> 0);
    return 1;
  });

  return [...USER32_HANDLERS_ESPERADOS];
}
