/**
 * Chamada do entry point (DllMainCRTStartup) de uma imagem secundária x64.
 *
 * Motivo: carregar uma DLL PE só mapeando seção/relocações não basta — em
 * Windows o loader executa o entry point com DLL_PROCESS_ATTACH antes de
 * qualquer export ser chamado. É essa execução que randomiza o security
 * cookie, roda TLS callbacks e _initterm (preenche as tabelas de ponteiros
 * codificados do resolver CFG do CRT). Sem ela, o decode de ponteiros
 * codificados da DLL lê slots não inicializados e salta para lixo.
 *
 * Mecanismo: salva registradores/RIP/EFLAGS da CPU, monta a chamada ABI
 * x64 (RCX=hInstance, RDX=1, R8=0, shadow space de 32B + endereço de
 * retorno sentinela), dirige engine.step() até RIP == sentinela (retorno
 * do DllMain) ou parada/fault, e restaura o estado — os efeitos em memória
 * persistem, que é exatamente o objetivo.
 *
 * Sessão retomável: `criarSessaoDllEntry` prepara (salva contexto + monta
 * chamada) SEM executar; `avancarSessaoDllEntry(s, deadlineAbsMs)` executa
 * até o prazo; `concluirSessaoDllEntry(s)` restaura e conclui. Repetir
 * `chamarDllEntryPoint` NÃO retoma (recomeçaria do zero) — para fatiar entre
 * macrotarefas (frame do navegador) use a sessão. `chamarDllEntryPoint`
 * síncrono é a composição das três etapas.
 */
import type { EmulatorEngine } from '../emulator';

export interface DllEntryResult {
  called: boolean;
  returned: boolean;
  steps: number;
  returnValue: number | null;
  stopMessage?: string;
}

type LogFn = (level: 'info' | 'warn' | 'error', message: string) => void;

const MEM_COMMIT = 0x1000;
const MEM_RESERVE = 0x2000;
const PAGE_EXECUTE_READ = 0x20;

type CpuLike = {
  regs: bigint[];
  rip: bigint;
  eflags?: unknown;
  steps?: number;
  halted?: boolean;
  haltReason?: string | null;
  faults?: unknown[];
  lastRip?: bigint;
  lastMnemonic?: string;
};

type AsLike = {
  virtualAlloc?: (addr: number, size: number, type: number, protect: number, name?: string) => number;
  virtualFree?: (addr: number, size: number, type: number) => boolean;
  writeU8?: (va: number, v: number) => void;
  writeU32?: (va: number, v: number) => void;
};

export interface SessaoDllEntry {
  engine: EmulatorEngine;
  cpu: CpuLike;
  as: AsLike;
  base: number;
  entryVa: number;
  reason: number;
  log: LogFn;
  maxSteps: number;
  sentinel: number;
  savedRegs: bigint[];
  savedRip: bigint;
  savedEflags: unknown;
  savedSteps: number;
  savedHalted: boolean;
  savedHaltReason: string | null;
  savedFaultsLen: number;
  ring: string[];
  watchVa: number;
  watchPrev: number;
  steps: number;
  returned: boolean;
  stopMessage?: string;
  finished: boolean;
}

export type CriarSessaoResult = { ok: true; sessao: SessaoDllEntry } | { ok: false; erro: string };

