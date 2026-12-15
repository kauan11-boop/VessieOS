#!/usr/bin/env node
// Dirige manualmente o entry point da UnityPlayer com trace completo dos
// primeiros N steps (DllMain automático desligado via VESSIE_NO_DLLMAIN=1).
// Uso: node scripts/fnaf-dllwatch.mjs [maxSteps]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine } from './compile-fnaf.mjs';

process.env.VESSIE_NO_DLLMAIN = '1';
const MAX = Number(process.argv[2] || 60000);
const EXE = 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game\\FAP N.A.F. ARCADE MODE.exe';
const DIR = path.dirname(EXE);
compileEngine({ force: true });
const req = createRequire(import.meta.url);
const out = 'C:\\Users\\kauat\\AppData\\Local\\Temp\\opencode\\fnaf-out';
const { EmulatorEngine } = req(path.join(out, 'engine', 'emulator.js'));
const { Win32Runtime } = req(path.join(out, 'engine', 'win32', 'runtime.js'));
const logs = [];
const engine = new EmulatorEngine({ maxStepsPerRun: MAX * 4 });
engine.onLog((level, msg) => logs.push(`[${level}] ${msg}`));
const runtime = new Win32Runtime(engine, { log: (level, msg) => logs.push(`[${level}] ${msg}`) });
const buf = fs.readFileSync(EXE);
engine.loadPE(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), path.basename(EXE));
const files = ['UnityPlayer.dll', 'GameAssembly.dll', 'baselib.dll']
  .filter((n) => fs.existsSync(path.join(DIR, n)))
  .map((n) => ({ name: n, data: new Uint8Array(fs.readFileSync(path.join(DIR, n))) }));
runtime.mountFiles(files, path.basename(EXE));
runtime.install();
const as = engine.addressSpace;
const cpu = engine.cpu;
const sec = [...runtime.secondaryImages.entries()].find(([k]) => k.includes('UNITYPLAYER'));
const base = sec[1].base;
const pe = sec[1].pe;
const entryVa = (base + pe.optional.addressOfEntryPoint) >>> 0;
console.log('UnityPlayer base', '0x' + base.toString(16), 'entry', '0x' + entryVa.toString(16));

// sentinela + chamada manual
const sentinel = as.virtualAlloc(0, 0x1000, 0x1000 | 0x2000, 0x40, 'watch_sentinel') >>> 0;
as.writeU8(sentinel, 0xc3);
const rsp = (Number(cpu.regs[4] & 0xffffffffn) - 40) >>> 0;
cpu.regs[1] = BigInt(base); cpu.regs[2] = 1n; cpu.regs[3] = 0n; cpu.regs[4] = BigInt(rsp);
as.writeU32(rsp, sentinel); as.writeU32(rsp + 4, 0);
cpu.rip = BigInt(entryVa);

const hex = (v) => '0x' + BigInt(v).toString(16).toUpperCase();
let prevFlag = null;
const FLAG = 0x81AD1650;
let stop = null;
const ring = [];
for (let i = 0; i < MAX; i++) {
  let r;
  try { r = engine.step(); } catch (e) { r = { kind: 'error', message: String(e) }; }
  const rip = Number(cpu.lastRip & 0xffffffffn) >>> 0;
  const mn = cpu.lastMnemonic || '';
  const bytes = (cpu.lastBytes || []).map((b) => b.toString(16).padStart(2, '0')).join('');
  let flag = null;
  try { flag = as.readU32(FLAG) >>> 0; } catch {}
  if (flag !== null && flag !== prevFlag) {
    console.log(`step=${i} rip=${hex(cpu.lastRip)} ${mn} bytes=${bytes} FLAG ${prevFlag} -> ${flag} rax=${hex(cpu.regs[0])} rcx=${hex(cpu.regs[1])} rdx=${hex(cpu.regs[2])}`);
    for (const l of ring.slice(-30)) console.log('  pre:', l);
    prevFlag = flag;
  }
  ring.push(`${hex(cpu.lastRip)} ${mn} bytes=${bytes} rcx=${hex(cpu.regs[1])} rdx=${hex(cpu.regs[2])} rax=${hex(cpu.regs[0])} rbx=${hex(cpu.regs[3])}`);
  if ([0x800156F7, 0x8001570E, 0x8163D7A0, 0x8163D7D1].includes(rip)) {
    globalThis.__hits = globalThis.__hits || {};
    globalThis.__hits[rip] = (globalThis.__hits[rip] || 0) + 1;
    if (globalThis.__hits[rip] <= 6) console.log(`HIT step=${i} rip=${hex(cpu.lastRip)} ${mn} rax=${hex(cpu.regs[0])} rcx=${hex(cpu.regs[1])} rbx=${hex(cpu.regs[3])} flag=${flag}`);
  }
  if (rip === 0x8163D820 && !globalThis.__waitDumped) {
    globalThis.__waitDumped = true;
    console.log(`PRIMEIRA ESPERA step=${i}`);
    for (const l of ring.slice(-45)) console.log('  wait:', l);
  }
  if (ring.length > 120) ring.shift();
  if (rip === sentinel) { console.log(`step=${i} RETORNOU rax=${hex(cpu.regs[0])}`); break; }
  if (r && r.kind && r.kind !== 'running') { stop = r; console.log(`step=${i} STOP ${JSON.stringify(r)} rip=${hex(cpu.lastRip)} ${mn} bytes=${bytes}`); break; }
}
if (!stop) console.log(`teto ${MAX} steps sem retorno; último rip=${hex(cpu.lastRip)} ${cpu.lastMnemonic}`);
console.log('--- ring final (120) ---');
for (const l of ring) console.log(l);
const hle = logs.filter((l) => /CreateThread|WaitFor|SetEvent|CreateEvent/.test(l));
console.log('--- HLE relevantes (primeiras 25) ---');
for (const l of hle.slice(0, 25)) console.log(l);
process.exit(0);
