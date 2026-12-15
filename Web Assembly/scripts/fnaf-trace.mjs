#!/usr/bin/env node
/**
 * Ferramenta de trace do harness FNAF: compila a engine (via compile-fnaf.mjs),
 * executa o exe registrando um ring buffer das últimas N instruções
 * (RIP/EIP + mnemonic + bytes + registradores alterados) e, no fault, grava
 * snapshot + pilha + proveniência do VA garbage em docs/fnaf-trace.json.
 *
 * Como captura (sem editar a engine):
 *  - Instala `cpu.hooks.onInstruction` (CpuHooks.onInstruction). ATENÇÃO,
 *    evidência do fonte: só o CPU x86 (engine/cpu/cpu.ts) invoca esse hook;
 *    o CPU x64 (engine/cpu/cpu-x64.ts) NÃO o declara nem o chama (usa o
 *    trace interno logCmd/trace). Como o alvo FNAF é x64, o hook é instalado
 *    mas nunca dispara nele.
 *  - Por isso a execução é dirigida passo a passo com engine.step() (que
 *    despacha HLE internamente e executa 1 instrução do guest) e, após cada
 *    passo, lemos cpu.lastRip/lastEip + cpu.lastMnemonic + diff de
 *    registradores (antes/depois). Funciona nas duas arquiteturas; no x86 o
 *    hook marca a entrada e o diff pós-passo é anexado a ela (sem duplicar).
 *  - Se um passo só despachou HLE (steps inalterado, regs mudaram), grava-se
 *    uma entrada sintética `[HLE]` com o diff, para a proveniência não
 *    atribuir escrita de HLE à instrução guest seguinte. O contador
 *    engine.hleCalls também é amostrado por passo (flag hleDuringStep).
 *
 * Uso:
 *   node scripts/fnaf-trace.mjs [exe] [maxSteps]
 *   node scripts/fnaf-trace.mjs --exe=<caminho> --max-steps=<n> [--ring=300]
 *                               [--tail=30] [--json=<saída>] [--out=<dir>]
 *                               [--compile|--no-compile]
 * Env: FNAF_EXE, FNAF_MAX_STEPS/MAX_STEPS, FNAF_OUT, FNAF_COMPILE=1, FNAF_NO_COMPILE=1
 * Exit: 0 se a engine executou (fault do guest é resultado esperado, gravado
 * no JSON); 1 se uma fase de setup/execução lançou exceção.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { compileEngine, isCompiled, DEFAULT_OUT_DIR, REPO_ROOT } from './compile-fnaf.mjs';

const DEFAULT_EXE = 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game\\FAP N.A.F. ARCADE MODE.exe';
const DEFAULT_MAX_STEPS = 2_000_000;
const DEFAULT_RING = 300;
const DEFAULT_TAIL = 30;
const DEFAULT_JSON = path.join(REPO_ROOT, 'docs', 'fnaf-trace.json');
const MAX_STORED_LOGS = 2000;
const LOG_TAIL_KEEP = 60;

const REG64_NAMES = ['rax', 'rcx', 'rdx', 'rbx', 'rsp', 'rbp', 'rsi', 'rdi',
  'r8', 'r9', 'r10', 'r11', 'r12', 'r13', 'r14', 'r15'];
const REG32_NAMES = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi'];
// apelidos 32/16/8 -> nome canônico 64 (para casar operando de jmp/call rax/eax/ax/al)
const REG_ALIAS = {};
for (const n of REG64_NAMES) {
  const base = n === 'rsi' ? 'esi' : n === 'rdi' ? 'edi' : n;
  REG_ALIAS[n] = n;
  REG_ALIAS['e' + base] = n; // eax..edi, eip->rip tratado à parte
  REG_ALIAS[base.replace(/^e/, '') + 'x'] = n; // (fallback genérico, inofensivo)
}
REG_ALIAS.eip = 'rip'; REG_ALIAS.rip = 'rip';

function parseArgs(argv) {
  const out = {
    exe: process.env.FNAF_EXE || DEFAULT_EXE,
    maxSteps: Number.parseInt(process.env.FNAF_MAX_STEPS || process.env.MAX_STEPS || '', 10) || DEFAULT_MAX_STEPS,
    outDir: process.env.FNAF_OUT || DEFAULT_OUT_DIR,
    ring: DEFAULT_RING,
    tail: DEFAULT_TAIL,
    json: DEFAULT_JSON,
    forceCompile: process.env.FNAF_COMPILE === '1',
    noCompile: process.env.FNAF_NO_COMPILE === '1',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const key = eq >= 0 ? a.slice(0, eq) : a;
    const val = eq >= 0 ? a.slice(eq + 1) : argv[i + 1];
    const take = () => { if (eq < 0) i++; return val; };
    if (key === '--exe') out.exe = take();
    else if (key === '--max-steps' || key === '--steps' || key === '--maxSteps') out.maxSteps = Number.parseInt(take(), 10) || out.maxSteps;
    else if (key === '--out' || key === '--out-dir') out.outDir = take();
    else if (key === '--ring') out.ring = Math.max(1, Number.parseInt(take(), 10) || DEFAULT_RING);
    else if (key === '--tail') out.tail = Math.max(0, Number.parseInt(take(), 10) || 0);
    else if (key === '--json') out.json = take();
    else if (key === '--compile' || key === '--force-compile') out.forceCompile = true;
    else if (key === '--no-compile') out.noCompile = true;
    else if (a.startsWith('--')) throw new Error(`arg desconhecido: ${a}`);
    else if (/^\d+$/.test(a)) out.maxSteps = Number.parseInt(a, 10);
    else out.exe = a;
  }
  return out;
}

/** bigint/number -> '0x...' (16 dígitos se >32 bits, senão 8). */
function hex(v) {
  let b;
  try { b = typeof v === 'bigint' ? v : BigInt(v); } catch { return String(v); }
  const neg = b < 0n;
  if (neg) b = -b;
  const s = b.toString(16).toUpperCase();
  return '0x' + (b > 0xffffffffn ? s.padStart(16, '0') : s.padStart(8, '0'));
}
function low32(v) {
  try { return Number((typeof v === 'bigint' ? v : BigInt(v)) & 0xffffffffn) >>> 0; }
  catch { return NaN; }
}
function bytesHex(bytes) {
  if (!Array.isArray(bytes) || !bytes.length) return '';
  return bytes.slice(0, 15).map((b) => (b & 0xff).toString(16).padStart(2, '0')).join('');
}
function safeStringify(v) {
  try { return JSON.stringify(v, (_k, val) => (typeof val === 'bigint' ? `0x${val.toString(16)}n` : val), 2); }
  catch { return String(v); }
}

