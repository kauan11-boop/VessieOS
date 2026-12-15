#!/usr/bin/env node
// Roda o guest e, na primeira falha de VirtualAlloc, despeja o layout de VA.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine } from './compile-fnaf.mjs';

const EXE = 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game\\FAP N.A.F. ARCADE MODE.exe';
const DIR = path.dirname(EXE);
compileEngine({ force: false });
const req = createRequire(import.meta.url);
const out = 'C:\\Users\\kauat\\AppData\\Local\\Temp\\opencode\\fnaf-out';
const { EmulatorEngine } = req(path.join(out, 'engine', 'emulator.js'));
const { Win32Runtime } = req(path.join(out, 'engine', 'win32', 'runtime.js'));
let dumped = false;
const onLog = (level, msg) => {
  if (!dumped && /VirtualAlloc falhou/.test(msg)) {
    dumped = true;
    console.log('--- FALHA:', msg);
    try {
      const layout = engine.addressSpace.dumpLayout();
      console.log(Array.isArray(layout) ? layout.join('\n') : String(layout));
    } catch (e) { console.log('dumpLayout indisponível:', String(e)); }
  }
};
const engine = new EmulatorEngine({ maxStepsPerRun: 3000000 });
engine.onLog(onLog);
const runtime = new Win32Runtime(engine, { log: onLog });
const buf = fs.readFileSync(EXE);
engine.loadPE(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), path.basename(EXE));
const files = ['UnityPlayer.dll', 'GameAssembly.dll', 'baselib.dll']
  .filter((n) => fs.existsSync(path.join(DIR, n)))
  .map((n) => ({ name: n, data: new Uint8Array(fs.readFileSync(path.join(DIR, n))) }));
runtime.mountFiles(files, path.basename(EXE));
runtime.install();
const r = engine.run(3000000);
console.log('stop:', JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? '0x' + v.toString(16) : v)));
console.log('steps:', engine.cpu?.steps);
process.exit(0);
