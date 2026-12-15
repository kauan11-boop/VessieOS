/**
 * Memória de recuperação de faults ("deep RL" lite): quando o guest bate num
 * fault terminal (memória não mapeada, opcode não suportado), o engine
 * consulta estratégias JÁ CRIADAS e comprovadas nesta sessão/em execuções
 * anteriores (persistidas localmente), escolhe uma por bandit ε-greedy por
 * bucket de contexto e aprende com o desfecho (progrediu ≥512 steps sem
 * repetir o fault = recompensa; repetiu/abortou = penalidade + ban temporário
 * do braço naquele bucket).
 *
 * Estratégias (fail-closed, nunca exploram braço inseguro):
 * - `map-on-demand`: mapeia a página 4K zerada do endereço faultado (só para
 *   leitura/escrita em VA ≥ 0x10000 e fora da faixa de thunks; nunca para
 *   fetch) e reexecuta a instrução do início.
 * - `skip-instruction`: avança o RIP pelo tamanho decodificado (só opcode
 *   inválido sem acesso a memória registrado; teto de skips consecutivos).
 *
 * O harness de diagnóstico roda com recovery DESLIGADA por padrão (faults
 * devem terminar a corrida para diagnóstico); o frame do navegador liga.
 * Nada de endereços absolutos é persistido — só buckets por tipo/região.
 */

export type FaultKind = 'unmapped_memory' | 'unsupported_opcode' | 'other';
export type RecoveryStrategyId = 'map-on-demand' | 'skip-instruction';

export interface FaultInfo {
  kind: FaultKind;
  /** RIP/EIP da instrução faultada (início). */
  rip: bigint;
  /** Endereço faultado quando aplicável (memória não mapeada). */
  addr?: number;
  /** Tamanho em bytes da instrução faultada (0 = desconhecido). */
  opcodeLen: number;
  /** true só quando opcodeLen é o comprimento DECODIFICADO (não bytes buscados). */
  lenReliable?: boolean;
  /** Tipo de acesso que faultou, quando a CPU/loader expõe. */
  access?: 'read' | 'write' | 'execute';
  /** Classe do opcode para bucket (ex.: '0f6c', 'd9'). */
  opcodeClass: string;
}

interface ArmStats { wins: number; fails: number }
interface ArmRecord { arm: ArmStats; bannedUntilStep: number }

const STORE_KEY = 'vessieos:fault-memory:v1';
const PROGRESS_STEPS = 512;
const MAX_CONSECUTIVE_SKIPS = 8;
/** Teto absoluto de aplicações por sessão de engine (sobrevive ao fatiamento do frame). */
const MAX_APPLICATIONS = 128;

export class RecoveryMemory {
  private buckets = new Map<string, Map<RecoveryStrategyId, ArmRecord>>();
  private pending: { bucket: string; arm: RecoveryStrategyId; atStep: number; rip: bigint } | null = null;
  private consecutiveSkips = 0;
  private saveDirty = false;
  private applications = 0;

  constructor() { this.load(); }

  private bucketOf(f: FaultInfo): string {
    let region = 'other';
    if (f.addr !== undefined) {
      region = f.addr < 0x10000 ? 'null'
        : f.addr >= 0xff000000 ? 'thunk'
        : f.addr >= 0x80000000 ? 'high'
        : 'low';
    }
    return `${f.kind}|${region}|${f.opcodeClass}`;
  }

  eligibleArms(f: FaultInfo): RecoveryStrategyId[] {
    const arms: RecoveryStrategyId[] = [];
    if (f.kind === 'unmapped_memory' && f.addr !== undefined && f.access !== 'execute') {
      // Fail-closed: nunca mapear página nula, faixa de thunks, nem para FETCH
      // (página zerada executável viraria loop de decode infinito).
      if (f.addr >= 0x10000 && f.addr < 0xff000000) arms.push('map-on-demand');
    }
    if (f.kind === 'unsupported_opcode' && f.lenReliable === true && f.opcodeLen > 0 && f.opcodeLen <= 15 && this.consecutiveSkips < MAX_CONSECUTIVE_SKIPS) {
      arms.push('skip-instruction');
    }
    return arms;
  }

