/**
 * VessieOS core services (framework-free, memory/session scoped).
 *
 * Ported behaviour from the legacy scripts:
 * - JS/core/events.js        -> typed event bus (on/emit/off)
 * - JS/core/storage.js       -> namespaced storage with in-memory fallback
 * - JS/kernel/logging.js     -> levelled logger with a bounded buffer
 * - JS/kernel/monitor.js     -> FPS/memory snapshot monitor (rAF + performance.memory)
 * - JS/kernel/process-manager.js -> fake in-session process registry
 * - JS/kernel/boot-manager.js    -> sequential boot helper with stages
 *
 * No React, no DOM side effects on import: singletons are inert until used
 * (the monitor only starts when `start()` is called).
 */

// ---------------------------------------------------------------------------
// (a) Event bus
// ---------------------------------------------------------------------------

export type EventHandler<TPayload> = (payload: TPayload) => void;
export type Unsubscribe = () => void;

/** Well-known VessieOS core events. Extend by passing another map type. */
export type VessieCoreEvents = {
  'boot:stage': BootStageEvent;
  'boot:complete': BootResult;
  'boot:failed': BootResult;
  'process:register': ProcessInfo;
  'process:unregister': ProcessInfo;
  'storage:fallback': { namespace: string };
  'log:entry': LogEntry;
};

export interface EventBusOptions<TMap extends Record<string, unknown>> {
  /** Called with errors thrown by a listener; the remaining listeners still run. */
  onError?: (error: unknown, event: keyof TMap & string) => void;
}

export class EventBus<TMap extends Record<string, unknown> = VessieCoreEvents> {
  readonly #listeners = new Map<string, Set<EventHandler<never>>>();
  readonly #onError?: (error: unknown, event: keyof TMap & string) => void;

  constructor(options: EventBusOptions<TMap> = {}) {
    this.#onError = options.onError;
  }

  /** Subscribe; returns an unsubscribe function. */
  on<K extends keyof TMap & string>(
    event: K,
    handler: EventHandler<TMap[K]>,
  ): Unsubscribe {
    if (typeof handler !== 'function') return () => undefined;
    let listeners = this.#listeners.get(event);
    if (!listeners) {
      listeners = new Set();
      this.#listeners.set(event, listeners);
    }
    listeners.add(handler as EventHandler<never>);
    return () => this.off(event, handler);
  }

  /** Subscribe for a single emission; returns an unsubscribe function. */
  once<K extends keyof TMap & string>(
    event: K,
    handler: EventHandler<TMap[K]>,
  ): Unsubscribe {
    const wrapped: EventHandler<TMap[K]> = (payload) => {
      this.off(event, wrapped);
      handler(payload);
    };
    return this.on(event, wrapped);
  }

  off<K extends keyof TMap & string>(
    event: K,
    handler?: EventHandler<TMap[K]>,
  ): void {
    if (!handler) {
      this.#listeners.delete(event);
      return;
    }
    const listeners = this.#listeners.get(event);
    if (!listeners) return;
    listeners.delete(handler as EventHandler<never>);
    if (listeners.size === 0) this.#listeners.delete(event);
  }

  emit<K extends keyof TMap & string>(event: K, payload: TMap[K]): void;
  emit(event: string, payload?: unknown): void;
  emit(event: string, payload?: unknown): void {
    const listeners = this.#listeners.get(event);
    if (!listeners || listeners.size === 0) return;
    // Copy first: handlers may unsubscribe (or subscribe) while emitting.
    for (const handler of [...listeners]) {
      try {
        (handler as EventHandler<unknown>)(payload);
      } catch (error) {
        this.#onError?.(error, event);
      }
    }
  }

  listenerCount<K extends keyof TMap & string>(event: K): number {
    return this.#listeners.get(event)?.size ?? 0;
  }

  clear(event?: keyof TMap & string): void {
    if (event) this.#listeners.delete(event);
    else this.#listeners.clear();
  }
}

