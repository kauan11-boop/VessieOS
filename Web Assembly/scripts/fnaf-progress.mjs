#!/usr/bin/env node
// Diagnóstico de progresso: roda o guest em fatias de engine.run() e imprime,
// a cada fatia, steps acumulados, reason, RIP/mnemonic e o HLE mais recente.
// Termina por orçamento de tempo interno (arg1 segundos, default 150) ou cap
// de steps (arg2, default 20M). Uso:
//   node "Web Assembly/scripts/fnaf-progress.mjs" [budgetSec] [maxSteps]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine } from './compile-fnaf.mjs';

const EXE = process.env.FNAF_EXE || 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game\\FAP N.A.F. ARCADE MODE.exe';
const BUDGET_MS = Number(process.argv[2] || 150) * 1000;
const MAX_STEPS = Number(process.argv[3] || 20000000);
const SLICE = Number(process.argv[4] || 250000);
const TRACE_FROM = Number(process.argv[5] || 2990000);
const PROGRESS_LOG = 'C:\\Users\\kauat\\AppData\\Local\\Temp\\opencode\\fnaf-progress.log';
try { fs.writeFileSync(PROGRESS_LOG, ''); } catch { /* */ }
const plog = (s) => { console.log(s); try { fs.appendFileSync(PROGRESS_LOG, s + '\n'); } catch { /* */ } };

compileEngine({ force: false });
const req = createRequire(import.meta.url);
const outDir = process.env.FNAF_OUT || 'C:\\Users\\kauat\\AppData\\Local\\Temp\\opencode\\fnaf-out';
const { EmulatorEngine } = req(path.join(outDir, 'engine', 'emulator.js'));
const { Win32Runtime } = req(path.join(outDir, 'engine', 'win32', 'runtime.js'));

const hleCounts = new Map();
const lastLogs = [];
let lastHle = '';
let logTotal = 0;
const onLog = (level, msg) => {
  const s = String(msg);
  if (process.env.FNAF_INSTALL_LOG === '1' && !globalThis.__fnafInstalled) {
    try { fs.appendFileSync(PROGRESS_LOG, `[install] [${level}] ${s}\n`); } catch { /* */ }
  }
  lastLogs.push(`[${level}] ${s}`);
  if (lastLogs.length > 40) lastLogs.shift();
  const passoAtual = globalThis.__fnafEngine?.cpu?.steps ?? 0;
  if (passoAtual > 93800000 || level === 'warn' || level === 'error' || /LOADLIBRARY|DLL\]|DLL-TRACE|THREAD-SCHEDULER|THREADPOOL|VirtualAlloc falhou|UNITY\]|ExitProcess|CreateWindow|D3D11|Present|CreateFile|ReadFile|metadata|il2cpp|GetProcAddress|FindFirst|FindNext|GetFileAttributes|globalgame/.test(s)) {
    try { fs.appendFileSync(PROGRESS_LOG, `[log] ${s}\n`); } catch { /* */ }
  }
  const m = s.match(/\[HLE\] ([A-Z0-9_.-]+![A-Za-z0-9_]+)/i);
  if (m) {
    lastHle = m[1];
    hleCounts.set(m[1], (hleCounts.get(m[1]) || 0) + 1);
    try {
      const c = globalThis.__fnafEngine?.cpu;
      if (c && (c.steps ?? 0) >= TRACE_FROM) fs.appendFileSync(PROGRESS_LOG, `[trace-hle] steps=${c.steps} rip=0x${(c.rip ?? 0n).toString(16)} hle=${m[1]}\n`);
    } catch { /* diagnóstico */ }
  }
  if (++logTotal % 20000 === 0) {
    try {
      const c = engine.cpu;
      plog(`[progress-hb] logs=${logTotal} t=${((Date.now() - t0) / 1000).toFixed(1)}s steps=${c?.steps} rip=0x${(c?.rip ?? 0n).toString(16)} last=${c?.lastMnemonic ?? ''} hle=${lastHle}`);
    } catch { /* heartbeat é diagnóstico */ }
  }
};

