import { DecipherOrchestrator, type DecipherInput } from './epistemic-decipher';
import type { ActivationRequest } from './lmstudio-advisor';
import type { DecipherCommandResult, LmStudioConfig, WasmModuleInput } from './types';

export interface ConsoleLike {
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/**
 * Command surface for console/TS-JS usage.
 * IMPORTANT: LM Studio is never activated automatically. The caller must invoke
 * activateLmStudio(...) with explicit confirmation.
 */
export class DecipherSystemConsole {
  readonly orchestrator: DecipherOrchestrator;
  private readonly output: ConsoleLike;

  constructor(orchestrator = new DecipherOrchestrator(), output: ConsoleLike = console) {
    this.orchestrator = orchestrator;
    this.output = output;
  }

  help(): string[] {
    return [
      'activateLmStudio({ baseUrl, model, confirmation:"CONFIRM_LM_STUDIO", confirmedBy? }) - explicit opt-in only',
      'lmStudioStatus() - show activation state',
      'disableLmStudio() - disable LM Studio usage',
      'connectWasm({ name, bytes, imports? }) - connect caller-provided WASM bytes',
      'registerSecondaryFile(name, bytes) - register caller-provided secondary file bytes',
      'analyze({ target, bytes?, knownTextHints?, context? }) - epistemic analysis plan (no AI call)',
      'suggestWithLmStudio({ ... }) - ask LM Studio only after explicit activation',
    ];
  }

  lmStudioStatus() {
    const status = this.orchestrator.lmStudio.getStatus();
    this.output.log('[decipher] LM Studio status:', status);
    return status;
  }

  activateLmStudio(request: { baseUrl: string; model: string; confirmation: string; confirmedBy?: string; temperature?: number; maxTokens?: number; timeoutMs?: number; }) {
    const config: LmStudioConfig = {
      baseUrl: request.baseUrl,
      model: request.model,
      temperature: request.temperature,
      maxTokens: request.maxTokens,
      timeoutMs: request.timeoutMs,
    };
    const activation: ActivationRequest = {
      config,
      confirmation: request.confirmation,
      confirmedBy: request.confirmedBy,
    };
    const status = this.orchestrator.activateLmStudio(activation);
    this.output.warn('[decipher] LM Studio ACTIVATED by explicit confirmation:', status);
    return status;
  }

  disableLmStudio() {
    const status = this.orchestrator.disableLmStudio();
    this.output.log('[decipher] LM Studio disabled:', status);
    return status;
  }

  async connectWasm(input: WasmModuleInput) {
    const connected = await this.orchestrator.connectWasmModule(input);
    const info = { name: connected.name, exports: Object.keys(connected.exports), hasMemory: !!connected.memory };
    this.output.log('[decipher] WASM connected:', info);
    return info;
  }

  registerSecondaryFile(name: string, bytes: ArrayBuffer | Uint8Array) {
    const info = this.orchestrator.registerSecondaryFile(name, bytes);
    this.output.log('[decipher] Secondary file registered:', info);
    return info;
  }

  analyze(input: DecipherInput) {
    const plan = this.orchestrator.analyze(input);
    this.output.log('[decipher] Analysis plan created:', { target: plan.target, evidence: plan.evidence.length, hypotheses: plan.hypotheses.length });
    return plan;
  }

  async suggestWithLmStudio(input: DecipherInput): Promise<DecipherCommandResult> {
    this.output.log('[decipher] LM Studio suggestion requested. Activation required:', this.orchestrator.lmStudio.getStatus());
    return this.orchestrator.suggestWithLmStudio(input);
  }
}

export function createDecipherSystemConsole(output?: ConsoleLike): DecipherSystemConsole {
  return new DecipherSystemConsole(new DecipherOrchestrator(), output);
}