  private peek(bucket: string, arm: RecoveryStrategyId): ArmRecord | undefined {
    return this.buckets.get(bucket)?.get(arm);
  }

  private armRecord(bucket: string, arm: RecoveryStrategyId): ArmRecord {
    let byArm = this.buckets.get(bucket);
    if (!byArm) { byArm = new Map(); this.buckets.set(bucket, byArm); }
    let rec = byArm.get(arm);
    if (!rec) { rec = { arm: { wins: 0, fails: 0 }, bannedUntilStep: 0 }; byArm.set(arm, rec); }
    return rec;
  }

  /** Escolhe um braço (ε-greedy sobre o histórico do bucket) ou null. */
  pick(f: FaultInfo, currentStep: number): RecoveryStrategyId | null {
    if (this.applications >= MAX_APPLICATIONS) return null;
    const bucket = this.bucketOf(f);
    const candidates = this.eligibleArms(f).filter((a) => (this.peek(bucket, a)?.bannedUntilStep ?? 0) <= currentStep);
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];
    if (Math.random() < 0.1) return candidates[Math.floor(Math.random() * candidates.length)];
    let best = candidates[0];
    let bestRate = -1;
    for (const a of candidates) {
      const s = this.peek(bucket, a)?.arm;
      const rate = s ? s.wins / Math.max(1, s.wins + s.fails) : 0;
      if (rate > bestRate) { bestRate = rate; best = a; }
    }
    return best;
  }

  beginEpisode(bucket: string, arm: RecoveryStrategyId, atStep: number, rip: bigint): void {
    // Episódio anterior não concluído: debitar, nunca esquecer (senão o braço
    // errado ganha crédito e o fault seguinte penaliza quem não causou).
    if (this.pending) {
      this.armRecord(this.pending.bucket, this.pending.arm).arm.fails++;
      this.saveDirty = true;
    }
    this.applications++;
    this.pending = { bucket, arm, atStep, rip };
    if (arm === 'skip-instruction') this.consecutiveSkips++;
  }

  /** Chamado a cada passo: fecha o episódio com recompensa se progrediu de verdade. */
  observe(step: number, rip?: bigint): void {
    if (!this.pending) return;
    if (step - this.pending.atStep >= PROGRESS_STEPS && rip !== undefined && rip !== this.pending.rip) {
      this.armRecord(this.pending.bucket, this.pending.arm).arm.wins++;
      this.pending = null;
      this.consecutiveSkips = 0;
      this.saveDirty = true;
      this.save();
    }
  }

  /** Falha repetida no mesmo RIP/bucket: penaliza, bane o braço e PERSISTE já. */
  reportFailure(rip: bigint, currentStep: number): void {
    if (this.pending && this.pending.rip === rip) {
      const rec = this.armRecord(this.pending.bucket, this.pending.arm);
      rec.arm.fails++;
      rec.bannedUntilStep = currentStep + 200_000;
      this.pending = null;
      this.consecutiveSkips = 0;
      this.saveDirty = true;
      this.save();
    }
  }

  /** Novo PE na mesma engine: zera estado de sessão (pendente vira fail debitado). */
  resetRunState(): void {
    if (this.pending) {
      this.armRecord(this.pending.bucket, this.pending.arm).arm.fails++;
      this.pending = null;
      this.saveDirty = true;
    }
    this.consecutiveSkips = 0;
    this.applications = 0;
    for (const byArm of this.buckets.values()) {
      for (const rec of byArm.values()) rec.bannedUntilStep = 0;
    }
  }

  resetSkips(): void { this.consecutiveSkips = 0; }

  bucketKeyOf(f: FaultInfo): string { return this.bucketOf(f); }

  save(): void {
    if (!this.saveDirty) return;
    try {
      const ls = (globalThis as unknown as { localStorage?: Storage }).localStorage;
      if (!ls) return;
      const out: Record<string, Partial<Record<RecoveryStrategyId, ArmStats>>> = {};
      for (const [bucket, byArm] of this.buckets) {
        out[bucket] = {};
        for (const [arm, rec] of byArm) out[bucket][arm] = { wins: rec.arm.wins, fails: rec.arm.fails };
      }
      ls.setItem(STORE_KEY, JSON.stringify({ v: 1, buckets: out }));
      this.saveDirty = false; // só limpa após escrita OK (quota) — senão tenta de novo
    } catch { /* armazenamento indisponível/quota: mantém dirty */ }
  }

  private load(): void {
    try {
      const ls = (globalThis as unknown as { localStorage?: Storage }).localStorage;
      if (!ls) return;
      const raw = ls.getItem(STORE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { v?: number; buckets?: Record<string, Partial<Record<RecoveryStrategyId, ArmStats>>> };
      if (parsed.v !== 1 || !parsed.buckets) return;
      const clamp = (v: unknown): number => {
        const n = Math.floor(Number(v));
        return Number.isFinite(n) ? Math.min(Math.max(0, n), 1_000_000) : 0;
      };
      for (const [bucket, arms] of Object.entries(parsed.buckets).slice(0, 256)) {
        for (const [arm, stats] of Object.entries(arms)) {
          if (arm !== 'map-on-demand' && arm !== 'skip-instruction') continue;
          const rec = this.armRecord(bucket, arm as RecoveryStrategyId);
          rec.arm.wins = clamp((stats as ArmStats | undefined)?.wins);
          rec.arm.fails = clamp((stats as ArmStats | undefined)?.fails);
        }
      }
    } catch { /* memória corrompida: começa do zero */ }
  }

  stats(): Array<{ bucket: string; arm: string; wins: number; fails: number }> {
    const out: Array<{ bucket: string; arm: string; wins: number; fails: number }> = [];
    for (const [bucket, byArm] of this.buckets) {
      for (const [arm, rec] of byArm) out.push({ bucket, arm, wins: rec.arm.wins, fails: rec.arm.fails });
    }
    return out;
  }
}

