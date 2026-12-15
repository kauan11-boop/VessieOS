#!/usr/bin/env node
// Watchpoint na cabeça da pilha lock-free da Unity (VA sob rebase 0x80000000):
// loga cada mudança de {ptr,tag} com rip/mnemonics da instrução escritora.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine } from './compile-fnaf.mjs';

const EXE = 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game\\FAP N.A.F. ARCADE MODE.exe';
const DIR = path.dirname(EXE);
const HEAD = 0x81ADDCC0;
const MAX = Number(process.argv[2] || 4000000);
compileEngine({ force: false });
const req = createRequire(import.meta.url);
const out = 'C:\\Users\\kauat\\AppData\\Local\\Temp\\opencode\\fnaf-out';
const { EmulatorEngine } = req(path.join(out, 'engine', 'emulator.js'));
const { Win32Runtime } = req(path.join(out, 'engine', 'win32', 'runtime.js'));
const engine = new EmulatorEngine({ maxStepsPerRun: MAX * 4 });
let stepI = -1;
const onLog = (level, msg) => {
  if (/VirtualAlloc/.test(msg)) console.log(`[step=${stepI}] [${level}] ${msg}`);
};
engine.onLog(onLog);
const runtime = new Win32Runtime(engine, { log: onLog });
const buf = fs.readFileSync(EXE);
engine.loadPE(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), path.basename(EXE));
const files = ['UnityPlayer.dll', 'GameAssembly.dll', 'baselib.dll']
  .filter((n) => fs.existsSync(path.join(DIR, n)))
  .map((n) => ({ name: n, data: new Uint8Array(fs.readFileSync(path.join(DIR, n))) }));
try {
  const dataDirName = fs.readdirSync(DIR).find((n) => /_Data$/i.test(n));
  if (dataDirName) {
    const dataDir = path.join(DIR, dataDirName);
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
runtime.mountFiles(files, path.basename(EXE));
runtime.install();
const cpu = engine.cpu;
const as = engine.addressSpace;
const readHead = () => {
  try { return [cpu.readU64(HEAD), cpu.readU64(HEAD + 8)]; } catch { return null; }
};
let prev = readHead();
console.log('head inicial:', prev?.map((v) => '0x' + v.toString(16)).join(' / '));
const hex = (v) => '0x' + BigInt(v).toString(16).toUpperCase();
let stop = null;
for (let i = 0; i < MAX; i++) {
  stepI = i;
  let r;
  try { r = engine.step(); } catch (e) { r = { kind: 'error', message: String(e) }; }
  const cur = readHead();
  if (cur && prev && (cur[0] !== prev[0] || cur[1] !== prev[1])) {
    console.log(`step=${i} rip=${hex(cpu.lastRip)} ${cpu.lastMnemonic} bytes=${(cpu.lastBytes || []).map((b) => b.toString(16).padStart(2, '0')).join('')} head {${hex(prev[0])},${hex(prev[1])}} -> {${hex(cur[0])},${hex(cur[1])}} rax=${hex(cpu.regs[0])} rcx=${hex(cpu.regs[1])} rdx=${hex(cpu.regs[2])} rbx=${hex(cpu.regs[3])} r8=${hex(cpu.regs[8])} r9=${hex(cpu.regs[9])}`);
    prev = cur;
  }
  if (r && r.kind && r.kind !== 'running') { stop = r; console.log('STOP', JSON.stringify(r)); break; }
}
if (!stop) console.log('teto', MAX, 'sem parada; rip=', hex(cpu.rip), cpu.lastMnemonic);
process.exit(0);
