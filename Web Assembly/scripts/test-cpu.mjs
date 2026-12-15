#!/usr/bin/env node
// Suíte mínima de instruções x86-64 (Prompt Master §3.3): programas
// montados à mão exercitados no X64CPU compilado (compile-fnaf). Cobre
// aritmética/flags, memória, call/ret, RDTSC (0F31), POPCNT (F3 0F B8) e
// fault limpo em encoding inválido. Uso: node "Web Assembly/scripts/test-cpu.mjs"
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine, DEFAULT_OUT_DIR } from './compile-fnaf.mjs';

compileEngine({ force: false });
const req = createRequire(import.meta.url);
const { AddressSpace, createMemoryRegion, createDefaultStack } = req(path.join(DEFAULT_OUT_DIR, 'engine', 'loader', 'memory-manager.js'));
const { X64CPU } = req(path.join(DEFAULT_OUT_DIR, 'engine', 'cpu', 'cpu-x64.js'));
const { HleRegistry } = req(path.join(DEFAULT_OUT_DIR, 'engine', 'loader', 'iat-resolver.js'));

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name}`); }
}

function makeCpu(bytes, setup) {
  const as = new AddressSpace();
  as.addRegion(createMemoryRegion('code', 0x10000, 0x1000, { executable: true, writable: true }));
  const stack = createDefaultStack(0x20000, 0x10000);
  as.addRegion(stack.region);
  as.addRegion(createMemoryRegion('data', 0x30000, 0x1000, {}));
  bytes.forEach((b, i) => as.writeU8(0x10000 + i, b));
  const cpu = new X64CPU(as, new HleRegistry(), new Map());
  cpu.rip = 0x10000n;
  cpu.regs[4] = BigInt(stack.top);
  if (setup) setup(cpu, as);
  return { cpu, as };
}
function steps(cpu, n) {
  let last;
  for (let i = 0; i < n; i++) last = cpu.step();
  return last;
}

// (a) mov/add/xor/nop
{
  const { cpu } = makeCpu([0xb8, 0x2a, 0x00, 0x00, 0x00, 0x83, 0xc0, 0x08, 0x31, 0xc9, 0x90]);
  const r = steps(cpu, 4);
  check('mov/add/xor/nop executa', r.kind === 'running' && cpu.eax === 50 && Number(cpu.regs[1] & 0xffffffffn) === 0);
}
// (b) cmp + je pula o mov
{
  const { cpu } = makeCpu([0xb8, 0x32, 0x00, 0x00, 0x00, 0x83, 0xf8, 0x32, 0x74, 0x05, 0xb8, 0x00, 0x00, 0x00, 0x00, 0xb9, 0x01, 0x00, 0x00, 0x00]);
  steps(cpu, 4);
  check('cmp/je skip', cpu.eax === 50 && Number(cpu.regs[1] & 0xffffffffn) === 1);
}
// (c) call/ret
{
  const bytes = [0xe8, 0x0b, 0x00, 0x00, 0x00, 0xb8, 0x07, 0x00, 0x00, 0x00, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x83, 0xc0, 0x01, 0xc3];
  const { cpu } = makeCpu(bytes);
  steps(cpu, 4); // call -> add eax,1 (eax=1) -> ret -> mov eax,7
  check('call/ret', cpu.eax === 7 && cpu.rip === 0x1000an);
}
// (d) store em memória via [rbx]
{
  const { cpu, as } = makeCpu([0xb8, 0x34, 0x12, 0x00, 0x00, 0x89, 0x03], (c) => { c.regs[3] = 0x30000n; });
  steps(cpu, 2);
  check('mov [rbx],eax', as.readU32(0x30000) === 0x1234);
}
// (e) rdtsc: monotônico e sem fault
{
  const { cpu } = makeCpu([0x0f, 0x31, 0x0f, 0x31]);
  const r1 = steps(cpu, 1);
  const t1 = (BigInt(cpu.regs[2] & 0xffffffffn) << 32n) | BigInt(cpu.eax >>> 0);
  const r2 = steps(cpu, 1);
  const t2 = (BigInt(cpu.regs[2] & 0xffffffffn) << 32n) | BigInt(cpu.eax >>> 0);
  check('rdtsc (0F31)', r1.kind === 'running' && r2.kind === 'running' && t1 > 0n && t2 >= t1);
}
// (f) popcnt r32, r/m32
{
  const { cpu } = makeCpu([0xb8, 0xf0, 0xf0, 0x00, 0x00, 0xf3, 0x0f, 0xb8, 0xc8]);
  const r = steps(cpu, 2);
  check('popcnt (F3 0F B8)', r.kind === 'running' && Number(cpu.regs[1] & 0xffffffffn) === 8 && cpu.zf === false);
}
// (g) encoding inválido (FE /2) vira fault nomeado, sem derrubar o host
{
  const { cpu } = makeCpu([0xfe, 0xd0]);
  let threw = false;
  let r;
  try { r = cpu.step(); } catch { threw = true; }
  check('FE /2 fault limpo', !threw && r.kind === 'error' && cpu.halted === true && /FE \/2/.test(cpu.haltReason ?? ''));
}

// ---- x86-32: grupos 80/F6/FE/86, LOOP ----
const { X86CPU } = req(path.join(DEFAULT_OUT_DIR, 'engine', 'cpu', 'cpu.js'));
function makeX86(bytes, setup) {
  const as = new AddressSpace();
  as.addRegion(createMemoryRegion('code', 0x10000, 0x1000, { executable: true, writable: true }));
  const stack = createDefaultStack(0x20000, 0x10000);
  as.addRegion(stack.region);
  bytes.forEach((b, i) => as.writeU8(0x10000 + i, b));
  const cpu = new X86CPU(as, new HleRegistry(), new Map());
  cpu.eip = 0x10000;
  cpu.esp = stack.top;
  if (setup) setup(cpu);
  return cpu;
}
{
  const cpu = makeX86([0x80, 0xc0, 0x05], (c) => { c.eax = 0x10; });
  const r = cpu.step();
  check('x86 add al,imm8 (80)', r.kind === 'running' && (cpu.eax & 0xff) === 0x15);
}
{
  const cpu = makeX86([0xf6, 0xc0, 0x0f], (c) => { c.eax = 0xf0; });
  cpu.step();
  check('x86 test al,imm8 (F6 /0)', cpu.zf === true);
}
{
  const cpu = makeX86([0xfe, 0xc0], (c) => { c.eax = 0xff; });
  cpu.step();
  check('x86 inc al (FE /0) preserva CF', (cpu.eax & 0xff) === 0 && cpu.zf === true && cpu.cf === false);
}
{
  const cpu = makeX86([0xf6, 0xe0], (c) => { c.eax = 0x10; });
  cpu.step();
  check('x86 mul al (F6 /4)', (cpu.eax & 0xffff) === 0x100 && cpu.cf === true);
}
{
  const cpu = makeX86([0xe2, 0xfe], (c) => { c.ecx = 3; });
  cpu.step(); cpu.step(); cpu.step();
  check('x86 loop (E2)', cpu.ecx === 0 && cpu.eip === 0x10002);
}

if (fail) { console.log(`FAIL test-cpu: ${fail}/${pass + fail} casos`); process.exit(1); }
console.log(`PASS test-cpu: ${pass}/${pass} casos`);
