import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';
import { getSharedSoftDevice, type SoftDevice, type SoftPresentSink } from '../render/soft-d3d11';

/**
 * Handlers DXGI do runtime principal — SOMENTE criação de factory.
 *
 * Referência adaptada: `engine/retrotick/emu/win32/dxgi.ts` (`allocFakeCom`:
 * struct {vtablePtr} + tabela de slots com um thunk por método) e o padrão
 * do runtime principal em `handlers/audio.ts` (`allocComObject` com
 * `opts.allocThunk`/`opts.allocBytes` injetados pelo integrador).
 *
 * Vtables REAIS (rodada 4): se `opts.allocThunk`/`opts.allocBytes` forem
 * fornecidos (o integrador injeta `runtime.allocCallbackThunk.bind(runtime)`
 * e `runtime.allocBytes.bind(runtime)`), cada objeto criado aloca em memória
 * do guest a struct { vtablePtr } e a tabela com N slots de ponteiro
 * (8 bytes em x64 / 4 em x86), cada slot apontando para um thunk despachável
 * cujo handler executa o método do modelo JS (this=RCX etc.), grava o
 * retorno em RAX e retorna (ret manual + `deferReturn()`). É assim que uma
 * chamada guest `mov rax,[rcx]; call [rax+offset]` despacha para cá.
 * Sem esses opts (ou sem ctx de criação), mantém-se o comportamento legado:
 * handles sintéticos numéricos (< 2^32) e métodos só no modelo JS — o guest
 * NÃO deve desreferenciá-los como vtable.
 *
 * Modelo JS da vtable mínima: QueryInterface devolve o próprio ponteiro
 * (guest ou sintético) para qualquer IID (S_OK); `EnumAdapters(0)` devolve
 * um adapter fake reutilizável e `EnumAdapters(>0)` devolve
 * `DXGI_ERROR_NOT_FOUND`; `CreateSwapChain` devolve um swapchain fake com
 * `Present` no-op logado (S_OK, sem renderização) e `GetBuffer` devolvendo
 * backbuffer fake reutilizável por índice. Ver `DXGI_VTABLE_MINIMA`.
 * Com `opts.onPresentFrame`/`opts.softDevice` (renderer de
 * `render/soft-d3d11.ts`), o swapchain/backbuffer passam a ser o modelo
 * soft compartilhado com o D3D11 e o Present entrega o frame ao sink;
 * sem eles, tudo segue o stub legado acima.
 *
 * ABI (padrão `unity-stubs.ts`): os alvos são PE x64 (Microsoft x64) —
 * argumentos em RCX/RDX/R8/R9 (+ pilha), retorno em RAX com `ret` manual
 * de 8 bytes + `deferReturn()`; em x86, `setReturn()` + `retCdecl()`.
 * Os handlers detectam x64 em runtime, portanto funcionam tanto se
 * registrados depois do shim de ABI do runtime (como os stubs Unity)
 * quanto se embrulhados por ele (a leitura direta dos registradores
 * não depende de `getArg`/`retCdecl` do ctx).
 *
 * Integração: quem integra chama
 * `registerDxgiHandlers(engine.hle | engine, { log, onObjectCreated?,
 * allocThunk?, allocBytes? })` — ver `OpcoesDxgiHandlers`.
 */

export const S_OK = 0;
export const E_INVALIDARG = 0x80070057;
export const DXGI_ERROR_NOT_FOUND = 0x887a0002;

export type DxgiLogLevel = 'info' | 'warn' | 'error' | 'api' | 'ok';
export type DxgiHandler = (ctx: HleContext) => void;

/** Escreve um ponteiro sintético num endereço do guest; false se inválido/falhou. */
export type DxgiPonteiroWriter = (addr: number, valor: number) => boolean;

export type DxgiFakeKind = 'factory' | 'adapter' | 'output' | 'swapchain' | 'backbuffer';

/**
 * Objeto COM fake (modelo JS). `addr` é o endereço entregue ao guest:
 * endereço guest real da struct {vtablePtr} quando criado via HLE/thunk com
 * `allocThunk`/`allocBytes` injetados; handle sintético legado (< 2^32)
 * quando criado só pelo modelo JS (sem ctx) ou sem esses opts.
 */
export interface DxgiFakeObject {
  addr: number;
  kind: DxgiFakeKind;
  /** Variante/ex.: 'DXGIFactory2', 'DXGIAdapter', 'DXGISwapChain', 'D3D11Texture2D' (backbuffer). */
  variant: string;
  refCount: number;
  parentAddr: number;
  /** Endereço guest da tabela vtable (0/undefined no modo legado sem guest). */
  vtableAddr?: number;
  /** Device D3D dono (swapchain/backbuffer); 0 = desconhecido. */
  deviceAddr: number;
  // Swapchain: dimensões/formatos do desc (GETDESC plausível; defaults 640x480).
  swapWidth?: number;
  swapHeight?: number;
  swapFormat?: number;
  swapBufferCount?: number;
  swapHwnd?: number;
  swapWindowed?: number;
  swapFullscreen?: number;
  /** Adapter preguiçoso da factory (0 = ainda não criado). */
  adapterAddr: number;
  /** Último swapchain criado pela factory (0 = nenhum). */
  swapChainAddr: number;
  presentCount: number;
  backBufferAddrs: Map<number, number>;
  /** Slot 0 — devolve o próprio `addr` para qualquer IID (stub). */
  queryInterface(escrever: DxgiPonteiroWriter, ppv: number): number;
  addRef(): number;
  release(): number;
  /** Factory: slot 7. Índice 0 -> adapter fake; demais -> DXGI_ERROR_NOT_FOUND. */
  enumAdapters?(index: number, escrever: DxgiPonteiroWriter, ppAdapter: number): number;
  /** Factory1+: alias de `enumAdapters`. */
  enumAdapters1?(index: number, escrever: DxgiPonteiroWriter, ppAdapter: number): number;
  /** Factory: slot 13. Cria swapchain fake e grava o endereço em `ppSwapChain`. */
  createSwapChain?(escrever: DxgiPonteiroWriter, ppSwapChain: number, deviceAddr?: number, descAddr?: number): number;
  /** Swapchain: slot 13. No-op logado, S_OK. */
  present?(syncInterval?: number, flags?: number): number;
  /** Swapchain: slot 14. Backbuffer fake reutilizável por índice (`ctx` só p/ vtable real no guest). */
  getBuffer?(index: number, escrever: DxgiPonteiroWriter, ppSurface: number, ctx?: HleContext): number;
}

