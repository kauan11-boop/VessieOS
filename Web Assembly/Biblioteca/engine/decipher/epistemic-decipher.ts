import { LmStudioEpistemicAdvisor, type ActivationRequest } from './lmstudio-advisor';
import { WasmModuleConnector } from './wasm-connector';
import type {
  DecipherCommandResult,
  DecipherHypothesis,
  DecipherPlan,
  EvidenceItem,
  LmStudioMessage,
  WasmModuleInput,
} from './types';

export interface DecipherInput {
  target: string;
  bytes?: ArrayBuffer | Uint8Array;
  knownTextHints?: string[];
  context?: Record<string, unknown>;
}

function toU8(bytes?: ArrayBuffer | Uint8Array): Uint8Array | null {
  if (!bytes) return null;
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

function printableRatio(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  let printable = 0;
  for (const b of bytes) {
    if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) printable++;
  }
  return printable / bytes.length;
}

function entropyHint(bytes: Uint8Array): number {
  // Lightweight Shannon entropy estimate (0..8). Not a cryptographic verdict.
  if (bytes.length === 0) return 0;
  const counts = new Array<number>(256).fill(0);
  for (const b of bytes) counts[b]++;
  let ent = 0;
  for (const c of counts) {
    if (!c) continue;
    const p = c / bytes.length;
    ent -= p * Math.log2(p);
  }
  return ent;
}

function makeId(prefix: string, n: number): string {
  return `${prefix}-${n}`;
}

/**
 * Epistemic decipher planner/analyzer.
 * - Builds evidence and hypotheses from provided bytes/context.
 * - Never claims decoded meaning without verification.
 * - Uses LM Studio only when explicitly activated+confirmed.
 */
export class DecipherOrchestrator {
  readonly wasm = new WasmModuleConnector();
  readonly lmStudio = new LmStudioEpistemicAdvisor();

  private lastPlan: DecipherPlan | null = null;

  getLastPlan(): DecipherPlan | null {
    return this.lastPlan;
  }

  activateLmStudio(request: ActivationRequest) {
    return this.lmStudio.activate(request);
  }

  disableLmStudio() {
    return this.lmStudio.disable();
  }

  async connectWasmModule(input: WasmModuleInput) {
    return this.wasm.connectWasm(input);
  }

  registerSecondaryFile(name: string, bytes: ArrayBuffer | Uint8Array) {
    return this.wasm.registerSecondaryFile(name, bytes);
  }

  analyze(input: DecipherInput): DecipherPlan {
    const bytes = toU8(input.bytes);
    const evidence: EvidenceItem[] = [];
    const hypotheses: DecipherHypothesis[] = [];
    const notes: string[] = [];

    evidence.push({
      id: makeId('ev', 1),
      source: 'input',
      status: 'FACT',
      detail: `Target received: ${input.target}`,
    });

    if (!bytes) {
      evidence.push({
        id: makeId('ev', 2),
        source: 'input',
        status: 'UNKNOWN',
        detail: 'No bytes provided; structural analysis unavailable.',
      });
      hypotheses.push({
        id: makeId('hy', 1),
        status: 'UNKNOWN',
        confidence: 0,
        summary: 'Insufficient evidence to infer encoding/cipher.',
        evidenceIds: ['ev-1', 'ev-2'],
        suggestedNextCheck: 'Provide bytes or a WASM decoder module and rerun analyze().',
      });
    } else {
      const pr = printableRatio(bytes);
      const ent = entropyHint(bytes);
      evidence.push({
        id: makeId('ev', 2),
        source: 'bytes',
        status: 'FACT',
        detail: `Byte length=${bytes.length}, printableRatio=${pr.toFixed(3)}, entropyEstimate=${ent.toFixed(3)}`,
      });
      evidence.push({
        id: makeId('ev', 3),
        source: 'bytes',
        status: 'FACT',
        detail: `Header bytes: ${Array.from(bytes.slice(0, 16)).map((b) => b.toString(16).padStart(2, '0')).join(' ') || '(empty)'}`,
        offset: 0,
        bytes: Array.from(bytes.slice(0, 16)),
      });

      if (pr > 0.85 && ent < 5.5) {
        hypotheses.push({
          id: makeId('hy', 1),
          status: 'INFERENCE',
          confidence: 0.65,
          summary: 'Content is likely plain text or lightly encoded text (high printable ratio, low entropy).',
          evidenceIds: ['ev-2', 'ev-3'],
          suggestedNextCheck: 'Try UTF-8/UTF-16/CP1252 decode and compare against known hints.',
        });
      } else if (ent >= 7.2) {
        hypotheses.push({
          id: makeId('hy', 1),
          status: 'HYPOTHESIS',
          confidence: 0.45,
          summary: 'Content may be compressed/encrypted/random (high entropy). Do not claim cipher without more evidence.',
          evidenceIds: ['ev-2', 'ev-3'],
          suggestedNextCheck: 'Check magic headers, container format, and known plaintext/ciphertext pairs before attempting decode.',
        });
      } else {
        hypotheses.push({
          id: makeId('hy', 1),
          status: 'HYPOTHESIS',
          confidence: 0.4,
          summary: 'Content may be structured binary or mixed encoding; entropy is inconclusive.',
          evidenceIds: ['ev-2', 'ev-3'],
          suggestedNextCheck: 'Map structure by offsets/length fields and test candidate decoders on small slices.',
        });
      }

      if (input.knownTextHints?.length) {
        evidence.push({
          id: makeId('ev', 4),
          source: 'hints',
          status: 'FACT',
          detail: `Known hints provided (${input.knownTextHints.length}).`,
        });
        hypotheses.push({
          id: makeId('hy', 2),
          status: 'INFERENCE',
          confidence: 0.55,
          summary: 'Known hints can be used to validate candidate decoders (crib check).',
          evidenceIds: ['ev-2', 'ev-4'],
          suggestedNextCheck: 'Run candidate decode and verify hint presence with exact offsets.',
        });
      }
    }

    notes.push('No automatic model loading performed.');
    notes.push('LM Studio is used only when explicitly activated and confirmed.');

    this.lastPlan = {
      target: input.target,
      createdAt: new Date().toISOString(),
      evidence,
      hypotheses,
      notes,
    };
    return this.lastPlan;
  }

  async suggestWithLmStudio(input: DecipherInput): Promise<DecipherCommandResult> {
    const plan = this.analyze(input);
    if (!this.lmStudio.isArmed()) {
      return {
        ok: false,
        message: 'LM Studio not activated. Use console/TS-JS command activateLmStudio(...) with explicit confirmation before requesting suggestions.',
        data: { plan, lmStudio: this.lmStudio.getStatus() },
      };
    }

    const messages: LmStudioMessage[] = [
      {
        role: 'system',
        content: 'You are an epistemic reverse-engineering assistant. Separate FACT, INFERENCE, HYPOTHESIS, UNKNOWN. Do not claim certainty without evidence. Propose safe next checks only.',
      },
      {
        role: 'user',
        content: JSON.stringify({
          task: 'Help plan a lawful decipher/reverse-engineering next step for an authorized artifact.',
          target: input.target,
          context: input.context ?? {},
          hints: input.knownTextHints ?? [],
          plan,
          constraints: [
            'No DRM/license bypass',
            'No automatic model loading',
            'No claim without evidence',
          ],
        }),
      },
    ];

    const suggestion = await this.lmStudio.suggest(messages);
    return {
      ok: true,
      message: 'LM Studio suggestion generated (explicitly activated).',
      data: { plan, suggestion, lmStudio: this.lmStudio.getStatus() },
    };
  }
}