const t0 = Date.now();
const engine = new EmulatorEngine({ maxStepsPerRun: SLICE });
engine.onLog(onLog);
const runtime = new Win32Runtime(engine, { log: onLog });
const buf = fs.readFileSync(EXE);
engine.loadPE(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), path.basename(EXE));
const dir = path.dirname(EXE);
const files = [];
for (const nome of ['UnityPlayer.dll', 'GameAssembly.dll', 'baselib.dll']) {
  const p = path.join(dir, nome);
  if (fs.existsSync(p)) files.push({ name: nome, data: new Uint8Array(fs.readFileSync(p)) });
}
try {
  const dataDirName = fs.readdirSync(dir).find((n) => /_Data$/i.test(n));
  if (dataDirName) {
    const dataDir = path.join(dir, dataDirName);
    let total = 0;
    for (const ent of fs.readdirSync(dataDir, { recursive: true })) {
      const rel = String(ent);
      const p = path.join(dataDir, rel);
      try {
        const st = fs.statSync(p);
        if (!st.isFile() || st.size > 16 * 1024 * 1024 || total > 256 * 1024 * 1024) continue;
        files.push({ name: `${dataDirName}/${rel.replaceAll('\\', '/')}`, data: new Uint8Array(fs.readFileSync(p)) });
        total += st.size;
      } catch { /* ignora */ }
    }
  }
} catch { /* sem _Data */ }
// Watchpoint diagnóstico: writes/reads no singleton BSS 0x81AE5A10 (tabela de
// displays do UnityPlayer) — quem escreve table[0] e quando o getter lê.
try {
  const as = engine.addressSpace;
  const WATCH_VA = 0x81AE5A10;
  let watchReads = 0;
  const note = (kind, extra) => {
    try { fs.appendFileSync(PROGRESS_LOG, `[watch] ${kind} steps=${engine.cpu?.steps} rip=0x${engine.cpu?.rip?.toString(16)} ${extra}\n`); } catch { /* */ }
  };
  const WATCH2 = WATCH_VA + 0xC0; // primeiro campo do ctorInit (0x8028A389)
  let watchWrites = 0;
  const inRange = (addr) => { const a = addr >>> 0; return a >= WATCH_VA && a < WATCH_VA + 0x100; };
  const retAddr = () => {
    try {
      const rsp = Number(engine.cpu?.regs?.[4] ?? 0n);
      return rsp ? ` ret=0x${as.readU64(rsp).toString(16)}` : '';
    } catch { return ''; }
  };
  const WATCH_REGS = [0x81ae5be8, 0x81b37288, 0x81a93258];
  let regWrites = 0;
  const origW32 = as.writeU32.bind(as);
  as.writeU32 = (a, v) => {
    if (WATCH_REGS.includes(a >>> 0) && regWrites < 40) { regWrites++; note('w32[reg]', `addr=0x${(a >>> 0).toString(16)} val=0x${(v >>> 0).toString(16)}${retAddr()}`); }
    else if (inRange(a) && watchWrites < 80) { watchWrites++; note('w32[tab]', `slot=${((a >>> 0) - WATCH_VA) / 8} addr=0x${(a >>> 0).toString(16)} val=0x${(v >>> 0).toString(16)}${retAddr()}`); }
    return origW32(a, v);
  };
  if (typeof as.writeU64 === 'function') {
    const origW64 = as.writeU64.bind(as);
    as.writeU64 = (a, v) => {
      if (WATCH_REGS.includes(a >>> 0) && regWrites < 40) { regWrites++; note('w64[reg]', `addr=0x${(a >>> 0).toString(16)} val=0x${v.toString(16)}${retAddr()}`); }
      else if ((a >>> 0) === WATCH2) note('w64[tab+C0]', `val=0x${v.toString(16)}`);
      else if (inRange(a) && watchWrites < 80) { watchWrites++; note('w64[tab]', `slot=${((a >>> 0) - WATCH_VA) / 8} addr=0x${(a >>> 0).toString(16)} val=0x${v.toString(16)}${retAddr()}`); }
      return origW64(a, v);
    };
  }
  if (typeof as.writeBytes === 'function') {
    const origWB = as.writeBytes.bind(as);
    as.writeBytes = (a, data) => {
      const base = a >>> 0;
      if (base <= WATCH_VA && WATCH_VA < base + data.length) note('wbytes', `addr=0x${base.toString(16)} len=${data.length} off=${WATCH_VA - base}`);
      return origWB(a, data);
    };
  }
  if (typeof as.readU64 === 'function') {
    const origR64 = as.readU64.bind(as);
    const NAME_PTR_VA = 0x81a93258;
    let nameReads = 0;
    as.readU64 = (a) => {
      const v = origR64(a);
      if ((a >>> 0) === WATCH_VA && watchReads < 30) { watchReads++; note('r64', `#${watchReads} val=0x${v.toString(16)}`); }
      else if ((a >>> 0) === NAME_PTR_VA && nameReads < 12 && (engine.cpu?.steps ?? 0) > 93000000) {
        nameReads++;
        let s = '';
        try {
          const p = Number(v & 0xffffffffn);
          if (p > 0x10000) s = as.readCString(p, 96);
        } catch { /* nome ilegitível */ }
        note('r64[nameptr]', `#${nameReads} ptr=0x${v.toString(16)} nome="${s}"`);
      }
      return v;
    };
  }
  // Entrada do parse de nome (0x80685C50): captura nome+len dos args (rdx=&{ptr,len}).
  if (typeof as.readU8 === 'function') {
    const origR8 = as.readU8.bind(as);
    let parseHits = 0;
    const execHits = new Map();
    as.readU8 = (a) => {
      const aa = a >>> 0;
      if (aa === 0x804b33b6 || aa === 0x804b47b0 || aa === 0x80689630) {
        const n = (execHits.get(aa) ?? 0) + 1;
        execHits.set(aa, n);
        if (n <= 6) note('exec', `addr=0x${aa.toString(16)} hit#${n}`);
      }
      if ((a >>> 0) === 0x80685c50 && parseHits < 24 && (engine.cpu?.steps ?? 0) > 90000000) {
        parseHits++;
        try {
          const regs = engine.cpu?.regs;
          const rdx = regs?.[2] ?? 0n;
          const r8 = regs?.[8] ?? 0n;
          const hdr = as.readBytes(Number(rdx & 0xffffffffn), 16);
          const dv = new DataView(hdr.buffer, hdr.byteOffset, 16);
          const p = Number(dv.getBigUint64(0, true) & 0xffffffffn);
          const len = Number(dv.getBigUint64(8, true) & 0xffffffffn);
          const nome = p > 0x10000 && len > 0 && len < 512 ? new TextDecoder().decode(as.readBytes(p, len)) : '';
          note('parse', `#${parseHits} rdx=0x${rdx.toString(16)} r8(index+1)=${r8.toString()} len=${len} nome="${nome}"`);
        } catch (e) { note('parse', `#${parseHits} (erro ${e instanceof Error ? e.message : String(e)})`); }
      }
      return origR8(a);
    };
  }
  plog('[progress] watchpoint 0x81AE5A10 armado');
} catch (e) {
  plog(`[progress] watchpoint falhou: ${e instanceof Error ? e.message : String(e)}`);
}
runtime.mountFiles(files, path.basename(EXE));
plog(`[progress] montado (${files.length} arq.) em ${((Date.now() - t0) / 1000).toFixed(1)}s; instalando runtime (DllMain incluso)…`);
runtime.install();
globalThis.__fnafInstalled = true;
const cpu = engine.cpu;
globalThis.__fnafEngine = engine;
plog(`[progress] install concluído em ${((Date.now() - t0) / 1000).toFixed(1)}s steps=${cpu?.steps}`);