export function criarSessaoDllEntry(
  engine: EmulatorEngine,
  base: number,
  entryVa: number,
  opts: { log?: LogFn; maxSteps?: number; reason?: number } = {},
): CriarSessaoResult {
  const log: LogFn = opts.log ?? (() => {});
  const cpu = engine.cpu as unknown as CpuLike | null;
  const as = engine.addressSpace as unknown as AsLike | null;
  if (!cpu || !as || typeof as.virtualAlloc !== 'function' || !entryVa) {
    return { ok: false, erro: 'engine/cpu/addressSpace indisponível' };
  }

  // Página sentinela com um único `ret` (nunca deve ser executada: o loop
  // para assim que o RIP do DllMain cai nela).
  const sentinel = as.virtualAlloc(0, 0x1000, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READ, 'dll_entry_sentinel');
  if (!sentinel) return { ok: false, erro: 'virtualAlloc da sentinela falhou' };
  try { as.writeU8?.(sentinel, 0xc3); } catch { /* sentinela é só marcador de RIP */ }

  const savedRegs = cpu.regs.slice();
  const savedRip = cpu.rip;
  const savedEflags = cpu.eflags;
  const savedSteps = cpu.steps ?? 0;
  const savedHalted = cpu.halted ?? false;
  const savedHaltReason = cpu.haltReason ?? null;
  const savedFaultsLen = Array.isArray(cpu.faults) ? cpu.faults.length : -1;
  const ring: string[] = [];

  const rsp0 = Number(savedRegs[4]);
  // Entrada MS x64 exige RSP%16==8: alinha como callGuestFunctionSync (rsp0-40 puro
  // deixava %16==0 quando o guest chamava com rsp0%16==8).
  const rsp = ((((rsp0 - 40) - 8) & ~0xf) + 8) >>> 0; // shadow space 32 + endereço de retorno 8
  const reason = opts.reason ?? 1; // DLL_PROCESS_ATTACH

  cpu.regs[1] = BigInt(Math.trunc(base));    // RCX = hInstance (base real da imagem)
  cpu.regs[2] = BigInt(reason >>> 0);  // RDX = fdwReason
  cpu.regs[3] = 0n;                    // R8  = lpReserved
  cpu.regs[4] = BigInt(rsp);
  as.writeU32?.(rsp, sentinel >>> 0);
  as.writeU32?.((rsp + 4) >>> 0, 0);
  cpu.rip = BigInt(Math.trunc(entryVa));

  // Watchpoint diagnóstico opcional (env VESSIE_DLL_WATCH=0xVA): loga mudanças
  // do dword no VA durante os primeiros 300k steps do entry.
  const watchVa = (() => {
    try {
      const v = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env?.VESSIE_DLL_WATCH;
      return v ? (parseInt(v, 16) >>> 0) : 0;
    } catch { return 0; }
  })();

  return {
    ok: true,
    sessao: {
      engine, cpu, as, base, entryVa, reason, log,
      maxSteps: opts.maxSteps ?? 600_000,
      sentinel, savedRegs, savedRip, savedEflags, savedSteps,
      savedHalted, savedHaltReason, savedFaultsLen, ring,
      watchVa, watchPrev: -1, steps: 0, returned: false, finished: false,
    },
  };
}

/**
 * Executa a sessão até o prazo absoluto (performance.now()) ou até o entry
 * retornar/parar/teto. NÃO restaura contexto se não terminou — a sessão pode
 * ser retomada chamando de novo. `done` só quando retornou, parou ou bateu o teto.
 */
