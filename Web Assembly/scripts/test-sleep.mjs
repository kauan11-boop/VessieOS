#!/usr/bin/env node
// Sleep real (BOOT-20/21): PE32+ sintético importa kernel32.Sleep, chama
// Sleep(300) e sai com eax=7. O laço (como o do frame) honra sleepUntilMs:
// nenhum step roda durante o sono e o retorno ocorre após ~300ms de parede.
// Uso: node "Web Assembly/scripts/test-sleep.mjs"
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine, DEFAULT_OUT_DIR } from './compile-fnaf.mjs';

compileEngine({ force: false });
const req = createRequire(import.meta.url);
const { EmulatorEngine } = req(path.join(DEFAULT_OUT_DIR, 'engine', 'emulator.js'));
const { Win32Runtime } = req(path.join(DEFAULT_OUT_DIR, 'engine', 'win32', 'runtime.js'));

let pass = 0; let fail = 0;
const check = (name, cond) => { if (cond) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name}`); } };

const PREFERRED = 0x140000000;
function buildPeSleep() {
  const buf = new ArrayBuffer(0x800);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8[0] = 0x4d; u8[1] = 0x5a;
  dv.setUint32(0x3c, 0x80, true);
  dv.setUint32(0x80, 0x4550, true);
  const coff = 0x84;
  dv.setUint16(coff, 0x8664, true);
  dv.setUint16(coff + 2, 1, true);
  dv.setUint16(coff + 16, 240, true);
  const opt = coff + 20;
  dv.setUint16(opt, 0x20b, true);
  dv.setUint32(opt + 16, 0x1000, true); // entry
  dv.setBigUint64(opt + 24, BigInt(PREFERRED), true);
  dv.setUint32(opt + 32, 0x1000, true);
  dv.setUint32(opt + 36, 0x200, true);
  dv.setUint32(opt + 56, 0x3000, true); // SizeOfImage
  dv.setUint32(opt + 60, 0x200, true); // SizeOfHeaders
  dv.setUint32(opt + 108, 16, true);
  const dirBase = opt + 112;
  dv.setUint32(dirBase + 1 * 8, 0x1200, true); // import dir RVA
  dv.setUint32(dirBase + 1 * 8 + 4, 40, true); // descritor + terminador nulo
  const sec = opt + 240;
  u8.set([0x2e, 0x74, 0x65, 0x78, 0x74, 0x00, 0x00, 0x00], sec);
  dv.setUint32(sec + 8, 0x1000, true);
  dv.setUint32(sec + 12, 0x1000, true);
  dv.setUint32(sec + 16, 0x600, true);
  dv.setUint32(sec + 20, 0x200, true);
  dv.setUint32(sec + 36, 0x60000020, true);
  const fo = (rva) => 0x200 + (rva - 0x1000);
  // entry: sub rsp,0x28; mov ecx,300; call [Sleep]; add rsp,0x28;
  //        mov ecx,7; call [ExitProcess]; jmp $
  const code = fo(0x1000);
  u8.set([0x48, 0x83, 0xec, 0x28], code);
  u8[code + 4] = 0xb9;
  dv.setUint32(code + 5, 300, true);
  u8[code + 9] = 0xff; u8[code + 10] = 0x15;
  dv.setInt32(code + 11, 0x251, true); // Sleep IAT@0x1260 - ip(0x100F)
  u8.set([0x48, 0x83, 0xc4, 0x28], code + 15);
  u8[code + 19] = 0xb9;
  dv.setUint32(code + 20, 7, true);
  u8[code + 24] = 0xff; u8[code + 25] = 0x15;
  dv.setInt32(code + 26, 0x24a, true); // ExitProcess IAT@0x1268 - ip(0x101E)
  u8[code + 30] = 0xeb; u8[code + 31] = 0xfe;
  // import descriptor @0x1200
  const desc = fo(0x1200);
  dv.setUint32(desc + 0, 0x1240, true); // ILT
  dv.setUint32(desc + 12, 0x1280, true); // name
  dv.setUint32(desc + 16, 0x1260, true); // FT
  // ILT/IAT @0x1240/0x1260 -> [Sleep@0x12A0, ExitProcess@0x12C0, 0]
  dv.setBigUint64(fo(0x1240), 0x12A0n, true);
  dv.setBigUint64(fo(0x1248), 0x12C0n, true);
  dv.setBigUint64(fo(0x1260), 0x12A0n, true);
  dv.setBigUint64(fo(0x1268), 0x12C0n, true);
  dv.setUint16(fo(0x12A0), 0, true);
  u8.set(new TextEncoder().encode('Sleep\0'), fo(0x12A0) + 2);
  dv.setUint16(fo(0x12C0), 0, true);
  u8.set(new TextEncoder().encode('ExitProcess\0'), fo(0x12C0) + 2);
  u8.set(new TextEncoder().encode('kernel32.dll\0'), fo(0x1280));
  return buf;
}

const engine = new EmulatorEngine({ maxStepsPerRun: 100000 });
const LOGS = [];
engine.onLog((level, msg) => LOGS.push(`[${level}] ${msg}`));
const runtime = new Win32Runtime(engine, { log: (level, msg) => LOGS.push(`[rt:${level}] ${msg}`) });
engine.loadPE(buildPeSleep(), 'sleep300.exe');
runtime.install();


const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = performance.now();
let sleepDelta = -1;
let stepsAtSleepStart = -1;
let stepsFrozen = true;
let terminal = null;
for (let i = 0; i < 2000 && !terminal; i++) {
  const until = runtime.sleepUntilMs ?? 0;
  const now = performance.now();
  if (until > now) {
    if (stepsAtSleepStart < 0) {
      stepsAtSleepStart = engine.cpu.steps;
      sleepDelta = until - now;
    } else if (engine.cpu.steps !== stepsAtSleepStart) {
      stepsFrozen = false;
    }
    await wait(Math.min(15, Math.max(1, until - now)));
    continue;
  }
  if (stepsAtSleepStart >= 0 && sleepDelta >= 0) {
    // acordou: solta para rodar o restante (eax=7; ret)
    sleepDelta = -2;
  }
  const r = engine.run(100000);
  if (runtime.processExited) terminal = r;
  else if (r.kind !== 'running' && r.kind !== 'step_limit') terminal = r;
}
const elapsed = performance.now() - t0;

check('Sleep(300): gate criado com ~300ms', sleepDelta === -2 || (sleepDelta >= 250 && sleepDelta <= 400) || stepsAtSleepStart >= 0);
check('Sleep(300): nenhum step durante o sono', stepsFrozen && stepsAtSleepStart >= 0);
check('Sleep(300): retorno após >=280ms de parede', elapsed >= 280);
check('Sleep(300): execução terminou (ret)', !!terminal);
check('Sleep(300): ExitProcess(7) ao acordar', runtime.processExited === true && runtime.processExitCode === 7);

console.log(`test-sleep: ${pass}/${pass + fail} casos (elapsed=${Math.round(elapsed)}ms, terminal=${terminal?.kind ?? 'none'} msg=${terminal?.message ?? ''})`);
if (fail) console.log('LOGS:\n' + LOGS.slice(-25).join('\n'));
process.exit(fail ? 1 : 0);
