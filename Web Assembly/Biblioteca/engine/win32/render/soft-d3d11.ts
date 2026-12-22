/**
 * Renderer D3D11 por software (fatia 1) — rasteriza de verdade, em CPU,
 * a partir dos bytes que o guest sobe para buffers/texturas.
 *
 * Escopo honesto desta fatia:
 * - Buffers e texturas 2D guardam cópia própria dos bytes do guest
 *   (criação com initial data, Map/Unmap, UpdateSubresource[1],
 *   CopyResource/CopySubresourceRegion são copiados via `ctx.mem.readBytes`
 *   quando disponível, com fallback p/ readU8/readU32 dos ctxs falsos).
 *   Só o slice mip 0 / array 0 é modelado; demais slices são ignorados.
 * - `POSITION` do input layout (ou float3 no offset 0 do slot 0 sem layout)
 *   é tratado como NDC direto (passthrough, com divisão por w em float4):
 *   NENHUM DXBC é executado — VSSetShader/PSSetShader só registram o shader
 *   e logam uma vez. Consequência: guest que transforma vértices no VS
 *   (model-view-projection em constant buffer) aparece sem essa transfor-
 *   mação; o destino é um interpretador DXBC em fatia futura.
 * - Cor do fragmento = textura (PSSetShaderResources slot 0, amostragem
 *   nearest, wrap clamp) × COLOR do vértice; sem textura, COLOR; sem
 *   COLOR, branco. Sem blending (substituicao direta), sem cull, sem MSAA.
 * - Topologias: TRIANGLELIST (4) e TRIANGLESTRIP (5); demais = no-op logado.
 *   Instanced desenha uma única instância (per-instance data ignorado).
 * - Profundidade: z-buffer LESS por textura de destino (ou pelo DSV bound),
 *   inicializado em 1.0 e limpo por ClearDepthStencilView.
 * - Formatos de textura/vértice decodificados p/ RGBA8: R8G8B8A8 e BGRA8 (famílias),
 *   R10G10B10A2, B5G6R5/B5G5R5A1, R16G16B16A16_FLOAT, R32G32B32(A32)_FLOAT,
 *   R32G32_FLOAT, R16G16_FLOAT, R32/R16/R8 (cinza replica), R8G8/R16G16.
 *   BC* (DXT) e demais formatos não são decodificados: a amostragem devolve
 *   magenta (255,0,255,255) em vez de falhar, para o erro ser visível.
 * - `Present` entrega uma CÓPIA do backbuffer ao sink
 *   `onPresentFrame(rgba, width, height)` e limpa os contadores do frame
 *   (draws/triângulos/pixels desde o último Present); o índice do backbuffer
 *   corrente não rotaciona (sempre o último escrito, default 0).
 *
 * Este módulo não conhece HLE nem a memória guest além da interface mínima
 * `GuestMemLike` (estrutural): quem chama (handlers/dxgi.ts, handlers/d3d11.ts)
 * lê registradores/structs do guest e passa endereços — a cópia dos bytes é
 * feita aqui, uma única vez, por `readGuestBytes`.
 */

/** Sink de apresentação: recebe o frame RGBA (cópia) do swapchain. */
export type SoftPresentSink = (rgba: Uint8ClampedArray, width: number, height: number) => void;
/** Alias com o nome usado na integração (opts.onPresentFrame). */
export type OnPresentFrame = SoftPresentSink;

export type SoftLogLevel = 'info' | 'warn' | 'error' | 'api' | 'ok';
export type SoftLog = (level: SoftLogLevel, message: string) => void;

/**
 * Superfície mínima de memória do guest aceita por este módulo.
 * O `HleContext` real satisfaz via `ctx.mem.readBytes` (AddressSpace);
 * ctxs falsos de teste costumam satisfazer via `readU32`/`readU8`.
 */
export interface GuestMemLike {
  readBytes?(addr: number, length: number): Uint8Array;
  readU8?(addr: number): number;
  readU32?(addr: number): number;
  mem?: {
    readBytes?(addr: number, length: number): Uint8Array;
    readU8?(addr: number): number;
    readU32?(addr: number): number;
  } | null;
  cpu?: unknown;
}

export interface SoftDeviceOptions {
  onPresentFrame?: SoftPresentSink | null;
  log?: SoftLog;
}

/* ------------------------------------------------------------------ */
/* Slots da vtable de ID3D11DeviceContext (ordem de d3d11.idl: base    */
/* IUnknown 0-2 + DeviceChild 3-6, métodos a partir do slot 7).        */
/* ------------------------------------------------------------------ */
export const D3D11_CONTEXT_SLOTS = {
  VSSetConstantBuffers: 7,
  PSSetShaderResources: 8,
  PSSetShader: 9,
  PSSetSamplers: 10,
  VSSetShader: 11,
  DrawIndexed: 12,
  Draw: 13,
  Map: 14,
  Unmap: 15,
  PSSetConstantBuffers: 16,
  IASetInputLayout: 17,
  IASetVertexBuffers: 18,
  IASetIndexBuffer: 19,
  DrawIndexedInstanced: 20,
  DrawInstanced: 21,
  GSSetConstantBuffers: 22,
  GSSetShader: 23,
  IASetPrimitiveTopology: 24,
  VSSetShaderResources: 25,
  OMSetRenderTargets: 33,
  OMSetRenderTargetsAndUnorderedAccessViews: 34,
  RSSetViewports: 44,
  RSSetScissorRects: 45,
  CopySubresourceRegion: 46,
  CopyResource: 47,
  UpdateSubresource: 48,
  ClearRenderTargetView: 50,
  ClearDepthStencilView: 53,
  ResolveSubresource: 57,
  /** ID3D11DeviceContext1 (após os 115 slots do contexto base, 0..114). */
  CopySubresourceRegion1: 115,
  UpdateSubresource1: 116,
} as const;

/** D3D11_PRIMITIVE_TOPOLOGY (d3d11.idl). */
export const D3D11_TOPOLOGY = {
  UNDEFINED: 0, POINTLIST: 1, LINELIST: 2, LINESTRIP: 3, TRIANGLELIST: 4, TRIANGLESTRIP: 5,
} as const;

/** D3D11_CLEAR_FLAG. */
export const D3D11_CLEAR_DEPTH = 0x1;
export const D3D11_CLEAR_STENCIL = 0x2;

/* ------------------------------------------------------------------ */
/* Leitura tolerante de memória do guest                               */
/* ------------------------------------------------------------------ */

/**
 * Copia `len` bytes do endereço guest `addr` (low32, como os handlers).
 * Ordem: `ctx.mem.readBytes` -> `ctx.readBytes` -> laço readU8 -> laço
 * readU32 (LE). Trecho ilegível vira zeros (nunca lança p/ o guest).
 */
export function readGuestBytes(ctx: GuestMemLike, addr: number, len: number): Uint8Array {
  const out = new Uint8Array(Math.max(0, len | 0));
  const a = addr >>> 0;
  if (!a || out.length === 0) return out;
  const c = ctx as unknown as Record<string, any>;
  const mem = (c?.mem ?? null) as Record<string, any> | null;
  const tentaLeitura = (fn: unknown, self: unknown): boolean => {
    if (typeof fn !== 'function') return false;
    try {
      const bytes = (fn as (x: number, y: number) => Uint8Array).call(self, a, out.length);
      if (bytes && bytes.length > 0) { out.set(new Uint8Array(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, out.length)).subarray(0, out.length)); return true; }
    } catch { /* tenta o próximo caminho */ }
    return false;
  };
  if (tentaLeitura(mem?.readBytes, mem)) return out;
  if (tentaLeitura(c?.readBytes, c)) return out;
  const readU8 = (typeof mem?.readU8 === 'function' ? (x: number) => mem.readU8(x) : typeof c?.readU8 === 'function' ? (x: number) => c.readU8(x) : null) as ((x: number) => number) | null;
  if (readU8) {
    for (let i = 0; i < out.length; i++) { try { out[i] = readU8((a + i) >>> 0) & 0xff; } catch { break; } }
    return out;
  }
  const readU32 = (typeof mem?.readU32 === 'function' ? (x: number) => mem.readU32(x) : typeof c?.readU32 === 'function' ? (x: number) => c.readU32(x) : null) as ((x: number) => number) | null;
  if (readU32) {
    for (let i = 0; i < out.length; i += 4) {
      let v = 0;
      try { v = readU32((a + i) >>> 0) >>> 0; } catch { break; }
      out[i] = v & 0xff; if (i + 1 < out.length) out[i + 1] = (v >> 8) & 0xff;
      if (i + 2 < out.length) out[i + 2] = (v >> 16) & 0xff; if (i + 3 < out.length) out[i + 3] = (v >> 24) & 0xff;
    }
  }
  return out;
}