/** Lê registradores+RIP da CPU (x64: bigint[16]+rip; x86: Uint32Array[8]+eip) -> {names, values:bigint[], rip:bigint}. */
function readRegs(cpu) {
  const regs = cpu?.regs;
  if (Array.isArray(regs) && regs.length && typeof regs[0] === 'bigint') {
    return {
      names: REG64_NAMES.slice(0, regs.length),
      values: regs.map((v) => v & 0xffffffffffffffffn),
      rip: typeof cpu.rip === 'bigint' ? cpu.rip : BigInt(low32(cpu.rip ?? 0) || 0),
    };
  }
  if (regs && typeof regs.length === 'number') {
    const values = [];
    for (let i = 0; i < regs.length; i++) values.push(BigInt(regs[i] >>> 0));
    return { names: REG32_NAMES.slice(0, regs.length), values, rip: BigInt(cpu.eip >>> 0) };
  }
  return { names: [], values: [], rip: 0n };
}

function diffRegs(prev, curr) {
  const changed = [];
  const n = Math.min(prev.values.length, curr.values.length);
  for (let i = 0; i < n; i++) {
    if (prev.values[i] !== curr.values[i]) {
      changed.push({ reg: curr.names[i], from: hex(prev.values[i]), to: hex(curr.values[i]) });
    }
  }
  if (prev.rip !== curr.rip) changed.push({ reg: 'rip', from: hex(prev.rip), to: hex(curr.rip) });
  return changed;
}

