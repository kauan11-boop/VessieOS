export type EpistemicStatus = 'FACT' | 'INFERENCE' | 'HYPOTHESIS' | 'UNKNOWN' | 'VERIFIED';

export interface EvidenceItem {
  id: string;
  source: string;
  status: EpistemicStatus;
  detail: string;
  offset?: number;
  bytes?: number[];
}

export interface DecipherHypothesis {
  id: string;
  status: Exclude<EpistemicStatus, 'VERIFIED'>;
  confidence: number; // 0..1, heuristic only
  summary: string;
  evidenceIds: string[];
  suggestedNextCheck: string;
}

export interface DecipherPlan {
  target: string;
  createdAt: string;
  evidence: EvidenceItem[];
  hypotheses: DecipherHypothesis[];
  notes: string[];
}

export interface WasmModuleInput {
  name: string;
  bytes: ArrayBuffer | Uint8Array;
  imports?: WebAssembly.Imports;
}

export interface ConnectedWasmModule {
  name: string;
  module: WebAssembly.Module;
  instance: WebAssembly.Instance;
  memory?: WebAssembly.Memory;
  exports: WebAssembly.Exports;
}

export interface LmStudioConfig {
  baseUrl: string; // e.g. http://localhost:1234/v1
  model: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface LmStudioActivation {
  enabled: boolean;
  confirmed: boolean;
  confirmedBy?: string;
  confirmedAt?: string;
  config?: LmStudioConfig;
}

export interface LmStudioMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AdvisorSuggestion {
  provider: 'lmstudio';
  model: string;
  text: string;
  raw?: unknown;
}

export interface DecipherCommandResult {
  ok: boolean;
  message: string;
  data?: unknown;
}
