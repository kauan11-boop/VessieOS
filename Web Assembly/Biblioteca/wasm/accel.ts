/**
 * Aceleradores WebAssembly da Biblioteca.
 *
 * Módulos compilados (montados byte a byte por
 * `Web Assembly/scripts/wasm-sync.mjs` — artefatos em `wasm/modules/` e
 * bytes embutidos em `wasm/modules.bytes.ts`): memchr, strlen, fnv1a,
 * crc32. Instanciação preguiçosa e síncrona (WebAssembly.Module/Instance
 * são síncronos), utilizável tanto no browser quanto no harness Node.
 *
 * Se o WebAssembly estiver indisponível ou a instanciação falhar, um
 * fallback TypeScript puro com algoritmos idênticos assume (mesmos
 * resultados, sem o ganho de velocidade nativa).
 */
import { CRC32_WASM, FNV1A_WASM, MEMCHR_WASM, STRLEN_WASM } from './modules.bytes';

export interface WasmAccel {
  source: 'wasm' | 'ts';
  /** Índice do byte (absoluto em `data`) ou -1. */
  memchr(data: Uint8Array, byte: number, start?: number, end?: number): number;
  /** Comprimento até o primeiro NUL (a partir de `start`). */
  strlen(data: Uint8Array, start?: number): number;
  /** FNV-1a 32 bits (unsigned). */
  fnv1a(data: Uint8Array): number;
  /** CRC32 IEEE (unsigned). */
  crc32(data: Uint8Array): number;
}

// ---------- fallback TypeScript (algoritmos idênticos aos módulos WASM) ----------
function tsMemchr(data: Uint8Array, byte: number, start = 0, end = data.length): number {
  const s = Math.max(0, start);
  const e = Math.min(data.length, end);
  const i = data.indexOf(byte & 0xff, s); // nativo/vetorizado, zero-copy
  return i >= 0 && i < e ? i : -1;
}
function tsStrlen(data: Uint8Array, start = 0): number {
  let i = Math.max(0, start);
  while (i < data.length && data[i] !== 0) i++;
  return i - Math.max(0, start);
}
function tsFnv1a(data: Uint8Array): number {
  let h = 2166136261;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i];
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function tsCrc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let k = 0; k < 8; k++) crc = (crc & 1) ? ((crc >>> 1) ^ 0xEDB88320) : crc >>> 1;
    crc >>>= 0;
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}
const tsAccel: WasmAccel = { source: 'ts', memchr: tsMemchr, strlen: tsStrlen, fnv1a: tsFnv1a, crc32: tsCrc32 };

// ---------- caminho WASM ----------
interface WasmModuleWithMemory {
  memory: WebAssembly.Memory;
  fn: (...args: number[]) => number;
}

function loadModule(bytes: Uint8Array, exportName: string): WasmModuleWithMemory {
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
  const memory = instance.exports.memory as WebAssembly.Memory;
  const fn = instance.exports[exportName] as (...args: number[]) => number;
  if (!memory || typeof fn !== 'function') throw new Error(`módulo WASM sem exports esperados (${exportName})`);
  return { memory, fn };
}

function writeData(mod: WasmModuleWithMemory, data: Uint8Array): void {
  // +1 pelo terminador NUL explícito: o strlen WASM varre até o primeiro NUL
  // sem limite — sem terminador, lia resíduo de chamadas anteriores (bug
  // reproduzido: 'abcd'→'xy' retornava 4). Grow falho lança p/ o chamador
  // cair no fallback TS por chamada, nunca crashar o guest.
  const need = data.byteLength + 1;
  const have = mod.memory.buffer.byteLength;
  if (have < need) {
    const grown = mod.memory.grow(Math.ceil((need - have) / 65536));
    if (grown < 0) throw new Error(`WASM memory.grow falhou (${need} bytes)`);
  }
  const u8 = new Uint8Array(mod.memory.buffer);
  u8.set(data, 0);
  u8[data.byteLength] = 0;
}

let wasmCache: WasmAccel | null = null;

export function getWasmAccel(): WasmAccel {
  if (wasmCache) return wasmCache;
  try {
    if (typeof WebAssembly === 'undefined' || typeof WebAssembly.Module !== 'function') throw new Error('WebAssembly indisponível');
    const memchrMod = loadModule(MEMCHR_WASM, 'memchr');
    const strlenMod = loadModule(STRLEN_WASM, 'strlen');
    const fnvMod = loadModule(FNV1A_WASM, 'fnv1a');
    const crcMod = loadModule(CRC32_WASM, 'crc32');
    wasmCache = {
      source: 'wasm',
      memchr(data, byte, start = 0, end = data.length) {
        const s = Math.max(0, start);
        const e = Math.min(data.length, end);
        const len = e - s;
        if (len < 262144) return tsMemchr(data, byte, s, e); // cópia p/ WASM não se paga abaixo disto
        try {
          writeData(memchrMod, data.subarray(s, e)); // só a janela, não o array inteiro
          const hit = memchrMod.fn(0, byte & 0xff, 0, len) | 0;
          return hit < 0 ? -1 : s + hit;
        } catch { return tsMemchr(data, byte, s, e); }
      },
      strlen(data, start = 0) {
        try {
          writeData(strlenMod, data);
          const n = strlenMod.fn(Math.max(0, start)) | 0;
          const max = Math.max(0, data.length - Math.max(0, start));
          return Math.max(0, Math.min(n, max));
        } catch { return tsStrlen(data, start); }
      },
      fnv1a(data) {
        try {
          writeData(fnvMod, data);
          return fnvMod.fn(0, data.length) >>> 0;
        } catch { return tsFnv1a(data); }
      },
      crc32(data) {
        try {
          writeData(crcMod, data);
          return crcMod.fn(0, data.length) >>> 0;
        } catch { return tsCrc32(data); }
      },
    };
  } catch (err) {
    // Telemetria efetiva: falha de init logada 1× (não silenciosa eterna).
    console.warn('[wasm-accel] instanciação WASM falhou — fallback TS:', err instanceof Error ? err.message : String(err));
    wasmCache = tsAccel;
  }
  return wasmCache;
}

const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
function encodeUtf8(s: string): Uint8Array {
  if (encoder) return encoder.encode(s);
  // Fallback UTF-8 real (sem TextEncoder): codepoints, nunca truncar p/ Latin-1.
  const out: number[] = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0xfffd;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return new Uint8Array(out);
}

/** CRC32 (unsigned) de uma string UTF-8 — via WASM quando disponível. */
export function crc32OfString(s: string): number {
  return getWasmAccel().crc32(encodeUtf8(s));
}

/** FNV-1a 32 (unsigned) de uma string UTF-8 — via WASM quando disponível. */
export function fnv1aOfString(s: string): number {
  return getWasmAccel().fnv1a(encodeUtf8(s));
}

export function hex32Auto(v: number): string {
  return '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0');
}