export function createEventBus<
  TMap extends Record<string, unknown> = VessieCoreEvents,
>(options?: EventBusOptions<TMap>): EventBus<TMap> {
  return new EventBus<TMap>(options);
}

// ---------------------------------------------------------------------------
// (c) Logger (defined before storage/boot, which reference its types)
// ---------------------------------------------------------------------------

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  level: LogLevel;
  message: string;
  source: string;
  /** ISO timestamp, mirroring the legacy boot log. */
  timestamp: string;
  data?: unknown;
}

export interface LoggerOptions {
  /** Minimum level kept/emitted. Default `'info'`. */
  level?: LogLevel;
  /** Bounded in-memory buffer size. Default 200 (legacy AutoHealer cap). */
  maxBuffer?: number;
  /** Also write to the matching `console.*` method. Default `true`. */
  console?: boolean;
  prefix?: string;
  sink?: (entry: LogEntry) => void;
  bus?: EventBus<VessieCoreEvents>;
}

const LOG_LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export class Logger {
  readonly #buffer: LogEntry[] = [];
  readonly #maxBuffer: number;
  readonly #useConsole: boolean;
  readonly #prefix: string;
  readonly #sink?: (entry: LogEntry) => void;
  readonly #bus?: EventBus<VessieCoreEvents>;
  #level: LogLevel;

  constructor(options: LoggerOptions = {}) {
    this.#level = options.level ?? 'info';
    this.#maxBuffer =
      Number.isFinite(options.maxBuffer) && (options.maxBuffer ?? 0) > 0
        ? Math.floor(options.maxBuffer as number)
        : 200;
    this.#useConsole = options.console ?? true;
    this.#prefix = options.prefix ?? '[VessieOS]';
    this.#sink = options.sink;
    this.#bus = options.bus;
  }

  getLevel(): LogLevel {
    return this.#level;
  }

  setLevel(level: LogLevel): void {
    this.#level = level;
  }

  debug(message: string, sourceOrData?: string | unknown, data?: unknown): void {
    this.#record('debug', message, sourceOrData, data);
  }

  /** `info` level (the legacy `kernel.log('info', ...)` entry point). */
  log(message: string, sourceOrData?: string | unknown, data?: unknown): void {
    this.#record('info', message, sourceOrData, data);
  }

  info(message: string, sourceOrData?: string | unknown, data?: unknown): void {
    this.log(message, sourceOrData, data);
  }

  warn(message: string, sourceOrData?: string | unknown, data?: unknown): void {
    this.#record('warn', message, sourceOrData, data);
  }

  error(message: string, sourceOrData?: string | unknown, data?: unknown): void {
    this.#record('error', message, sourceOrData, data);
  }

  /** Copy of the buffered entries, oldest first. */
  getBuffer(): LogEntry[] {
    return [...this.#buffer];
  }

  /** Legacy-style listing; with `limit`, returns the most recent `limit` entries. */
  list(limit?: number): LogEntry[] {
    if (limit === undefined) return this.getBuffer();
    const safe = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
    return this.#buffer.slice(-safe);
  }

  clear(): void {
    this.#buffer.length = 0;
  }

  #record(
    level: LogLevel,
    message: string,
    sourceOrData: string | unknown,
    data: unknown,
  ): void {
    if (LOG_LEVEL_ORDER[level] < LOG_LEVEL_ORDER[this.#level]) return;
    const source = typeof sourceOrData === 'string' ? sourceOrData : 'System';
    const entry: LogEntry = {
      level,
      message: String(message),
      source,
      timestamp: new Date().toISOString(),
      ...(typeof sourceOrData !== 'string' && sourceOrData !== undefined
        ? { data: sourceOrData }
        : data !== undefined
          ? { data }
          : {}),
    };
    this.#buffer.push(entry);
    while (this.#buffer.length > this.#maxBuffer) this.#buffer.shift();
    this.#sink?.(entry);
    this.#bus?.emit('log:entry', entry);
    if (this.#useConsole && typeof console !== 'undefined') {
      const line = `${this.#prefix} [${source}] ${entry.message}`;
      const method =
        level === 'error'
          ? console.error
          : level === 'warn'
            ? console.warn
            : level === 'debug'
              ? console.debug
              : console.log;
      if (entry.data !== undefined) method.call(console, line, entry.data);
      else method.call(console, line);
    }
  }
}

export function createLogger(options?: LoggerOptions): Logger {
  return new Logger(options);
}

// ---------------------------------------------------------------------------
// (b) Safe storage: namespaced, JSON, in-memory fallback
// ---------------------------------------------------------------------------

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length?: number;
  key?(index: number): string | null;
}

export interface SafeStorageOptions {
  /** Key prefix namespace. Default `'vessieos'`. */
  namespace?: string;
  /** Backend to use; defaults to `localStorage` when available. */
  backend?: StorageLike;
  onFallback?: (namespace: string) => void;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NAMESPACE_PATTERN = /^[a-zA-Z0-9_-]+$/;

function defaultBackend(): StorageLike | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null; // e.g. access denied in some embedded contexts
  }
}

export class SafeStorage {
  readonly namespace: string;
  readonly #memory = new Map<string, string>();
  readonly #onFallback?: (namespace: string) => void;
  #backend: StorageLike | null;
  #persistent: boolean;

  constructor(options: SafeStorageOptions = {}) {
    const namespace = options.namespace ?? 'vessieos';
    if (!NAMESPACE_PATTERN.test(namespace)) {
      throw new TypeError(`Invalid storage namespace: ${namespace}`);
    }
    this.namespace = namespace;
    this.#onFallback = options.onFallback;
    this.#backend = options.backend ?? defaultBackend();
    this.#persistent = this.#probe();
    if (!this.#persistent) this.#backend = null;
  }

  /** `false` when values live only in the in-memory fallback (this session). */
  get isPersistent(): boolean {
    return this.#persistent;
  }

  get<T>(key: string, fallback?: T): T | undefined {
    if (!this.#isUsableKey(key)) return fallback;
    const raw = this.#rawGet(this.#fullKey(key));
    if (raw === null) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  /** Returns `false` only for an unusable key or unserializable value. */
  set(key: string, value: unknown): boolean {
    if (!this.#isUsableKey(key)) return false;
    if (value === undefined) return this.remove(key);
    let raw: string;
    try {
      raw = JSON.stringify(value) ?? 'null';
    } catch {
      return false; // circular structures, BigInt, throwing toJSON, ...
    }
    return this.#rawSet(this.#fullKey(key), raw);
  }

  has(key: string): boolean {
    return this.#isUsableKey(key) && this.#rawGet(this.#fullKey(key)) !== null;
  }

  remove(key: string): boolean {
    if (!this.#isUsableKey(key)) return false;
    this.#rawRemove(this.#fullKey(key));
    return true;
  }

  keys(): string[] {
    const prefix = `${this.namespace}:`;
    return this.#allRawKeys()
      .filter((key) => key.startsWith(prefix))
      .map((key) => key.slice(prefix.length));
  }

  /** Whole namespace as a plain object (legacy `storage.read()` shape). */
  read(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of this.keys()) {
      if (!this.#isUsableKey(key)) continue;
      const value = this.get<unknown>(key);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }

  /** Writes every entry of `data`; `true` when all entries were stored. */
  write(data: Record<string, unknown>): boolean {
    let ok = true;
    for (const [key, value] of Object.entries(data)) {
      if (!this.set(key, value)) ok = false;
    }
    return ok;
  }

  /** Removes only this namespace's keys. */
  clear(): void {
    for (const key of this.#allRawKeys()) {
      if (key.startsWith(`${this.namespace}:`)) this.#rawRemove(key);
    }
  }

  #probe(): boolean {
    if (!this.#backend) return false;
    const probeKey = `${this.namespace}:__probe__`;
    try {
      this.#backend.setItem(probeKey, '1');
      this.#backend.removeItem(probeKey);
      return true;
    } catch {
      return false;
    }
  }

  #switchToFallback(): void {
    if (!this.#persistent) return;
    this.#persistent = false;
    this.#backend = null;
    this.#onFallback?.(this.namespace);
  }

  #fullKey(key: string): string {
    return `${this.namespace}:${key}`;
  }

  #isUsableKey(key: string): boolean {
    return (
      typeof key === 'string' &&
      key.trim().length > 0 &&
      !FORBIDDEN_KEYS.has(key) &&
      // ':__probe__' is reserved for the availability probe.
      key !== '__probe__'
    );
  }

  #rawGet(fullKey: string): string | null {
    if (this.#backend) {
      try {
        return this.#backend.getItem(fullKey);
      } catch {
        this.#switchToFallback();
      }
    }
    return this.#memory.get(fullKey) ?? null;
  }

  #rawSet(fullKey: string, value: string): boolean {
    if (this.#backend) {
      try {
        this.#backend.setItem(fullKey, value);
        return true;
      } catch {
        this.#switchToFallback(); // quota exceeded, private mode, ...
      }
    }
    this.#memory.set(fullKey, value);
    return true;
  }

  #rawRemove(fullKey: string): void {
    if (this.#backend) {
      try {
        this.#backend.removeItem(fullKey);
        return;
      } catch {
        this.#switchToFallback();
      }
    }
    this.#memory.delete(fullKey);
  }

  #allRawKeys(): string[] {
    if (this.#backend && typeof this.#backend.key === 'function') {
      try {
        const keys: string[] = [];
        const length = this.#backend.length ?? 0;
        for (let i = 0; i < length; i += 1) {
          const key = this.#backend.key(i);
          if (key) keys.push(key);
        }
        return keys;
      } catch {
        this.#switchToFallback();
      }
    }
    return [...this.#memory.keys()];
  }
}

/** Alias matching the "secure storage" wording of the task. */
export const SecureStorage = SafeStorage;

export function createStorage(options?: SafeStorageOptions): SafeStorage {
  return new SafeStorage(options);
}

// ---------------------------------------------------------------------------
// (e) Fake in-session process registry
// ---------------------------------------------------------------------------

export type ProcessState = 'running' | 'sleeping' | 'zombie' | 'terminated';

export interface ProcessInfo {
  pid: number;
  name: string;
  path: string;
  owner: string;
  /** Percent-like fake CPU figure, as in the legacy process manager. */
  cpu: number;
  /** Percent-like fake memory figure, as in the legacy process manager. */
  memory: number;
  state: ProcessState;
  startedAt: number;
  metadata: Record<string, unknown>;
}

export interface RegisterProcessInput {
  name: string;
  path?: string;
  owner?: string;
  cpu?: number;
  memory?: number;
  state?: ProcessState;
  metadata?: Record<string, unknown>;
  /** Explicit pid; must be a positive unused integer. Auto-assigned otherwise. */
  pid?: number;
}

export interface ProcessRegistryOptions {
  onRegister?: (process: ProcessInfo) => void;
  onUnregister?: (process: ProcessInfo) => void;
}

// Same character policy as legacy JS/kernel/security.js `validateExecutable`.
const EXECUTABLE_NAME_PATTERN = /[^a-zA-Z0-9_.\- ]/;

export class ProcessRegistry {
  readonly #processes = new Map<number, ProcessInfo>();
  readonly #onRegister?: (process: ProcessInfo) => void;
  readonly #onUnregister?: (process: ProcessInfo) => void;
  #nextPid = 1;

  constructor(options: ProcessRegistryOptions = {}) {
    this.#onRegister = options.onRegister;
    this.#onUnregister = options.onUnregister;
  }

  get count(): number {
    return this.#processes.size;
  }

  register(input: RegisterProcessInput): ProcessInfo {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (!name) throw new TypeError('Process name is required.');
    if (EXECUTABLE_NAME_PATTERN.test(name)) {
      throw new TypeError('Process name contains invalid characters.');
    }
    let pid: number;
    if (input.pid !== undefined) {
      if (!Number.isInteger(input.pid) || input.pid <= 0) {
        throw new TypeError('Process pid must be a positive integer.');
      }
      if (this.#processes.has(input.pid)) {
        throw new Error(`Process pid ${input.pid} is already registered.`);
      }
      pid = input.pid;
      if (pid >= this.#nextPid) this.#nextPid = pid + 1;
    } else {
      pid = this.#nextPid;
      this.#nextPid += 1;
      while (this.#processes.has(pid)) {
        pid = this.#nextPid;
        this.#nextPid += 1;
      }
    }
    const process: ProcessInfo = {
      pid,
      name,
      path: input.path ?? `C:/Program Files/${name}/${name}.exe`,
      owner: input.owner ?? 'user',
      cpu: input.cpu ?? 0,
      memory: input.memory ?? 48,
      state: input.state ?? 'running',
      startedAt: Date.now(),
      metadata: { ...(input.metadata ?? {}) },
    };
    this.#processes.set(pid, process);
    const copy = this.#copy(process);
    this.#onRegister?.(copy);
    return copy;
  }

  unregister(pid: number): boolean {
    const process = this.#processes.get(pid);
    if (!process) return false;
    this.#processes.delete(pid);
    this.#onUnregister?.(this.#copy(process));
    return true;
  }

  /** Alias for `unregister` (legacy `ProcessManager.terminate`). */
  terminate(pid: number): boolean {
    return this.unregister(pid);
  }

  get(pid: number): ProcessInfo | undefined {
    const process = this.#processes.get(pid);
    return process ? this.#copy(process) : undefined;
  }

  /** Defensive copies, in registration order. */
  list(): ProcessInfo[] {
    return [...this.#processes.values()].map((p) => this.#copy(p));
  }

  clear(): void {
    const all = this.list();
    this.#processes.clear();
    for (const process of all) this.#onUnregister?.(process);
  }

  #copy(process: ProcessInfo): ProcessInfo {
    return { ...process, metadata: { ...process.metadata } };
  }
}

export function createProcessRegistry(
  options?: ProcessRegistryOptions,
): ProcessRegistry {
  return new ProcessRegistry(options);
}

// ---------------------------------------------------------------------------
// (d) FPS / memory monitor (rAF + performance.memory when available)
// ---------------------------------------------------------------------------

export interface MemorySnapshot {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

export interface PerformanceSnapshot {
  /** Smoothed frames per second; `0` before the first sampled frame. */
  fps: number;
  /** Smoothed milliseconds per frame; `0` before the first sampled frame. */
  frameMs: number;
  timestamp: number;
  /** `null` when `performance.memory` is unavailable (non-Chromium). */
  memory: MemorySnapshot | null;
  memorySupported: boolean;
}

export interface PerformanceMonitorOptions {
  onSample?: (snapshot: PerformanceSnapshot) => void;
  /** EMA weight for the newest frame. Default `0.1`. */
  smoothing?: number;
}

interface PerformanceMemoryLike {
  usedJSHeapSize?: unknown;
  totalJSHeapSize?: unknown;
  jsHeapSizeLimit?: unknown;
}

function readMemory(): MemorySnapshot | null {
  if (typeof performance === 'undefined') return null;
  const memory = (performance as Performance & { memory?: PerformanceMemoryLike })
    .memory;
  if (!memory) return null;
  const { usedJSHeapSize, totalJSHeapSize, jsHeapSizeLimit } = memory;
  if (
    typeof usedJSHeapSize !== 'number' ||
    typeof totalJSHeapSize !== 'number' ||
    typeof jsHeapSizeLimit !== 'number'
  ) {
    return null;
  }
  return { usedJSHeapSize, totalJSHeapSize, jsHeapSizeLimit };
}

export class PerformanceMonitor {
  readonly #listeners = new Set<(snapshot: PerformanceSnapshot) => void>();
  readonly #smoothing: number;
  #rafId: number | null = null;
  #lastTime: number | null = null;
  #fps = 0;
  #frameMs = 0;
  #onSample?: (snapshot: PerformanceSnapshot) => void;

  constructor(options: PerformanceMonitorOptions = {}) {
    this.#onSample = options.onSample;
    const smoothing = options.smoothing ?? 0.1;
    this.#smoothing =
      Number.isFinite(smoothing) && smoothing > 0 && smoothing <= 1
        ? smoothing
        : 0.1;
  }

  get isRunning(): boolean {
    return this.#rafId !== null;
  }

  /** `false` when `requestAnimationFrame` is unavailable (e.g. Node/SSR). */
  start(): boolean {
    if (this.#rafId !== null) return true;
    if (typeof requestAnimationFrame !== 'function') return false;
    this.#lastTime = null;
    const tick = (time: number): void => {
      if (this.#lastTime !== null) {
        const delta = time - this.#lastTime;
        if (delta > 0) {
          const instantFps = 1000 / delta;
          this.#fps =
            this.#fps === 0
              ? instantFps
              : this.#fps + this.#smoothing * (instantFps - this.#fps);
          this.#frameMs =
            this.#frameMs === 0
              ? delta
              : this.#frameMs + this.#smoothing * (delta - this.#frameMs);
        }
      }
      this.#lastTime = time;
      const snapshot = this.getSnapshot();
      this.#onSample?.(snapshot);
      for (const listener of [...this.#listeners]) listener(snapshot);
      this.#rafId = requestAnimationFrame(tick);
    };
    this.#rafId = requestAnimationFrame(tick);
    return true;
  }

  stop(): void {
    if (this.#rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.#rafId);
    }
    this.#rafId = null;
    this.#lastTime = null;
  }

  subscribe(listener: (snapshot: PerformanceSnapshot) => void): Unsubscribe {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  getSnapshot(): PerformanceSnapshot {
    const memory = readMemory();
    return {
      fps: Math.round(this.#fps),
      frameMs: Math.round(this.#frameMs * 10) / 10,
      timestamp: Date.now(),
      memory,
      memorySupported: memory !== null,
    };
  }

  /** Alias for `getSnapshot()` (legacy `Monitor.snapshot()` shape). */
  snapshot(): PerformanceSnapshot {
    return this.getSnapshot();
  }
}

export function createPerformanceMonitor(
  options?: PerformanceMonitorOptions,
): PerformanceMonitor {
  return new PerformanceMonitor(options);
}

// ---------------------------------------------------------------------------
// (f) Sequential boot helper with stages
// ---------------------------------------------------------------------------

export type BootStageStatus =
  | 'pending'
  | 'running'
  | 'success'
  | 'failed'
  | 'skipped';

export interface BootContext {
  logger?: Logger;
  bus?: EventBus<VessieCoreEvents>;
  storage?: SafeStorage;
  processes?: ProcessRegistry;
  stages: readonly BootStage[];
}

export type BootStageRun = (
  context: BootContext,
) => void | Promise<void>;

export interface BootStage {
  id: string;
  title?: string;
  /** A failing optional stage does not stop the sequence. */
  optional?: boolean;
  run: BootStageRun;
}

export interface BootStageResult {
  id: string;
  title?: string;
  status: BootStageStatus;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  error?: string;
}

export interface BootResult {
  ok: boolean;
  stages: BootStageResult[];
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  error?: string;
}

export interface BootStageEvent {
  stageId: string;
  status: BootStageStatus;
  index: number;
  total: number;
}

export interface BootOptions {
  logger?: Logger;
  bus?: EventBus<VessieCoreEvents>;
  storage?: SafeStorage;
  processes?: ProcessRegistry;
  /** Stop at the first failing required stage. Default `true`. */
  stopOnError?: boolean;
  onStage?: (result: BootStageResult, index: number, total: number) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Runs stages strictly in order. A failed required stage stops the run
 * (later stages are `skipped`) unless `stopOnError` is `false`; a failed
 * optional stage is recorded and the sequence continues. Never throws:
 * the outcome is reported in the returned {@link BootResult}.
 */
export async function runBootSequence(
  stages: readonly BootStage[],
  options: BootOptions = {},
): Promise<BootResult> {
  const startedAt = Date.now();
  const stopOnError = options.stopOnError ?? true;
  const results: BootStageResult[] = stages.map((stage) => ({
    id: stage.id,
    ...(stage.title !== undefined ? { title: stage.title } : {}),
    status: 'pending',
  }));
  const context: BootContext = {
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.bus ? { bus: options.bus } : {}),
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.processes ? { processes: options.processes } : {}),
    stages,
  };

  const report = (index: number): void => {
    const result = results[index] as BootStageResult;
    options.onStage?.({ ...result }, index, stages.length);
    options.bus?.emit('boot:stage', {
      stageId: result.id,
      status: result.status,
      index,
      total: stages.length,
    });
  };

  let firstError: string | undefined;
  let stopped = false;

  for (let index = 0; index < stages.length; index += 1) {
    const stage = stages[index] as BootStage;
    const result = results[index] as BootStageResult;
    if (stopped) {
      result.status = 'skipped';
      report(index);
      continue;
    }
    result.status = 'running';
    result.startedAt = Date.now();
    report(index);
    try {
      await stage.run(context);
      result.status = 'success';
    } catch (error) {
      result.status = 'failed';
      result.error = errorMessage(error);
      firstError ??= result.error;
      options.logger?.error(
        `Boot stage "${stage.id}" failed: ${result.error}`,
        'Boot',
      );
      if (!stage.optional && stopOnError) stopped = true;
    } finally {
      result.finishedAt = Date.now();
      if (result.startedAt !== undefined) {
        result.durationMs = result.finishedAt - result.startedAt;
      }
    }
    report(index);
  }

  const finishedAt = Date.now();
  const requiredFailed = stages.some(
    (stage, index) =>
      !stage.optional && results[index]?.status === 'failed',
  );
  // `ok` is false only when a required stage failed (or was skipped after one);
  // `error` still reports the first failure, including an optional stage's.
  const bootResult: BootResult = {
    ok: !requiredFailed,
    stages: results,
    startedAt,
    finishedAt,
    durationMs: finishedAt - startedAt,
    ...(firstError !== undefined ? { error: firstError } : {}),
  };
  if (bootResult.ok) options.bus?.emit('boot:complete', bootResult);
  else options.bus?.emit('boot:failed', bootResult);
  return bootResult;
}

/** Alias for {@link runBootSequence}. */
export const runBoot = runBootSequence;

/** Small reusable runner holding a fixed stage list. */
export class BootRunner {
  readonly #stages: readonly BootStage[];
  readonly #options: BootOptions;

  constructor(stages: readonly BootStage[], options: BootOptions = {}) {
    this.#stages = [...stages];
    this.#options = options;
  }

  get stages(): readonly BootStage[] {
    return this.#stages;
  }

  run(): Promise<BootResult> {
    return runBootSequence(this.#stages, this.#options);
  }
}

export function createBootSequence(
  stages: readonly BootStage[],
  options?: BootOptions,
): BootRunner {
  return new BootRunner(stages, options);
}

// ---------------------------------------------------------------------------
// Shared singletons + factory
// ---------------------------------------------------------------------------

export const eventBus = new EventBus<VessieCoreEvents>({
  onError: (error, event) => {
    // A broken listener must not break the emitter or the other listeners.
    if (typeof console !== 'undefined') {
      console.error(`[VessieOS] Listener for "${String(event)}" threw:`, error);
    }
  },
});
/** Alias for the shared {@link eventBus}. */
export const coreEvents = eventBus;
export const bus = eventBus;

export const logger = new Logger({ bus: eventBus });

export const storage = new SafeStorage({
  ...busFallbackReporter(eventBus),
});
export const safeStorage = storage;
export const coreStorage = storage;

export const processRegistry = new ProcessRegistry({
  onRegister: (process) => eventBus.emit('process:register', process),
  onUnregister: (process) => eventBus.emit('process:unregister', process),
});
/** Alias for the shared {@link processRegistry}. */
export const processes = processRegistry;

export const performanceMonitor = new PerformanceMonitor();
/** Alias for the shared {@link performanceMonitor}. */
export const monitor = performanceMonitor;

function busFallbackReporter(
  busInstance: EventBus<VessieCoreEvents>,
): Pick<SafeStorageOptions, 'onFallback'> {
  return {
    onFallback: (namespace) => busInstance.emit('storage:fallback', { namespace }),
  };
}

export interface CoreServices {
  events: EventBus<VessieCoreEvents>;
  bus: EventBus<VessieCoreEvents>;
  storage: SafeStorage;
  logger: Logger;
  monitor: PerformanceMonitor;
  processes: ProcessRegistry;
  runBootSequence: typeof runBootSequence;
}

export interface CreateCoreServicesOptions {
  storage?: SafeStorageOptions;
  logger?: LoggerOptions;
  monitor?: PerformanceMonitorOptions;
  withSharedBus?: boolean;
}

/**
 * Builds an isolated set of core services. By default the parts are wired
 * together (logger/process/storage events go to the set's own bus);
 * pass `withSharedBus: false` to keep them fully independent.
 */
export function createCoreServices(
  options: CreateCoreServicesOptions = {},
): CoreServices {
  const sharedBus = options.withSharedBus ?? true;
  const busInstance = new EventBus<VessieCoreEvents>({
    onError: (error, event) => {
      if (typeof console !== 'undefined') {
        console.error(`[VessieOS] Listener for "${String(event)}" threw:`, error);
      }
    },
  });
  const loggerInstance = new Logger({
    ...options.logger,
    ...(sharedBus && !options.logger?.bus ? { bus: busInstance } : {}),
  });
  const storageInstance = new SafeStorage({
    ...options.storage,
    ...(sharedBus && !options.storage?.onFallback
      ? busFallbackReporter(busInstance)
      : {}),
  });
  const processesInstance = new ProcessRegistry(
    sharedBus
      ? {
          onRegister: (process) =>
            busInstance.emit('process:register', process),
          onUnregister: (process) =>
            busInstance.emit('process:unregister', process),
        }
      : {},
  );
  const monitorInstance = new PerformanceMonitor(options.monitor);

  return {
    events: busInstance,
    bus: busInstance,
    storage: storageInstance,
    logger: loggerInstance,
    monitor: monitorInstance,
    processes: processesInstance,
    runBootSequence: (stages, bootOptions = {}) =>
      runBootSequence(stages, {
        logger: loggerInstance,
        bus: busInstance,
        storage: storageInstance,
        processes: processesInstance,
        ...bootOptions,
      }),
  };
}

/** Shared default services. Prefer `createCoreServices()` for isolated sets. */
export const coreServices: CoreServices = {
  events: eventBus,
  bus: eventBus,
  storage,
  logger,
  monitor: performanceMonitor,
  processes: processRegistry,
  runBootSequence: (stages, options = {}) =>
    runBootSequence(stages, {
      logger,
      bus: eventBus,
      storage,
      processes: processRegistry,
      ...options,
    }),
};