/** Dump da pilha (rsp..rsp+slots*size) via AddressSpace; slot ilegível vira null+erro. */
function dumpStack(mem, rspBig, opSize, slots = 32) {
  const out = [];
  const base = low32(rspBig);
  if (!mem || !Number.isFinite(base)) return out;
  for (let i = 0; i < slots; i++) {
    const va = (base + i * opSize) >>> 0;
    let value = null; let err = null;
    try {
      value = opSize === 8
        ? hex(BigInt(mem.readU32(va) >>> 0) | (BigInt(mem.readU32((va + 4) >>> 0) >>> 0) << 32n))
        : hex(mem.readU32(va) >>> 0);
    } catch (e) { err = e instanceof Error ? e.message : String(e); }
    out.push({ offset: i * opSize, va: hex(BigInt(va)), value, ...(err ? { error: err } : {}) });
  }
  return out;
}

class Ring {
  constructor(cap) { this.cap = cap; this.items = []; }
  push(item) { this.items.push(item); if (this.items.length > this.cap) this.items.shift(); }
  last() { return this.items[this.items.length - 1]; }
  toArray() { return this.items.slice(); }
}

/** Últimas escritas (no ring) cujo valor final == garbage (full ou low32), varrendo de trás p/ frente. */
function findLastWrites(ring, garbageLow32, garbageFullHex) {
  const hits = [];
  for (let i = ring.length - 1; i >= 0 && hits.length < 5; i--) {
    const e = ring[i];
    for (const c of e.regsChanged ?? []) {
      if (c.reg === 'rip') continue;
      const toLow = low32(BigInt(c.to));
      if (toLow === garbageLow32 || c.to === garbageFullHex) {
        hits.push({ reg: c.reg, from: c.from, to: c.to, seq: e.seq, rip: e.rip, mnemonic: e.mnemonic, via: e.via });
        break; // um hit por entrada
      }
    }
  }
  return hits;
}