let stop = null;
let slices = 0;
while (Date.now() - t0 < BUDGET_MS && (cpu?.steps ?? 0) < MAX_STEPS) {
  if ((cpu?.steps ?? 0) >= TRACE_FROM) {
    const fd = fs.openSync(PROGRESS_LOG, 'a');
    let traced = 0;
    try {
      while (traced < 800000 && Date.now() - t0 < BUDGET_MS) {
        fs.writeSync(fd, `[trace] steps=${cpu.steps} rip=0x${cpu.rip.toString(16)} last=${cpu.lastMnemonic ?? ''} hle=${lastHle}\n`);
        const r = engine.step();
        traced++;
        if (r && r.kind !== 'running') {
          fs.writeSync(fd, `[trace] stop kind=${r.kind} msg=${r.message ?? ''} steps=${cpu.steps} rip=0x${cpu.rip.toString(16)}\n`);
          stop = r;
          break;
        }
      }
    } finally { fs.closeSync(fd); }
    plog(`[progress] trace manual concluído: ${traced} steps até ${cpu?.steps}`);
    break;
  }
  const before = cpu?.steps ?? 0;
  stop = engine.run(SLICE);
  slices++;
  const snap = (() => { try { return cpu?.snapshot?.() ?? engine.getSnapshot?.(); } catch { return null; } })();
  const rip = snap?.rip ?? snap?.eip ?? '?';
  plog(`[progress] slice=${slices} t=${((Date.now() - t0) / 1000).toFixed(1)}s steps=${cpu?.steps} (+${(cpu?.steps ?? 0) - before}) reason=${stop?.kind} rip=${rip} last=${cpu?.lastMnemonic ?? ''} hle=${lastHle}`);
  if (stop && stop.kind !== 'step_limit' && stop.kind !== 'running') break;
}
console.log('stop:', JSON.stringify(stop, (_k, v) => (typeof v === 'bigint' ? '0x' + v.toString(16) : v)));
console.log('steps final:', cpu?.steps, 'slices:', slices, 'elapsed:', ((Date.now() - t0) / 1000).toFixed(1) + 's');
console.log('--- HLE mais chamados (top 15) ---');
for (const [name, n] of [...hleCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${n}x ${name}`);
console.log('--- últimas 15 linhas de log ---');
for (const l of lastLogs.slice(-15)) console.log(l);
process.exit(0);
