#!/usr/bin/env node
// Watchpoint por poll: observa qwords críticos do resolver CFG/cookie do CRT
// (slot codificado RVA 0x16670, cookie RVA 0x15030, base da tabela RVA 0x165E0)
// e imprime cada mudança com a instrução que a causou (lastRip/lastMnemonic).
// Uso: node scripts/fnaf-watch.mjs [maxIter]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine } from './compile-fnaf.mjs';

const EXE = process.env.FNAF_EXE || 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game\\FAP N.A.F. ARCADE MODE.exe';
const MAX = Number(process.argv[2] || 6000);
const WATCH = [
  ['SLOT_16670', 0x40016670],
  ['COOKIE_15030', 0x40015030],
  ['TABLE_165E0', 0x400165E0],
  ['SLOT_15EF0', 0x40015EF0],
  ['SLOT_15F18', 0x40015F18],
];
const hex64 = (v) => '0x' + BigInt(v).toString(16).toUpperCase().padStart(16, '0');

compileEngine({ force: false });
const req = createRequire(import.meta.url);
const outDir = process.env.FNAF_OUT || 'C:\\Users\\kauat\\AppData\\Local\\Temp\\opencode\\fnaf-out';
const { EmulatorEngine } = req(path.join(outDir, 'engine', 'emulator.js'));
const { Win32Runtime } = req(path.join(outDir, 'engine', 'win32', 'runtime.js'));
const buf = fs.readFileSync(EXE);
const engine = new EmulatorEngine({ maxStepsPerRun: 200000 });
engine.onLog(() => {});
const runtime = new Win32Runtime(engine, { log: () => {} });
engine.loadPE(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), path.basename(EXE));
runtime.install();
const cpu = engine.cpu;
const readQ = (va) => { try { return BigInt(cpu.readU64(va)); } catch { return null; } };
const prev = new Map(WATCH.map(([n, va]) => [n, readQ(va)]));
console.log('watch inicial:', WATCH.map(([n]) => `${n}=${prev.get(n) === null ? '?' : hex64(prev.get(n))}`).join(' '));

let stop = null;
for (let i = 0; i < MAX; i++) {
  let reason;
  try { reason = engine.step(); } catch (e) { reason = { kind: 'error', message: String(e) }; }
  for (const [name, va] of WATCH) {
    const cur = readQ(va);
    if (cur !== null && cur !== prev.get(name)) {
      console.log(`iter=${i} steps=${cpu.steps} rip=${cpu.lastRip} ${cpu.lastMnemonic} bytes=${(cpu.lastBytes || []).map((b) => b.toString(16).padStart(2, '0')).join('')} :: ${name} ${hex64(prev.get(name) ?? 0n)} -> ${hex64(cur)} | rax=${cpu.regs?.[0]} rcx=${cpu.regs?.[1]} rdx=${cpu.regs?.[2]} rbx=${cpu.regs?.[3]} rsp=${cpu.regs?.[4]} r14=${cpu.regs?.[14]} r15=${cpu.regs?.[15]}`);
      prev.set(name, cur);
    }
  }
  if (reason && reason.kind !== 'running') { stop = reason; break; }
}
console.log('stop:', JSON.stringify(stop, (_k, v) => (typeof v === 'bigint' ? '0x' + v.toString(16) : v)));
console.log('steps:', cpu.steps, 'rip:', cpu.rip?.toString?.() ?? cpu.rip);
process.exit(0);