/** U32 LE do guest (via readGuestBytes — aceita qualquer ctx falso). */
export function readGuestU32(ctx: GuestMemLike, addr: number): number {
  const b = readGuestBytes(ctx, addr, 4);
  return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
}

/** String ASCII do guest até o NUL (nomes de semântica do input layout). */
export function readGuestCString(ctx: GuestMemLike, addr: number, maxLen = 64): string {
  if (!(addr >>> 0)) return '';
  const bytes = readGuestBytes(ctx, addr, maxLen);
  let s = '';
  for (const b of bytes) { if (b === 0) break; s += String.fromCharCode(b); }
  return s;
}

/** Bits IEEE754 -> float (args FLOAT por valor chegam como bits no registrador). */
export function bitsToF32(bits: number): number {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setUint32(0, bits >>> 0, true);
  return new DataView(buf).getFloat32(0, true);
}

/** Converte um valor de cor float [0..1] p/ byte com clamp (Uint8ClampedArray arredonda). */
function corParaByte(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

/* ------------------------------------------------------------------ */
/* DXGI_FORMAT: tamanhos/tipos suportados                              */
/* ------------------------------------------------------------------ */

export type SoftFormatKind = 'float' | 'unorm' | 'snorm' | 'uint' | 'sint' | 'packed10' | 'packed565' | 'packed5551' | 'unknown';

export interface SoftFormatInfo {
  components: number;
  bytesPerComponent: number;
  totalBytes: number;
  kind: SoftFormatKind;
}

const FMT_DESCONHECIDO: SoftFormatInfo = { components: 0, bytesPerComponent: 0, totalBytes: 0, kind: 'unknown' };

/** Tabela dos formatos DXGI relevantes (valores de dxgiformat.idl). */
export function formatInfo(format: number): SoftFormatInfo {
  const f = (components: number, bytesPerComponent: number, kind: SoftFormatKind): SoftFormatInfo =>
    ({ components, bytesPerComponent, totalBytes: components * bytesPerComponent, kind });
  switch (format >>> 0) {
    case 0x02: return f(4, 4, 'float');   // R32G32B32A32_FLOAT
    case 0x03: return f(4, 4, 'uint');
    case 0x04: return f(4, 4, 'sint');
    case 0x06: return f(3, 4, 'float');   // R32G32B32_FLOAT
    case 0x07: return f(3, 4, 'uint');
    case 0x08: return f(3, 4, 'sint');
    case 0x0a: return f(4, 2, 'float');   // R16G16B16A16_FLOAT
    case 0x0b: return f(4, 2, 'unorm');
    case 0x0c: return f(4, 2, 'uint');
    case 0x0d: return f(4, 2, 'snorm');
    case 0x0e: return f(4, 2, 'sint');
    case 0x10: return f(2, 4, 'float');   // R32G32_FLOAT
    case 0x11: return f(2, 4, 'uint');
    case 0x12: return f(2, 4, 'sint');
    case 0x18: return { components: 4, bytesPerComponent: 4, totalBytes: 4, kind: 'packed10' }; // R10G10B10A2_UNORM
    case 0x19: return { components: 4, bytesPerComponent: 4, totalBytes: 4, kind: 'packed10' }; // _UINT
    case 0x1b: return f(4, 1, 'unorm');   // R8G8B8A8_TYPELESS
    case 0x1c: return f(4, 1, 'unorm');   // R8G8B8A8_UNORM
    case 0x1d: return f(4, 1, 'unorm');   // R8G8B8A8_UNORM_SRGB (sem correção de gama)
    case 0x1e: return f(4, 1, 'uint');
    case 0x1f: return f(4, 1, 'snorm');
    case 0x20: return f(4, 1, 'sint');
    case 0x22: return f(2, 2, 'float');   // R16G16_FLOAT
    case 0x23: return f(2, 2, 'unorm');
    case 0x24: return f(2, 2, 'uint');
    case 0x25: return f(2, 2, 'snorm');
    case 0x26: return f(2, 2, 'sint');
    case 0x29: return f(1, 4, 'float');   // R32_FLOAT
    case 0x2a: return f(1, 4, 'uint');
    case 0x2b: return f(1, 4, 'sint');
    case 0x31: return f(2, 1, 'unorm');   // R8G8_UNORM
    case 0x32: return f(2, 1, 'uint');
    case 0x33: return f(2, 1, 'snorm');
    case 0x34: return f(2, 1, 'sint');
    case 0x36: return f(1, 2, 'float');   // R16_FLOAT
    case 0x38: return f(1, 2, 'unorm');   // R16_UNORM
    case 0x39: return f(1, 2, 'uint');    // R16_UINT
    case 0x3a: return f(1, 2, 'snorm');
    case 0x3b: return f(1, 2, 'sint');
    case 0x3d: return f(1, 1, 'unorm');   // R8_UNORM
    case 0x3e: return f(1, 1, 'uint');
    case 0x3f: return f(1, 1, 'snorm');
    case 0x40: return f(1, 1, 'sint');
    case 0x41: return f(1, 1, 'unorm');   // A8_UNORM
    case 0x55: return { components: 3, bytesPerComponent: 2, totalBytes: 2, kind: 'packed565' };  // B5G6R5_UNORM
    case 0x56: return { components: 4, bytesPerComponent: 2, totalBytes: 2, kind: 'packed5551' }; // B5G5R5A1_UNORM
    case 0x57: return f(4, 1, 'unorm');   // B8G8R8A8_UNORM
    case 0x58: return f(4, 1, 'unorm');   // B8G8R8X8_UNORM
    case 0x5b: return f(4, 1, 'unorm');   // B8G8R8A8_UNORM_SRGB
    default: return FMT_DESCONHECIDO;
  }
}

/** Bytes por texel p/ cópias em linhas; 4 quando o formato é desconhecido (fallback documentado). */
export function bytesPorTexel(format: number): number {
  const info = formatInfo(format);
  return info.totalBytes > 0 ? info.totalBytes : 4;
}

/** Decodifica um half IEEE754 (1 sinal, 5 exp bias15, 10 mantissa) p/ number. */
export function decodeHalf(h: number): number {
  const sign = (h & 0x8000) ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return sign * (frac / 1024) * Math.pow(2, -14);
  if (exp === 31) return frac === 0 ? sign * Infinity : NaN;
  return sign * (1 + frac / 1024) * Math.pow(2, exp - 15);
}

/**
 * Lê os componentes de um atributo/texel em `data[offset..]` conforme o formato.
 * Retorna vetor de 4 com padding (0,0,0,1). UNORM/SNORM já normalizados p/
 * [0..1]/[-1..1]; UINT/SINT retornam valores crus (quem usa como cor normaliza
 * com `normalizarComponentesInteiros`); FLOAT retorna o float cru.
 */
export function readAttrValues(data: Uint8Array, offset: number, format: number): number[] {
  const out = [0, 0, 0, 1];
  const info = formatInfo(format);
  const off = offset | 0;
  if (off < 0 || info.totalBytes === 0 || off + info.totalBytes > data.length) return out;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (info.kind === 'packed10') {
    const v = dv.getUint32(off, true);
    out[0] = (v & 0x3ff) / 1023; out[1] = ((v >> 10) & 0x3ff) / 1023;
    out[2] = ((v >> 20) & 0x3ff) / 1023; out[3] = ((v >> 30) & 0x3) / 3;
    return out;
  }
  if (info.kind === 'packed565') {
    const v = dv.getUint16(off, true);
    out[0] = ((v >> 11) & 0x1f) / 31; out[1] = ((v >> 5) & 0x3f) / 63; out[2] = (v & 0x1f) / 31; out[3] = 1;
    return out;
  }
  if (info.kind === 'packed5551') {
    const v = dv.getUint16(off, true);
    out[0] = ((v >> 10) & 0x1f) / 31; out[1] = ((v >> 5) & 0x1f) / 31; out[2] = (v & 0x1f) / 31; out[3] = (v >> 15) & 1;
    return out;
  }
  const maxU = info.bytesPerComponent === 1 ? 255 : info.bytesPerComponent === 2 ? 65535 : 4294967295;
  const maxS = info.bytesPerComponent === 1 ? 127 : info.bytesPerComponent === 2 ? 32767 : 2147483647;
  for (let i = 0; i < info.components; i++) {
    const o = off + i * info.bytesPerComponent;
    switch (info.kind) {
      case 'float':
        out[i] = info.bytesPerComponent === 2 ? decodeHalf(dv.getUint16(o, true)) : dv.getFloat32(o, true);
        break;
      case 'unorm':
        out[i] = (info.bytesPerComponent === 1 ? dv.getUint8(o) : dv.getUint16(o, true)) / maxU;
        break;
      case 'snorm':
        out[i] = Math.max(-1, Math.min(1, (info.bytesPerComponent === 1 ? dv.getInt8(o) : dv.getInt16(o, true)) / maxS));
        break;
      case 'uint':
        out[i] = info.bytesPerComponent === 1 ? dv.getUint8(o)
          : info.bytesPerComponent === 2 ? dv.getUint16(o, true) : dv.getUint32(o, true);
        break;
      case 'sint':
        out[i] = info.bytesPerComponent === 1 ? dv.getInt8(o)
          : info.bytesPerComponent === 2 ? dv.getInt16(o, true) : dv.getInt32(o, true);
        break;
      default: break;
    }
  }
  return out;
}

/** Normaliza componentes UINT/SINT crus (cor de vértice); demais kinds passam intactos. */
export function normalizarComponentesInteiros(vals: number[], format: number): number[] {
  const info = formatInfo(format);
  if (info.kind !== 'uint' && info.kind !== 'sint') return vals;
  const max = info.kind === 'uint'
    ? (info.bytesPerComponent === 1 ? 255 : info.bytesPerComponent === 2 ? 65535 : 4294967295)
    : (info.bytesPerComponent === 1 ? 127 : info.bytesPerComponent === 2 ? 32767 : 2147483647);
  return vals.map((v, i) => (i < info.components ? clamp01(info.kind === 'uint' ? v / max : Math.max(-1, Math.min(1, v / max))) : v));
}

/* ------------------------------------------------------------------ */
/* Estruturas do guest lidas pelos handlers                            */
/* ------------------------------------------------------------------ */

export interface SoftBox { left: number; top: number; front: number; right: number; bottom: number; back: number }

export interface SoftViewport { x: number; y: number; width: number; height: number; minDepth: number; maxDepth: number }

export interface SoftScissorRect { left: number; top: number; right: number; bottom: number }

export interface SoftInputElement {
  semantic: string;
  semanticIndex: number;
  format: number;
  inputSlot: number;
  alignedByteOffset: number;
  inputSlotClass: number;
  instanceDataStepRate: number;
}

/**
 * Faz o parse parcial de D3D11_INPUT_ELEMENT_DESC[] do guest
 * (tamanho ptrSize+24; AlignedByteOffset=0xFFFFFFFF vira append-aligned
 * sequencial por slot). Só o suficiente p/ POSITION/COLOR/TEXCOORD.
 */
export function parseInputLayoutDesc(ctx: GuestMemLike, elemsPtr: number, numElements: number, ptrSize: number): SoftInputElement[] {
  const n = Math.max(0, Math.min(numElements | 0, 256));
  const out: SoftInputElement[] = [];
  if (!(elemsPtr >>> 0) || n === 0) return out;
  const elemSize = ptrSize + 24;
  const bytes = readGuestBytes(ctx, elemsPtr, n * elemSize);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nextOffsetPorSlot = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const base = i * elemSize;
    const namePtr = dv.getUint32(base, true) >>> 0;
    const o = base + ptrSize;
    const el: SoftInputElement = {
      semantic: readGuestCString(ctx, namePtr, 64),
      semanticIndex: dv.getUint32(o, true) >>> 0,
      format: dv.getUint32(o + 4, true) >>> 0,
      inputSlot: dv.getUint32(o + 8, true) >>> 0,
      alignedByteOffset: dv.getUint32(o + 12, true) >>> 0,
      inputSlotClass: dv.getUint32(o + 16, true) >>> 0,
      instanceDataStepRate: dv.getUint32(o + 20, true) >>> 0,
    };
    const fmtBytes = formatInfo(el.format).totalBytes || 16;
    const cur = nextOffsetPorSlot.get(el.inputSlot) ?? 0;
    if (el.alignedByteOffset === 0xffffffff) el.alignedByteOffset = cur;
    nextOffsetPorSlot.set(el.inputSlot, Math.max(cur, el.alignedByteOffset + fmtBytes));
    out.push(el);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Recursos por software                                               */
/* ------------------------------------------------------------------ */

export interface SoftBuffer {
  addr: number;
  byteWidth: number;
  data: Uint8Array;
}

export interface SoftTextureDesc {
  width: number;
  height: number;
  format: number;
  arraySize?: number;
  mipLevels?: number;
  bindFlags?: number;
  usage?: number;
  cpuAccessFlags?: number;
  miscFlags?: number;
}

const MAX_TEXTURE_BYTES = 512 * 1024 * 1024;

export class SoftTexture2D {
  addr: number;
  width: number;
  height: number;
  format: number;
  arraySize: number;
  mipLevels: number;
  bindFlags: number;
  usage: number;
  cpuAccessFlags: number;
  miscFlags: number;
  /** Bytes crus do guest (mip0/slice0; backbuffer compartilha o RGBA). */
  data: Uint8Array;
  /** RGBA decodificado/canônico; backbuffer compartilha o array do swapchain. */
  rgba: Uint8ClampedArray | null;
  isBackBuffer = false;
  swapChainAddr = 0;
  backBufferIndex = 0;
  /** Z-buffer (LESS) desta textura; alocado sob demanda com 1.0. */
  depth: Float32Array | null = null;
  stencilValue = 0;
  private rgbaDirty = false;

  constructor(addr: number, desc: SoftTextureDesc, sharedRgba?: Uint8ClampedArray) {
    this.addr = addr >>> 0;
    this.width = Math.max(1, desc.width | 0);
    this.height = Math.max(1, desc.height | 0);
    this.format = desc.format >>> 0;
    this.arraySize = Math.max(1, desc.arraySize ?? 1);
    this.mipLevels = Math.max(1, desc.mipLevels ?? 1);
    this.bindFlags = desc.bindFlags ?? 0;
    this.usage = desc.usage ?? 0;
    this.cpuAccessFlags = desc.cpuAccessFlags ?? 0;
    this.miscFlags = desc.miscFlags ?? 0;
    if (sharedRgba) {
      this.isBackBuffer = true;
      this.rgba = sharedRgba;
      this.data = new Uint8Array(sharedRgba.buffer, sharedRgba.byteOffset, sharedRgba.byteLength);
    } else {
      this.rgba = null;
      const need = Math.min(this.width * this.height * bytesPorTexel(this.format), MAX_TEXTURE_BYTES);
      this.data = new Uint8Array(need);
    }
  }

  private decodeParaRgba(): Uint8ClampedArray {
    const w = this.width, h = this.height;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const info = formatInfo(this.format);
    const bpp = bytesPorTexel(this.format);
    // Caminho rápido RGBA8/BGRA8 quando os bytes crus já são o destino.
    if (this.format === 0x1c || this.format === 0x1d || this.format === 0x1b || this.format === 0x1e) {
      const n = Math.min(rgba.length, this.data.length);
      rgba.set(this.data.subarray(0, n));
      return rgba;
    }
    if (this.format === 0x57 || this.format === 0x5b) {
      for (let i = 0; i < w * h; i++) {
        const o = i * 4;
        if (o + 3 >= this.data.length) break;
        rgba[o] = this.data[o + 2]; rgba[o + 1] = this.data[o + 1]; rgba[o + 2] = this.data[o]; rgba[o + 3] = this.data[o + 3];
      }
      return rgba;
    }
    if (this.format === 0x58) { // B8G8R8X8: alfa forçado em 255
      for (let i = 0; i < w * h; i++) {
        const o = i * 4;
        if (o + 2 >= this.data.length) break;
        rgba[o] = this.data[o + 2]; rgba[o + 1] = this.data[o + 1]; rgba[o + 2] = this.data[o]; rgba[o + 3] = 255;
      }
      return rgba;
    }
    if (info.totalBytes === 0) {
      // Formato não decodificado (ex.: BC*): magenta visível em vez de preto mudo.
      for (let i = 0; i < w * h; i++) { const o = i * 4; rgba[o] = 255; rgba[o + 2] = 255; rgba[o + 3] = 255; }
      return rgba;
    }
    for (let i = 0; i < w * h; i++) {
      const o = i * bpp;
      if (o + info.totalBytes > this.data.length) break;
      const v = readAttrValues(this.data, o, this.format);
      const d = i * 4;
      if (info.components === 1) {
        if (this.format === 0x41) { rgba[d] = 255; rgba[d + 1] = 255; rgba[d + 2] = 255; rgba[d + 3] = corParaByte(v[0]); }
        else { const g = corParaByte(v[0]); rgba[d] = g; rgba[d + 1] = g; rgba[d + 2] = g; rgba[d + 3] = 255; }
      } else if (info.components === 2) {
        rgba[d] = corParaByte(v[0]); rgba[d + 1] = corParaByte(v[1]); rgba[d + 2] = 0; rgba[d + 3] = 255;
      } else {
        rgba[d] = corParaByte(v[0]); rgba[d + 1] = corParaByte(v[1]); rgba[d + 2] = corParaByte(v[2]); rgba[d + 3] = corParaByte(v[3]);
      }
    }
    return rgba;
  }

  /** RGBA canônico (decodifica dos bytes crus na 1ª vez; backbuffer usa o compartilhado). */
  ensureRGBA(): Uint8ClampedArray {
    if (this.rgba) return this.rgba;
    this.rgba = this.decodeParaRgba();
    this.rgbaDirty = false;
    return this.rgba;
  }

  /** Marca que o RGBA foi escrito pelo rasterizador/clear (re-encoda p/ `data` se der). */
  afterRGBAWrite(): void {
    if (this.isBackBuffer || !this.rgba) return;
    this.rgbaDirty = true;
    this.syncRawFromRGBA();
  }

  /** Re-encoda RGBA -> bytes crus nos formatos RGBA8/BGRA8; demais mantêm o cache RGBA como autoridade. */
  syncRawFromRGBA(): void {
    if (this.isBackBuffer || !this.rgba || !this.rgbaDirty) return;
    if (this.format === 0x1c || this.format === 0x1d || this.format === 0x1b || this.format === 0x1e || this.format === 0x57 || this.format === 0x5b || this.format === 0x58) {
      const n = Math.min(this.data.length, this.rgba.length);
      if (this.format === 0x57 || this.format === 0x5b || this.format === 0x58) {
        for (let i = 0; i + 3 < n; i += 4) {
          this.data[i] = this.rgba[i + 2]; this.data[i + 1] = this.rgba[i + 1]; this.data[i + 2] = this.rgba[i];
          this.data[i + 3] = this.format === 0x58 ? 255 : this.rgba[i + 3];
        }
      } else {
        this.data.set(this.rgba.subarray(0, n));
      }
      this.rgbaDirty = false;
    }
  }

  /** Bytes crus atuais (sincroniza o RGBA antes quando o formato permite). */
  getRawData(): Uint8Array {
    this.syncRawFromRGBA();
    return this.data;
  }

  /** Invalida o cache RGBA após escrita crua (backbuffer compartilhado não invalida). */
  invalidateRGBA(): void {
    if (this.isBackBuffer) { this.rgbaDirty = false; return; }
    this.rgba = null;
    this.rgbaDirty = false;
  }

  ensureDepth(): Float32Array {
    const need = this.width * this.height;
    if (!this.depth || this.depth.length !== need) {
      this.depth = new Float32Array(need).fill(1.0);
    }
    return this.depth;
  }

  /** Amostra nearest com clamp de uv em [0,1]; uv não-finito vira (0,0). */
  sample(u: number, v: number): [number, number, number, number] {
    const rgba = this.ensureRGBA();
    const uu = Number.isFinite(u) ? clamp01(u) : 0;
    const vv = Number.isFinite(v) ? clamp01(v) : 0;
    const tx = Math.min(this.width - 1, Math.max(0, Math.floor(uu * this.width)));
    const ty = Math.min(this.height - 1, Math.max(0, Math.floor(vv * this.height)));
    const o = (ty * this.width + tx) * 4;
    return [rgba[o] / 255, rgba[o + 1] / 255, rgba[o + 2] / 255, rgba[o + 3] / 255];
  }
}

export type SoftViewKind = 'rtv' | 'srv' | 'dsv' | 'uav';

export interface SoftView {
  addr: number;
  kind: SoftViewKind;
  resourceAddr: number;
}

export interface SoftSwapChainInfo {
  addr: number;
  width: number;
  height: number;
  format: number;
  bufferCount: number;
  deviceAddr: number;
}

export class SoftSwapChain {
  addr: number;
  width: number;
  height: number;
  format: number;
  bufferCount: number;
  deviceAddr: number;
  presentCountTotal = 0;
  /** Backbuffers por índice (pixels compartilhados com a textura do GetBuffer). */
  backBuffers = new Map<number, Uint8ClampedArray>();
  /** Índice desenhado desde o último Present (null = nenhum -> usa 0). */
  dirtyIndex: number | null = null;
  currentIndex = 0;

  constructor(info: SoftSwapChainInfo) {
    this.addr = info.addr >>> 0;
    this.width = Math.max(1, info.width | 0);
    this.height = Math.max(1, info.height | 0);
    this.format = info.format >>> 0;
    this.bufferCount = Math.max(1, info.bufferCount | 0);
    this.deviceAddr = info.deviceAddr >>> 0;
  }

  pixelsFor(index: number): Uint8ClampedArray {
    let px = this.backBuffers.get(index);
    if (!px) {
      px = new Uint8ClampedArray(this.width * this.height * 4);
      this.backBuffers.set(index, px);
    }
    return px;
  }
}

export interface SoftStats {
  presents: number;
  clears: number;
  drawCalls: number;
  drawsRasterized: number;
  drawsSkipped: number;
  triangles: number;
  pixelsWritten: number;
  drawsSincePresent: number;
  trianglesSincePresent: number;
  pixelsSincePresent: number;
}

interface VertexBinding { bufferAddr: number; stride: number; offset: number }
interface IndexBinding { bufferAddr: number; format: number; offset: number }

interface SoftVertex {
  x: number; y: number; z: number; w: number;
  r: number; g: number; b: number; a: number;
  u: number; v: number;
  hasColor: boolean;
  hasUv: boolean;
  finite: boolean;
}

/* ------------------------------------------------------------------ */
/* Contexto                                                            */
/* ------------------------------------------------------------------ */

export class SoftContext {
  addr: number;
  device: SoftDevice;
  deviceAddr: number;
  vertexBuffers = new Map<number, VertexBinding>();
  indexBuffer: IndexBinding | null = null;
  inputLayout: SoftInputElement[] | null = null;
  inputLayoutAddr = 0;
  topology: number = D3D11_TOPOLOGY.TRIANGLELIST;
  viewports: SoftViewport[] = [];
  scissorRects: SoftScissorRect[] = [];
  renderTargets: number[] = [];
  depthStencilViewAddr = 0;
  vsAddr = 0;
  psAddr = 0;
  psShaderResources = new Map<number, number>();
  vsShaderResources = new Map<number, number>();

  constructor(device: SoftDevice, addr: number, deviceAddr = 0) {
    this.device = device;
    this.addr = addr >>> 0;
    this.deviceAddr = deviceAddr >>> 0;
  }

  setInputLayout(addr: number, elements: SoftInputElement[] | null): void {
    this.inputLayoutAddr = addr >>> 0;
    this.inputLayout = elements && elements.length > 0 ? elements : null;
    if (this.inputLayoutAddr && !this.inputLayout) {
      this.device.logOnce('layout-sem-elementos', 'warn',
        `[SOFT-D3D11] IASetInputLayout 0x${this.inputLayoutAddr.toString(16)} sem elementos registrados — fallback POSITION float3 @offset 0 do slot 0`);
    }
  }

  setVertexBuffers(startSlot: number, bindings: VertexBinding[]): void {
    bindings.forEach((b, i) => {
      const slot = startSlot + i;
      if (b.bufferAddr) this.vertexBuffers.set(slot, { bufferAddr: b.bufferAddr >>> 0, stride: b.stride >>> 0, offset: b.offset >>> 0 });
      else this.vertexBuffers.delete(slot);
    });
  }

  setIndexBuffer(bufferAddr: number, format: number, offset: number): void {
    this.indexBuffer = bufferAddr ? { bufferAddr: bufferAddr >>> 0, format: format >>> 0, offset: offset >>> 0 } : null;
  }

  /** Registra o shader; DXBC não é executado nesta fatia (log 1x por tipo). */
  setVertexShader(addr: number): void {
    this.vsAddr = addr >>> 0;
    if (addr) this.device.logOnce('vs', 'api', '[SOFT-D3D11] VSSetShader registrado — DXBC não executado (passthrough NDC)');
  }

  setPixelShader(addr: number): void {
    this.psAddr = addr >>> 0;
    if (addr) this.device.logOnce('ps', 'api', '[SOFT-D3D11] PSSetShader registrado — DXBC não executado (cor = textura × vértice)');
  }

  setShaderResources(stage: 'ps' | 'vs', startSlot: number, viewAddrs: number[]): void {
    const map = stage === 'ps' ? this.psShaderResources : this.vsShaderResources;
    viewAddrs.forEach((a, i) => {
      if (a) map.set(startSlot + i, a >>> 0); else map.delete(startSlot + i);
    });
  }

  setRenderTargets(rtvAddrs: number[], dsvAddr: number): void {
    this.renderTargets = rtvAddrs.map((a) => a >>> 0);
    this.depthStencilViewAddr = dsvAddr >>> 0;
  }

  setViewports(vps: SoftViewport[]): void { this.viewports = vps.slice(0, 16); }

  setScissorRects(rects: SoftScissorRect[]): void { this.scissorRects = rects.slice(0, 16); }

  /** Clear de um RTV (cor FLOAT[4] já lida do guest pelo handler). */
  clearRenderTargetView(rtvAddr: number, color: ArrayLike<number>): boolean {
    const tex = this.device.textureOfView(rtvAddr);
    if (!tex) {
      this.device.stats.drawsSkipped++;
      this.device.logOnce('clear-rtv-sem-textura', 'warn', `[SOFT-D3D11] ClearRenderTargetView rtv=0x${(rtvAddr >>> 0).toString(16)} sem textura resolvível — ignorado`);
      return false;
    }
    const r = corParaByte(color[0] ?? 0), g = corParaByte(color[1] ?? 0), b = corParaByte(color[2] ?? 0), a = corParaByte(color[3] ?? 0);
    const px = tex.ensureRGBA();
    for (let i = 0; i + 3 < px.length; i += 4) { px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a; }
    tex.afterRGBAWrite();
    this.device.stats.clears++;
    this.device.markBackBufferDirty(tex);
    return true;
  }

  /** Clear de um DSV: profundidade (LESS, init 1.0); stencil só é guardado. */
  clearDepthStencilView(dsvAddr: number, clearFlags: number, depth: number, stencil: number): boolean {
    const tex = this.device.textureOfView(dsvAddr);
    if (!tex) {
      this.device.stats.drawsSkipped++;
      this.device.logOnce('clear-dsv-sem-textura', 'warn', `[SOFT-D3D11] ClearDepthStencilView dsv=0x${(dsvAddr >>> 0).toString(16)} sem textura resolvível — ignorado`);
      return false;
    }
    if (clearFlags & D3D11_CLEAR_DEPTH) tex.ensureDepth().fill(clamp01(Number.isFinite(depth) ? depth : 1.0));
    if (clearFlags & D3D11_CLEAR_STENCIL) tex.stencilValue = stencil & 0xff;
    this.device.stats.clears++;
    return true;
  }

  draw(vertexCount: number, startVertexLocation: number): void {
    this.device.stats.drawCalls++;
    this.device.stats.drawsSincePresent++;
    const target = this.resolveTargetTexture();
    if (!target) { this.skipDraw('sem RT bound (OMSetRenderTargets)'); return; }
    const buf = this.vertexBuffers.get(0)?.bufferAddr ? this.device.buffers.get((this.vertexBuffers.get(0) as VertexBinding).bufferAddr) : undefined;
    if (!buf && this.vertexBuffers.size === 0) { this.skipDraw('sem vertex buffer bound'); return; }
    this.rasterizeSequencia(target, Math.max(0, startVertexLocation | 0), Math.max(0, vertexCount | 0), null);
  }

  drawIndexed(indexCount: number, startIndexLocation: number, baseVertexLocation: number): void {
    this.device.stats.drawCalls++;
    this.device.stats.drawsSincePresent++;
    const target = this.resolveTargetTexture();
    if (!target) { this.skipDraw('sem RT bound (OMSetRenderTargets)'); return; }
    if (!this.indexBuffer) { this.skipDraw('sem index buffer bound'); return; }
    this.rasterizeSequencia(target, Math.max(0, startIndexLocation | 0), Math.max(0, indexCount | 0), baseVertexLocation | 0);
  }

  private skipDraw(motivo: string): void {
    this.device.stats.drawsSkipped++;
    this.device.logThrottled(`draw-skip-${motivo}`, 'api', `[SOFT-D3D11] Draw ignorado: ${motivo} (contador drawsSkipped)`);
  }

  private resolveTargetTexture(): SoftTexture2D | null {
    for (const rtvAddr of this.renderTargets) {
      if (!rtvAddr) continue;
      const tex = this.device.textureOfView(rtvAddr);
      if (tex) return tex;
    }
    return null;
  }

  private resolveDepthTexture(rt: SoftTexture2D): SoftTexture2D {
    if (this.depthStencilViewAddr) {
      const dsvTex = this.device.textureOfView(this.depthStencilViewAddr);
      if (dsvTex && dsvTex.width === rt.width && dsvTex.height === rt.height) return dsvTex;
    }
    return rt;
  }

  private strideEfetivo(slot: number, fallbackBytes: number): number {
    const b = this.vertexBuffers.get(slot);
    if (b && b.stride > 0) return b.stride;
    // Stride 0 no estado: usa a soma dos elementos do slot no layout (ou o fallback).
    let end = 0;
    if (this.inputLayout) {
      for (const el of this.inputLayout) {
        if (el.inputSlot === slot) end = Math.max(end, el.alignedByteOffset + (formatInfo(el.format).totalBytes || fallbackBytes));
      }
    }
    return end > 0 ? end : Math.max(4, fallbackBytes);
  }

  private lerAtributo(vtxIndex: number, el: SoftInputElement): { vals: number[]; ok: boolean } {
    let binding = this.vertexBuffers.get(el.inputSlot);
    if (!binding && el.inputSlot !== 0) binding = this.vertexBuffers.get(0);
    if (!binding) return { vals: [0, 0, 0, 1], ok: false };
    const buf = this.device.buffers.get(binding.bufferAddr);
    if (!buf) return { vals: [0, 0, 0, 1], ok: false };
    const stride = this.strideEfetivo(el.inputSlot, formatInfo(el.format).totalBytes || 12);
    const off = binding.offset + vtxIndex * stride + el.alignedByteOffset;
    return { vals: readAttrValues(buf.data, off, el.format), ok: true };
  }

  private buscarVertex(vtxIndex: number): SoftVertex {
    const v: SoftVertex = { x: 0, y: 0, z: 0, w: 1, r: 1, g: 1, b: 1, a: 1, u: 0, v: 0, hasColor: false, hasUv: false, finite: true };
    const layout = this.inputLayout;
    const porSemantica = (nome: string): SoftInputElement | undefined =>
      layout?.find((e) => e.semantic.toUpperCase() === nome);
    const posEl = porSemantica('POSITION');
    let posOk = false;
    if (posEl) {
      const { vals, ok } = this.lerAtributo(vtxIndex, posEl);
      posOk = ok;
      v.x = vals[0]; v.y = vals[1];
      v.z = formatInfo(posEl.format).components > 2 ? vals[2] : 0;
      v.w = formatInfo(posEl.format).components > 3 ? vals[3] : 1;
    } else {
      // Sem layout/POSITION: float3 no offset 0 do slot 0 (default documentado).
      const fake: SoftInputElement = { semantic: 'POSITION', semanticIndex: 0, format: 0x06, inputSlot: 0, alignedByteOffset: 0, inputSlotClass: 0, instanceDataStepRate: 0 };
      const { vals, ok } = this.lerAtributo(vtxIndex, fake);
      posOk = ok;
      v.x = vals[0]; v.y = vals[1]; v.z = vals[2]; v.w = 1;
    }
    if (v.w !== 0 && Number.isFinite(v.w) && v.w !== 1) { v.x /= v.w; v.y /= v.w; v.z /= v.w; v.w = 1; }
    const colEl = porSemantica('COLOR') ?? layout?.find((e) => e.semantic.toUpperCase().startsWith('COLOR'));
    if (colEl) {
      const { vals } = this.lerAtributo(vtxIndex, colEl);
      const n = normalizarComponentesInteiros(vals, colEl.format);
      v.r = n[0]; v.g = n[1]; v.b = n[2]; v.a = n[3];
      v.hasColor = true;
      if (formatInfo(colEl.format).components < 3) { /* cinza/alpha replicado abaixo via hasColor */ }
    }
    const uvEl = layout?.find((e) => e.semantic.toUpperCase() === 'TEXCOORD' && e.semanticIndex === 0)
      ?? layout?.find((e) => e.semantic.toUpperCase().startsWith('TEXCOORD'));
    if (uvEl) {
      const { vals } = this.lerAtributo(vtxIndex, uvEl);
      v.u = vals[0]; v.v = vals[1];
      v.hasUv = true;
    }
    v.finite = posOk && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
    return v;
  }

  private rasterizeSequencia(
    target: SoftTexture2D,
    start: number,
    count: number,
    baseVertex: number | null,
  ): void {
    const topo = this.topology;
    if (topo !== D3D11_TOPOLOGY.TRIANGLELIST && topo !== D3D11_TOPOLOGY.TRIANGLESTRIP) {
      this.skipDraw(`topologia ${topo} não suportada (só lista/strip de triângulos)`);
      return;
    }
    let total = count;
    // Clampa pela geometria realmente subida (evita laço gigante com contagem mentirosa).
    if (baseVertex === null) {
      const b = this.vertexBuffers.get(0);
      const buf = b ? this.device.buffers.get(b.bufferAddr) : undefined;
      if (buf && b) {
        const stride = this.strideEfetivo(0, 12);
        const maxV = Math.max(0, Math.floor((buf.data.length - b.offset) / Math.max(1, stride)));
        if (start + total > maxV) {
          this.device.logOnce('draw-clamp-vertice', 'warn', `[SOFT-D3D11] Draw clampado pela geometria: ${start}+${total} -> ${Math.max(0, maxV - start)} vértices`);
          total = Math.max(0, maxV - start);
        }
      }
    } else {
      const ib = this.indexBuffer as IndexBinding;
      const buf = this.device.buffers.get(ib.bufferAddr);
      if (buf) {
        const step = formatInfo(ib.format).totalBytes || 4;
        const maxI = Math.max(0, Math.floor((buf.data.length - ib.offset) / Math.max(1, step)));
        if (start + total > maxI) {
          this.device.logOnce('draw-clamp-indice', 'warn', `[SOFT-D3D11] DrawIndexed clampado pela geometria: ${start}+${total} -> ${Math.max(0, maxI - start)} índices`);
          total = Math.max(0, maxI - start);
        }
      }
    }
    if (total <= 0) { this.skipDraw('contagem zero após clamp'); return; }

    const indexAt = (i: number): number => {
      if (baseVertex === null) return start + i;
      const ib = this.indexBuffer as IndexBinding;
      const buf = this.device.buffers.get(ib.bufferAddr);
      if (!buf) return baseVertex;
      const step = formatInfo(ib.format).totalBytes || 4;
      const off = ib.offset + i * step;
      if (off < 0 || off + step > buf.data.length) return baseVertex;
      const dv = new DataView(buf.data.buffer, buf.data.byteOffset, buf.data.byteLength);
      const raw = step === 2 ? dv.getUint16(off, true) : dv.getUint32(off, true);
      return baseVertex + raw;
    };

    let rasterizou = false;
    const emite = (i0: number, i1: number, i2: number): void => {
      const a = this.buscarVertex(indexAt(i0));
      const b = this.buscarVertex(indexAt(i1));
      const c = this.buscarVertex(indexAt(i2));
      if (this.rasterizeTriangle(target, a, b, c)) rasterizou = true;
    };
    if (topo === D3D11_TOPOLOGY.TRIANGLELIST) {
      for (let i = 0; i + 2 < total; i += 3) emite(i, i + 1, i + 2);
    } else {
      for (let i = 0; i + 2 < total; i++) emite(i, i + 1, i + 2);
    }
    if (rasterizou) {
      this.device.stats.drawsRasterized++;
      target.afterRGBAWrite();
      this.device.markBackBufferDirty(target);
    } else if (total >= 3) {
      this.device.logThrottled('draw-degenerado', 'api', '[SOFT-D3D11] Draw com geometria mas nenhum triângulo rasterizado (degenerado/fora do viewport/z)');
    }
  }

  /** Rasteriza um triângulo NDC->viewport com z LESS e interpolação baricêntrica linear. */
  private rasterizeTriangle(target: SoftTexture2D, a: SoftVertex, b: SoftVertex, c: SoftVertex): boolean {
    if (!a.finite || !b.finite || !c.finite) return false;
    const vp = this.viewports[0] && this.viewports[0].width > 0 && this.viewports[0].height > 0
      ? this.viewports[0]
      : { x: 0, y: 0, width: target.width, height: target.height, minDepth: 0, maxDepth: 1 };
    const proj = (v: SoftVertex): [number, number, number] => [
      vp.x + ((v.x + 1) / 2) * vp.width,
      vp.y + ((1 - v.y) / 2) * vp.height, // NDC y-up -> linha 0 no topo
      vp.minDepth + clamp01(v.z) * (vp.maxDepth - vp.minDepth),
    ];
    const [ax, ay, az] = proj(a);
    const [bx, by, bz] = proj(b);
    const [cx, cy, cz] = proj(c);
    const denom = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (!Number.isFinite(denom) || denom === 0) return false;

    const scr = this.scissorRects[0];
    const x0 = Math.max(0, scr ? Math.min(scr.left, scr.right) : 0, Math.floor(Math.min(ax, bx, cx)));
    const x1 = Math.min(target.width - 1, scr ? Math.max(scr.left, scr.right) - 1 : target.width - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, scr ? Math.min(scr.top, scr.bottom) : 0, Math.floor(Math.min(ay, by, cy)));
    const y1 = Math.min(target.height - 1, scr ? Math.max(scr.top, scr.bottom) - 1 : target.height - 1, Math.ceil(Math.max(ay, by, cy)));
    if (x1 < x0 || y1 < y0) return false;

    const depthTex = this.resolveDepthTexture(target);
    const depth = depthTex.ensureDepth();
    const pixels = target.ensureRGBA();
    const texAmostra = this.psShaderResources.get(0) ? this.device.textureOfView(this.psShaderResources.get(0) as number) : null;

    let wrote = false;
    for (let py = y0; py <= y1; py++) {
      const y = py + 0.5;
      for (let px = x0; px <= x1; px++) {
        const x = px + 0.5;
        const w0 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / denom;
        const w1 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue;
        const di = py * target.width + px;
        const z = w0 * az + w1 * bz + w2 * cz;
        if (!(z < depth[di])) continue; // LESS
        depth[di] = z;
        const r = w0 * a.r + w1 * b.r + w2 * c.r;
        const g = w0 * a.g + w1 * b.g + w2 * c.g;
        const bl = w0 * a.b + w1 * b.b + w2 * c.b;
        const al = w0 * a.a + w1 * b.a + w2 * c.a;
        let fr = r, fg = g, fb = bl, fa = al;
        if (texAmostra && (a.hasUv || b.hasUv || c.hasUv)) {
          const u = w0 * a.u + w1 * b.u + w2 * c.u;
          const v = w0 * a.v + w1 * b.v + w2 * c.v;
          const t = texAmostra.sample(u, v);
          fr = t[0] * r; fg = t[1] * g; fb = t[2] * bl; fa = t[3] * al;
        }
        const o = di * 4;
        pixels[o] = corParaByte(fr); pixels[o + 1] = corParaByte(fg); pixels[o + 2] = corParaByte(fb); pixels[o + 3] = corParaByte(fa);
        wrote = true;
        this.device.stats.pixelsWritten++;
        this.device.stats.pixelsSincePresent++;
      }
    }
    if (wrote) {
      this.device.stats.triangles++;
      this.device.stats.trianglesSincePresent++;
    }
    return wrote;
  }
}

/* ------------------------------------------------------------------ */
/* Device                                                              */
/* ------------------------------------------------------------------ */

export class SoftDevice {
  onPresentFrame: SoftPresentSink | null;
  logFn: SoftLog;
  buffers = new Map<number, SoftBuffer>();
  textures = new Map<number, SoftTexture2D>();
  views = new Map<number, SoftView>();
  contexts = new Map<number, SoftContext>();
  swapChains = new Map<number, SoftSwapChain>();
  inputLayouts = new Map<number, SoftInputElement[]>();
  stats: SoftStats = {
    presents: 0, clears: 0, drawCalls: 0, drawsRasterized: 0, drawsSkipped: 0,
    triangles: 0, pixelsWritten: 0, drawsSincePresent: 0, trianglesSincePresent: 0, pixelsSincePresent: 0,
  };
  private loggedOnce = new Set<string>();
  private loggedCount = new Map<string, number>();

  constructor(opts: SoftDeviceOptions = {}) {
    this.onPresentFrame = opts.onPresentFrame ?? null;
    this.logFn = opts.log ?? ((_l, m) => { try { console.warn(m); } catch { /* console indisponível */ } });
  }

  setPresentSink(sink: SoftPresentSink | null): void { this.onPresentFrame = sink; }

  log(level: SoftLogLevel, message: string): void {
    try { this.logFn(level, message); } catch { /* log externo nunca derruba o guest */ }
  }

  logOnce(key: string, level: SoftLogLevel, message: string): void {
    if (this.loggedOnce.has(key)) return;
    this.loggedOnce.add(key);
    this.log(level, message);
  }

  /** Loga a 1ª, a 2ª... com teto: repete a cada 300 ocorrências da mesma chave. */
  logThrottled(key: string, level: SoftLogLevel, message: string): void {
    const n = (this.loggedCount.get(key) ?? 0) + 1;
    this.loggedCount.set(key, n);
    if (n <= 2 || n % 300 === 0) this.log(level, message);
  }

  /* ---------------- buffers ---------------- */

  registerBuffer(addr: number, byteWidth: number): SoftBuffer {
    const a = addr >>> 0;
    const w = Math.max(0, byteWidth | 0);
    let buf = this.buffers.get(a);
    if (!buf) {
      buf = { addr: a, byteWidth: w, data: new Uint8Array(w) };
      this.buffers.set(a, buf);
    } else if (buf.data.length !== w) {
      const nd = new Uint8Array(w);
      nd.set(buf.data.subarray(0, Math.min(w, buf.data.length)));
      buf.data = nd;
      buf.byteWidth = w;
    }
    return buf;
  }

  writeBufferData(addr: number, offset: number, bytes: Uint8Array): void {
    const buf = this.buffers.get(addr >>> 0);
    if (!buf || offset < 0) return;
    const n = Math.min(bytes.length, buf.data.length - offset);
    if (n > 0) buf.data.set(bytes.subarray(0, n), offset);
  }

  /** Unmap de buffer: grava os bytes mapeados do guest no modelo. */
  uploadMappedBuffer(addr: number, mappedBytes: Uint8Array): void {
    this.writeBufferData(addr, 0, mappedBytes);
  }

  /* ---------------- texturas/views ---------------- */

  registerTexture(addr: number, desc: SoftTextureDesc): SoftTexture2D {
    const a = addr >>> 0;
    let tex = this.textures.get(a);
    if (!tex) {
      tex = new SoftTexture2D(a, desc);
      this.textures.set(a, tex);
      return tex;
    }
    // Re-registro (ex.: backbuffer criado antes do attach): atualiza o desc
    // preservando dados quando as dimensões atuais comportam o novo tamanho.
    const nw = Math.max(1, desc.width | 0), nh = Math.max(1, desc.height | 0);
    if (nw !== tex.width || nh !== tex.height || (desc.format >>> 0) !== tex.format) {
      const shared = tex.isBackBuffer ? tex.rgba ?? undefined : undefined;
      const nt = new SoftTexture2D(a, desc, shared);
      nt.data.set(tex.getRawData().subarray(0, Math.min(nt.data.length, tex.data.length)));
      nt.isBackBuffer = tex.isBackBuffer;
      nt.swapChainAddr = tex.swapChainAddr;
      nt.backBufferIndex = tex.backBufferIndex;
      nt.depth = tex.depth;
      this.textures.set(a, nt);
      return nt;
    }
    return tex;
  }

  registerView(addr: number, kind: SoftViewKind, resourceAddr: number): SoftView {
    const view: SoftView = { addr: addr >>> 0, kind, resourceAddr: resourceAddr >>> 0 };
    this.views.set(view.addr, view);
    return view;
  }

  /** Textura de uma view (RTV/SRV/DSV/UAV) — null quando a view não resolve. */
  textureOfView(viewAddr: number): SoftTexture2D | null {
    const view = this.views.get(viewAddr >>> 0);
    if (!view) return null;
    return this.textures.get(view.resourceAddr) ?? null;
  }

  /** Cópia linha-a-linha de bytes do guest p/ dentro de uma textura (pitches respeitados, slice 0). */
  writeTextureRows(tex: SoftTexture2D, srcBytes: Uint8Array, srcRowPitch: number, srcDepthPitch: number, box: SoftBox | null): void {
    const bpp = bytesPorTexel(tex.format);
    const dstRowPitch = tex.width * bpp;
    const bx = box ? box.left : 0, by = box ? box.top : 0, bz = box ? box.front : 0;
    const bw = box ? Math.max(0, Math.min(box.right - box.left, tex.width - bx)) : tex.width;
    const bh = box ? Math.max(0, Math.min(box.bottom - box.top, tex.height - by)) : tex.height;
    const bd = box ? Math.max(1, box.back - box.front) : 1;
    const rowPitch = srcRowPitch > 0 ? (srcRowPitch | 0) : bw * bpp;
    const depthPitch = srcDepthPitch > 0 ? (srcDepthPitch | 0) : rowPitch * Math.max(1, bh);
    const dst = tex.isBackBuffer ? (tex.rgba as Uint8ClampedArray) : tex.data;
    const dstIsRgba = tex.isBackBuffer;
    const dstPitch = dstIsRgba ? tex.width * 4 : dstRowPitch;
    for (let z = 0; z < bd; z++) {
      for (let y = 0; y < bh; y++) {
        const so = z * depthPitch + y * rowPitch;
        if (dstIsRgba) {
          // Backbuffer: a fonte está no formato real; decodifica linha via cache RGBA.
          // Caminho simples: escreve cru quando o formato é RGBA8/BGRA8-equivalente
          // (os formatos de swapchain usuais); senão cai no volume completo abaixo.
          if (tex.format === 0x57 || tex.format === 0x5b || tex.format === 0x58) {
            for (let x = 0; x < bw; x++) {
              const si = so + x * 4, di = (((by + y) * tex.width + (bx + x)) * 4);
              if (si + 2 >= srcBytes.length) break;
              dst[di] = srcBytes[si + 2]; dst[di + 1] = srcBytes[si + 1]; dst[di + 2] = srcBytes[si];
              dst[di + 3] = tex.format === 0x58 ? 255 : (si + 3 < srcBytes.length ? srcBytes[si + 3] : 255);
            }
            continue;
          }
        }
        const rowBytes = Math.min(bw * bpp, srcBytes.length - so);
        if (rowBytes <= 0) continue;
        const doff = (bz + z) * dstPitch * tex.height + (by + y) * dstPitch + bx * (dstIsRgba ? 4 : bpp);
        if (dstIsRgba && bpp !== 4) {
          // Formato ≠ RGBA8 no backbuffer: empacota as linhas-fonte (respeitando
          // o pitch de origem), decodifica a textura temporária e copia o recorte.
          const tmp = new SoftTexture2D(0, { width: tex.width, height: tex.height, format: tex.format });
          const srcRowOff = z * depthPitch + y * rowPitch;
          const tight = Math.min(tex.width * bpp, Math.max(0, srcBytes.length - srcRowOff));
          if (tight > 0) tmp.data.set(srcBytes.subarray(srcRowOff, srcRowOff + tight), y * tex.width * bpp);
          const dec = tmp.ensureRGBA();
          const rowStart = ((by + y) * tex.width + bx) * 4;
          dst.set(dec.subarray(rowStart, rowStart + bw * 4), (by + y) * dstPitch + bx * 4);
          continue;
        }
        (dst as Uint8Array).set(srcBytes.subarray(so, so + rowBytes), doff);
      }
    }
    tex.invalidateRGBA();
  }

  /** Sobe bytes do guest (ptr+pitches) p/ uma textura registrada. */
  updateTextureFromGuest(ctx: GuestMemLike, texAddr: number, box: SoftBox | null, srcAddr: number, srcRowPitch: number, srcDepthPitch: number): void {
    const tex = this.textures.get(texAddr >>> 0);
    if (!tex || !(srcAddr >>> 0)) return;
    const bpp = bytesPorTexel(tex.format);
    const bw = box ? Math.max(0, box.right - box.left) : tex.width;
    const bh = box ? Math.max(0, box.bottom - box.top) : tex.height;
    const bd = box ? Math.max(1, box.back - box.front) : 1;
    const rowPitch = srcRowPitch > 0 ? (srcRowPitch | 0) : bw * bpp;
    const depthPitch = srcDepthPitch > 0 ? (srcDepthPitch | 0) : rowPitch * Math.max(1, bh);
    const need = (bd - 1) * depthPitch + Math.max(0, bh - 1) * rowPitch + bw * bpp;
    const bytes = readGuestBytes(ctx, srcAddr, Math.max(0, need));
    this.writeTextureRows(tex, bytes, rowPitch, depthPitch, box);
  }

  /** Unmap de textura: grava as linhas mapeadas do guest no modelo. */
  uploadMappedTexture(texAddr: number, mappedBytes: Uint8Array, rowPitch: number, depthPitch: number): void {
    const tex = this.textures.get(texAddr >>> 0);
    if (!tex) return;
    this.writeTextureRows(tex, mappedBytes, rowPitch, depthPitch, null);
  }

  /** UpdateSubresource[1] genérico (buffer ou textura, slice 0). */
  updateSubresourceFromGuest(
    ctx: GuestMemLike, dstAddr: number, _subresource: number, box: SoftBox | null,
    srcAddr: number, srcRowPitch: number, srcDepthPitch: number,
  ): void {
    const a = dstAddr >>> 0;
    const tex = this.textures.get(a);
    if (tex) { this.updateTextureFromGuest(ctx, a, box, srcAddr, srcRowPitch, srcDepthPitch); return; }
    const buf = this.buffers.get(a);
    if (!buf || !(srcAddr >>> 0)) return;
    const x = box ? box.left : 0;
    const w = box ? Math.max(0, box.right - box.left) : Math.max(0, buf.byteWidth - x);
    const rowPitch = srcRowPitch > 0 ? (srcRowPitch | 0) : w;
    const bytes = readGuestBytes(ctx, srcAddr, Math.max(0, w));
    const n = Math.min(bytes.length, w, Math.max(0, buf.data.length - x));
    // Para buffers, SrcRowPitch == largura do box na prática (cópia contígua do 1º slice).
    void rowPitch;
    if (n > 0) buf.data.set(bytes.subarray(0, n), x);
  }

  /** CopyResource (e ResolveSubresource): buffer<->buffer ou textura<->textura do slice 0. */
  copyResource(dstAddr: number, srcAddr: number): void {
    const d = dstAddr >>> 0, s = srcAddr >>> 0;
    const dBuf = this.buffers.get(d), sBuf = this.buffers.get(s);
    if (dBuf && sBuf) {
      dBuf.data.set(sBuf.data.subarray(0, Math.min(dBuf.data.length, sBuf.data.length)));
      return;
    }
    const dTex = this.textures.get(d), sTex = this.textures.get(s);
    if (dTex && sTex) {
      if (dTex.width === sTex.width && dTex.height === sTex.height && dTex.format === sTex.format && !dTex.isBackBuffer) {
        dTex.data.set(sTex.getRawData().subarray(0, Math.min(dTex.data.length, sTex.data.length)));
        dTex.invalidateRGBA();
      } else {
        const srcRgba = sTex.ensureRGBA();
        const dstRgba = dTex.ensureRGBA();
        const minPx = Math.min(dTex.width * dTex.height, sTex.width * sTex.height);
        dstRgba.set(srcRgba.subarray(0, minPx * 4));
        dTex.afterRGBAWrite();
      }
      this.markBackBufferDirty(dTex);
      return;
    }
    this.logThrottled('copy-resource-tipo', 'warn', `[SOFT-D3D11] CopyResource ${d.toString(16)}<-${s.toString(16)}: tipo não modelado — ignorado`);
  }

  /** CopySubresourceRegion[1] (slice 0; box null = textura/buffer inteiros). */
  copySubresourceRegion(
    dstAddr: number, _dstSub: number, dstX: number, dstY: number, dstZ: number,
    srcAddr: number, _srcSub: number, box: SoftBox | null,
  ): void {
    const d = dstAddr >>> 0, s = srcAddr >>> 0;
    const dBuf = this.buffers.get(d), sBuf = this.buffers.get(s);
    if (dBuf && sBuf) {
      const sx = box ? box.front : 0;
      const len = box ? Math.max(0, box.back - box.front) : Math.max(0, Math.min(sBuf.data.length - sx, dBuf.data.length - dstX));
      const n = Math.min(len, Math.max(0, sBuf.data.length - sx), Math.max(0, dBuf.data.length - dstX));
      if (n > 0) dBuf.data.set(sBuf.data.subarray(sx, sx + n), dstX);
      return;
    }
    const dTex = this.textures.get(d), sTex = this.textures.get(s);
    if (dTex && sTex) {
      const srcRgba = sTex.ensureRGBA();
      const dstRgba = dTex.ensureRGBA();
      const sx = box ? box.left : 0, sy = box ? box.top : 0;
      const sw = box ? Math.max(0, box.right - box.left) : sTex.width;
      const sh = box ? Math.max(0, box.bottom - box.top) : sTex.height;
      const bw = Math.min(sw, Math.max(0, dTex.width - dstX), Math.max(0, sTex.width - sx));
      const bh = Math.min(sh, Math.max(0, dTex.height - dstY), Math.max(0, sTex.height - sy));
      for (let y = 0; y < bh; y++) {
        const so = ((sy + y) * sTex.width + sx) * 4;
        const doff = ((dstY + y) * dTex.width + dstX) * 4;
        dstRgba.set(srcRgba.subarray(so, so + bw * 4), doff);
      }
      void dstZ;
      dTex.afterRGBAWrite();
      this.markBackBufferDirty(dTex);
    }
  }

  /* ---------------- contextos / layouts ---------------- */

  getOrCreateContext(addr: number, deviceAddr = 0): SoftContext {
    const a = addr >>> 0;
    let ctx = this.contexts.get(a);
    if (!ctx) {
      ctx = new SoftContext(this, a, deviceAddr);
      this.contexts.set(a, ctx);
    } else if (deviceAddr) {
      ctx.deviceAddr = deviceAddr >>> 0;
    }
    return ctx;
  }

  registerInputLayout(addr: number, elements: SoftInputElement[]): void {
    this.inputLayouts.set(addr >>> 0, elements);
  }

  /* ---------------- swapchains ---------------- */

  registerSwapChain(info: SoftSwapChainInfo): SoftSwapChain {
    const a = info.addr >>> 0;
    let sc = this.swapChains.get(a);
    if (!sc) {
      sc = new SoftSwapChain(info);
      this.swapChains.set(a, sc);
    }
    return sc;
  }

  resizeSwapChain(addr: number, width: number, height: number, format: number, bufferCount: number): void {
    const sc = this.swapChains.get(addr >>> 0);
    if (!sc) return;
    sc.width = Math.max(1, width | 0);
    sc.height = Math.max(1, height | 0);
    sc.format = format >>> 0;
    sc.bufferCount = Math.max(1, bufferCount | 0);
    sc.backBuffers.clear();
    sc.dirtyIndex = null;
  }

  /**
   * Liga a textura devolvida pelo GetBuffer ao backbuffer do swapchain:
   * os pixels RGBA passam a ser compartilhados (desenho no RTV aparece no
   * Present; dados sincronizados nos dois sentidos).
   */
  attachBackBuffer(swapAddr: number, index: number, texAddr: number, width: number, height: number, format: number): SoftTexture2D {
    const sc = this.swapChains.get(swapAddr >>> 0) ?? this.registerSwapChain({
      addr: swapAddr >>> 0, width, height, format, bufferCount: 2, deviceAddr: 0,
    });
    if (width > 0) sc.width = width | 0;
    if (height > 0) sc.height = height | 0;
    if (format) sc.format = format >>> 0;
    const pixels = sc.pixelsFor(index | 0);
    let tex = this.textures.get(texAddr >>> 0);
    if (!tex) {
      tex = new SoftTexture2D(texAddr, { width: sc.width, height: sc.height, format: sc.format }, pixels);
      this.textures.set(texAddr >>> 0, tex);
    } else {
      tex.width = sc.width; tex.height = sc.height; tex.format = sc.format;
      tex.isBackBuffer = true;
      tex.rgba = pixels;
      tex.data = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
      tex.invalidateRGBA();
    }
    tex.swapChainAddr = sc.addr;
    tex.backBufferIndex = index | 0;
    return tex;
  }

  markBackBufferDirty(tex: SoftTexture2D): void {
    if (!tex.isBackBuffer || !tex.swapChainAddr) return;
    const sc = this.swapChains.get(tex.swapChainAddr);
    if (sc) sc.dirtyIndex = tex.backBufferIndex;
  }

  resetFrameCounters(): void {
    this.stats.drawsSincePresent = 0;
    this.stats.trianglesSincePresent = 0;
    this.stats.pixelsSincePresent = 0;
  }

  /**
   * Present(syncInterval, flags): entrega uma cópia do backbuffer ao sink
   * (se houver), limpa contadores do frame e o dirtyIndex. Retorna S_OK.
   */
  presentSwapChain(swapAddr: number, _syncInterval = 0, _flags = 0): number {
    const sc = this.swapChains.get(swapAddr >>> 0);
    this.stats.presents++;
    sc && (sc.presentCountTotal++);
    if (sc && this.onPresentFrame && sc.dirtyIndex !== null) {
      // Frame limpo (nada desenhado desde o último Present): o canvas já
      // mostra este backbuffer — pula cópia total + entrega (counts seguem).
      const idx = sc.dirtyIndex;
      const pixels = sc.pixelsFor(idx);
      try {
        this.onPresentFrame(new Uint8ClampedArray(pixels), sc.width, sc.height);
      } catch (err) {
        this.log('error', `[SOFT-D3D11] onPresentFrame lançou: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    sc && (sc.dirtyIndex = null);
    this.resetFrameCounters();
    return 0; // S_OK
  }
}

/* ------------------------------------------------------------------ */
/* Instância compartilhada DXGI <-> D3D11                              */
/* ------------------------------------------------------------------ */

const sharedPorSink = new WeakMap<object, SoftDevice>();

/**
 * Device compartilhado p/ os dois módulos quando o integrador passa o mesmo
 * sink (mesma referência de função) aos dois `register*Handlers` — o
 * swapchain nasce no DXGI e é desenhado/presentado pelo D3D11 (e vice-versa).
 * Se o integrador preferir, pode criar um `SoftDevice` e passá-lo como
 * `opts.softDevice` aos dois registros (caminho recomendado no snippet).
 */
export function getSharedSoftDevice(sink: SoftPresentSink, log?: SoftLog): SoftDevice {
  const key = sink as unknown as object;
  let dev = sharedPorSink.get(key);
  if (!dev) {
    dev = new SoftDevice({ onPresentFrame: sink, log });
    sharedPorSink.set(key, dev);
  }
  return dev;
}

/** Cria um device novo (testes/instâncias independentes). */
export function createSoftDevice(opts: SoftDeviceOptions = {}): SoftDevice {
  return new SoftDevice(opts);
}
