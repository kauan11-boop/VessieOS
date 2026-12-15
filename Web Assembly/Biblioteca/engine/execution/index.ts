import { executePe, formatStopReason, type ExecutePeOptions, type ExecutePeResult } from './execute-pe';

export interface ExecutionConsoleLike {
  log(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/**
 * Console/TS-JS command surface for executable emulation.
 * Keeps a single focal execution command.
 */
export class ExecutionConsole {
  private readonly output: ExecutionConsoleLike;
  lastResult: ExecutePeResult | null = null;

  constructor(output: ExecutionConsoleLike = console) {
    this.output = output;
  }

  help(): string[] {
    return [
      'executePe(bytes, { fileName?, maxSteps?, run?, host?, log?, extraFiles? }) - load + mount VFS (exe + extraFiles) + install Win32 runtime + run PE executable',
      'status() - show last execution summary',
      'verdict: ok só com halt limpo (halted) e zero faults; carga sem execução (run=false) => ok=false, loaded=true',
    ];
  }

  executePe(bytes: ArrayBuffer, options: ExecutePeOptions = {}): ExecutePeResult {
    this.output.log('[exec] Starting execution:', options.fileName ?? 'program.exe');
    const result = executePe(bytes, {
      ...options,
      log: (level, message) => {
        this.output.log(`[${level}] ${message}`);
        options.log?.(level, message);
      },
    });
    this.lastResult = result;
    this.output.log('[exec] Result:', {
      ok: result.ok,
      loaded: result.loaded,
      ran: result.ran,
      verdict: result.ok ? 'OK (halt limpo, zero faults)' : 'FAIL (ver logs: parada/faults/carga)',
      stopReason: formatStopReason(result.stopReason),
      exitCode: result.exitCode,
      faults: result.faults.length,
      mountedFiles: result.mountedFiles,
    });
    return result;
  }

  status() {
    if (!this.lastResult) return { ok: false, message: 'No execution yet' };
    return {
      ok: this.lastResult.ok,
      verdict: this.lastResult.ok ? 'OK (halt limpo, zero faults)' : 'FAIL (ver logs: parada/faults/carga)',
      fileName: this.lastResult.fileName,
      loaded: this.lastResult.loaded,
      ran: this.lastResult.ran,
      stopReason: formatStopReason(this.lastResult.stopReason),
      exitCode: this.lastResult.exitCode,
      faults: this.lastResult.faults.length,
      mountedFiles: this.lastResult.mountedFiles,
    };
  }
}

export function createExecutionConsole(output?: ExecutionConsoleLike): ExecutionConsole {
  return new ExecutionConsole(output);
}

export * from './execute-pe';
export { testarExe, classificarPreRequisitos, mapearCabecalhosPe } from './teste-exe';
export type { OpcoesTesteExe, RelatorioTesteExe, MapaMemoriaExe, SecaoPeMapa } from './teste-exe';
