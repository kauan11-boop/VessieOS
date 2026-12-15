import type { ConnectedWasmModule, WasmModuleInput } from './types';

export interface MemoryIntegrationOptions {
  /** Existing memory to expose to modules; never created implicitly. */
  memory?: WebAssembly.Memory;
  /** Optional context object kept on the JS side for orchestration/inspection. */
  context?: Record<string, unknown>;
}

/**
 * Connects user-provided WASM/secondary files. It never fetches or loads models/files by itself.
 * All bytes must be provided explicitly by the caller.
 */
export class WasmModuleConnector {
  private readonly modules = new Map<string, ConnectedWasmModule>();
  private sharedMemory: WebAssembly.Memory | null = null;
  private context: Record<string, unknown> = {};

  getSharedMemory(): WebAssembly.Memory | null {
    return this.sharedMemory;
  }

  getContext(): Readonly<Record<string, unknown>> {
    return this.context;
  }

  setContext(context: Record<string, unknown>): void {
    this.context = { ...context };
  }

  integrateMemory(options: MemoryIntegrationOptions = {}): WebAssembly.Memory | null {
    if (options.memory) this.sharedMemory = options.memory;
    if (options.context) this.setContext(options.context);
    return this.sharedMemory;
  }

  listModules(): string[] {
    return [...this.modules.keys()];
  }

  getModule(name: string): ConnectedWasmModule | undefined {
    return this.modules.get(name);
  }

  /**
   * Connects a WASM module from bytes supplied by the caller.
   * The caller is responsible for providing the file bytes and any required imports.
   */
  async connectWasm(input: WasmModuleInput): Promise<ConnectedWasmModule> {
    if (!input.name?.trim()) throw new Error('WASM module name is required');
    if (!input.bytes) throw new Error(`WASM bytes are required for module "${input.name}"`);

    const bytes = input.bytes instanceof Uint8Array
      ? input.bytes
      : new Uint8Array(input.bytes);

    if (bytes.byteLength < 4 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
      throw new Error(`Invalid WASM magic header for module "${input.name}"`);
    }

    const env: Record<string, WebAssembly.ImportValue> = {};
    if (this.sharedMemory) env.memory = this.sharedMemory;

    const mergedImports: WebAssembly.Imports = {
      ...(input.imports ?? {}),
      env: {
        ...env,
        ...(((input.imports?.env as Record<string, WebAssembly.ImportValue> | undefined) ?? {})),
      },
    };

    const module = await WebAssembly.compile(bytes as unknown as BufferSource);
    const instance = await WebAssembly.instantiate(module, mergedImports);
    const memoryExport = instance.exports.memory;
    const memory = memoryExport instanceof WebAssembly.Memory ? memoryExport : this.sharedMemory ?? undefined;

    if (memory && !this.sharedMemory) this.sharedMemory = memory;

    const connected: ConnectedWasmModule = {
      name: input.name,
      module,
      instance,
      memory,
      exports: instance.exports,
    };

    this.modules.set(input.name, connected);
    return connected;
  }

  /** Connects a non-WASM secondary file as raw bytes in memory context (caller-provided). */
  registerSecondaryFile(name: string, bytes: ArrayBuffer | Uint8Array): { name: string; size: number } {
    if (!name?.trim()) throw new Error('Secondary file name is required');
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.context[`file:${name}`] = u8;
    return { name, size: u8.byteLength };
  }

  disconnectModule(name: string): boolean {
    return this.modules.delete(name);
  }

  clear(): void {
    this.modules.clear();
    this.sharedMemory = null;
    this.context = {};
  }
}