export interface OpcoesDxgiHandlers {
  /** Log das chamadas. Default: console.warn. */
  log?: (level: DxgiLogLevel, message: string) => void;
  /**
   * Observador opcional dos objetos fake criados no modelo JS (factory
   * via HLE; adapter/output/swapchain/backbuffer via factory/adapter).
   * Permite exercitar o modelo JS (QueryInterface/EnumAdapters/
   * CreateSwapChain/Present/GetBuffer) sem despacho pelo guest.
   */
  onObjectCreated?: (objeto: DxgiFakeObject) => void;
  /**
   * Aloca um thunk despachável p/ um método COM e registra no runtime.
   * Ex.: `runtime.allocCallbackThunk.bind(runtime)`. O nome deve ser único
   * por objeto/método (o runtime registra por nome) — este módulo gera
   * `<Prefixo><seq>_Method<i>`. Ausente => slots sintéticos não-despacháveis
   * (+ fallback visível no HleRegistry como `DXGI.DLL!<nome>`).
   */
  allocThunk?: (name: string, handler: (ctx: HleContext) => void) => number;
  /**
   * Aloca memória do guest (tamanho, alinhamento) -> endereço; usada para a
   * struct {vtablePtr} e a tabela vtable de cada objeto COM.
   * Ex.: `runtime.allocBytes.bind(runtime)`. Ausente ou retorno 0 =>
   * alocação sintética interna (não-despachável).
   */
  allocBytes?: (size: number, align?: number) => number;
  /**
   * Sink de apresentação do renderer por software (`render/soft-d3d11.ts`):
   * o Present deste swapchain entrega uma cópia RGBA do backbuffer a ele.
   * Ausente (e sem `softDevice`) => Present/GetBuffer seguem o stub legado.
   * Passe a MESMA referência de função a dxgi+d3d11 p/ compartilhar o device.
   */
  onPresentFrame?: SoftPresentSink;
  /**
   * Instância pronta de `SoftDevice` a compartilhar entre os registros DXGI
   * e D3D11 (caminho recomendado; ver o snippet na resposta da rodada).
   * `onPresentFrame`, se dado, vira o sink dele.
   */
  softDevice?: SoftDevice | null;
}

export type DxgiHandlersOptions = OpcoesDxgiHandlers;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroDxgiHandlers =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: DxgiHandler): void }
  | { hle: HleRegistry };

/**
 * Slots das vtables efetivamente instaladas neste módulo (ordem real dos
 * headers dxgi/d3d11). Slots não mapeados respondem E_NOINTERFACE.
 */
export const DXGI_VTABLE_MINIMA = {
  factory: { QueryInterface: 0, AddRef: 1, Release: 2, EnumAdapters: 7, CreateSwapChain: 10, EnumAdapters1: 12 },
  adapter: { QueryInterface: 0, AddRef: 1, Release: 2, EnumOutputs: 7, GetDesc: 8, GetDesc1: 10 },
  output: { QueryInterface: 0, AddRef: 1, Release: 2, GetDesc: 7 },
  swapChain: { QueryInterface: 0, AddRef: 1, Release: 2, GetDevice: 7, Present: 8, GetBuffer: 9, GetDesc: 12, ResizeBuffers: 13, GetDesc1: 18, Present1: 22 },
  backBuffer: { QueryInterface: 0, AddRef: 1, Release: 2, GetDevice: 3, GetDesc: 10 },
} as const;

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const DXGI_HANDLERS_ESPERADOS: string[] = [
  'DXGI.DLL!CreateDXGIFactory',
  'DXGI.DLL!CreateDXGIFactory1',
  'DXGI.DLL!CreateDXGIFactory2',
];

type RegistrarInterno = (dll: string, fn: string, handler: DxgiHandler) => void;

function resolverRegistro(registry: RegistroDxgiHandlers): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: DxgiHandler) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: DxgiHandler) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: DxgiHandler) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[DXGI] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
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
      const addr = (rsp + 8 + 32 + 8 * (i - 4)) >>> 0; // retaddr(8) + shadow space(32) + pilha
      if (cpu.readU64) return Number(cpu.readU64(addr) & 0xffffffffn) >>> 0;
    } catch { /* cai para 0 abaixo */ }
    return 0;
  }
  return ctx.getArg(i) >>> 0;
}

function definirRetorno(ctx: HleContext, valor: number, stackBytesX86 = 0): void {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; rip?: bigint; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    cpu.regs[0] = BigInt(valor >>> 0) & 0xffffffffffffffffn; // RAX (HRESULT com sinal preservado bit a bit)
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
  // Métodos COM x86 são stdcall (callee limpa): retStdcall quando disponível.
  const c = ctx as unknown as { retStdcall?: (n: number) => void };
  if (typeof c.retStdcall === 'function') c.retStdcall(stackBytesX86);
  else ctx.retCdecl();
}

function escreverU32(ctx: HleContext, addr: number, valor: number): boolean {
  if (!(addr >>> 0)) return false;
  try { ctx.writeU32(addr >>> 0, valor >>> 0); return true; } catch { /* tenta a CPU */ }
  const cpu = ctx.cpu as unknown as { writeU32?: (a: number, v: number) => void } | null | undefined;
  try { if (cpu?.writeU32) { cpu.writeU32(addr >>> 0, valor >>> 0); return true; } } catch { /* segue */ }
  return false;
}

function lerU32(ctx: HleContext, addr: number): number {
  const a = addr >>> 0;
  if (!a) return 0;
  try { return ctx.readU32(a) >>> 0; } catch { /* tenta a CPU */ }
  const cpu = ctx.cpu as unknown as { readU32?: (a: number) => number; readU64?: (a: number) => bigint } | null | undefined;
  try { if (cpu?.readU32) return cpu.readU32(a) >>> 0; } catch { /* segue */ }
  try { if (cpu?.readU64) return Number(cpu.readU64(a) & 0xffffffffn) >>> 0; } catch { /* segue */ }
  return 0;
}