function firstToken(mnemonic) { return String(mnemonic ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? ''; }
function operandText(mnemonic) {
  const parts = String(mnemonic ?? '').trim().split(/\s+/);
  return parts.length > 1 ? parts.slice(1).join(' ') : '';
}

/**
 * Monta a proveniência do VA garbage a partir do ring:
 *  - quem segurava o valor no fault (registradores iguais ao garbage);
 *  - última instrução de transferência de controle antes do fault e, se o
 *    operando é registrador, a última escrita nesse registrador;
 *  - últimas escritas de registrador para o valor garbage;
 *  - escritas em memória com esse valor (cpu.memoryCommandLog, x64).
 */
function analyzeProvenance({ ring, cpu, snapshotNative, stopReason, garbageVa }) {
  const garbageFull = garbageVa !== null ? hex(garbageVa) : null;
  const garbageLow = garbageVa !== null ? low32(garbageVa) : NaN;
  const cur = readRegs(cpu);
  const holders = [];
  cur.names.forEach((name, i) => {
    const v = cur.values[i];
    if (v === garbageVa) holders.push({ reg: name, value: hex(v), match: 'full64' });
    else if (low32(v) === garbageLow) holders.push({ reg: name, value: hex(v), match: 'low32' });
  });

  const entries = ring.toArray();
  // ignora marcador de fault sintético ao procurar transferência/instrução real
  const real = entries.filter((e) => e.via !== 'fault');
  const isCtrl = (e) => /^(jmp|call|ret|j[a-z]+|loop|loopz|loopnz|jecxz|jrcxz)$/.test(firstToken(e.mnemonic));
  let ctrlIdx = -1;
  for (let i = real.length - 1; i >= 0; i--) if (isCtrl(real[i])) { ctrlIdx = i; break; }
  const ctrl = ctrlIdx >= 0 ? real[ctrlIdx] : null;
  const ctrlOperand = ctrl ? operandText(ctrl.mnemonic) : '';
  const ctrlTargetHex = ctrlOperand.match(/0x[0-9a-fA-F]+/)?.[0] ?? null;
  const ctrlTargetIsGarbage = !!(ctrl && ctrlTargetHex && low32(BigInt(ctrlTargetHex)) === garbageLow);
  const ctrlOperandRegRaw = ctrlOperand.replace(/[\[\]]/g, '').split(/[,\s]+/)[0]?.toLowerCase() ?? '';
  const ctrlOperandReg = REG_ALIAS[ctrlOperandRegRaw] ?? null;

  const lastWritesByReg = (regName, wantLow32) => {
    for (let i = real.length - 1; i >= 0; i--) {
      const e = real[i];
      const hit = (e.regsChanged ?? []).find((c) => c.reg === regName && (wantLow32 === null || low32(BigInt(c.to)) === wantLow32));
      if (hit) return { reg: regName, from: hit.from, to: hit.to, seq: e.seq, rip: e.rip, mnemonic: e.mnemonic, via: e.via };
    }
    return null;
  };

  const garbageWrites = Number.isFinite(garbageLow) ? findLastWrites(real, garbageLow, garbageFull) : [];
  const ctrlRegWrite = ctrlOperandReg ? lastWritesByReg(ctrlOperandReg, null) : null;

  const memWrites = [];
  const memLog = Array.isArray(cpu?.memoryCommandLog) ? cpu.memoryCommandLog : [];
  for (let i = memLog.length - 1; i >= 0 && memWrites.length < 5; i--) {
    const m = memLog[i];
    if (Number.isFinite(garbageLow) && m.value !== undefined && low32(m.value) === garbageLow) {
      memWrites.push({ rip: hex(m.rip), op: m.op, addr: hex(m.addr), size: m.size, value: hex(m.value) });
    }
  }

  const summaryPt = [];
  summaryPt.push(`VA garbage do fault: ${garbageFull ?? 'NÃO OBSERVADO'} (low32=${Number.isFinite(garbageLow) ? hex(BigInt(garbageLow)) : 'NÃO OBSERVADO'})`);
  if (holders.length) {
    summaryPt.push(`Registradores com esse valor no fault: ${holders.map((h) => `${h.reg}=${h.value} (${h.match})`).join(', ')}`);
  } else {
    summaryPt.push('Nenhum registrador (full/low32) segurava o VA garbage no fault — candidato: valor veio da pilha (ret) ou de memória.');
  }
  summaryPt.push(ctrl
    ? `Última transferência de controle antes do fault: #${ctrl.seq} ${ctrl.rip} ${ctrl.mnemonic}${ctrlTargetIsGarbage ? '  <-- alvo É o VA garbage' : ''}`
    : 'Nenhuma transferência de controle (jmp/call/ret/jcc) no ring antes do fault (NÃO OBSERVADO).');
  if (ctrlOperandReg && ctrlRegWrite) {
    summaryPt.push(`Operando da transferência é registrador (${ctrlOperandReg}); última escrita nele: #${ctrlRegWrite.seq} ${ctrlRegWrite.rip} ${ctrlRegWrite.mnemonic} (${ctrlRegWrite.reg}: ${ctrlRegWrite.from} -> ${ctrlRegWrite.to})`);
  } else if (ctrlOperandReg) {
    summaryPt.push(`Operando da transferência é registrador (${ctrlOperandReg}), mas nenhuma escrita a ele foi vista no ring (veio de antes da janela ou de HLE).`);
  }
  if (garbageWrites.length) {
    summaryPt.push(`Últimas escritas de registrador para o valor garbage: ${garbageWrites.map((w) => `#${w.seq} ${w.rip} ${w.mnemonic} (${w.reg}: ${w.from} -> ${w.to})`).join(' | ')}`);
  } else {
    summaryPt.push('Nenhuma escrita de registrador para o valor garbage dentro do ring (pode ter vindo de HLE, de memória ou de antes da janela de 300).');
  }
  if (memWrites.length) {
    summaryPt.push(`Escritas em memória com o valor garbage (memoryCommandLog): ${memWrites.map((w) => `${w.rip} ${w.op} [${w.addr}]=${w.value}`).join(' | ')}`);
  }
  const lastReal = real[real.length - 1];
  if (lastReal) summaryPt.push(`Última instrução executada antes do fault: #${lastReal.seq} ${lastReal.rip} ${lastReal.mnemonic} (bytes=${lastReal.bytes || '?'})`);

  return {
    garbageVa: garbageFull,
    holders,
    lastControlTransfer: ctrl ? { seq: ctrl.seq, rip: ctrl.rip, mnemonic: ctrl.mnemonic, operand: ctrlOperand, operandReg: ctrlOperandReg, targetHex: ctrlTargetHex, targetIsGarbage: ctrlTargetIsGarbage } : null,
    controlRegLastWrite: ctrlRegWrite,
    garbageRegWrites: garbageWrites,
    garbageMemWrites: memWrites,
    lastExecuted: lastReal ? { seq: lastReal.seq, rip: lastReal.rip, mnemonic: lastReal.mnemonic, bytes: lastReal.bytes } : null,
    snapshotNativeAtFault: snapshotNative ?? null,
    summaryPt,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  console.log('[fnaf-trace] exe      :', opts.exe);
  console.log('[fnaf-trace] maxSteps :', opts.maxSteps);
  console.log('[fnaf-trace] ring     :', opts.ring, '| json:', opts.json);

  const logs = [];
  const logTail = [];
  let totalLogs = 0;
  const onLog = (level, message) => {
    totalLogs++;
    const entry = { level, message: String(message) };
    if (logs.length < MAX_STORED_LOGS) logs.push(entry);
    logTail.push(entry);
    if (logTail.length > LOG_TAIL_KEEP) logTail.shift();
  };

  let engine = null;
  let runtime = null;
  let stopReason = null;
  let phaseError = null;
  let loadMs = null;
  let runMs = null;
  let exeBytes = 0;
  let hookFiredCount = 0;
  let hookAvailable = null; // null=desconhecido, true=disparou, false=nunca disparou
  const ring = new Ring(opts.ring);
  let seq = 0;
  const nextSeq = () => ++seq;

  const phases = [];
  try {
    phases.push('compile');
    if (!opts.noCompile || opts.forceCompile) {
      const r = compileEngine({ outDir: opts.outDir, force: opts.forceCompile });
      console.log(r.compiled ? '[fnaf-trace] compilação: feita (fonte nova ou --compile).' : '[fnaf-trace] compilação: reutilizada (já atual; --compile força).');
    } else if (!isCompiled(opts.outDir)) {
      throw new Error(`engine não compilada em ${opts.outDir} e --no-compile foi dado; rode scripts/compile-fnaf.mjs`);
    }

    phases.push('import');
    const requireCjs = createRequire(import.meta.url);
    const { EmulatorEngine } = requireCjs(path.join(opts.outDir, 'engine', 'emulator.js'));
    const { Win32Runtime } = requireCjs(path.join(opts.outDir, 'engine', 'win32', 'runtime.js'));
    if (typeof EmulatorEngine !== 'function' || typeof Win32Runtime !== 'function') {
      throw new Error('imports compilados não expõem EmulatorEngine/Win32Runtime como construtores');
    }

    phases.push('read');
    const buf = fs.readFileSync(opts.exe);
    exeBytes = buf.byteLength;
    const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

    phases.push('construct');
    engine = new EmulatorEngine({ maxStepsPerRun: opts.maxSteps });
    engine.onLog(onLog);
    runtime = new Win32Runtime(engine, { log: onLog });

    phases.push('loadPE');
    let t = performance.now();
    engine.loadPE(arrayBuffer, path.basename(opts.exe));
    loadMs = Math.round(performance.now() - t);

    phases.push('mount');
    try {
      const exeDir = path.dirname(opts.exe);
      const mfiles = [];
      for (const nome of ['UnityPlayer.dll', 'GameAssembly.dll', 'baselib.dll']) {
        const p = path.join(exeDir, nome);
        if (fs.existsSync(p)) mfiles.push({ name: nome, data: new Uint8Array(fs.readFileSync(p)) });
      }
      try {
        const dataDirName = fs.readdirSync(exeDir).find((n) => /_Data$/i.test(n));
        if (dataDirName) {
          const dataDir = path.join(exeDir, dataDirName);
          let total = 0;
          for (const ent of fs.readdirSync(dataDir, { recursive: true })) {
            const rel = String(ent);
            const p = path.join(dataDir, rel);
            try {
              const st = fs.statSync(p);
              if (!st.isFile() || st.size > 16 * 1024 * 1024 || total > 256 * 1024 * 1024) continue;
              mfiles.push({ name: `${dataDirName}/${rel.replaceAll('\\', '/')}`, data: new Uint8Array(fs.readFileSync(p)) });
              total += st.size;
            } catch { /* ignora */ }
          }
        }
      } catch { /* segue sem _Data */ }
      if (mfiles.length) runtime.mountFiles(mfiles, path.basename(opts.exe));
    } catch { /* segue sem montar */ }

    phases.push('install');
    runtime.install();

    const cpu = engine.cpu;
    if (!cpu) throw new Error('engine.cpu nulo após loadPE');
    if (!cpu.hooks || typeof cpu.hooks !== 'object') cpu.hooks = {};

    phases.push('hooks');
    const prevOnInstruction = cpu.hooks.onInstruction;
    // CpuHooks.onInstruction: só o CPU x86 o invoca (ver cabeçalho). Instalamos
    // mesmo assim: no x86 ele registra via:'hook'; no x64 fica inerte e a
    // captura vem do poll pós-engine.step().
    cpu.hooks.onInstruction = (eip, bytes, mnemonic /*, cpuArg */) => {
      hookFiredCount++;
      hookAvailable = true;
      ring.push({
        seq: nextSeq(),
        via: 'hook',
        step: typeof cpu.steps === 'number' ? cpu.steps : null,
        rip: hex(BigInt(eip >>> 0)),
        mnemonic: String(mnemonic ?? ''),
        bytes: bytesHex(Array.isArray(bytes) ? bytes : []),
        regsChanged: [], // preenchido pelo diff pós-passo (step driver)
        hleDuringStep: 0,
      });
    };
    if (prevOnInstruction && prevOnInstruction !== cpu.hooks.onInstruction) {
      console.log('[fnaf-trace] hook onInstruction anterior substituído (nenhum era esperado após loadPE).');
    }

    phases.push('run');
    t = performance.now();
    const maxIterations = opts.maxSteps * 4 + 4096;
    let iterations = 0;
    let prevRegs = readRegs(cpu);
    const stepsOf = () => (typeof cpu.steps === 'number' ? cpu.steps : 0);
    while (iterations < maxIterations) {
      const stepsBefore = stepsOf();
      const hleBefore = typeof engine.hleCalls === 'number' ? engine.hleCalls : 0;
      const hookBefore = hookFiredCount;
      let reason;
      try {
        reason = engine.step();
      } catch (e) {
        reason = { kind: 'error', message: e instanceof Error ? e.message : String(e), eip: low32(prevRegs.rip) };
      }
      iterations++;
      const currRegs = readRegs(cpu);
      const changed = diffRegs(prevRegs, currRegs);
      const hleDelta = (typeof engine.hleCalls === 'number' ? engine.hleCalls : 0) - hleBefore;
      const hookFiredNow = hookFiredCount > hookBefore;
      const guestExecuted = stepsOf() > stepsBefore;
      const isFaultStep = reason && reason.kind !== 'running';

      if (hookFiredNow) {
        const last = ring.last();
        if (last && last.via === 'hook') { last.regsChanged = changed; last.hleDuringStep = hleDelta; }
      } else if (guestExecuted) {
        const isX64 = Array.isArray(cpu.regs) && typeof cpu.regs[0] === 'bigint';
        const lastRip = isX64 ? cpu.lastRip : BigInt(cpu.lastEip ?? 0);
        ring.push({
          seq: nextSeq(),
          via: 'poll',
          step: stepsOf(),
          rip: hex(typeof lastRip === 'bigint' ? lastRip : BigInt(lastRip ?? 0)),
          mnemonic: String(cpu.lastMnemonic ?? ''),
          bytes: bytesHex(Array.isArray(cpu.lastBytes) ? cpu.lastBytes : []),
          regsChanged: changed,
          hleDuringStep: hleDelta,
        });
      } else if (changed.length && !isFaultStep) {
        // Só HLE mexeu nos registradores neste passo (ou ret HLE adiado).
        ring.push({
          seq: nextSeq(),
          via: 'hle',
          step: stepsOf(),
          rip: hex(currRegs.rip),
          mnemonic: `[HLE] registradores alterados sem instrução guest (hleDuringStep=${hleDelta})`,
          bytes: '',
          regsChanged: changed,
          hleDuringStep: hleDelta,
        });
      }

      if (isFaultStep) {
        // Marcador explícito do ponto do fault (fetch falhou / CPU parou aqui).
        const faultRip = reason.rip ?? reason.eip;
        ring.push({
          seq: nextSeq(),
          via: 'fault',
          step: stepsOf(),
          rip: hex(typeof faultRip === 'bigint' ? faultRip : BigInt(faultRip ?? low32(currRegs.rip) ?? 0)),
          mnemonic: `<fault ${reason.kind}${reason.faultKind ? ':' + reason.faultKind : ''}> ${reason.message ?? ''}`.trim(),
          bytes: bytesHex(Array.isArray(cpu.lastBytes) ? cpu.lastBytes : []),
          regsChanged: changed,
          hleDuringStep: hleDelta,
        });
      }
      prevRegs = currRegs;
      if (isFaultStep) { stopReason = reason; break; }
    }
    if (!stopReason) stopReason = { kind: 'step_limit', message: `teto de iterações (${maxIterations}) sem parada` };
    runMs = Math.round(performance.now() - t);
    if (hookAvailable === null) hookAvailable = false;
  } catch (err) {
    phaseError = { phase: phases[phases.length - 1] ?? 'setup', err };
    if (hookAvailable === null) hookAvailable = false;
  }

  // ---- snapshot/pilha/proveniência no ponto de parada ----
  const cpu = engine?.cpu ?? null;
  let snapshot = null;
  let snapshotNative = null;
  try { snapshot = engine?.getSnapshot?.() ?? null; } catch { snapshot = null; }
  try { snapshotNative = cpu?.snapshot?.() ?? null; } catch { snapshotNative = null; }
  let faults = [];
  try { faults = engine?.getFaults?.() ?? []; } catch { faults = []; }
  if (!Array.isArray(faults)) faults = [];

  const faultMessage = String(stopReason?.message ?? faults[0]?.message ?? '');
  const faultVaMatch = faultMessage.match(/VA\s*=\s*(0x[0-9a-fA-F]+)/i) ?? faultMessage.match(/(0x[0-9a-fA-F]{6,})/);
  let garbageVa = null;
  if (faultVaMatch) { try { garbageVa = BigInt(faultVaMatch[1]); } catch { garbageVa = null; } }
  if (garbageVa === null) {
    const eipLike = stopReason?.rip ?? stopReason?.eip ?? snapshot?.eip;
    if (eipLike !== undefined && eipLike !== null) { try { garbageVa = BigInt(eipLike); } catch { garbageVa = null; } }
  }

  const curRegs = cpu ? readRegs(cpu) : { names: [], values: [], rip: 0n };
  const opSize = engine?.arch === 'x64' ? 8 : 4;
  const rspIdx = curRegs.names.indexOf(opSize === 8 ? 'rsp' : 'esp');
  const rspVal = rspIdx >= 0 ? curRegs.values[rspIdx] : null;
  const mem = engine?.addressSpace ?? cpu?.mem ?? null;
  const stackDump = rspVal !== null ? dumpStack(mem, rspVal, opSize, 32) : [];

  const provenance = cpu
    ? analyzeProvenance({ ring, cpu, snapshotNative, stopReason, garbageVa })
    : null;

  const ringArr = ring.toArray();
  const last30 = ringArr.slice(-Math.max(0, opts.tail));
  const steps = snapshot?.steps ?? (cpu && typeof cpu.steps === 'number' ? cpu.steps : null);

  const report = {
    generatedAt: new Date().toISOString(),
    target: opts.exe,
    exeBytes,
    arch: engine?.arch ?? 'NÃO OBSERVADO',
    ringSize: opts.ring,
    ringCount: ringArr.length,
    hookOnInstruction: {
      installed: true,
      fired: hookAvailable === true,
      firedCount: hookFiredCount,
      note: 'Só o CPU x86 invoca CpuHooks.onInstruction; no x64 a captura é por poll pós-engine.step() (lastRip/lastMnemonic/diff).',
    },
    stopReason: stopReason ?? null,
    steps,
    snapshot,
    snapshotNative,
    faults: faults.slice(0, 10),
    stack: { rsp: rspVal !== null ? hex(rspVal) : null, opSize, slots: stackDump },
    provenance,
    lastInstructions: last30,
    ring: ringArr,
    recentLogs: logTail,
    totalLogs,
    loadMs,
    runMs,
    phaseError: phaseError ? { phase: phaseError.phase, error: phaseError.err instanceof Error ? `${phaseError.err.name}: ${phaseError.err.message}` : String(phaseError.err) } : null,
  };

  let jsonError = null;
  try {
    fs.mkdirSync(path.dirname(opts.json), { recursive: true });
    fs.writeFileSync(opts.json, safeStringify(report) + '\n');
  } catch (e) {
    jsonError = e;
  }

  // ---- relatório no console (PT-BR) ----
  const line = (s = '') => console.log(s);
  line('');
  line('=== FNAF TRACE ===');
  line(`arch       : ${report.arch}`);
  line(`stopReason : ${stopReason ? `${stopReason.kind}${stopReason.faultKind ? '(' + stopReason.faultKind + ')' : ''} @ ${hex(BigInt(stopReason.rip ?? stopReason.eip ?? 0))}: ${stopReason.message ?? ''}` : 'NÃO OBSERVADO'}`);
  line(`steps      : ${steps}`);
  line(`hook onInstruction disparou? ${hookAvailable} (count=${hookFiredCount})${engine?.arch === 'x64' ? ' — esperado: NÃO (x64 não invoca o hook; captura por poll)' : ''}`);
  line(`snapshot   : ${safeStringify(snapshot)}`);
  if (phaseError) line(`ERRO fase=${phaseError.phase}: ${phaseError.err instanceof Error ? `${phaseError.err.name}: ${phaseError.err.message}` : String(phaseError.err)}`);
  if (jsonError) line(`ERRO ao gravar JSON: ${jsonError instanceof Error ? jsonError.message : String(jsonError)}`);
  line('');
  line(`--- últimas ${last30.length} instruções (ring=${ringArr.length}/${opts.ring}) ---`);
  if (!last30.length) line('(ring vazio — nenhuma instrução capturada)');
  for (const e of last30) {
    const ch = (e.regsChanged ?? []).length
      ? '  | ' + e.regsChanged.map((c) => `${c.reg}: ${c.from} -> ${c.to}`).join(', ')
      : '';
    const hle = e.hleDuringStep ? `  (+${e.hleDuringStep} HLE no passo)` : '';
    line(`#${e.seq} [${e.via}] ${e.rip}  ${e.mnemonic}${e.bytes ? `  ; ${e.bytes}` : ''}${ch}${hle}`);
  }
  line('');
  line('--- pilha no fault (rsp) ---');
  line(`rsp=${report.stack.rsp ?? 'NÃO OBSERVADO'}`);
  for (const s of stackDump.slice(0, 16)) line(`  [${s.va}] (+0x${s.offset.toString(16)}) = ${s.value ?? `<erro: ${s.error ?? '?'}>`}`);
  line('');
  line('--- proveniência do VA garbage ---');
  if (provenance) for (const sLine of provenance.summaryPt) line(`  ${sLine}`);
  else line('  NÃO OBSERVADO (CPU não inicializada)');
  line('');
  line(`trace completo (${ringArr.length} entradas, snapshot, pilha, proveniência): ${opts.json}`);

  return phaseError ? 1 : 0;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  // exit explícito: timers/handles da engine seguram o event loop (como run-fnaf.mjs).
  try {
    process.exit(await main());
  } catch (err) {
    console.error(`[fnaf-trace] FALHOU antes do relatório: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`);
    process.exit(1);
  }
}