/**
 * Aplica a estratégia escolhida. `cpu`/`as` são estruturais (x64/x86/AS):
 * limpa o estado halted, reposiciona o PC e (map-on-demand) mapeia a página.
 * Retorna true se a execução pode continuar.
 */
function setPc(cpu: { rip?: bigint; eip?: number }, v: bigint): boolean {
  if (typeof cpu.rip === 'bigint') { cpu.rip = v; return true; }
  if (typeof cpu.eip === 'number') { cpu.eip = Number(v & 0xffffffffn); return true; }
  return false;
}

export function applyRecoveryStrategy(
  arm: RecoveryStrategyId,
  f: FaultInfo,
  cpu: { rip?: bigint; eip?: number; halted?: boolean; haltReason?: string | null; lastRip?: bigint },
  as: {
    virtualAlloc?: (a: number, s: number, t: number, p: number, n?: string) => number;
    findRegion?: (va: number) => unknown;
  } | null,
): boolean {
  // Revalidação fail-closed na fronteira (nunca confiar só no pick).
  if (arm === 'map-on-demand') {
    if (!as || typeof as.virtualAlloc !== 'function' || f.addr === undefined) return false;
    if (f.addr < 0x10000 || f.addr >= 0xff000000 || f.access === 'execute') return false;
    const page = f.addr & ~0xfff;
    if (typeof as.findRegion === 'function' && as.findRegion(page) !== undefined) return false; // já mapeada: fault é proteção, não ausência
    try {
      as.virtualAlloc(page, 0x1000, 0x1000 | 0x2000, 0x04, 'recovery_page');
    } catch { return false; }
    if (!setPc(cpu, f.rip)) return false;
    cpu.halted = false;
    cpu.haltReason = null;
    return true;
  }
  // skip-instruction: só com comprimento DECODIFICADO confiável.
  if (!(f.opcodeLen >= 1 && f.opcodeLen <= 15) || f.lenReliable !== true) return false;
  if (!setPc(cpu, f.rip + BigInt(f.opcodeLen))) return false;
  cpu.halted = false;
  cpu.haltReason = null;
  return true;
}