/** Escreve U16 via splice no dword alinhado (campos de desc nunca cruzam semifronteira fora disto). */
function escreverU16(ctx: HleContext, addr: number, valor: number): boolean {
  const a = addr >>> 0;
  if (!a) return false;
  const aligned = (a & ~3) >>> 0;
  const shift = (a & 3) * 8;
  if (shift > 16) return false;
  const cur = lerU32(ctx, aligned);
  return escreverU32(ctx, aligned, ((cur & ~(0xffff << shift)) | ((valor & 0xffff) << shift)) >>> 0);
}

function zerarMemoria(ctx: HleContext, addr: number, size: number): void {
  for (let off = 0; off + 4 <= size; off += 4) escreverU32(ctx, (addr + off) >>> 0, 0);
  for (let off = size & ~3; off < size; off++) escreverU16(ctx, (addr + off) >>> 0, 0);
}

/** Ponteiro do guest: x64 escreve 8 bytes (baixo + alto zero); x86 escreve 4. */
function escreverPonteiro(ctx: HleContext, addr: number, valor: number): boolean {
  if (!(addr >>> 0)) return false;
  try {
    ctx.writeU32(addr >>> 0, valor >>> 0);
    if (ehX64(ctx)) ctx.writeU32((addr + 4) >>> 0, 0);
    return true;
  } catch {
    return false;
  }
}

