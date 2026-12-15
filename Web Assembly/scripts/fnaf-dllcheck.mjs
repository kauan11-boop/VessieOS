#!/usr/bin/env node
// Diagnóstico rápido: monta DLLs, instala (dispara DllMain da UnityPlayer) e
// imprime só as linhas [DLL]/[TLS]/[DLL-TRACE]/[FAULT] + resultado do run.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine } from './compile-fnaf.mjs';

const EXE = 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game\\FAP N.A.F. ARCADE MODE.exe';
const DIR = 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game';
compileEngine({ force: true });
const req = createRequire(import.meta.url);
const out = 'C:\\Users\\kauat\\AppData\\Local\\Temp\\opencode\\fnaf-out';
const { EmulatorEngine } = req(path.join(out, 'engine', 'emulator.js'));
const { Win32Runtime } = req(path.join(out, 'engine', 'win32', 'runtime.js'));
const logs = [];
const engine = new EmulatorEngine({ maxStepsPerRun: 3000000 });
engine.onLog((level, msg) => logs.push(`[${level}] ${msg}`));
const runtime = new Win32Runtime(engine, { log: (level, msg) => logs.push(`[${level}] ${msg}`) });
const buf = fs.readFileSync(EXE);
engine.loadPE(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), path.basename(EXE));
const files = ['UnityPlayer.dll', 'GameAssembly.dll', 'baselib.dll']
  .filter((n) => fs.existsSync(path.join(DIR, n)))
  .map((n) => ({ name: n, data: new Uint8Array(fs.readFileSync(path.join(DIR, n))) }));
runtime.mountFiles(files, path.basename(EXE));
const preInstall = logs.length;
runtime.install();
for (let i = preInstall; i < logs.length; i++) {
  const l = logs[i];
  if (/\[(DLL|TLS|DLL-TRACE|DLL-WATCH)\]|FAULT|\[HLE\]|\[SYNC\]|\[KERNEL32\]/.test(l)) console.log(l);
}
const r = engine.run(3000000);
console.log('stop:', JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? '0x' + v.toString(16) : v)));
console.log('steps:', engine.cpu?.steps);
console.log('faults:', JSON.stringify(engine.getFaults?.() ?? [], (_k, v) => (typeof v === 'bigint' ? '0x' + v.toString(16) : v)));
process.exit(0);
