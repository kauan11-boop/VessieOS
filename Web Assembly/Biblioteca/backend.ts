/**
 * ExecutionBackend (Prompt Master §9): contrato único de ciclo de vida sobre
 * os dois backends REAIS existentes — engine PE (x86/x64) e RetroTick
 * (DOS/Win16). Adaptador fino: não duplica loader/CPU/HLE, só normaliza
 * nomenclatura e diagnóstico para quem consome não precisar ramificar por
 * hostKind.
 *
 * Semântica de pause/resume (honesta): a execução é cooperativa por fatias
 * (`run(maxSteps)` / `tick(maxTicks)` síncronos) — `pause()` vale entre
 * fatias; uma fatia em andamento não é preemptada.
 * `stop()` no RetroTick é terminal no núcleo (nunca ressuscita — limitação
 * documentada dele); no PE apenas marca halted e preserva o estado.
 */
import { EmulatorEngine } from './engine/emulator';
import { SessaoRetroTick } from './engine/comandos/retrotick';
import type { BackendSelection } from './runtime-manager';

export interface RuntimeDiagnostics {
  backendId: string;
  architecture: string;
  loaded: boolean;
  paused: boolean;
  halted: boolean;
  haltReason: string | null;
  /** Null quando o núcleo não expõe contador (RetroTick). */
  steps: number | null;
  /** Null quando o núcleo não expõe fila de faults (RetroTick). */
  faults: number | null;
  detail: Record<string, unknown>;
}

export interface BackendStop {
  kind: string;
  message?: string;
}

export interface ExecutionBackend {
  readonly id: string;
  readonly architecture: string;
  initialize(canvas?: unknown): Promise<void>;
  loadExecutable(bytes: ArrayBuffer, name?: string, canvas?: unknown): Promise<void>;
  execute(slice?: number): Promise<BackendStop>;
  pause(): void;
  resume(): void;
  stop(): void;
  dispose(): void;
  getDiagnostics(): RuntimeDiagnostics;
}

interface PeCpuLike {
  halted?: boolean;
  haltReason?: string | null;
  steps?: number;
}

export class PeExecutionBackend implements ExecutionBackend {
  readonly id: string;
  private pausedFlag = false;
  private loadedName: string | null = null;
  private disposed = false;

  constructor(readonly engine: EmulatorEngine, id = 'pe-x64') {
    this.id = id;
  }

  get architecture(): string {
    return this.engine.arch;
  }

  async initialize(): Promise<void> {
    this.pausedFlag = false;
    this.disposed = false;
  }

  async loadExecutable(bytes: ArrayBuffer, name = 'binary.exe'): Promise<void> {
    this.engine.loadPE(bytes, name);
    this.loadedName = name;
    this.pausedFlag = false;
    this.disposed = false;
  }

  async execute(maxSteps?: number): Promise<BackendStop> {
    if (this.pausedFlag) return { kind: 'paused' };
    const reason = this.engine.run(maxSteps) as unknown as BackendStop;
    return { kind: reason.kind, message: reason.message };
  }

  pause(): void {
    this.pausedFlag = true;
  }

  resume(): void {
    this.pausedFlag = false;
  }

  stop(): void {
    const cpu = this.engine.cpu as unknown as PeCpuLike | null;
    if (cpu) {
      cpu.halted = true;
      cpu.haltReason = 'stopped by host';
    }
  }

  dispose(): void {
    this.engine.loaded = null;
    this.engine.addressSpace = null;
    this.engine.cpu = null;
    this.loadedName = null;
    this.pausedFlag = false;
    this.disposed = true;
  }

  getDiagnostics(): RuntimeDiagnostics {
    const cpu = this.engine.cpu as unknown as PeCpuLike | null;
    return {
      backendId: this.id,
      architecture: this.engine.arch,
      loaded: this.engine.loaded !== null && !this.disposed,
      paused: this.pausedFlag,
      halted: cpu?.halted ?? false,
      haltReason: cpu?.haltReason ?? null,
      steps: typeof cpu?.steps === 'number' ? cpu.steps : null,
      faults: this.engine.getFaults().length,
      detail: {
        nomeArquivo: this.loadedName,
        hleCalls: this.engine.hleCalls,
        hleSemHandler: this.engine.hleSemHandler,
        hleComExcecao: this.engine.hleComExcecao,
      },
    };
  }
}

export class RetroExecutionBackend implements ExecutionBackend {
  readonly id = 'retro-dos';
  readonly architecture = 'x16';
  private pausedFlag = false;
  private canvas: unknown = null;
  private loadedName: string | null = null;

  constructor(readonly sessao: SessaoRetroTick) {}

  async initialize(canvas?: unknown): Promise<void> {
    this.canvas = canvas ?? null;
    this.pausedFlag = false;
  }

  async loadExecutable(bytes: ArrayBuffer, name = 'program.exe', canvas?: unknown): Promise<void> {
    await this.sessao.carregar(bytes, (canvas ?? this.canvas) as HTMLCanvasElement, name);
    this.loadedName = name;
    this.pausedFlag = false;
  }

  async execute(maxTicks = 100): Promise<BackendStop> {
    if (this.pausedFlag) return { kind: 'paused' };
    if (!this.sessao.carregado) return { kind: 'not_loaded' };
    const { estado } = this.sessao.tick(maxTicks);
    if (estado.halted) return { kind: 'halted' };
    if (estado.waitingForMessage) return { kind: 'waiting_for_message' };
    return { kind: 'step_limit' };
  }

  pause(): void {
    this.pausedFlag = true;
  }

  resume(): void {
    this.pausedFlag = false;
  }

  stop(): void {
    // Terminal no núcleo RetroTick: após stop(), nova execução exige nova
    // sessão — limitação do núcleo, declarada aqui em vez de disfarçada.
    this.sessao.parar();
  }

  dispose(): void {
    this.sessao.parar();
    this.loadedName = null;
    this.pausedFlag = false;
    this.canvas = null;
  }

  getDiagnostics(): RuntimeDiagnostics {
    const e = this.sessao.estado();
    return {
      backendId: this.id,
      architecture: this.architecture,
      loaded: e.carregado,
      paused: this.pausedFlag,
      halted: e.halted,
      haltReason: null,
      steps: null,
      faults: null,
      detail: {
        nomeArquivo: this.loadedName,
        apisRegistradas: e.apisRegistradas,
        dlls: e.dlls,
        isDOS: e.isDOS,
        isNE: e.isNE,
        isConsole: e.isConsole,
        waitingForMessage: e.waitingForMessage,
        running: e.running,
      },
    };
  }
}

export interface BackendDeps {
  engine?: EmulatorEngine;
  retro?: SessaoRetroTick;
  canvas?: unknown;
}

/** Cria o backend real para a seleção do RuntimeManager; unsupported lança (nunca finge). */
export async function createExecutionBackend(selection: BackendSelection, deps: BackendDeps = {}): Promise<ExecutionBackend> {
  switch (selection.backendId) {
    case 'pe-x86':
    case 'pe-x64': {
      const backend = new PeExecutionBackend(deps.engine ?? new EmulatorEngine(), selection.backendId);
      await backend.initialize();
      return backend;
    }
    case 'retro-dos': {
      const backend = new RetroExecutionBackend(deps.retro ?? new SessaoRetroTick());
      await backend.initialize(deps.canvas);
      return backend;
    }
    default:
      throw new Error(`Backend não suportado: ${selection.detection.detail}`);
  }
}