function hex32(v: number): string {
  return `0x${(v >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Registra `CreateDXGIFactory{,1,2}` (DXGI.DLL). Idempotente na prática
 * (registrar de novo sobrescreve o handler anterior, como no HleRegistry).
 * Nunca lança por chamada do guest: erro interno vira retorno de erro
 * HRESULT + log `error`. Retorna as chaves canônicas registradas.
 */
export function registerDxgiHandlers(registry: RegistroDxgiHandlers, opts: OpcoesDxgiHandlers = {}): string[] {
  const registrar = resolverRegistro(registry);
  const log: (level: DxgiLogLevel, message: string) => void =
    opts.log ?? ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  // Renderer por software: só existe com sink explícito (ou softDevice dado).
  // Sem isso, `soft` é null e Present/GetBuffer seguem o stub legado.
  const soft: SoftDevice | null = opts.softDevice ?? (opts.onPresentFrame ? getSharedSoftDevice(opts.onPresentFrame, log) : null);
  if (soft && opts.onPresentFrame) soft.setPresentSink(opts.onPresentFrame);
  let seq = 0;
  // Faixa engine (< 2^32), disjunta dos handles Unity (0x0b000100), dos
  // handles de módulo (0x70000000) e dos thunks (0xff000000+).
  const novoEndereco = (): number => (0x0d000100 + (seq++) * 0x100) >>> 0;

  // --- vtables reais em memória do guest (rodada 4) ---
  // Modo guest: algum dos alocadores foi injetado pelo integrador. Sem eles
  // (ou sem ctx de criação) vale o legado: endereço sintético acima, sem
  // escrita de vtable. Com eles, objetos criados via HLE/thunk ganham
  // struct {vtablePtr} + tabela despachável na memória do guest.
  const guestMode = typeof opts.allocBytes === 'function' || typeof opts.allocThunk === 'function';
  let synthBump = 0xfe700000 >>> 0;
  const synthAlloc = (size: number, align = 16): number => {
    const a = Math.max(1, align | 0);
    const addr = synthBump >>> 0;
    const need = Math.max(16, Math.ceil(Math.max(1, size | 0) / a) * a);
    synthBump = (synthBump + need) >>> 0;
    if (synthBump === 0) synthBump = 0xfe700000 >>> 0; // wrap defensivo (sessão longa)
    return addr;
  };
  const allocGuest = (size: number, align = 16): number => {
    if (opts.allocBytes) {
      try {
        const p = opts.allocBytes(size, align) >>> 0;
        if (p) return p;
      } catch { /* cai p/ sintético */ }
    }
    return synthAlloc(size, align);
  };
  const ptrSizeDe = (ctx?: HleContext | null): number => (ctx && !ehX64(ctx) ? 4 : 8);
  /** Endereço do objeto: guest (struct de 1 ponteiro) com ctx+opts; senão sintético legado. */
  const enderecoObjeto = (ctx?: HleContext | null): number =>
    (guestMode && ctx ? allocGuest(ptrSizeDe(ctx), ptrSizeDe(ctx)) : novoEndereco());
  let comSeq = 0;

  function baseObj(addr: number, kind: DxgiFakeKind, variant: string, parentAddr: number): DxgiFakeObject {
    const obj: DxgiFakeObject = {
      addr, kind, variant, refCount: 1, parentAddr,
      vtableAddr: 0, deviceAddr: 0,
      adapterAddr: 0, swapChainAddr: 0, presentCount: 0,
      backBufferAddrs: new Map(),
      queryInterface(escrever, ppv) {
        if (!(ppv >>> 0) || !escrever(ppv >>> 0, addr)) {
          log('warn', `[DXGI] ${variant}::QueryInterface ppv=${hex32(ppv)} inválido -> E_INVALIDARG`);
          return E_INVALIDARG;
        }
        log('api', `[DXGI] ${variant}::QueryInterface obj=${hex32(addr)} -> S_OK (mesmo objeto p/ qualquer IID, stub)`);
        return S_OK;
      },
      addRef() {
        obj.refCount++;
        return obj.refCount;
      },
      release() {
        if (obj.refCount > 0) obj.refCount--;
        return obj.refCount;
      },
    };
    return obj;
  }

  function registrarObj(obj: DxgiFakeObject): DxgiFakeObject {
    try { opts.onObjectCreated?.(obj); } catch { /* observador é externo: não derruba o HLE */ }
    return obj;
  }

  type MetodoDxgi = (ctx: HleContext) => number;

  /**
   * Instala a vtable real do objeto na memória do guest: aloca a tabela,
   * grava 1 thunk por slot (via `opts.allocThunk`, nome único por objeto —
   * o runtime registra o thunk por nome) e grava o ponteiro da tabela em
   * `*obj` (struct COM). Cada thunk despacha p/ o método do modelo JS com
   * os args x64 do ctx que o chamou, grava o retorno (RAX) e retorna.
   * Sem ctx ou sem opts de alocação: no-op (modo legado, `vtableAddr=0`).
   * Slots sem handler mapeado respondem S_OK genérico (como no RetroTick).
   */
  function instalarVtable(
    ctx: HleContext | undefined,
    obj: DxgiFakeObject,
    prefixo: string,
    slotCount: number,
    handlers: Record<number, MetodoDxgi | undefined>,
    argCounts: Record<number, number> = {},
  ): void {
    obj.vtableAddr = 0;
    if (!ctx || !guestMode) return;
    const ptr = ptrSizeDe(ctx);
    const vtableAddr = allocGuest(slotCount * ptr, ptr);
    const seqObj = comSeq++;
    let falhas = 0;
    for (let i = 0; i < slotCount; i++) {
      const nome = `${prefixo}${seqObj}_Method${i}`;
      const base = handlers[i];
      const stackBytes = ((argCounts[i] ?? 1) * 4) | 0;
      const wrapped: DxgiHandler = (mctx) => {
        try {
          // Slot não mapeado = E_NOINTERFACE honesto (nunca S_OK fabricado).
          const v = (base ? base(mctx) : 0x80004002) >>> 0;
          definirRetorno(mctx, v, stackBytes);
        } catch (erro) {
          log('error', `[DXGI] ${nome} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno E_FAIL`);
          try { definirRetorno(mctx, 0x80004005, stackBytes); } catch { /* nada mais a fazer */ }
        }
      };
      // Fallback visível no HleRegistry quando não há allocThunk (testes).
      if (!opts.allocThunk) {
        try { registrar('DXGI.DLL', nome, wrapped); } catch { /* registry de teste mínimo */ }
      }
      let thunk = 0;
      if (opts.allocThunk) {
        try { thunk = opts.allocThunk(nome, wrapped) >>> 0; } catch { thunk = 0; }
      }
      if (!thunk) thunk = synthAlloc(16, 16);
      if (!escreverPonteiro(ctx, (vtableAddr + i * ptr) >>> 0, thunk)) falhas++;
    }
    if (!escreverPonteiro(ctx, obj.addr, vtableAddr)) falhas++;
    obj.vtableAddr = vtableAddr;
    if (falhas > 0) {
      log('warn', `[DXGI] vtable de ${prefixo} em ${hex32(vtableAddr)} (obj ${hex32(obj.addr)}): ${falhas} escrita(s) falharam — sem allocBytes/allocThunk o objeto não é despachável pelo guest`);
    }
  }

  /** IUnknown (0..2) + IDXGIObject (3..6, igual ao RetroTick). */
  function handlersIUnknown(obj: DxgiFakeObject): Record<number, MetodoDxgi> {
    return {
      0: (ctx) => obj.queryInterface((a, v) => escreverPonteiro(ctx, a, v), lerArg(ctx, 2)),
      1: () => obj.addRef(),
      2: () => obj.release(),
      3: () => S_OK, // SetPrivateData
      4: () => S_OK, // SetPrivateDataInterface
      5: (ctx) => { const p = lerArg(ctx, 2); if (p) escreverU32(ctx, p, 0); return S_OK; }, // GetPrivateData: *size = 0
      6: (ctx) => { const pp = lerArg(ctx, 2); if (pp) escreverPonteiro(ctx, pp, obj.parentAddr || obj.addr); return S_OK; }, // GetParent
    };
  }

  function escreverWide(ctx: HleContext, addr: number, s: string, maxChars: number): void {
    for (let i = 0; i < maxChars; i++) {
      escreverU16(ctx, (addr + i * 2) >>> 0, i < s.length ? s.charCodeAt(i) : 0);
    }
  }

  /** DXGI_ADAPTER_DESC{,1} — offsets x64/x86 como no RetroTick (x86 @272/276/280; x64 SIZE_T @280/288/296). */
  function preencherAdapterDesc(ctx: HleContext, ptr: number, desc1: boolean): void {
    if (!ptr) return;
    const x64 = ehX64(ctx);
    const size = x64 ? (desc1 ? 320 : 304) : (desc1 ? 296 : 284);
    zerarMemoria(ctx, ptr, size);
    escreverWide(ctx, ptr, 'Vessie Fake GPU (stub)', 128);
    escreverU32(ctx, (ptr + 256) >>> 0, 0x10de); // VendorId
    escreverU32(ctx, (ptr + 260) >>> 0, 0x1f99); // DeviceId
    if (x64) {
      escreverU32(ctx, (ptr + 280) >>> 0, 0x40000000); // DedicatedVideoMemory (low; high já zero)
      escreverU32(ctx, (ptr + 296) >>> 0, 0x80000000); // SharedSystemMemory (low)
    } else {
      escreverU32(ctx, (ptr + 272) >>> 0, 0x40000000);
      escreverU32(ctx, (ptr + 280) >>> 0, 0x80000000);
    }
  }

  /** DXGI_OUTPUT_DESC — DeviceName[32] @0, coords @64, AttachedToDesktop @80, Rotation @84, Monitor @88. */
  function preencherOutputDesc(ctx: HleContext, ptr: number): void {
    if (!ptr) return;
    zerarMemoria(ctx, ptr, ehX64(ctx) ? 96 : 92);
    escreverWide(ctx, ptr, '\\\\.\\DISPLAY1', 32);
    escreverU32(ctx, (ptr + 72) >>> 0, 1920); // Right
    escreverU32(ctx, (ptr + 76) >>> 0, 1080); // Bottom
    escreverU32(ctx, (ptr + 80) >>> 0, 1); // AttachedToDesktop
  }

  /** DXGI_SWAP_CHAIN_DESC{1} a partir dos campos do swapchain fake. */
  function preencherSwapDesc(ctx: HleContext, ptr: number, desc1: boolean, sc: DxgiFakeObject): void {
    if (!ptr) return;
    const x64 = ehX64(ctx);
    const w = sc.swapWidth || 640;
    const h = sc.swapHeight || 480;
    const fmt = (sc.swapFormat ?? 28) >>> 0;
    const count = sc.swapBufferCount || 2;
    if (desc1) {
      zerarMemoria(ctx, ptr, 48);
      escreverU32(ctx, ptr, w);
      escreverU32(ctx, (ptr + 4) >>> 0, h);
      escreverU32(ctx, (ptr + 8) >>> 0, fmt);
      escreverU32(ctx, (ptr + 16) >>> 0, 1); // SampleDesc.Count
      escreverU32(ctx, (ptr + 24) >>> 0, 0x20); // BufferUsage = RENDER_TARGET_OUTPUT
      escreverU32(ctx, (ptr + 28) >>> 0, count);
      return;
    }
    zerarMemoria(ctx, ptr, x64 ? 64 : 60);
    escreverU32(ctx, ptr, w);
    escreverU32(ctx, (ptr + 4) >>> 0, h);
    escreverU32(ctx, (ptr + 8) >>> 0, 60); // RefreshRate.Numerator
    escreverU32(ctx, (ptr + 12) >>> 0, 1); // RefreshRate.Denominator
    escreverU32(ctx, (ptr + 16) >>> 0, fmt);
    escreverU32(ctx, (ptr + 28) >>> 0, 1); // SampleDesc.Count
    escreverU32(ctx, (ptr + 36) >>> 0, 0x20);
    escreverU32(ctx, (ptr + 40) >>> 0, count);
    if (x64) {
      escreverPonteiro(ctx, (ptr + 48) >>> 0, sc.swapHwnd || 0);
      escreverU32(ctx, (ptr + 52) >>> 0, sc.swapWindowed ?? 1);
      // SwapEffect @56 = 0 (DISCARD; já zerado)
    } else {
      escreverU32(ctx, (ptr + 44) >>> 0, sc.swapHwnd || 0);
      escreverU32(ctx, (ptr + 48) >>> 0, sc.swapWindowed ?? 1);
    }
  }

  /** D3D11_TEXTURE2D_DESC (44 bytes, igual x86/x64). */
  function preencherTextureDesc(ctx: HleContext, ptr: number, w: number, h: number, fmt: number): void {
    if (!ptr) return;
    zerarMemoria(ctx, ptr, 44);
    escreverU32(ctx, ptr, (w || 640) >>> 0);
    escreverU32(ctx, (ptr + 4) >>> 0, (h || 480) >>> 0);
    escreverU32(ctx, (ptr + 8) >>> 0, 1); // MipLevels
    escreverU32(ctx, (ptr + 12) >>> 0, 1); // ArraySize
    escreverU32(ctx, (ptr + 16) >>> 0, fmt >>> 0);
    escreverU32(ctx, (ptr + 20) >>> 0, 1); // SampleDesc.Count
  }

  interface DescSwapLido { width: number; height: number; format: number; count: number; hwnd: number; windowed: number }

  /** Lê o desc do guest (DESC p/ CreateSwapChain; DESC1 p/ *ForHwnd — offsets do RetroTick, com HWND x64 @48). */
  function lerSwapDesc(ctx: HleContext, descPtr: number, forHwnd: boolean): DescSwapLido {
    const d: DescSwapLido = { width: 640, height: 480, format: 28, count: 2, hwnd: 0, windowed: 1 };
    if (!descPtr) return d;
    const x64 = ehX64(ctx);
    d.width = lerU32(ctx, descPtr) || d.width;
    d.height = lerU32(ctx, (descPtr + 4) >>> 0) || d.height;
    if (forHwnd) {
      d.format = lerU32(ctx, (descPtr + 8) >>> 0);
      d.count = lerU32(ctx, (descPtr + 28) >>> 0) || d.count;
    } else {
      d.format = lerU32(ctx, (descPtr + 16) >>> 0);
      d.count = lerU32(ctx, (descPtr + 40) >>> 0) || d.count;
      d.hwnd = lerU32(ctx, (descPtr + (x64 ? 48 : 44)) >>> 0);
      d.windowed = lerU32(ctx, (descPtr + (x64 ? 52 : 48)) >>> 0);
    }
    return d;
  }

  function criarOutput(ctx: HleContext | undefined, adapterAddr: number): DxgiFakeObject {
    const out = baseObj(enderecoObjeto(ctx), 'output', 'DXGIOutput', adapterAddr);
    const h: Record<number, MetodoDxgi | undefined> = { ...handlersIUnknown(out) };
    h[7] = (mctx) => { preencherOutputDesc(mctx, lerArg(mctx, 1)); return S_OK; }; // GetDesc
    h[8] = (mctx) => { const len = lerArg(mctx, 3); if (len) escreverU32(mctx, len, 1); return S_OK; }; // GetDisplayModeList: *pNumModes = 1
    h[10] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverU32(mctx, p, 0); return S_OK; }; // WaitForVBlank
    instalarVtable(ctx, out, 'DXGIOutput', 13, h, { 0: 3, 1: 1, 2: 1, 7: 2, 8: 5, 10: 2 });
    return registrarObj(out);
  }

  function criarAdapter(ctx: HleContext | undefined, factoryAddr: number): DxgiFakeObject {
    const adapter = baseObj(enderecoObjeto(ctx), 'adapter', 'DXGIAdapter', factoryAddr);
    let outputObj: DxgiFakeObject | undefined;
    const h: Record<number, MetodoDxgi | undefined> = { ...handlersIUnknown(adapter) };
    h[7] = (mctx) => { // EnumOutputs(this, index, ppOutput)
      const idx = lerArg(mctx, 1);
      const pp = lerArg(mctx, 2);
      if ((idx | 0) !== 0) return DXGI_ERROR_NOT_FOUND;
      if (!pp) return E_INVALIDARG;
      outputObj ??= criarOutput(mctx, adapter.addr);
      escreverPonteiro(mctx, pp, outputObj.addr);
      return S_OK;
    };
    h[8] = (mctx) => { preencherAdapterDesc(mctx, lerArg(mctx, 1), false); return S_OK; }; // GetDesc
    h[9] = (mctx) => { const p = lerArg(mctx, 2); if (p) escreverU32(mctx, p, 0); return S_OK; }; // CheckInterfaceSupport: *pUMDVersion = 0
    h[10] = (mctx) => { preencherAdapterDesc(mctx, lerArg(mctx, 1), true); return S_OK; }; // GetDesc1
    h[11] = h[10]; // GetDesc2 (desc1 zerado/preenchido basta p/ o stub)
    instalarVtable(ctx, adapter, 'DXGIAdapter', 12, h, { 0: 3, 1: 1, 2: 1, 7: 3, 8: 2, 9: 3, 10: 2, 11: 2 });
    return registrarObj(adapter);
  }

  function criarBackBuffer(ctx: HleContext | undefined, swap: DxgiFakeObject): DxgiFakeObject {
    const bb = baseObj(enderecoObjeto(ctx), 'backbuffer', 'D3D11Texture2D', swap.addr);
    bb.deviceAddr = swap.deviceAddr || 0;
    const baseBb = handlersIUnknown(bb);
    const h: Record<number, MetodoDxgi | undefined> = { ...baseBb };
    // Backbuffer é ID3D11Texture2D: DeviceChild GetDevice=3, GetPrivateData=4, SetPrivateData=5,
    // Resource GetType=7/SetEviction=8/GetEviction=9, Texture2D GetDesc=10.
    h[3] = (mctx) => { const pp = lerArg(mctx, 1); if (pp) escreverPonteiro(mctx, pp, bb.deviceAddr); return S_OK; }; // GetDevice
    h[4] = baseBb[5]; // GetPrivateData
    h[5] = baseBb[3]; // SetPrivateData
    h[6] = baseBb[4]; // SetPrivateDataInterface
    h[7] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverU32(mctx, p, 2); return S_OK; }; // GetType -> TEXTURE2D
    h[8] = () => S_OK; // SetEvictionPriority (stub)
    h[9] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverU32(mctx, p, 2); return S_OK; }; // GetEvictionPriority -> NORMAL
    h[10] = (mctx) => { preencherTextureDesc(mctx, lerArg(mctx, 1), swap.swapWidth || 640, swap.swapHeight || 480, swap.swapFormat ?? 28); return S_OK; }; // GetDesc
    instalarVtable(ctx, bb, 'D3D11Texture2D', 11, h, { 0: 3, 1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 3, 7: 2, 8: 2, 9: 2, 10: 2 });
    return registrarObj(bb);
  }

  function criarSwapChain(ctx: HleContext | undefined, factory: DxgiFakeObject, deviceAddr: number, desc?: DescSwapLido): DxgiFakeObject {
    const sc = baseObj(enderecoObjeto(ctx), 'swapchain', 'DXGISwapChain', factory.addr);
    sc.deviceAddr = deviceAddr;
    sc.swapWidth = desc?.width || 640;
    sc.swapHeight = desc?.height || 480;
    sc.swapFormat = desc ? desc.format : 28;
    sc.swapBufferCount = desc?.count || 2;
    sc.swapHwnd = desc?.hwnd || 0;
    sc.swapWindowed = desc ? desc.windowed : 1;
    sc.swapFullscreen = 0;
    if (soft) {
      soft.registerSwapChain({
        addr: sc.addr, width: sc.swapWidth, height: sc.swapHeight, format: sc.swapFormat ?? 28,
        bufferCount: sc.swapBufferCount || 2, deviceAddr: sc.deviceAddr,
      });
    }
    sc.present = (syncInterval = 0, flags = 0) => {
      sc.presentCount++;
      const n = sc.presentCount;
      if (soft) {
        soft.presentSwapChain(sc.addr, syncInterval, flags);
        if (n <= 3 || n % 300 === 0) {
          log('api', `[DXGI] SwapChain::Present #${n} sync=${syncInterval} flags=0x${(flags >>> 0).toString(16)} -> backbuffer entregue ao sink soft`);
        }
        return S_OK;
      }
      // Logado (primeiras e marcos) sem inundar um loop de apresentação.
      if (n <= 3 || n % 300 === 0) {
        log('api', `[DXGI] SwapChain::Present #${n} sync=${syncInterval} flags=0x${(flags >>> 0).toString(16)} -> S_OK (no-op logado, sem renderização)`);
      }
      return S_OK;
    };
    sc.getBuffer = (index, escrever, ppSurface, ctxCriacao?: HleContext) => {
      if (!(ppSurface >>> 0)) {
        log('warn', `[DXGI] SwapChain::GetBuffer(${index}) ppSurface=0 -> E_INVALIDARG`);
        return E_INVALIDARG;
      }
      let bb = sc.backBufferAddrs.get(index);
      if (bb === undefined) {
        bb = criarBackBuffer(ctxCriacao, sc).addr;
        sc.backBufferAddrs.set(index, bb);
      }
      if (soft) {
        soft.attachBackBuffer(sc.addr, index, bb, sc.swapWidth || 640, sc.swapHeight || 480, sc.swapFormat ?? 28);
      }
      if (!escrever(ppSurface >>> 0, bb)) {
        log('error', `[DXGI] SwapChain::GetBuffer(${index}) falhou ao gravar ${hex32(ppSurface)} -> E_INVALIDARG`);
        return E_INVALIDARG;
      }
      log('api', `[DXGI] SwapChain::GetBuffer(${index}) -> backbuffer fake ${hex32(bb)} (stub)`);
      return S_OK;
    };
    // Ordem REAL (dxgi.h/dxgi1_2.h): Object 3-6, GetDevice 7, Present 8, GetBuffer 9,
    // SetFullscreenState 10, GetFullscreenState 11, GetDesc 12, ResizeBuffers 13,
    // ResizeTarget 14, GetContainingOutput 15, GetFrameStatistics 16, GetLastPresentCount 17;
    // SwapChain1: GetDesc1 18, GetFullscreenDesc 19, GetHwnd 20, GetCoreWindow 21, Present1 22...
    const h: Record<number, MetodoDxgi | undefined> = { ...handlersIUnknown(sc) };
    h[7] = (mctx) => { const pp = lerArg(mctx, 1); if (pp) escreverPonteiro(mctx, pp, sc.deviceAddr); return S_OK; }; // GetDevice
    const presentFn: MetodoDxgi = (mctx) => (sc.present ? sc.present(lerArg(mctx, 1), lerArg(mctx, 2)) : S_OK);
    h[8] = presentFn; // Present
    h[9] = (mctx) => (sc.getBuffer ? sc.getBuffer(lerArg(mctx, 1), (a, v) => escreverPonteiro(mctx, a, v), lerArg(mctx, 3), mctx) : S_OK); // GetBuffer
    h[10] = (mctx) => { sc.swapFullscreen = lerArg(mctx, 1) ? 1 : 0; return S_OK; }; // SetFullscreenState
    h[11] = (mctx) => { // GetFullscreenState(this, pFullscreen, pTarget)
      const pf = lerArg(mctx, 1);
      if (pf) escreverU32(mctx, pf, sc.swapFullscreen || 0);
      const pt = lerArg(mctx, 2);
      if (pt) escreverPonteiro(mctx, pt, criarOutput(mctx, sc.addr).addr);
      return S_OK;
    };
    h[12] = (mctx) => { preencherSwapDesc(mctx, lerArg(mctx, 1), false, sc); return S_OK; }; // GetDesc
    h[13] = (mctx) => { // ResizeBuffers(this, count, w, h, format, flags)
      sc.swapBufferCount = lerArg(mctx, 1) || sc.swapBufferCount;
      sc.swapWidth = lerArg(mctx, 2) || sc.swapWidth;
      sc.swapHeight = lerArg(mctx, 3) || sc.swapHeight;
      sc.swapFormat = lerArg(mctx, 4);
      sc.backBufferAddrs.clear();
      if (soft) soft.resizeSwapChain(sc.addr, sc.swapWidth || 640, sc.swapHeight || 480, sc.swapFormat ?? 28, sc.swapBufferCount || 2);
      log('api', '[DXGI] SwapChain::ResizeBuffers -> S_OK (backbuffers liberados p/ recriação pelo guest)');
      return S_OK;
    };
    h[14] = () => S_OK; // ResizeTarget (stub declarado)
    h[15] = (mctx) => { const pp = lerArg(mctx, 1); if (pp) escreverPonteiro(mctx, pp, criarOutput(mctx, sc.addr).addr); return S_OK; }; // GetContainingOutput
    h[16] = (mctx) => { const p = lerArg(mctx, 1); if (p) zerarMemoria(mctx, p, 36); return S_OK; }; // GetFrameStatistics
    h[17] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverU32(mctx, p, sc.presentCount); return S_OK; }; // GetLastPresentCount
    h[18] = (mctx) => { preencherSwapDesc(mctx, lerArg(mctx, 1), true, sc); return S_OK; }; // GetDesc1
    h[19] = (mctx) => { const p = lerArg(mctx, 1); if (p) { escreverU32(mctx, p, 60); escreverU32(mctx, (p + 4) >>> 0, 1); escreverU32(mctx, (p + 16) >>> 0, 1); } return S_OK; }; // GetFullscreenDesc (mínimo)
    h[20] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverPonteiro(mctx, p, 0); return S_OK; }; // GetHwnd (sem hwnd associado)
    h[21] = (mctx) => { const pp = lerArg(mctx, 2); if (pp) escreverPonteiro(mctx, pp, 0); return 0x80004002; }; // GetCoreWindow -> E_NOINTERFACE honesto
    h[22] = presentFn; // Present1 (this, sync, flags, params)
    h[23] = () => 0; // IsTemporaryMonoSupported -> WINBOOL FALSE
    h[24] = (mctx) => { const pp = lerArg(mctx, 1); if (pp) escreverPonteiro(mctx, pp, 0); return S_OK; }; // GetRestrictToOutput
    h[25] = () => S_OK; // SetBackgroundColor (stub)
    h[26] = (mctx) => { const p = lerArg(mctx, 1); if (p) zerarMemoria(mctx, p, 16); return S_OK; }; // GetBackgroundColor
    h[27] = () => S_OK; // SetRotation (stub)
    h[28] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverU32(mctx, p, 0); return S_OK; }; // GetRotation -> UNSPECIFIED(0)
    instalarVtable(ctx, sc, 'DXGISwapChain', 29, h, { 0: 3, 1: 1, 2: 1, 7: 2, 8: 3, 9: 4, 10: 3, 11: 3, 12: 2, 13: 6, 14: 2, 15: 2, 16: 2, 17: 2, 18: 2, 19: 2, 20: 2, 21: 3, 22: 4, 23: 1, 24: 2, 25: 2, 26: 2, 27: 2, 28: 2 });
    registrarObj(sc);
    factory.swapChainAddr = sc.addr;
    log('api', `[DXGI] CreateSwapChain -> swapchain fake ${hex32(sc.addr)} (device=${hex32(deviceAddr)}, vtable ${sc.vtableAddr ? hex32(sc.vtableAddr) : 'sintética (sem guest)'}; Present/GetBuffer: no-op stub)`);
    return sc;
  }

  function criarFactory(ctx: HleContext | undefined, variant: string): DxgiFakeObject {
    const factory = baseObj(enderecoObjeto(ctx), 'factory', variant, 0);
    const enumAdapters = (index: number, escrever: DxgiPonteiroWriter, ppAdapter: number, ctxCriacao?: HleContext): number => {
      if ((index | 0) !== 0) {
        log('api', `[DXGI] ${variant}::EnumAdapters(${index}) -> DXGI_ERROR_NOT_FOUND (só há o adapter fake 0)`);
        return DXGI_ERROR_NOT_FOUND;
      }
      if (!(ppAdapter >>> 0)) {
        log('warn', `[DXGI] ${variant}::EnumAdapters(0) ppAdapter=0 -> E_INVALIDARG`);
        return E_INVALIDARG;
      }
      if (!factory.adapterAddr) {
        factory.adapterAddr = criarAdapter(ctxCriacao, factory.addr).addr;
      }
      if (!escrever(ppAdapter >>> 0, factory.adapterAddr)) {
        log('error', `[DXGI] ${variant}::EnumAdapters(0) falhou ao gravar ${hex32(ppAdapter)} -> E_INVALIDARG`);
        return E_INVALIDARG;
      }
      log('api', `[DXGI] ${variant}::EnumAdapters(0) -> adapter fake ${hex32(factory.adapterAddr)} (stub)`);
      return S_OK;
    };
    factory.enumAdapters = enumAdapters;
    factory.enumAdapters1 = enumAdapters;
    factory.createSwapChain = (escrever, ppSwapChain, deviceAddr = 0, descAddr = 0, ctxCriacao?: HleContext) => {
      if (!(ppSwapChain >>> 0)) {
        log('warn', `[DXGI] ${variant}::CreateSwapChain ppSwapChain=0 -> E_INVALIDARG`);
        return E_INVALIDARG;
      }
      // Com ctx (chamador guest) o desc é lido; só pelo modelo JS, defaults.
      const desc = ctxCriacao && descAddr ? lerSwapDesc(ctxCriacao, descAddr, false) : undefined;
      const sc = criarSwapChain(ctxCriacao, factory, deviceAddr, desc);
      if (!escrever(ppSwapChain >>> 0, sc.addr)) {
        log('error', `[DXGI] ${variant}::CreateSwapChain falhou ao gravar ${hex32(ppSwapChain)} -> E_INVALIDARG`);
        return E_INVALIDARG;
      }
      return S_OK;
    };
    const criarSwapSlot = (mctx: HleContext, deviceAddr: number, descAddr: number, forHwnd: boolean, ppSwap: number): number => {
      if (!(ppSwap >>> 0)) {
        log('warn', `[DXGI] ${variant}::CreateSwapChain ppSwapChain=0 -> E_INVALIDARG`);
        return E_INVALIDARG;
      }
      const sc = criarSwapChain(mctx, factory, deviceAddr, lerSwapDesc(mctx, descAddr, forHwnd));
      if (!escreverPonteiro(mctx, ppSwap, sc.addr)) {
        log('error', `[DXGI] ${variant}::CreateSwapChain falhou ao gravar ${hex32(ppSwap)} -> E_INVALIDARG`);
        return E_INVALIDARG;
      }
      return S_OK;
    };
    // Ordem REAL (dxgi.h/dxgi1_2.h): EnumAdapters 7, MakeWindowAssociation 8, GetWindowAssociation 9,
    // CreateSwapChain 10, CreateSoftwareAdapter 11; Factory1: EnumAdapters1 12, IsCurrent 13;
    // Factory2: IsWindowedStereoEnabled 14, CreateSwapChainForHwnd 15, CreateSwapChainForCoreWindow 16,
    // GetSharedResourceAdapterLuid 17.
    const h: Record<number, MetodoDxgi | undefined> = { ...handlersIUnknown(factory) };
    const enumFn: MetodoDxgi = (mctx) => enumAdapters(lerArg(mctx, 1), (a, v) => escreverPonteiro(mctx, a, v), lerArg(mctx, 2), mctx);
    h[7] = enumFn; // EnumAdapters
    h[8] = () => S_OK; // MakeWindowAssociation
    h[9] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverPonteiro(mctx, p, 0); return S_OK; }; // GetWindowAssociation
    h[10] = (mctx) => criarSwapSlot(mctx, lerArg(mctx, 1), lerArg(mctx, 2), false, lerArg(mctx, 3)); // CreateSwapChain
    h[11] = (mctx) => { // CreateSoftwareAdapter(this, adapter, ppAdapter)
      const pp = lerArg(mctx, 2);
      if (!pp) return E_INVALIDARG;
      const ad = criarAdapter(mctx, factory.addr);
      escreverPonteiro(mctx, pp, ad.addr);
      return S_OK;
    };
    h[12] = enumFn; // EnumAdapters1 (Factory1+)
    h[13] = () => 1; // IsCurrent (Factory1) -> TRUE
    h[14] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverU32(mctx, p, 0); return S_OK; }; // IsWindowedStereoEnabled (Factory2)
    h[15] = (mctx) => criarSwapSlot(mctx, lerArg(mctx, 1), lerArg(mctx, 3), true, lerArg(mctx, 5)); // CreateSwapChainForHwnd(this, device, hwnd, desc, restrict, pp)
    h[16] = (mctx) => criarSwapSlot(mctx, lerArg(mctx, 1), lerArg(mctx, 3), true, lerArg(mctx, 4)); // CreateSwapChainForCoreWindow(this, device, window, desc, pp)
    h[17] = (mctx) => { const p = lerArg(mctx, 1); if (p) { escreverU32(mctx, p, 0); escreverU32(mctx, (p + 4) >>> 0, 0); } return S_OK; }; // GetSharedResourceAdapterLuid
    instalarVtable(ctx, factory, variant, 25, h, { 0: 3, 1: 1, 2: 1, 7: 3, 8: 2, 9: 2, 10: 4, 11: 3, 12: 3, 13: 1, 14: 2, 15: 6, 16: 5, 17: 2 });
    registrarObj(factory);
    return factory;
  }

  /**
   * Handler HLE: CreateDXGIFactory{,1}(riid, ppFactory) e
   * CreateDXGIFactory2(flags, riid, ppFactory). Aloca a factory fake
   * (com vtable real no guest quando `allocThunk`/`allocBytes` foram
   * injetados), grava o endereço em `*ppFactory` e retorna S_OK em RAX.
   */
  const criarFactoryHandler = (variant: string, ppIndex: number, stackBytesX86: number): DxgiHandler => (ctx) => {
    try {
      const ppFactory = lerArg(ctx, ppIndex);
      if (!(ppFactory >>> 0)) {
        log('warn', `[DXGI] ${variant}: ponteiro de saída nulo -> E_INVALIDARG (nenhuma factory criada)`);
        definirRetorno(ctx, E_INVALIDARG, stackBytesX86);
        return;
      }
      const factory = criarFactory(ctx, variant);
      if (!escreverPonteiro(ctx, ppFactory, factory.addr)) {
        log('error', `[DXGI] ${variant}: falhou ao gravar factory em ${hex32(ppFactory)} -> E_INVALIDARG`);
        definirRetorno(ctx, E_INVALIDARG, stackBytesX86);
        return;
      }
      log('api', `[DXGI] ${variant} -> factory fake ${hex32(factory.addr)} em *${hex32(ppFactory)} (S_OK; vtable ${factory.vtableAddr ? hex32(factory.vtableAddr) + ' despachável no guest' : 'sintética (sem allocThunk/allocBytes)'})`);
      definirRetorno(ctx, S_OK, stackBytesX86);
    } catch (erro) {
      log('error', `[DXGI] ${variant} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno E_INVALIDARG`);
      try { definirRetorno(ctx, E_INVALIDARG, stackBytesX86); } catch { /* nada mais a fazer */ }
    }
  };

  registrar('DXGI.DLL', 'CreateDXGIFactory', criarFactoryHandler('DXGIFactory', 1, 8));
  registrar('DXGI.DLL', 'CreateDXGIFactory1', criarFactoryHandler('DXGIFactory1', 1, 8));
  registrar('DXGI.DLL', 'CreateDXGIFactory2', criarFactoryHandler('DXGIFactory2', 2, 12));

  return [...DXGI_HANDLERS_ESPERADOS];
}
