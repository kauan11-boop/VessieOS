/**
 * Loader de módulos WebAssembly do sistema.
 *
 * Lê `wasm/manifest.json` (servido de `public/wasm/`, sincronizado a partir
 * da pasta-fonte "Web Assembly/" via scripts/wasm-sync.mjs — ambas fora do
 * GitHub Pages pelo .gitignore) e instancia os módulos sob demanda.
 */

export interface WasmModuleInfo {
  id: string;
  file: string;
  description?: string;
  exports: string[];
}

export interface LoadedWasmModule {
  info: WasmModuleInfo;
  instance: WebAssembly.Instance;
  memory: WebAssembly.Memory | null;
  /** Chama um export numérico pelo nome. */
  call: (name: string, ...args: number[]) => number | undefined;
}

const BASE = `${import.meta.env.BASE_URL}wasm/`;

let manifestCache: WasmModuleInfo[] | null = null;

export async function listWasmModules(force = false): Promise<WasmModuleInfo[]> {
  if (manifestCache && !force) return manifestCache;
  try {
    const res = await fetch(`${BASE}manifest.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as unknown;
    manifestCache = Array.isArray(data) ? (data as WasmModuleInfo[]) : [];
  } catch {
    manifestCache = [];
  }
  return manifestCache;
}

export async function loadWasmModule(id: string): Promise<LoadedWasmModule> {
  const list = await listWasmModules();
  const info = list.find((m) => m.id === id);
  if (!info) throw new Error(`Módulo WASM não registrado: ${id}`);
  const res = await fetch(`${BASE}${info.file}`);
  if (!res.ok) throw new Error(`Falha ao baixar ${info.file}: HTTP ${res.status}`);
  const bytes = await res.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const memory = (instance.exports.memory as WebAssembly.Memory | undefined) ?? null;
  const call = (name: string, ...args: number[]): number | undefined => {
    const fn = instance.exports[name];
    if (typeof fn !== 'function') return undefined;
    const r = (fn as (...a: number[]) => unknown)(...args);
    return typeof r === 'number' ? r : undefined;
  };
  return { info, instance, memory, call };
}
