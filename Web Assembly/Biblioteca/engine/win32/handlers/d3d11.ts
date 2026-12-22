import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';
import {
  SoftDevice, bytesPorTexel, formatInfo, getSharedSoftDevice, parseInputLayoutDesc,
  bitsToF32, readGuestBytes,
  type SoftInputElement, type SoftPresentSink, type SoftViewport, type SoftScissorRect, type SoftBox,
} from '../render/soft-d3d11';

/**
 * Handlers D3D11 mínimos do runtime principal — módulo isolado, sem fiação
 * automática: quem integra chama `registerD3d11Handlers(registry, opts)`
 * (ex.: `registerD3d11Handlers(engine.hle, { log })`). Não edita nem depende
 * de `runtime.ts`.
 *
 * Adaptado de `engine/retrotick/emu/win32/d3d11.ts` (stubs validados 23/23
 * naquele núcleo x86-32, onde device/context são objetos COM falsos de
 * vtable própria). Aqui o padrão é o de `win32/unity-stubs.ts`: handlers
 * HLE registrados por `DLL!Função` num `HleRegistry`, ABI Microsoft x64 —
 * retorno em RAX (8 bytes, com retorno manual de 8 bytes + `deferReturn()`),
 * argumentos em RCX/RDX/R8/R9 e, a partir do 5º, na pilha.
 *
 * O que este módulo cobre:
 * - Exports reais de `d3d11.dll`: `D3D11CreateDevice` e
 *   `D3D11CreateDeviceAndSwapChain` devolvem HRESULT 0 (S_OK) e preenchem
 *   os out-params com ponteiros sintéticos não-nulos (device, immediate
 *   context e, no segundo, swapchain). O feature level gravado é o primeiro
 *   não-zero do array `pFeatureLevels` do guest; sem array válido, usa
 *   0xB000 (D3D_FEATURE_LEVEL_11_0), como na referência.
 * - Nomes de métodos (`CreateTexture2D`, `CreateRenderTargetView`,
 *   `CreateBuffer`, `Map`, `Unmap`) registrados como handlers HLE no-op de
 *   sucesso com out sintético / buffer mapeado zerado plausível. Eles só
 *   disparam quando despachados pelo nome via HleRegistry (IAT/thunk ou
 *   ctx de teste). Os handlers aceitam as duas convenções de argumentos:
 *   método COM com `this` (out em arg3 / mapeado em arg5) e forma direta
 *   sem `this` (out em arg2 / mapeado em arg4), preferindo a primeira.
 *
 * Vtables REAIS (rodada 4): se `opts.allocThunk`/`opts.allocBytes` forem
 * fornecidos (o integrador injeta `runtime.allocCallbackThunk.bind(runtime)`
 * e `runtime.allocBytes.bind(runtime)`), cada objeto criado (device,
 * immediate/deferred context, swapchain, texture2D, RTV/buffer/filhos)
 * aloca em memória do guest a struct { vtablePtr } e a tabela com N slots
 * (120 no context, como no RetroTick), cada slot apontando para um thunk
 * despachável cujo handler executa o método (CreateTexture2D slot 5,
 * CreateRenderTargetView slot 9, CreateBuffer slot 3, Map/Unmap slots
 * 14/15 do context, Present slot 8 do swapchain...) com os args x64 do
 * ctx chamador, grava o retorno em RAX e retorna (ret manual +
 * `deferReturn()`). Sem esses opts, mantém-se o legado: ponteiros
 * sintéticos (< 2^32) não-despacháveis via vtable (o guest não deve
 * desreferenciá-los).
 *
 * Renderer por software (fatia 1): se `opts.onPresentFrame` (sink
 * `(rgba, width, height) => void`) ou `opts.softDevice` estiver presente,
 * os buffers/texturas/views/swapchains passam a ser modelados também em
 * `render/soft-d3d11.ts` (cópia real dos bytes do guest) e o contexto
 * rasteriza triângulos em CPU (POSITION como NDC passthrough — DXBC não
 * é executado; ver o cabeçalho daquele módulo). Sem sink/softDevice, o
 * comportamento legado acima fica intacto, bit a bit.
 */

export type LogLevelD3d11 = 'info' | 'warn' | 'error' | 'api' | 'ok';

export type D3d11FakeKind = 'device' | 'context' | 'swapchain' | 'texture2d' | 'rtv' | 'buffer' | 'child';

/**
 * Objeto COM fake (modelo JS). `addr` é o endereço entregue ao guest:
 * endereço guest real da struct {vtablePtr} quando criado via HLE/thunk com
 * `allocThunk`/`allocBytes` injetados; ponteiro sintético legado (< 2^32)
 * quando criado só pelo nome (sem opts) — ver LIMITE no cabeçalho.
 */
export interface D3d11FakeObject {
  addr: number;
  kind: D3d11FakeKind;
  variant: string;
  refCount: number;
  /** Endereço guest da tabela vtable (0 no modo legado sem guest). */
  vtableAddr: number;
  deviceAddr: number;
  parentAddr: number;
  contextAddr: number;
  featureLevel: number;
  presentCount: number;
  backBufferAddrs: Map<number, number>;
  texWidth: number;
  texHeight: number;
  texFormat: number;
  texArraySize: number;
  swapWidth: number;
  swapHeight: number;
  swapFormat: number;
  swapBufferCount: number;
  swapHwnd: number;
  swapWindowed: number;
  swapFullscreen: number;
  /** Buffer guest do último Map deste recurso (0 = nunca mapeado). */
  mappedPtr: number;
  /** D3D11_BUFFER_DESC.ByteWidth (buffers; 0 nos demais). */
  byteWidth?: number;
  /** Elementos do input layout quando este objeto é um ID3D11InputLayout. */
  inputElements?: SoftInputElement[];
}

export interface OpcoesD3d11Handlers {
  /** Log das chamadas (ex.: repassar ao `Win32Runtime.log`). Default: console.warn. */
  log?: (level: LogLevelD3d11, message: string) => void;
  /**
   * Aloca um thunk despachável p/ um método COM e registra no runtime.
   * Ex.: `runtime.allocCallbackThunk.bind(runtime)`. O nome deve ser único
   * por objeto/método (o runtime registra por nome) — este módulo gera
   * `<Prefixo><seq>_Method<i>`. Ausente => slots sintéticos não-despacháveis
   * (+ fallback visível no HleRegistry como `D3D11.DLL!<nome>`).
   */
  allocThunk?: (name: string, handler: (ctx: HleContext) => void) => number;
  /**
   * Aloca memória do guest (tamanho, alinhamento) -> endereço; usada p/
   * struct {vtablePtr}, tabela vtable e buffer de Map.
   * Ex.: `runtime.allocBytes.bind(runtime)`. Ausente ou retorno 0 =>
   * alocação sintética interna (não-despachável).
   */
  allocBytes?: (size: number, align?: number) => number;
  /** Observador opcional dos objetos fake criados no modelo JS. */
  onObjectCreated?: (objeto: D3d11FakeObject) => void;
  /**
   * Sink de apresentação do renderer por software (`render/soft-d3d11.ts`):
   * chamado a cada Present com uma cópia RGBA do backbuffer. Ausente (e sem
   * `softDevice`) => modo legado intacto (tudo no-op, sem rasterizar).
   * Passe a MESMA referência de função a dxgi+d3d11 p/ compartilhar o device.
   */
  onPresentFrame?: SoftPresentSink;
  /**
   * Instância pronta de `SoftDevice` (render/soft-d3d11.ts) a compartilhar
   * entre os registros DXGI e D3D11. Tem precedência sobre o compartilhamento
   * por sink quando presente; `onPresentFrame`, se dado, vira o sink dele.
   */
  softDevice?: SoftDevice | null;
}

type HandlerD3d11 = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroD3d11Handlers =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerD3d11): void }
  | { hle: HleRegistry };

type RegistrarInterno = (dll: string, fn: string, handler: HandlerD3d11) => void;

function resolverRegistro(registry: RegistroD3d11Handlers): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerD3d11) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerD3d11) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerD3d11) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[D3D11] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

type CpuX64Like = {
  regs?: unknown[];
  rip?: unknown;
  readU64?: (a: number) => unknown;
  readU32?: (a: number) => number;
  writeU64?: (a: number, v: unknown) => void;
  writeU32?: (a: number, v: number) => void;
};

function cpuDe(ctx: HleContext): CpuX64Like | null {
  return (ctx.cpu as CpuX64Like | null | undefined) ?? null;
}