export function avancarSessaoDllEntry(
  s: SessaoDllEntry,
  deadlineAbsMs: number,
): { done: boolean; returned: boolean; steps: number } {
  const { cpu, engine, log, sentinel, ring, watchVa } = s;
  while (s.steps < s.maxSteps) {
    if (s.returned || s.stopMessage !== undefined) { s.finished = true; break; }
    if (Number(cpu.rip) === sentinel) { s.returned = true; s.finished = true; break; }
    if (performance.now() >= deadlineAbsMs) break;
    if (watchVa && s.steps < 300000) {
      try {
        const cur = (engine.addressSpace as unknown as { readU32: (a: number) => number }).readU32(watchVa) >>> 0;
        if (cur !== s.watchPrev) {
          log('warn', `[DLL-WATCH] step=${s.steps} rip=${(cpu.lastRip ?? 0n).toString(16)} ${cpu.lastMnemonic ?? ''} [0x${watchVa.toString(16)}] ${s.watchPrev} -> ${cur}`);
          s.watchPrev = cur;
        }
      } catch (err) {
        if (s.steps === 0) log('warn', `[DLL-WATCH] leitura inicial falhou: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    let r: { kind?: string; message?: string } | null = null;
    try {
      r = engine.step() as unknown as { kind?: string; message?: string };
    } catch (err) {
      s.stopMessage = err instanceof Error ? err.message : String(err);
      s.finished = true;
      break;
    }
    ring.push(`${(cpu.lastRip ?? 0n).toString(16)} ${cpu.lastMnemonic ?? ''}`);
    if (ring.length > 600) ring.shift();
    s.steps++;
    if (r && r.kind && r.kind !== 'running') {
      s.stopMessage = `${r.kind}: ${r.message ?? ''}`;
      s.finished = true;
      break;
    }
  }
  if (!s.returned && s.stopMessage === undefined && s.steps >= s.maxSteps) {
    s.stopMessage = `step_limit (${s.maxSteps})`;
    s.finished = true;
  }
  if ((Number(cpu.rip & 0xffffffffn) >>> 0) === sentinel) { s.returned = true; s.finished = true; }
  return { done: s.finished, returned: s.returned, steps: s.steps };
}

/** Restaura o contexto salvo, libera a sentinela e fecha com log/resultado. */
export function concluirSessaoDllEntry(s: SessaoDllEntry): DllEntryResult {
  const { cpu, as, log, base, entryVa, reason, ring, sentinel } = s;
  const returned = s.returned;
  const stopMessage = s.stopMessage;
  const steps = s.steps;
  const returnValue = Number(cpu.regs[0] & 0xffffffffn) >>> 0;

  // Restaura o contexto de entrada (a execução principal do exe ainda vai
  // partir do entry point com a pilha/registradores do loader).
  cpu.regs = s.savedRegs;
  cpu.rip = s.savedRip;
  if (s.savedEflags !== undefined) cpu.eflags = s.savedEflags;
  if (typeof cpu.steps === 'number') cpu.steps = s.savedSteps + steps;
  cpu.halted = s.savedHalted;
  cpu.haltReason = s.savedHaltReason;
  if (s.savedFaultsLen >= 0 && Array.isArray(cpu.faults)) cpu.faults.length = s.savedFaultsLen;
  if (!returned && ring.length) {
    log('warn', `[DLL-TRACE] últimas instruções do entry 0x${(entryVa >>> 0).toString(16)} antes da parada:`);
    for (const line of ring.slice(-60)) log('warn', `[DLL-TRACE]   ${line}`);
  }

  // Libera a sentinela (RIP já restaurado — nada mais aponta para ela).
  try { as.virtualFree?.(sentinel, 0, 0x8000); } catch { /* best-effort */ }

  log(returned ? 'info' : 'warn',
    `[DLL] entry 0x${(entryVa >>> 0).toString(16)} (base 0x${(base >>> 0).toString(16)}, reason=${reason}) ` +
    (returned ? `retornou ${returnValue} em ${steps} steps` : `parou: ${stopMessage ?? 'desconhecido'} após ${steps} steps`));
  return { called: true, returned, steps, returnValue, stopMessage };
}

export function chamarDllEntryPoint(
  engine: EmulatorEngine,
  base: number,
  entryVa: number,
  opts: { log?: LogFn; maxSteps?: number; reason?: number } = {},
): DllEntryResult {
  const criado = criarSessaoDllEntry(engine, base, entryVa, opts);
  if (!criado.ok) {
    return { called: false, returned: false, steps: 0, returnValue: null, stopMessage: criado.erro };
  }
  // Teto contido: o entry roda síncrono dentro do install() (no browser, um
  // teto de milhões congelaria o frame e dispararia o watchdog do pai).
  avancarSessaoDllEntry(criado.sessao, Number.POSITIVE_INFINITY);
  return concluirSessaoDllEntry(criado.sessao);
}
