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
  const need = data.byteLength;
  const have = mod.memory.buffer.byteLength;
  if (have < need) mod.memory.grow(Math.ceil((need - have) / 65536));
  new Uint8Array(mod.memory.buffer).set(data, 0);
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
        writeData(memchrMod, data.subarray(s, e)); // só a janela, não o array inteiro
        const hit = memchrMod.fn(0, byte & 0xff, 0, len) | 0;
        return hit < 0 ? -1 : s + hit;
      },
      strlen(data, start = 0) {
        writeData(strlenMod, data);
        return strlenMod.fn(Math.max(0, start)) | 0;
      },
      fnv1a(data) {
        writeData(fnvMod, data);
        return fnvMod.fn(0, data.length) >>> 0;
      },
      crc32(data) {
        writeData(crcMod, data);
        return crcMod.fn(0, data.length) >>> 0;
      },
    };
  } catch {
    wasmCache = tsAccel;
  }
  return wasmCache;
}

const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
function encodeUtf8(s: string): Uint8Array {
  if (encoder) return encoder.encode(s);
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff);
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