function ehX64(ctx: HleContext): boolean {
  const cpu = cpuDe(ctx);
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

/** Low32 de um registrador em qualquer representação plausível (bigint/number/string hex). */
function regLow32(valor: unknown): number {
  if (typeof valor === 'bigint') return Number(valor & 0xffffffffn) >>> 0;
  if (typeof valor === 'number') return valor >>> 0;
  if (typeof valor === 'string') {
    const limpo = valor.trim().toLowerCase().replace(/^0x/, '');
    const n = parseInt(limpo.slice(-8) || '0', 16);
    return Number.isFinite(n) ? n >>> 0 : 0;
  }
  return 0;
}

function lerU32Mem(ctx: HleContext, addr: number): number {
  try { return ctx.readU32(addr >>> 0) >>> 0; } catch { /* tenta a CPU abaixo */ }
  const cpu = cpuDe(ctx);
  try { if (cpu?.readU32) return cpu.readU32(addr >>> 0) >>> 0; } catch { /* segue */ }
  try { if (cpu?.readU64) return regLow32(cpu.readU64(addr >>> 0)); } catch { /* segue */ }
  return 0;
}

/**
 * Lê o argumento i (0-based) na ABI certa: x64 → RCX,RDX,R8,R9 + pilha;
 * x86 → pilha. Para i >= 4 em x64 tenta, nesta ordem: offset MS x64 correto
 * ([rsp+40+8*(i-4)], após ret addr + shadow space de 32 bytes), o offset de
 * unity-stubs.ts ([rsp+8+8*(i-4)]) e `ctx.getArg(i)` — o primeiro não-zero
 * vence, o que cobre despachante real e ctxs falsos de teste.
 */
function lerArg(ctx: HleContext, i: number): number {
  const cpu = cpuDe(ctx);
  if (ehX64(ctx) && cpu && Array.isArray(cpu.regs)) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) {
      const v = regLow32(cpu.regs[regsIdx[i]]);
      if (v !== 0) return v;
      try { const g = ctx.getArg(i) >>> 0; if (g !== 0) return g; } catch { /* mantém 0 */ }
      return v;
    }
    const rsp = regLow32(cpu.regs[4]);
    const offsets = [40 + 8 * (i - 4), 8 + 8 * (i - 4)];
    for (const off of offsets) {
      const addr = (rsp + off) >>> 0;
      let v = 0;
      try { v = lerU32Mem(ctx, addr); } catch { v = 0; }
      if (v !== 0) return v;
    }
    try { return ctx.getArg(i) >>> 0; } catch { return 0; }
  }
  try { return ctx.getArg(i) >>> 0; } catch { return 0; }
}

/** Primeiro argumento não-zero entre os índices dados (0 se nenhum). */
function primeiroArgNaoZero(ctx: HleContext, indices: number[]): number {
  for (const i of indices) {
    const v = lerArg(ctx, i);
    if (v !== 0) return v;
  }
  return 0;
}

function escreverU32Seguro(ctx: HleContext, addr: number, valor: number): boolean {
  if (!addr) return false;
  const a = addr >>> 0;
  try { ctx.writeU32(a, valor >>> 0); return true; } catch { /* tenta a CPU */ }
  const cpu = cpuDe(ctx);
  try { if (cpu?.writeU32) { cpu.writeU32(a, valor >>> 0); return true; } } catch { /* tenta bytes */ }
  try {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, valor >>> 0, true);
    ctx.writeBytes(a, bytes);
    return true;
  } catch { return false; }
}

function escreverU64Seguro(ctx: HleContext, addr: number, valor: number): boolean {
  if (!addr) return false;
  const a = addr >>> 0;
  // Caminho do unity-stubs.ts: dois writeU32 (low + high zero). Valores
  // sintéticos são < 2^32, então o high é sempre 0 — e um leitor U32 enxerga
  // o mesmo valor que um leitor U64.
  let lowOk = false;
  try { ctx.writeU32(a, valor >>> 0); lowOk = true; } catch { lowOk = false; }
  if (lowOk) {
    try { ctx.writeU32((a + 4) >>> 0, 0); return true; } catch { return true; }
  }
  const cpu = cpuDe(ctx);
  try { if (cpu?.writeU64) { cpu.writeU64(a, BigInt(valor >>> 0)); return true; } } catch { /* tenta bytes */ }
  try { if (cpu?.writeU32) { cpu.writeU32(a, valor >>> 0); cpu.writeU32((a + 4) >>> 0, 0); return true; } } catch { /* tenta bytes */ }
  try {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setUint32(0, valor >>> 0, true);
    ctx.writeBytes(a, bytes);
    return true;
  } catch { return false; }
}

function atribuirReg(cpu: CpuX64Like, idx: number, valorU32: number): void {
  const atual = cpu.regs?.[idx];
  let novo: unknown;
  if (typeof atual === 'number') novo = valorU32 >>> 0;
  else if (typeof atual === 'string') novo = '0x' + (valorU32 >>> 0).toString(16);
  else novo = BigInt(valorU32 >>> 0) & 0xffffffffffffffffn; // RAX/RSP x64 real
  (cpu.regs as unknown[])[idx] = novo;
}

function somarReg(cpu: CpuX64Like, idx: number, delta: number): void {
  const atual = cpu.regs?.[idx];
  let novo: unknown;
  if (typeof atual === 'bigint') novo = (atual + BigInt(delta)) & 0xffffffffffffffffn;
  else if (typeof atual === 'string') novo = '0x' + (((regLow32(atual) + delta) >>> 0).toString(16));
  else novo = (regLow32(atual) + delta) >>> 0;
  (cpu.regs as unknown[])[idx] = novo;
}

function definirRetorno(ctx: HleContext, valor: number, stackBytesX86 = 0): void {
  const cpu = cpuDe(ctx);
  const valorU = valor >>> 0;
  if (ehX64(ctx) && cpu && Array.isArray(cpu.regs)) {
    try { ctx.setReturn(valorU); } catch { /* fake sem setReturn: RAX abaixo basta */ }
    try { atribuirReg(cpu, 0, valorU); } catch { /* segue para o retorno manual */ }
    try {
      const rsp = regLow32(cpu.regs[4]);
      let retAddr: number | null = null;
      try { if (cpu.readU64) retAddr = regLow32(cpu.readU64(rsp)); } catch { retAddr = null; }
      if (retAddr === null) {
        try { retAddr = ctx.readU32(rsp) >>> 0; } catch { retAddr = null; }
      }
      if (retAddr === null) {
        try { if (cpu.readU32) retAddr = cpu.readU32(rsp) >>> 0; } catch { retAddr = null; }
      }
      if (retAddr !== null) {
        somarReg(cpu, 4, 8); // consome o ret addr de 8 bytes
        if (typeof cpu.rip === 'number') cpu.rip = retAddr >>> 0;
        else if (typeof cpu.rip === 'string') cpu.rip = '0x' + (retAddr >>> 0).toString(16);
        else cpu.rip = BigInt(retAddr >>> 0);
      }
    } catch { /* retorno manual falhou: deferReturn evita o retCdecl duplicar */ }
    if (typeof ctx.deferReturn === 'function') ctx.deferReturn();
    else { try { ctx.retCdecl(); } catch { /* nada mais a fazer */ } }
    return;
  }
  ctx.setReturn(valorU);
  // Métodos COM x86 são stdcall (callee limpa): retStdcall quando disponível.
  const c = ctx as unknown as { retStdcall?: (n: number) => void };
  if (typeof c.retStdcall === 'function') c.retStdcall(stackBytesX86);
  else ctx.retCdecl();
}

/** Zera `size` bytes em `addr` se a memória do ctx aceitar (falha silenciosa). */
function zerarMemoria(ctx: HleContext, addr: number, size: number): void {
  if (!addr || size <= 0) return;
  try { ctx.writeBytes(addr >>> 0, new Uint8Array(size)); return; } catch { /* tenta por U32 */ }
  for (let off = 0; off + 4 <= size; off += 4) {
    if (!escreverU32Seguro(ctx, (addr + off) >>> 0, 0)) return;
  }
}

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const D3D11_HANDLERS_ESPERADOS: string[] = [
  'D3D11.DLL!D3D11CreateDevice',
  'D3D11.DLL!D3D11CreateDeviceAndSwapChain',
  'D3D11.DLL!CreateTexture2D',
  'D3D11.DLL!CreateRenderTargetView',
  'D3D11.DLL!CreateBuffer',
  'D3D11.DLL!Map',
  'D3D11.DLL!Unmap',
];

const S_OK = 0;
const FEATURE_LEVEL_11_0 = 0xb000; // D3D_FEATURE_LEVEL_11_0 (default da referência)
/** Buffer de Map: 4 KiB zerados, RowPitch 1024 / DepthPitch 4096 (plausível, sem GPU). */
const MAP_ROW_PITCH = 1024;
const MAP_DEPTH_PITCH = 4096;
const MAP_BUFFER_SIZE = 4096;

/**
 * Registra os handlers D3D11 mínimos neste registry. Idempotente na prática
 * (registrar de novo sobrescreve o handler anterior, como no HleRegistry).
 * Nunca lança por chamada do guest: erro interno vira retorno 0 + log `error`.
 * Retorna as chaves canônicas registradas.
 */
