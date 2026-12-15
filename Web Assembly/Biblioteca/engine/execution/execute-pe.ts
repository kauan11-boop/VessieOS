import { EmulatorEngine } from '../emulator';
import type { CpuSnapshot, CpuStopReason } from '../cpu';
import { Win32Runtime } from '../win32';
import type { Win32Host } from '../win32/types';

export interface ExecutePeOptions {
  fileName?: string;
  maxSteps?: number;
  log?: (level: 'info' | 'warn' | 'error' | 'api' | 'ok', message: string) => void;
  /** Optional host callbacks for Win32 GUI/runtime integration. */
  host?: Win32Host | null;
  /** If false, do not run; only load+prepare. Default true. */
  run?: boolean;
  /**
   * Arquivos secundários da pasta do jogo (DLLs/dados vizinhos ao exe),
   * montados no VFS do `Win32Runtime` (acessíveis por CreateFile/LoadLibrary)
   * antes da execução. O exe principal é montado junto, pelo `fileName`.
   */
  extraFiles?: Array<{ name: string; data: Uint8Array }>;
}

export interface ExecutePeResult {
  ok: boolean;
  fileName: string;
  loaded: boolean;
  ran: boolean;
  stopReason?: CpuStopReason;
  exitCode: number | null;
  snapshot: CpuSnapshot | null;
  faults: Array<{ eip: number; kind: string; message: string; bytes?: number[]; count: number }>;
  logs: Array<{ level: string; message: string }>;
  /** Nomes dos arquivos montados no VFS (principal + secundários). */
  mountedFiles: string[];
  engine: EmulatorEngine;
  runtime: Win32Runtime;
}

type FaultList = ExecutePeResult['faults'];

function safeFaults(engine: EmulatorEngine): FaultList {
  try {
    return (engine.getFaults() as unknown as FaultList) ?? [];
  } catch {
    return [];
  }
}

function safeSnapshot(engine: EmulatorEngine): CpuSnapshot | null {
  try {
    return engine.getSnapshot();
  } catch {
    return null;
  }
}

/**
 * Focal command for executing a PE32 executable inside the emulation engine.
 * This centralizes the expected flow: load -> install runtime -> run -> report.
 */
export function executePe(bytes: ArrayBuffer, options: ExecutePeOptions = {}): ExecutePeResult {
  const fileName = options.fileName ?? 'program.exe';
  const maxSteps = Math.max(1, Math.floor(options.maxSteps ?? 200000));
  const logs: Array<{ level: string; message: string }> = [];
  const engine = new EmulatorEngine({ maxStepsPerRun: maxSteps });

  const pushLog = (level: ExecutePeResult['logs'][number]['level'], message: string): void => {
    logs.push({ level, message });
    options.log?.(level as 'info' | 'warn' | 'error' | 'api' | 'ok', message);
  };

  // Logs do Win32Runtime iam só para host.log (nulo por padrão): perdiam-se.
  // O wrapper encaminha para logs[]/options.log e delega ao host do chamador.
  const baseHost = options.host ?? null;
  const runtimeHost: Win32Host = {
    createWindowSurface: (win) => baseHost?.createWindowSurface(win) as ReturnType<Win32Host['createWindowSurface']>,
    updateWindowSurface: (hwnd, win) => baseHost?.updateWindowSurface?.(hwnd, win),
    destroyWindowSurface: (hwnd) => baseHost?.destroyWindowSurface?.(hwnd),
    messageBox: (title, text, flags) => baseHost?.messageBox?.(title, text, flags) as number,
    log: (level, message) => {
      pushLog(level, message);
      baseHost?.log?.(level, message);
    },
    sleep: (ms) => baseHost?.sleep?.(ms),
  };
  const runtime = new Win32Runtime(engine, runtimeHost);

  engine.onLog((level, message) => pushLog(level, message));

  let loaded = false;
  let ran = false;
  let stopReason: CpuStopReason | undefined;
  const mountedFiles: string[] = [];

  try {
    engine.loadPE(bytes, fileName);
    // Monta o exe principal + secundários da pasta no VFS antes de instalar o
    // runtime: LoadLibrary/CreateFile do guest passam a enxergar as DLLs
    // vizinhas, e `loadedFileName` deixa de ser o genérico 'program.exe'.
    const toMount = [{ name: fileName, data: new Uint8Array(bytes) }, ...(options.extraFiles ?? [])];
    runtime.mountFiles(toMount, fileName);
    for (const f of toMount) mountedFiles.push(f.name);
    runtime.install();
    loaded = true;
    pushLog('info', `[exec] Loaded ${fileName}. EntryPoint ready. VFS: ${mountedFiles.length} arquivo(s) (${(options.extraFiles ?? []).length} secundário(s)).`);

    if (options.run !== false) {
      ran = true;
      stopReason = engine.run(maxSteps);
      pushLog('info', `[exec] Stop reason: ${formatStopReason(stopReason)}`);
    }

    const faultsNow = safeFaults(engine);
    // Honestidade do veredito: carregar não é ter funcionado. ok só com
    // execução realizada, parada limpa (halted, ex.: ExitProcess) e zero
    // faults. run:false (só carga) => ok=false, com loaded=true à parte.
    const cleanHalt = ran && stopReason?.kind === 'halted' && faultsNow.length === 0;
    const ok = loaded && cleanHalt;
    if (ok) {
      pushLog('ok', `[exec] OK: parada limpa (halted), zero faults, exitCode=${String(runtime.processExitCode)}.`);
    } else {
      const why = !loaded
        ? 'carga incompleta'
        : !ran
          ? 'só carga (run=false)'
          : faultsNow.length > 0
            ? `${faultsNow.length} fault(s) registrado(s)`
            : `parada não limpa (${formatStopReason(stopReason)})`;
      pushLog('warn', `[exec] FAIL: ${why}.`);
    }
    return {
      ok,
      fileName,
      loaded,
      ran,
      stopReason,
      exitCode: runtime.processExitCode,
      snapshot: safeSnapshot(engine),
      faults: faultsNow,
      logs,
      mountedFiles,
      engine,
      runtime,
    };
  } catch (err) {
    const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    pushLog('error', message);
    return {
      ok: false,
      fileName,
      loaded,
      ran,
      stopReason,
      exitCode: runtime.processExitCode,
      snapshot: safeSnapshot(engine),
      faults: safeFaults(engine),
      logs,
      mountedFiles,
      engine,
      runtime,
    };
  }
}

export function formatStopReason(reason: CpuStopReason | undefined): string {
  if (!reason) return 'not-run';
  switch (reason.kind) {
    case 'halted': return `halted (${reason.message})`;
    case 'error': return `error @ ${hex32(reason.eip)}: ${reason.message}`;
    case 'fault': return `fault(${reason.faultKind}) @ ${hex32(reason.eip)}: ${reason.message}`;
    case 'step_limit': return 'step_limit';
    case 'breakpoint': return 'breakpoint';
    case 'interrupt': return `interrupt ${reason.vector}`;
    case 'hle_call': return `hle_call ${reason.import.displayName}`;
    case 'running': return 'running';
    default: return JSON.stringify(reason);
  }
}

function hex32(v: number): string { return '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0'); }