export function registerD3d11Handlers(registry: RegistroD3d11Handlers, opts: OpcoesD3d11Handlers = {}): string[] {
  const registrar = resolverRegistro(registry);
  const opcoes: OpcoesD3d11Handlers = opts ?? {};
  const log: (level: LogLevelD3d11, message: string) => void =
    opcoes.log ?? ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  // Renderer por software: só existe com sink explícito (ou softDevice dado).
  // Sem isso, `soft` é null e todos os caminhos novos são ignorados (legado).
  const soft: SoftDevice | null = opcoes.softDevice ?? (opcoes.onPresentFrame ? getSharedSoftDevice(opcoes.onPresentFrame, log) : null);
  if (soft && opcoes.onPresentFrame) soft.setPresentSink(opcoes.onPresentFrame);
  const chamadas = new Map<string, number>();

  // Ponteiros sintéticos por tipo, faixa baixa (< 2^32) e fora da faixa de
  // thunks HLE (0xFF000000+): ver LIMITE no cabeçalho.
  const seqs = new Map<string, number>();
  const novoPonteiro = (base: number): number => {
    const n = seqs.get(String(base)) ?? 0;
    seqs.set(String(base), n + 1);
    return (base + n * 0x100) >>> 0;
  };
  const BASE_DEVICE = 0xfe110100;
  const BASE_CONTEXT = 0xfe120100;
  const BASE_SWAPCHAIN = 0xfe130100;
  const BASE_TEXTURE = 0xfe140100;
  const BASE_RTV = 0xfe150100;
  const BASE_BUFFER = 0xfe160100;
  const BASE_CHILD = 0xfe170100;
  const BASE_MAPPED = 0xfe180000;

  const E_INVALIDARG = 0x80070057;
  const DXGI_ERROR_INVALID_CALL = 0x887a0001;

  // --- vtables reais em memória do guest (rodada 4) ---
  // Modo guest: algum dos alocadores foi injetado pelo integrador. Sem eles
  // vale o legado: ponteiros sintéticos por tipo acima, sem vtable escrita.
  const guestMode = typeof opcoes.allocBytes === 'function' || typeof opcoes.allocThunk === 'function';
  let synthBump = 0xfe810000 >>> 0;
  const synthAlloc = (size: number, align = 16): number => {
    const a = Math.max(1, align | 0);
    const addr = synthBump >>> 0;
    const need = Math.max(16, Math.ceil(Math.max(1, size | 0) / a) * a);
    synthBump = (synthBump + need) >>> 0;
    if (synthBump === 0) synthBump = 0xfe810000 >>> 0; // wrap defensivo (sessão longa)
    return addr;
  };
  const allocGuest = (size: number, align = 16): number => {
    if (opcoes.allocBytes) {
      try {
        const p = opcoes.allocBytes(size, align) >>> 0;
        if (p) return p;
      } catch { /* cai p/ sintético */ }
    }
    return synthAlloc(size, align);
  };
  const ptrSizeDe = (ctx: HleContext): number => (ehX64(ctx) ? 8 : 4);
  /** Endereço do objeto: guest (struct de 1 ponteiro) com opts injetados; senão sintético legado por tipo. */
  const enderecoFake = (ctx: HleContext, base: number): number =>
    (guestMode ? allocGuest(ptrSizeDe(ctx), ptrSizeDe(ctx)) : novoPonteiro(base));
  let comSeq = 0;
  /** Todos os objetos fake vivos por endereço (p/ Map/GetDevice e p/ GetDevice dos filhos). */
  const objetos = new Map<number, D3d11FakeObject>();

  type MappedInfo = { buffer: number; rowPitch: number; depthPitch: number; size: number };
  const mappedPorRecurso = new Map<number, MappedInfo>();
  const obterMapeamento = (ctx: HleContext, recurso: number): MappedInfo => {
    let info = mappedPorRecurso.get(recurso);
    if (!info) {
      const n = mappedPorRecurso.size;
      // Modo renderer: buffer mapeado dimensionado pelo recurso real, com
      // RowPitch = largura em bytes (buffer: ByteWidth; textura: width×bpp),
      // para o Unmap copiar de volta sem desperdício nem overflow do guest.
      // Sem sink: pitches/tamanho legados de 1024/4096, como antes.
      let size = MAP_BUFFER_SIZE;
      let rowPitch = MAP_ROW_PITCH;
      let depthPitch = MAP_DEPTH_PITCH;
      if (soft) {
        const softBuf = soft.buffers.get(recurso >>> 0);
        const softTex = soft.textures.get(recurso >>> 0);
        if (softBuf) {
          size = Math.max(4096, softBuf.byteWidth);
          rowPitch = Math.max(1, softBuf.byteWidth);
          depthPitch = size;
        } else if (softTex) {
          rowPitch = Math.max(1, softTex.width * bytesPorTexel(softTex.format));
          depthPitch = rowPitch * Math.max(1, softTex.height);
          size = Math.max(4096, depthPitch);
        }
      }
      info = {
        // Modo guest: buffer real do guest (o guest pode escrever nele).
        // Legado: faixa sintética BASE_MAPPED (não-despachável, como antes).
        buffer: guestMode ? allocGuest(size, 16) : (BASE_MAPPED + n * 0x1000) >>> 0,
        rowPitch,
        depthPitch,
        size,
      };
      mappedPorRecurso.set(recurso, info);
    }
    zerarMemoria(ctx, info.buffer, info.size);
    return info;
  };

  /** Unmap do renderer: copia os bytes mapeados do guest de volta p/ o modelo soft. */
  const aplicarUnmap = (ctx: HleContext, recurso: number): number => {
    if (soft) {
      const info = mappedPorRecurso.get(recurso >>> 0);
      const resObj = objetos.get(recurso >>> 0);
      if (info && resObj) {
        const softBuf = soft.buffers.get(recurso >>> 0);
        const softTex = soft.textures.get(recurso >>> 0);
        if (softBuf) {
          const bytes = readGuestBytes(ctx, info.buffer, Math.min(info.size, Math.max(softBuf.byteWidth, 0)));
          soft.uploadMappedBuffer(recurso, bytes);
          resObj.mappedPtr = 0;
          log('api', `[D3D11] DeviceContext::Unmap buffer 0x${(recurso >>> 0).toString(16)} -> ${bytes.length} byte(s) copiados p/ o modelo soft`);
        } else if (softTex) {
          const bpp = bytesPorTexel(softTex.format);
          const need = Math.max(0, (softTex.height - 1) * info.rowPitch + softTex.width * bpp);
          const bytes = readGuestBytes(ctx, info.buffer, need);
          soft.uploadMappedTexture(recurso, bytes, info.rowPitch, info.depthPitch);
          resObj.mappedPtr = 0;
          log('api', `[D3D11] DeviceContext::Unmap textura 0x${(recurso >>> 0).toString(16)} -> ${softTex.width}x${softTex.height} copiada p/ o modelo soft`);
        }
      }
    }
    return S_OK;
  };

  /** Lê um array de ponteiros do guest (elementos de ptrSize bytes, low32). */
  const lerPtrArray = (ctx: HleContext, ptr: number, count: number): number[] => {
    const n = Math.max(0, Math.min(count | 0, 256));
    const out: number[] = [];
    if (!(ptr >>> 0)) return out;
    const ptrSize = ptrSizeDe(ctx);
    for (let i = 0; i < n; i++) out.push(lerU32Mem(ctx, (ptr + i * ptrSize) >>> 0));
    return out;
  };

  /** Lê um array UINT do guest (strides/offsets: sempre 4 bytes por elemento). */
  const lerU32Array = (ctx: HleContext, ptr: number, count: number): number[] => {
    const n = Math.max(0, Math.min(count | 0, 256));
    const out: number[] = [];
    if (!(ptr >>> 0)) return out;
    for (let i = 0; i < n; i++) out.push(lerU32Mem(ctx, (ptr + i * 4) >>> 0));
    return out;
  };

  /** Lê FLOATs do guest (cores de clear, viewport) via bytes + DataView. */
  const lerF32Array = (ctx: HleContext, ptr: number, count: number): number[] => {
    const n = Math.max(0, Math.min(count | 0, 64));
    const out: number[] = [];
    if (!(ptr >>> 0) || n === 0) return out;
    const bytes = readGuestBytes(ctx, ptr, n * 4);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < n; i++) out.push(i * 4 + 4 <= bytes.length ? dv.getFloat32(i * 4, true) : 0);
    return out;
  };

  /**
   * Argumento FLOAT por valor: no MS x64 ele viaja no XMM de mesmo índice
   * (cpu.xmm[i], lane baixa); fora de x64/ctx falso, os bits vêm no arg inteiro.
   */
  const lerFloatArg = (ctx: HleContext, i: number): number => {
    const cpu = cpuDe(ctx) as unknown as { xmm?: unknown } | null;
    if (ehX64(ctx) && cpu && Array.isArray(cpu.xmm) && i < 4) {
      try { return bitsToF32(Number((cpu.xmm as bigint[])[i] & 0xffffffffn) >>> 0); } catch { /* cai p/ bits do arg */ }
    }
    return bitsToF32(lerArg(ctx, i));
  };

  /** Lê um D3D11_BOX do guest (6 UINTs); ptr 0 => null (recurso inteiro). */
  const lerBox = (ctx: HleContext, ptr: number): SoftBox | null => {
    if (!(ptr >>> 0)) return null;
    const v = lerU32Array(ctx, ptr, 6);
    return { left: v[0] ?? 0, top: v[1] ?? 0, front: v[2] ?? 0, right: v[3] ?? 0, bottom: v[4] ?? 0, back: v[5] ?? 0 };
  };

  const contar = (chave: string): number => {
    const n = (chamadas.get(chave) ?? 0) + 1;
    chamadas.set(chave, n);
    return n;
  };

  // ---------- objetos COM + vtables reais no guest (rodada 4) ----------
  type MetodoD3d11 = (ctx: HleContext) => number;

  /** Ponteiro na ABI do ctx: x64 → U64 (baixo + alto zero); x86 → U32. */
  const escreverPtrSeguro = (ctx: HleContext, addr: number, valor: number): boolean =>
    (ehX64(ctx) ? escreverU64Seguro(ctx, addr, valor) : escreverU32Seguro(ctx, addr, valor));

  function baseFake(addr: number, kind: D3d11FakeKind, variant: string, deviceAddr = 0, parentAddr = 0): D3d11FakeObject {
    return {
      addr, kind, variant, refCount: 1, vtableAddr: 0, deviceAddr, parentAddr,
      contextAddr: 0, featureLevel: FEATURE_LEVEL_11_0, presentCount: 0,
      backBufferAddrs: new Map(),
      texWidth: 640, texHeight: 480, texFormat: 28, texArraySize: 1,
      swapWidth: 640, swapHeight: 480, swapFormat: 28, swapBufferCount: 2,
      swapHwnd: 0, swapWindowed: 1, swapFullscreen: 0, mappedPtr: 0,
    };
  }

  function registrarFake(obj: D3d11FakeObject): D3d11FakeObject {
    objetos.set(obj.addr, obj);
    try { opcoes.onObjectCreated?.(obj); } catch { /* observador é externo: não derruba o HLE */ }
    return obj;
  }

  /**
   * Instala a vtable real do objeto na memória do guest (padrão
   * `audio.ts:allocComObject`): aloca a tabela, grava 1 thunk por slot
   * via `opts.allocThunk` (nome único por objeto — o runtime registra o
   * thunk por nome) e grava o ponteiro em `*obj`. Cada thunk despacha p/
   * o método com os args x64 do ctx chamador, grava o retorno (RAX) e
   * retorna via `definirRetorno`. Sem opts: no-op (legado sintético).
   * Slots sem handler mapeado respondem S_OK genérico (como no RetroTick).
   */
  function instalarVtable(
    ctx: HleContext,
    obj: D3d11FakeObject,
    prefixo: string,
    slotCount: number,
    handlers: Record<number, MetodoD3d11 | undefined>,
    argCounts: Record<number, number> = {},
  ): void {
    obj.vtableAddr = 0;
    if (!guestMode) return;
    const ptr = ptrSizeDe(ctx);
    const prefixoLimpo = prefixo.replace(/[^A-Za-z0-9_]/g, '_');
    const vtableAddr = allocGuest(slotCount * ptr, ptr);
    const seqObj = comSeq++;
    let falhas = 0;
    for (let i = 0; i < slotCount; i++) {
      const nome = `${prefixoLimpo}${seqObj}_Method${i}`;
      const base = handlers[i];
      const stackBytes = ((argCounts[i] ?? 1) * 4) | 0;
      const wrapped: HandlerD3d11 = (mctx) => {
        try {
          // Slot não mapeado = E_NOINTERFACE honesto (nunca S_OK fabricado).
          const v = (base ? base(mctx) : 0x80004002) >>> 0;
          definirRetorno(mctx, v, stackBytes);
        } catch (erro) {
          log('error', `[D3D11] ${nome} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno E_FAIL`);
          try { definirRetorno(mctx, 0x80004005, stackBytes); } catch { /* nada mais a fazer */ }
        }
      };
      // Fallback visível no HleRegistry quando não há allocThunk (testes).
      if (!opcoes.allocThunk) {
        try { registrar('D3D11.DLL', nome, wrapped); } catch { /* registry de teste mínimo */ }
      }
      let thunk = 0;
      if (opcoes.allocThunk) {
        try { thunk = opcoes.allocThunk(nome, wrapped) >>> 0; } catch { thunk = 0; }
      }
      if (!thunk) thunk = synthAlloc(16, 16);
      if (!escreverPtrSeguro(ctx, (vtableAddr + i * ptr) >>> 0, thunk)) falhas++;
    }
    if (!escreverPtrSeguro(ctx, obj.addr, vtableAddr)) falhas++;
    obj.vtableAddr = vtableAddr;
    if (falhas > 0) {
      log('warn', `[D3D11] vtable de ${prefixo} em 0x${vtableAddr.toString(16)} (obj 0x${obj.addr.toString(16)}): ${falhas} escrita(s) falharam — sem allocBytes/allocThunk o objeto não é despachável pelo guest`);
    }
  }

  /** IUnknown (0..2) + IDXGIObject (3..6, igual ao RetroTick). */
  function handlersIUnknown(obj: D3d11FakeObject): Record<number, MetodoD3d11> {
    return {
      0: (ctx) => { // QueryInterface(this, riid, ppv): devolve o próprio ponteiro p/ qualquer IID
        const ppv = lerArg(ctx, 2);
        if (!ppv) return E_INVALIDARG;
        escreverPtrSeguro(ctx, ppv, obj.addr);
        return S_OK;
      },
      1: () => { obj.refCount++; return obj.refCount; },
      2: () => { if (obj.refCount > 0) obj.refCount--; return obj.refCount; },
      3: () => S_OK, // SetPrivateData
      4: () => S_OK, // SetPrivateDataInterface
      5: (ctx) => { const p = lerArg(ctx, 2); if (p) escreverU32Seguro(ctx, p, 0); return S_OK; }, // GetPrivateData: *size = 0
      6: (ctx) => { const pp = lerArg(ctx, 2); if (pp) escreverPtrSeguro(ctx, pp, obj.parentAddr || obj.addr); return S_OK; }, // GetParent
    };
  }

  /** ID3D11DeviceChild: GetDevice=3, GetPrivateData=4, SetPrivateData=5, SetPrivateDataInterface=6 (ordem real do d3d11.h). */
  function handlersDeviceChild(obj: D3d11FakeObject): Record<number, MetodoD3d11> {
    const base = handlersIUnknown(obj);
    const h: Record<number, MetodoD3d11> = { ...base };
    h[3] = (ctx) => { const pp = lerArg(ctx, 1); if (pp) escreverPtrSeguro(ctx, pp, obj.deviceAddr); return S_OK; }; // GetDevice
    h[4] = base[5]; // GetPrivateData
    h[5] = base[3]; // SetPrivateData
    h[6] = base[4]; // SetPrivateDataInterface
    return h;
  }

  /** D3D11_TEXTURE2D_DESC (44 bytes, igual x86/x64). */
  function preencherTextureDesc(ctx: HleContext, ptr: number, tex: D3d11FakeObject): void {
    if (!ptr) return;
    zerarMemoria(ctx, ptr, 44);
    escreverU32Seguro(ctx, ptr, (tex.texWidth || 640) >>> 0);
    escreverU32Seguro(ctx, (ptr + 4) >>> 0, (tex.texHeight || 480) >>> 0);
    escreverU32Seguro(ctx, (ptr + 8) >>> 0, 1); // MipLevels
    escreverU32Seguro(ctx, (ptr + 12) >>> 0, tex.texArraySize || 1);
    escreverU32Seguro(ctx, (ptr + 16) >>> 0, tex.texFormat >>> 0);
    escreverU32Seguro(ctx, (ptr + 20) >>> 0, 1); // SampleDesc.Count
  }

  /** DXGI_SWAP_CHAIN_DESC{1} do swapchain fake (mesmos offsets do dxgi.ts). */
  function preencherSwapDesc(ctx: HleContext, ptr: number, desc1: boolean, sc: D3d11FakeObject): void {
    if (!ptr) return;
    const x64 = ehX64(ctx);
    const w = sc.swapWidth || 640;
    const hgt = sc.swapHeight || 480;
    const fmt = sc.swapFormat >>> 0;
    const count = sc.swapBufferCount || 2;
    if (desc1) {
      zerarMemoria(ctx, ptr, 48);
      escreverU32Seguro(ctx, ptr, w);
      escreverU32Seguro(ctx, (ptr + 4) >>> 0, hgt);
      escreverU32Seguro(ctx, (ptr + 8) >>> 0, fmt);
      escreverU32Seguro(ctx, (ptr + 16) >>> 0, 1);
      escreverU32Seguro(ctx, (ptr + 24) >>> 0, 0x20);
      escreverU32Seguro(ctx, (ptr + 28) >>> 0, count);
      return;
    }
    zerarMemoria(ctx, ptr, x64 ? 64 : 60);
    escreverU32Seguro(ctx, ptr, w);
    escreverU32Seguro(ctx, (ptr + 4) >>> 0, hgt);
    escreverU32Seguro(ctx, (ptr + 8) >>> 0, 60);
    escreverU32Seguro(ctx, (ptr + 12) >>> 0, 1);
    escreverU32Seguro(ctx, (ptr + 16) >>> 0, fmt);
    escreverU32Seguro(ctx, (ptr + 28) >>> 0, 1);
    escreverU32Seguro(ctx, (ptr + 36) >>> 0, 0x20);
    escreverU32Seguro(ctx, (ptr + 40) >>> 0, count);
    if (x64) {
      escreverPtrSeguro(ctx, (ptr + 48) >>> 0, sc.swapHwnd || 0);
      escreverU32Seguro(ctx, (ptr + 52) >>> 0, sc.swapWindowed ?? 1);
    } else {
      escreverU32Seguro(ctx, (ptr + 44) >>> 0, sc.swapHwnd || 0);
      escreverU32Seguro(ctx, (ptr + 48) >>> 0, sc.swapWindowed ?? 1);
    }
  }

  /** Lê DXGI_SWAP_CHAIN_DESC do guest (CreateDeviceAndSwapChain); defaults 640x480 fmt28 count2. */
  function lerSwapDesc(ctx: HleContext, descPtr: number): { width: number; height: number; format: number; count: number; hwnd: number; windowed: number } {
    const d = { width: 640, height: 480, format: 28, count: 2, hwnd: 0, windowed: 1 };
    if (!descPtr) return d;
    const x64 = ehX64(ctx);
    d.width = lerU32Mem(ctx, descPtr) || d.width;
    d.height = lerU32Mem(ctx, (descPtr + 4) >>> 0) || d.height;
    d.format = lerU32Mem(ctx, (descPtr + 16) >>> 0);
    d.count = lerU32Mem(ctx, (descPtr + 40) >>> 0) || d.count;
    d.hwnd = lerU32Mem(ctx, (descPtr + (x64 ? 48 : 44)) >>> 0);
    d.windowed = lerU32Mem(ctx, (descPtr + (x64 ? 52 : 48)) >>> 0);
    return d;
  }

  function criarTextura(ctx: HleContext, deviceAddr: number, descPtr: number, initialDataPtr = 0): D3d11FakeObject {
    const tex = baseFake(enderecoFake(ctx, BASE_TEXTURE), 'texture2d', 'D3D11Texture2D', deviceAddr);
    let bindFlags = 0, usage = 0, cpuAccess = 0, miscFlags = 0, mipLevels = 1;
    if (descPtr) {
      tex.texWidth = lerU32Mem(ctx, descPtr) || tex.texWidth;
      tex.texHeight = lerU32Mem(ctx, (descPtr + 4) >>> 0) || tex.texHeight;
      mipLevels = lerU32Mem(ctx, (descPtr + 8) >>> 0) || 1;
      tex.texArraySize = lerU32Mem(ctx, (descPtr + 12) >>> 0) || tex.texArraySize;
      tex.texFormat = lerU32Mem(ctx, (descPtr + 16) >>> 0);
      usage = lerU32Mem(ctx, (descPtr + 28) >>> 0);
      bindFlags = lerU32Mem(ctx, (descPtr + 32) >>> 0);
      cpuAccess = lerU32Mem(ctx, (descPtr + 36) >>> 0);
      miscFlags = lerU32Mem(ctx, (descPtr + 40) >>> 0);
    }
    if (soft) {
      soft.registerTexture(tex.addr, {
        width: tex.texWidth, height: tex.texHeight, format: tex.texFormat,
        arraySize: tex.texArraySize, mipLevels, bindFlags, usage, cpuAccessFlags: cpuAccess, miscFlags,
      });
      if (initialDataPtr) {
        // D3D11_SUBRESOURCE_DATA[0] {pSysMem, SysMemPitch, SysMemSlicePitch} do guest.
        const ptrSize = ptrSizeDe(ctx);
        const srcPtr = lerU32Mem(ctx, initialDataPtr);
        const rowPitch = lerU32Mem(ctx, (initialDataPtr + ptrSize) >>> 0);
        const depthPitch = lerU32Mem(ctx, (initialDataPtr + ptrSize + 4) >>> 0);
        if (srcPtr) soft.updateTextureFromGuest(ctx, tex.addr, null, srcPtr, rowPitch, depthPitch);
      }
    }
    const h = handlersDeviceChild(tex);
    h[7] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverU32Seguro(mctx, p, 2); return S_OK; }; // GetType -> D3D11_RESOURCE_DIMENSION_TEXTURE2D
    h[8] = () => S_OK; // SetEvictionPriority (stub)
    h[9] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverU32Seguro(mctx, p, 2); return S_OK; }; // GetEvictionPriority -> NORMAL
    h[10] = (mctx) => { preencherTextureDesc(mctx, lerArg(mctx, 1), tex); return S_OK; }; // GetDesc
    instalarVtable(ctx, tex, 'D3D11Texture2D', 11, h, { 0: 3, 1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 3, 7: 2, 8: 2, 9: 2, 10: 2 });
    return registrarFake(tex);
  }

  function criarChild(ctx: HleContext, variante: string, kind: D3d11FakeKind, deviceAddr: number, base: number, resourceAddr = 0): D3d11FakeObject {
    const child = baseFake(enderecoFake(ctx, base), kind, variante, deviceAddr);
    if (resourceAddr) child.parentAddr = resourceAddr >>> 0;
    // View (RTV/SRV/DSV/UAV): GetResource no slot 7 (após DeviceChild) — útil
    // p/ o guest e inócuo no legado (slot 7 já respondia S_OK genérico).
    const h = handlersDeviceChild(child);
    if (resourceAddr) {
      h[7] = (mctx) => { const pp = lerArg(mctx, 1); if (pp) escreverPtrSeguro(mctx, pp, child.parentAddr); return S_OK; };
    }
    instalarVtable(ctx, child, variante, 8, h, resourceAddr ? { 0: 3, 1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 3, 7: 2 } : { 0: 3, 1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 3 });
    return registrarFake(child);
  }

  /** CreateBuffer: lê D3D11_BUFFER_DESC (24 B) e o initial data do guest p/ o modelo soft. */
  function criarBuffer(ctx: HleContext, deviceAddr: number, descPtr: number, initialDataPtr: number): D3d11FakeObject {
    const buffer = criarChild(ctx, 'D3D11Buffer', 'buffer', deviceAddr, BASE_BUFFER);
    if (descPtr) {
      buffer.byteWidth = lerU32Mem(ctx, descPtr) || 0;
      if (soft && buffer.byteWidth > 0) {
        soft.registerBuffer(buffer.addr, buffer.byteWidth);
        if (initialDataPtr) {
          const srcPtr = lerU32Mem(ctx, initialDataPtr);
          if (srcPtr) {
            const bytes = readGuestBytes(ctx, srcPtr, buffer.byteWidth);
            soft.writeBufferData(buffer.addr, 0, bytes);
          }
        }
      }
    } else if (soft) {
      soft.registerBuffer(buffer.addr, 0);
    }
    return buffer;
  }

  /** CreateInputLayout: parse parcial dos elementos do guest (POSITION/COLOR/TEXCOORD). */
  function criarInputLayout(ctx: HleContext, deviceAddr: number, elemsPtr: number, numElements: number): D3d11FakeObject {
    const layout = criarChild(ctx, 'D3D11InputLayout', 'child', deviceAddr, BASE_CHILD);
    if (soft) {
      const elements = parseInputLayoutDesc(ctx, elemsPtr, numElements, ptrSizeDe(ctx));
      layout.inputElements = elements;
      soft.registerInputLayout(layout.addr, elements);
    }
    return layout;
  }

  /** Map do context (e do handler nomeado): preenche D3D11_MAPPED_SUBRESOURCE; sem pMapped -> INVALID_CALL. */
  function aplicarMap(ctx: HleContext, recurso: number, mappedPtr: number): number {
    if (!mappedPtr) return DXGI_ERROR_INVALID_CALL;
    const info = obterMapeamento(ctx, recurso);
    const resObj = objetos.get(recurso);
    if (resObj) resObj.mappedPtr = info.buffer;
    if (ehX64(ctx)) {
      escreverU64Seguro(ctx, mappedPtr, info.buffer);
      escreverU32Seguro(ctx, (mappedPtr + 8) >>> 0, info.rowPitch);
      escreverU32Seguro(ctx, (mappedPtr + 12) >>> 0, info.depthPitch);
    } else {
      escreverU32Seguro(ctx, mappedPtr, info.buffer);
      escreverU32Seguro(ctx, (mappedPtr + 4) >>> 0, info.rowPitch);
      escreverU32Seguro(ctx, (mappedPtr + 8) >>> 0, info.depthPitch);
    }
    log('api', `[D3D11] DeviceContext::Map res=0x${recurso.toString(16)} -> buffer 0x${info.buffer.toString(16)} pitch=${info.rowPitch} (stub)`);
    return S_OK;
  }

  function criarContexto(ctx: HleContext, deviceAddr: number): D3d11FakeObject {
    const contexto = baseFake(enderecoFake(ctx, BASE_CONTEXT), 'context', 'D3D11DeviceContext', deviceAddr);
    const h = handlersDeviceChild(contexto);
    // Slots de ID3D11DeviceContext (DeviceChild ocupa 0..6; métodos desde 7,
    // ordem de d3d11.idl — ver D3D11_CONTEXT_SLOTS em render/soft-d3d11.ts).
    // Sem sink, todos seguem o no-op S_OK legado.
    const softCtx = () => (soft ? soft.getOrCreateContext(contexto.addr, contexto.deviceAddr || deviceAddr) : null);
    const aplicarOMSetRT = (mctx: HleContext): number => {
      const sc = softCtx();
      if (!sc) return S_OK;
      const numViews = lerArg(mctx, 1);
      const arrPtr = lerArg(mctx, 2);
      const dsv = lerArg(mctx, 3);
      const rtvs = numViews > 0 ? lerPtrArray(mctx, arrPtr, Math.min(numViews, 8)) : [];
      sc.setRenderTargets(rtvs, dsv);
      return S_OK;
    };
    const aplicarUpdateSubresource = (mctx: HleContext): number => {
      const sc = softCtx();
      if (!sc) return S_OK;
      soft?.updateSubresourceFromGuest(mctx, lerArg(mctx, 1), lerArg(mctx, 2), lerBox(mctx, lerArg(mctx, 3)), lerArg(mctx, 4), lerArg(mctx, 5), lerArg(mctx, 6));
      return S_OK;
    };
    const aplicarCopySubresourceRegion = (mctx: HleContext): number => {
      const sc = softCtx();
      if (!sc) return S_OK;
      soft?.copySubresourceRegion(lerArg(mctx, 1), lerArg(mctx, 2), lerArg(mctx, 3), lerArg(mctx, 4), lerArg(mctx, 5), lerArg(mctx, 6), lerArg(mctx, 7), lerBox(mctx, lerArg(mctx, 8)));
      return S_OK;
    };
    h[8] = (mctx) => { softCtx()?.setShaderResources('ps', lerArg(mctx, 1), lerPtrArray(mctx, lerArg(mctx, 3), lerArg(mctx, 2))); return S_OK; }; // PSSetShaderResources
    h[9] = (mctx) => { softCtx()?.setPixelShader(lerArg(mctx, 1)); return S_OK; }; // PSSetShader
    h[11] = (mctx) => { softCtx()?.setVertexShader(lerArg(mctx, 1)); return S_OK; }; // VSSetShader
    h[12] = (mctx) => { softCtx()?.drawIndexed(lerArg(mctx, 1), lerArg(mctx, 2), lerArg(mctx, 3) | 0); return S_OK; }; // DrawIndexed
    h[13] = (mctx) => { softCtx()?.draw(lerArg(mctx, 1), lerArg(mctx, 2)); return S_OK; }; // Draw
    h[14] = (mctx) => aplicarMap(mctx, lerArg(mctx, 1), lerArg(mctx, 5)); // Map(this, resource, subresource, mapType, flags, pMapped)
    h[15] = (mctx) => aplicarUnmap(mctx, lerArg(mctx, 1)); // Unmap(this, resource, subresource)
    h[17] = (mctx) => {
      const addr = lerArg(mctx, 1);
      const sc = softCtx();
      if (sc) sc.setInputLayout(addr, soft?.inputLayouts.get(addr) ?? objetos.get(addr)?.inputElements ?? null);
      return S_OK;
    }; // IASetInputLayout
    h[18] = (mctx) => {
      const sc = softCtx();
      if (sc) {
        const start = lerArg(mctx, 1), num = lerArg(mctx, 2);
        const bufs = lerPtrArray(mctx, lerArg(mctx, 3), num);
        const strides = lerU32Array(mctx, lerArg(mctx, 4), num);
        const offsets = lerU32Array(mctx, lerArg(mctx, 5), num);
        sc.setVertexBuffers(start, bufs.map((b, i) => ({ bufferAddr: b, stride: strides[i] ?? 0, offset: offsets[i] ?? 0 })));
      }
      return S_OK;
    }; // IASetVertexBuffers
    h[19] = (mctx) => { softCtx()?.setIndexBuffer(lerArg(mctx, 1), lerArg(mctx, 2), lerArg(mctx, 3)); return S_OK; }; // IASetIndexBuffer
    h[20] = (mctx) => { // DrawIndexedInstanced: só a 1ª instância é rasterizada (per-instance ignorado)
      const sc = softCtx();
      if (sc) { if (lerArg(mctx, 2) > 1) log('api', '[D3D11] DrawIndexedInstanced com >1 instância — modelo soft desenha só a 1ª'); sc.drawIndexed(lerArg(mctx, 1), lerArg(mctx, 3), lerArg(mctx, 4) | 0); }
      return S_OK;
    };
    h[21] = (mctx) => { // DrawInstanced (idem)
      const sc = softCtx();
      if (sc) { if (lerArg(mctx, 2) > 1) log('api', '[D3D11] DrawInstanced com >1 instância — modelo soft desenha só a 1ª'); sc.draw(lerArg(mctx, 1), lerArg(mctx, 3)); }
      return S_OK;
    };
    h[24] = (mctx) => { const sc = softCtx(); if (sc) sc.topology = lerArg(mctx, 1); return S_OK; }; // IASetPrimitiveTopology
    h[33] = aplicarOMSetRT; // OMSetRenderTargets (slot real)
    h[34] = aplicarOMSetRT; // OMSetRenderTargetsAndUnorderedAccessViews (UAVs ignorados)
    h[36] = (mctx) => {
      // Slot real 36 = OMSetDepthStencilState (no-op no modelo soft). O stub
      // legado tratava 36 como OMSetRenderTargets: mantém a compatibilidade
      // interpretando como OM apenas se arg1 parecer NumViews (<= 8).
      if (soft && lerArg(mctx, 1) <= 8 && lerArg(mctx, 2)) return aplicarOMSetRT(mctx);
      return S_OK;
    };
    h[44] = (mctx) => {
      const sc = softCtx();
      if (sc) {
        const num = Math.min(lerArg(mctx, 1), 16);
        const ptr = lerArg(mctx, 2);
        const vps: SoftViewport[] = [];
        for (let i = 0; i < num; i++) {
          const f = lerF32Array(mctx, (ptr + i * 24) >>> 0, 6);
          vps.push({ x: f[0] ?? 0, y: f[1] ?? 0, width: f[2] ?? 0, height: f[3] ?? 0, minDepth: f[4] ?? 0, maxDepth: f[5] ?? 1 });
        }
        sc.setViewports(vps);
      }
      return S_OK;
    }; // RSSetViewports
    h[45] = (mctx) => {
      const sc = softCtx();
      if (sc) {
        const num = Math.min(lerArg(mctx, 1), 16);
        const ptr = lerArg(mctx, 2);
        const rects: SoftScissorRect[] = [];
        for (let i = 0; i < num; i++) {
          const v = lerU32Array(mctx, (ptr + i * 16) >>> 0, 4);
          // LONGs do guest: reinterpreta como i32.
          const s = (x: number) => x | 0;
          rects.push({ left: s(v[0] ?? 0), top: s(v[1] ?? 0), right: s(v[2] ?? 0), bottom: s(v[3] ?? 0) });
        }
        sc.setScissorRects(rects);
      }
      return S_OK;
    }; // RSSetScissorRects
    h[46] = aplicarCopySubresourceRegion; // CopySubresourceRegion
    h[47] = (mctx) => { if (softCtx()) soft?.copyResource(lerArg(mctx, 1), lerArg(mctx, 2)); return S_OK; }; // CopyResource
    h[48] = aplicarUpdateSubresource; // UpdateSubresource
    h[50] = (mctx) => { softCtx()?.clearRenderTargetView(lerArg(mctx, 1), lerF32Array(mctx, lerArg(mctx, 2), 4)); return S_OK; }; // ClearRenderTargetView
    h[53] = (mctx) => { softCtx()?.clearDepthStencilView(lerArg(mctx, 1), lerArg(mctx, 2), lerFloatArg(mctx, 3), lerArg(mctx, 4)); return S_OK; }; // ClearDepthStencilView
    h[57] = (mctx) => { if (softCtx()) soft?.copyResource(lerArg(mctx, 1), lerArg(mctx, 3)); return S_OK; }; // ResolveSubresource (dst, dstSub, src, srcSub, fmt)
    h[115] = aplicarCopySubresourceRegion; // CopySubresourceRegion1 (Context1; flags ignorado)
    h[116] = aplicarUpdateSubresource; // UpdateSubresource1 (Context1; flags ignorado)
    const argCountsCtx: Record<number, number> = { 0: 3, 1: 1, 2: 1, 6: 2, 12: 4, 13: 3, 14: 6, 15: 3, 36: 4 };
    if (soft) {
      Object.assign(argCountsCtx, { 8: 4, 9: 4, 11: 4, 17: 2, 18: 6, 19: 4, 20: 6, 21: 5, 24: 2, 33: 4, 34: 7, 44: 3, 45: 3, 46: 9, 47: 3, 48: 7, 50: 3, 53: 5, 57: 6, 115: 10, 116: 8 });
    }
    instalarVtable(ctx, contexto, 'D3D11DeviceContext', 120, h, argCountsCtx);
    return registrarFake(contexto);
  }

  function criarSwapchain(ctx: HleContext, deviceAddr: number, descPtr: number): D3d11FakeObject {
    const sc = baseFake(enderecoFake(ctx, BASE_SWAPCHAIN), 'swapchain', 'DXGISwapChain', deviceAddr);
    if (descPtr) {
      const d = lerSwapDesc(ctx, descPtr);
      sc.swapWidth = d.width; sc.swapHeight = d.height; sc.swapFormat = d.format;
      sc.swapBufferCount = d.count; sc.swapHwnd = d.hwnd; sc.swapWindowed = d.windowed;
    }
    if (soft) {
      soft.registerSwapChain({
        addr: sc.addr, width: sc.swapWidth, height: sc.swapHeight, format: sc.swapFormat,
        bufferCount: sc.swapBufferCount, deviceAddr: sc.deviceAddr,
      });
    }
    const h = handlersIUnknown(sc);
    // Ordem REAL (dxgi.h/dxgi1_2.h) — mesma tabela de dxgi.ts:641-684.
    // Antes esta tabela estava deslocada (Present=13): o Present real do
    // guest (slot 8) caía em ResizeBuffers e nunca apresentava nada.
    h[7] = (mctx) => { const pp = lerArg(mctx, 1); if (pp) escreverPtrSeguro(mctx, pp, sc.deviceAddr); return S_OK; }; // GetDevice
    const presentFn: MetodoD3d11 = (mctx) => {
      sc.presentCount++;
      const n = sc.presentCount;
      if (soft) {
        soft.presentSwapChain(sc.addr, lerArg(mctx, 1), lerArg(mctx, 2));
        if (n <= 3 || n % 300 === 0) log('api', `[D3D11] SwapChain::Present #${n} -> backbuffer entregue ao sink soft`);
      } else if (n <= 3 || n % 300 === 0) {
        log('api', `[D3D11] SwapChain::Present #${n} -> S_OK (no-op logado, sem renderização)`);
      }
      return S_OK;
    };
    h[8] = presentFn; // Present
    h[9] = (mctx) => { // GetBuffer(this, index, riid, ppSurface)
      const idx = lerArg(mctx, 1);
      const pp = lerArg(mctx, 3);
      if (!pp) return E_INVALIDARG;
      let bbAddr = sc.backBufferAddrs.get(idx);
      if (bbAddr === undefined) {
        const bb = criarTextura(mctx, sc.deviceAddr, 0);
        bb.texWidth = sc.swapWidth; bb.texHeight = sc.swapHeight; bb.texFormat = sc.swapFormat;
        bbAddr = bb.addr;
        sc.backBufferAddrs.set(idx, bbAddr);
      }
      if (soft) soft.attachBackBuffer(sc.addr, idx, bbAddr, sc.swapWidth, sc.swapHeight, sc.swapFormat);
      escreverPtrSeguro(mctx, pp, bbAddr);
      return S_OK;
    };
    h[10] = (mctx) => { sc.swapFullscreen = lerArg(mctx, 1) ? 1 : 0; return S_OK; }; // SetFullscreenState
    h[11] = (mctx) => { // GetFullscreenState(this, pFullscreen, pTarget)
      const pf = lerArg(mctx, 1); if (pf) escreverU32Seguro(mctx, pf, sc.swapFullscreen || 0);
      const pt = lerArg(mctx, 2); if (pt) escreverPtrSeguro(mctx, pt, 0);
      return S_OK;
    };
    h[12] = (mctx) => { preencherSwapDesc(mctx, lerArg(mctx, 1), false, sc); return S_OK; }; // GetDesc
    h[13] = (mctx) => { // ResizeBuffers(this, count, w, h, format, flags)
      sc.swapBufferCount = lerArg(mctx, 1) || sc.swapBufferCount;
      sc.swapWidth = lerArg(mctx, 2) || sc.swapWidth;
      sc.swapHeight = lerArg(mctx, 3) || sc.swapHeight;
      sc.swapFormat = lerArg(mctx, 4);
      sc.backBufferAddrs.clear();
      if (soft) soft.resizeSwapChain(sc.addr, sc.swapWidth, sc.swapHeight, sc.swapFormat, sc.swapBufferCount);
      return S_OK;
    };
    h[14] = () => S_OK; // ResizeTarget (stub declarado)
    h[15] = (mctx) => { const pp = lerArg(mctx, 1); if (pp) escreverPtrSeguro(mctx, pp, 0); return 0x80004002; }; // GetContainingOutput -> E_NOINTERFACE honesto
    h[16] = (mctx) => { const p = lerArg(mctx, 1); if (p) zerarMemoria(mctx, p, 36); return S_OK; }; // GetFrameStatistics
    h[17] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverU32Seguro(mctx, p, sc.presentCount); return S_OK; }; // GetLastPresentCount
    h[18] = (mctx) => { preencherSwapDesc(mctx, lerArg(mctx, 1), true, sc); return S_OK; }; // GetDesc1
    h[19] = (mctx) => { const p = lerArg(mctx, 1); if (p) { escreverU32Seguro(mctx, p, 60); escreverU32Seguro(mctx, (p + 4) >>> 0, 1); escreverU32Seguro(mctx, (p + 16) >>> 0, 1); } return S_OK; }; // GetFullscreenDesc (mínimo)
    h[20] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverPtrSeguro(mctx, p, 0); return S_OK; }; // GetHwnd (sem hwnd associado)
    h[21] = (mctx) => { const pp = lerArg(mctx, 2); if (pp) escreverPtrSeguro(mctx, pp, 0); return 0x80004002; }; // GetCoreWindow -> E_NOINTERFACE honesto
    h[22] = presentFn; // Present1
    instalarVtable(ctx, sc, 'DXGISwapChain', 25, h, { 0: 3, 1: 1, 2: 1, 7: 2, 8: 3, 9: 4, 10: 3, 11: 3, 12: 2, 13: 6, 14: 2, 15: 2, 16: 2, 17: 2, 18: 2, 19: 2, 20: 2, 21: 3, 22: 4 });
    return registrarFake(sc);
  }

  function criarDevice(ctx: HleContext, featureLevel: number): D3d11FakeObject {
    const contexto = criarContexto(ctx, 0);
    const device = baseFake(enderecoFake(ctx, BASE_DEVICE), 'device', 'D3D11Device', 0);
    device.featureLevel = featureLevel;
    device.contextAddr = contexto.addr;
    contexto.deviceAddr = device.addr; // GetDevice do context enxerga o device real

    // Tabela do RetroTick: slot -> [nome, nArgs (incl. this), arg do out-param, tipo criado].
    const creates: Record<number, [string, number, number, string]> = {
      3: ['CreateBuffer', 4, 3, 'buffer'],
      4: ['CreateTexture1D', 4, 3, 'texture2d'],
      5: ['CreateTexture2D', 4, 3, 'texture2d'],
      6: ['CreateTexture3D', 4, 3, 'texture2d'],
      7: ['CreateShaderResourceView', 4, 3, 'rtv'],
      8: ['CreateUnorderedAccessView', 4, 3, 'rtv'],
      9: ['CreateRenderTargetView', 4, 3, 'rtv'],
      10: ['CreateDepthStencilView', 4, 3, 'rtv'],
      11: ['CreateInputLayout', 6, 5, 'child'],
      12: ['CreateVertexShader', 5, 4, 'child'],
      13: ['CreateGeometryShader', 5, 4, 'child'],
      14: ['CreateGeometryShaderWithStreamOutput', 10, 9, 'child'],
      15: ['CreatePixelShader', 5, 4, 'child'],
      16: ['CreateHullShader', 5, 4, 'child'],
      17: ['CreateDomainShader', 5, 4, 'child'],
      18: ['CreateComputeShader', 5, 4, 'child'],
      19: ['CreateClassLinkage', 2, 1, 'child'],
      20: ['CreateBlendState', 3, 2, 'child'],
      21: ['CreateDepthStencilState', 3, 2, 'child'],
      22: ['CreateRasterizerState', 3, 2, 'child'],
      23: ['CreateSamplerState', 3, 2, 'child'],
      24: ['CreateQuery', 3, 2, 'child'],
      25: ['CreatePredicate', 3, 2, 'child'],
      26: ['CreateCounter', 3, 2, 'child'],
      27: ['CreateDeferredContext', 2, 1, 'context'],
      28: ['OpenSharedResource', 4, 3, 'texture2d'],
    };

    const h: Record<number, MetodoD3d11 | undefined> = { ...handlersIUnknown(device) };
    const argCounts: Record<number, number> = { 0: 3, 1: 1, 2: 1 };
    for (const [slotStr, [nome, nArgs, outArg, kind]] of Object.entries(creates)) {
      const slot = Number(slotStr);
      argCounts[slot] = nArgs;
      h[slot] = (mctx) => {
        const descPtr = outArg >= 2 ? lerArg(mctx, 1) : 0;
        let criado: D3d11FakeObject;
        if (slot === 5) {
          // CreateTexture2D(this, pDesc, pSubresourceData, ppTexture2D)
          criado = criarTextura(mctx, device.addr, descPtr, lerArg(mctx, 2));
        } else if (slot === 3) {
          // CreateBuffer(this, pDesc, pInitialData, ppBuffer)
          criado = soft ? criarBuffer(mctx, device.addr, descPtr, lerArg(mctx, 2))
            : criarChild(mctx, 'D3D11Buffer', 'buffer', device.addr, BASE_BUFFER);
        } else if (slot === 11) {
          // CreateInputLayout(this, pInputElementDescs, NumElements, bytecode, len, ppLayout)
          criado = soft ? criarInputLayout(mctx, device.addr, descPtr, lerArg(mctx, 2))
            : criarChild(mctx, `D3D11_${nome}`, 'child', device.addr, BASE_CHILD);
        } else if (kind === 'texture2d') {
          criado = criarTextura(mctx, device.addr, 0);
        } else if (kind === 'context') {
          criado = criarContexto(mctx, device.addr);
        } else if (kind === 'buffer') {
          criado = criarChild(mctx, 'D3D11Buffer', 'buffer', device.addr, BASE_BUFFER);
        } else if (kind === 'rtv') {
          // Create{ShaderResource,UnorderedAccess,RenderTarget,DepthStencil}View:
          // arg1 = recurso pai (p/ o modelo soft resolver view -> textura).
          const viewKind = slot === 7 ? 'srv' as const : slot === 8 ? 'uav' as const : slot === 10 ? 'dsv' as const : 'rtv' as const;
          criado = criarChild(mctx, `D3D11View_${nome}`, 'rtv', device.addr, BASE_RTV, soft ? descPtr : 0);
          if (soft) soft.registerView(criado.addr, viewKind, descPtr);
        } else {
          criado = criarChild(mctx, `D3D11_${nome}`, 'child', device.addr, BASE_CHILD);
        }
        const pp = lerArg(mctx, outArg);
        if (pp) escreverPtrSeguro(mctx, pp, criado.addr);
        return S_OK;
      };
    }
    // Cauda da vtable (ordem de d3d11.h, como no RetroTick): GetFeatureLevel/
    // GetCreationFlags/GetExceptionMode retornam POR VALOR (sem out-param).
    h[29] = (mctx) => { const p = lerArg(mctx, 2); if (p) escreverU32Seguro(mctx, p, 0x3fff); return S_OK; }; argCounts[29] = 3; // CheckFormatSupport
    h[30] = (mctx) => { const p = lerArg(mctx, 3); if (p) escreverU32Seguro(mctx, p, 1); return S_OK; }; argCounts[30] = 4; // CheckMultisampleQualityLevels
    h[31] = (mctx) => { const p = lerArg(mctx, 1); if (p) zerarMemoria(mctx, p, 24); return S_OK; }; argCounts[31] = 2; // CheckCounterInfo
    h[32] = (mctx) => { const p = lerArg(mctx, 3); if (p) zerarMemoria(mctx, p, 24); return S_OK; }; argCounts[32] = 4; // CheckCounter
    h[33] = (mctx) => { const buf = lerArg(mctx, 3); if (buf) escreverU32Seguro(mctx, buf, 1); log('api', `[D3D11] Device::CheckFeatureSupport feature=${lerArg(mctx, 1)} -> S_OK (stub)`); return S_OK; }; argCounts[33] = 4;
    h[34] = () => featureLevel; argCounts[34] = 1; // GetFeatureLevel (por valor)
    h[35] = () => 0; argCounts[35] = 1; // GetCreationFlags (por valor)
    h[36] = () => S_OK; argCounts[36] = 1; // GetDeviceRemovedReason (por valor; S_OK = sem remoção)
    h[37] = (mctx) => { const p = lerArg(mctx, 1); if (p) escreverPtrSeguro(mctx, p, contexto.addr); return S_OK; }; argCounts[37] = 2; // GetImmediateContext
    h[38] = () => S_OK; argCounts[38] = 2; // SetExceptionMode
    h[39] = () => 0; argCounts[39] = 1; // GetExceptionMode (por valor)
    instalarVtable(ctx, device, 'D3D11Device', 40, h, argCounts);
    return registrarFake(device);
  }

  /** Envolve um corpo `(ctx) => HRESULT` com contagem, log e retorno x64/x86. */
  const envolver = (nome: string, corpo: (ctx: HleContext) => number, stackBytesX86 = 0): HandlerD3d11 => (ctx) => {
    const chave = `D3D11.DLL!${nome}`;
    const n = contar(chave);
    try {
      const valor = corpo(ctx);
      log('api', `[D3D11] ${nome} -> ${valor >>> 0} (stub mínimo, chamada #${n})`);
      definirRetorno(ctx, valor, stackBytesX86);
    } catch (erro) {
      log('error', `[D3D11] ${nome} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno 0`);
      try { definirRetorno(ctx, 0, stackBytesX86); } catch { /* nada mais a fazer */ }
    }
  };

  const reg = (fn: string, corpo: (ctx: HleContext) => number, stackBytesX86 = 0): void => {
    registrar('d3d11.dll', fn, envolver(fn, corpo, stackBytesX86));
  };

  /** Primeiro feature level não-zero do array do guest (entradas de 4 bytes); default 11_0. */
  const pickFeatureLevel = (ctx: HleContext, levelsPtr: number, numLevels: number): number => {
    if (levelsPtr) {
      const limite = numLevels > 0 ? Math.min(numLevels, 16) : 1;
      for (let i = 0; i < limite; i++) {
        const nivel = lerU32Mem(ctx, (levelsPtr + i * 4) >>> 0);
        if (nivel !== 0) return nivel;
      }
    }
    return FEATURE_LEVEL_11_0;
  };

  // --- Exports reais de d3d11.dll ---
  // HRESULT D3D11CreateDevice(Adapter, DriverType, Software, Flags,
  //   pFeatureLevels, NumFeatureLevels, SDKVersion, ppDevice, pFeatureLevel,
  //   ppImmediateContext) — out-params a partir do arg7 (pilha/R9+ em x64).
  reg('D3D11CreateDevice', (ctx) => {
    const featureLevel = pickFeatureLevel(ctx, lerArg(ctx, 4), lerArg(ctx, 5));
    const device = criarDevice(ctx, featureLevel);
    escreverU64Seguro(ctx, lerArg(ctx, 7), device.addr);
    escreverU32Seguro(ctx, lerArg(ctx, 8), featureLevel);
    escreverU64Seguro(ctx, lerArg(ctx, 9), device.contextAddr);
    log('api', `[D3D11] D3D11CreateDevice featureLevel=0x${featureLevel.toString(16)} device=0x${device.addr.toString(16)} context=0x${device.contextAddr.toString(16)} (COM ${guestMode ? 'com vtable despachável no guest' : 'sintético legado'}, ${soft ? 'renderer soft ativo' : 'sem GPU'})`);
    return S_OK;
  }, 40); // x86 stdcall: 10 args

  // HRESULT D3D11CreateDeviceAndSwapChain(Adapter, DriverType, Software,
  //   Flags, pFeatureLevels, NumLevels, SDKVersion, pSwapChainDesc,
  //   ppSwapChain, ppDevice, pFeatureLevel, ppImmediateContext)
  reg('D3D11CreateDeviceAndSwapChain', (ctx) => {
    const featureLevel = pickFeatureLevel(ctx, lerArg(ctx, 4), lerArg(ctx, 5));
    const device = criarDevice(ctx, featureLevel);
    const swapchain = criarSwapchain(ctx, device.addr, lerArg(ctx, 7));
    escreverU64Seguro(ctx, lerArg(ctx, 8), swapchain.addr);
    escreverU64Seguro(ctx, lerArg(ctx, 9), device.addr);
    escreverU32Seguro(ctx, lerArg(ctx, 10), featureLevel);
    escreverU64Seguro(ctx, lerArg(ctx, 11), device.contextAddr);
    log('api', `[D3D11] D3D11CreateDeviceAndSwapChain featureLevel=0x${featureLevel.toString(16)} swapchain=0x${swapchain.addr.toString(16)} device=0x${device.addr.toString(16)} context=0x${device.contextAddr.toString(16)} (${guestMode ? 'COM com vtable despachável no guest' : 'stubs sintéticos legados'}, ${soft ? 'renderer soft ativo' : 'sem GPU'})`);
    return S_OK;
  }, 48); // x86 stdcall: 12 args

  // --- D3DCompiler (HLSL -> DXBC): NÃO implementado — falha explícita E_FAIL com
  // out-blob zerado, em vez de import não resolvido virar S_OK silencioso. ---
  const compilerFail = (nome: string, ppCodeIndex: number, stackBytes: number) => (ctx: HleContext): void => {
    const ppCode = lerArg(ctx, ppCodeIndex);
    if (ppCode) escreverPtrSeguro(ctx, ppCode, 0);
    log('warn', `[D3DCOMPILER] ${nome} -> E_FAIL (compilador HLSL->DXBC não implementado neste runtime)`);
    definirRetorno(ctx, 0x80004005, stackBytes);
  };
  registrar('D3DCOMPILER_47.DLL', 'D3DCompile', compilerFail('D3DCompile', 9, 48));
  registrar('D3DCOMPILER_47.DLL', 'D3DCompileFromFile', compilerFail('D3DCompileFromFile', 7, 36));
  registrar('D3DCOMPILER_47.DLL', 'D3DDisassemble', compilerFail('D3DDisassemble', 4, 20));
  registrar('D3DCOMPILER_47.DLL', 'D3DReflect', compilerFail('D3DReflect', 2, 12));
  registrar('D3DCOMPILER_47.DLL', 'D3DCreateBlob', compilerFail('D3DCreateBlob', 1, 8));
  registrar('D3DCOMPILER_47.DLL', 'D3DReadFileToBlob', compilerFail('D3DReadFileToBlob', 1, 8));

  // --- Métodos por nome (fallback HLE; via vtable o guest despacha nos thunks) ---
  // ID3D11Device::CreateTexture2D(this, pDesc, pSubresourceData, ppTexture2D)
  reg('CreateTexture2D', (ctx) => {
    const out = primeiroArgNaoZero(ctx, [3, 2]);
    const thisPtr = lerArg(ctx, 0);
    const deviceConhecido = objetos.has(thisPtr) ? thisPtr : 0;
    const descPtr = deviceConhecido ? lerArg(ctx, 1) : thisPtr;
    const initialPtr = deviceConhecido ? lerArg(ctx, 2) : lerArg(ctx, 1);
    const textura = criarTextura(ctx, deviceConhecido, descPtr, initialPtr);
    escreverU64Seguro(ctx, out, textura.addr);
    return S_OK;
  });

  // ID3D11Device::CreateRenderTargetView(this, pResource, pDesc, ppRTV)
  reg('CreateRenderTargetView', (ctx) => {
    const out = primeiroArgNaoZero(ctx, [3, 2]);
    const recurso = primeiroArgNaoZero(ctx, [1, 0]);
    const deviceAddr = objetos.get(recurso)?.deviceAddr || 0;
    const rtv = criarChild(ctx, 'D3D11RenderTargetView', 'rtv', deviceAddr, BASE_RTV, soft ? recurso : 0);
    if (soft) soft.registerView(rtv.addr, 'rtv', recurso);
    escreverU64Seguro(ctx, out, rtv.addr);
    return S_OK;
  });

  // ID3D11Device::CreateBuffer(this, pDesc, pInitialData, ppBuffer)
  reg('CreateBuffer', (ctx) => {
    const out = primeiroArgNaoZero(ctx, [3, 2]);
    const thisPtr = lerArg(ctx, 0);
    const deviceConhecido = objetos.has(thisPtr) ? thisPtr : 0;
    const descPtr = deviceConhecido ? lerArg(ctx, 1) : thisPtr;
    const initialPtr = deviceConhecido ? lerArg(ctx, 2) : lerArg(ctx, 1);
    const buffer = soft ? criarBuffer(ctx, deviceConhecido, descPtr, initialPtr)
      : criarChild(ctx, 'D3D11Buffer', 'buffer', deviceConhecido, BASE_BUFFER);
    escreverU64Seguro(ctx, out, buffer.addr);
    return S_OK;
  });

  // ID3D11DeviceContext::Map(this, pResource, Subresource, MapType, Flags, pMapped)
  // D3D11_MAPPED_SUBRESOURCE: x64 → pData @0 (U64), RowPitch @8, DepthPitch @12;
  // x86 → pData @0 (U32), RowPitch @4, DepthPitch @8.
  reg('Map', (ctx) => {
    const recurso = primeiroArgNaoZero(ctx, [1, 0]);
    const mappedPtr = primeiroArgNaoZero(ctx, [5, 4]);
    return aplicarMap(ctx, recurso, mappedPtr);
  });

  // ID3D11DeviceContext::Unmap(this, pResource, Subresource) — void;
  // com sink, copia os bytes mapeados de volta p/ o modelo soft.
  reg('Unmap', (ctx) => (aplicarUnmap(ctx, primeiroArgNaoZero(ctx, [1, 0]))));

  return [...D3D11_HANDLERS_ESPERADOS];
}

/** Alias no padrão dos demais módulos de stubs do runtime principal. */
export const registrarD3d11Handlers = registerD3d11Handlers;
