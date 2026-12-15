#!/usr/bin/env node
// Teste de integração loader->CPU (Prompt Master §14 passos 2-7) com PE
// sintético montado à mão: parse PE32+, mapeamento de seção, reloc DIR64
// aplicada (base real != preferencial) e execução de 2 instruções na X64CPU.
// Uso: node "Web Assembly/scripts/test-pe.mjs"
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine, DEFAULT_OUT_DIR } from './compile-fnaf.mjs';

compileEngine({ force: false });
const req = createRequire(import.meta.url);
const { parsePE, BinaryReader } = req(path.join(DEFAULT_OUT_DIR, 'engine', 'loader', 'pe-parser.js'));
const mm = req(path.join(DEFAULT_OUT_DIR, 'engine', 'loader', 'memory-manager.js'));
const { AddressSpace, createDefaultStack } = mm;
const { X64CPU } = req(path.join(DEFAULT_OUT_DIR, 'engine', 'cpu', 'cpu-x64.js'));
const { HleRegistry } = req(path.join(DEFAULT_OUT_DIR, 'engine', 'loader', 'iat-resolver.js'));

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name}`); }
}

const PREFERRED = 0x140000000;
const ACTUAL = 0x20000000;
const DATA_RVA = 0x2000;

// PE32+ mínimo: headers (0x200) + .text (raw 0x200, VA 0x1000) com
// movabs rax, <PREFERRED+DATA_RVA> (reloc DIR64 no imm) + nop + ret,
// e diretório de relocação (dir 5) apontando p/ um bloco tipo 10.
function buildPe64() {
  const buf = new ArrayBuffer(0x600);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8[0] = 0x4d; u8[1] = 0x5a;
  dv.setUint32(0x3c, 0x80, true);
  dv.setUint32(0x80, 0x4550, true); // PE\0\0
  const coff = 0x84;
  dv.setUint16(coff, 0x8664, true); // Machine AMD64
  dv.setUint16(coff + 2, 1, true); // NumberOfSections
  dv.setUint16(coff + 16, 240, true); // SizeOfOptionalHeader (PE32+)
  const opt = coff + 20;
  dv.setUint16(opt, 0x20b, true); // PE32+
  dv.setUint32(opt + 16, 0x1000, true); // AddressOfEntryPoint
  dv.setBigUint64(opt + 24, BigInt(PREFERRED), true); // ImageBase
  dv.setUint32(opt + 32, 0x1000, true); // SectionAlignment
  dv.setUint32(opt + 36, 0x200, true); // FileAlignment
  dv.setUint32(opt + 56, 0x3000, true); // SizeOfImage
  dv.setUint32(opt + 60, 0x200, true); // SizeOfHeaders
  dv.setUint32(opt + 108, 16, true); // NumberOfRvaAndSizes
  // DataDirectory[5] = reloc: RVA 0x1100 (dentro de .text), size 10
  const dirBase = opt + 112;
  dv.setUint32(dirBase + 5 * 8, 0x1100, true);
  dv.setUint32(dirBase + 5 * 8 + 4, 10, true);
  const sec = opt + 240;
  u8.set([0x2e, 0x74, 0x65, 0x78, 0x74, 0x00, 0x00, 0x00], sec); // ".text\0\0\0"
  dv.setUint32(sec + 8, 0x1000, true); // VirtualSize
  dv.setUint32(sec + 12, 0x1000, true); // VirtualAddress
  dv.setUint32(sec + 16, 0x200, true); // SizeOfRawData
  dv.setUint32(sec + 20, 0x200, true); // PointerToRawData
  dv.setUint32(sec + 36, 0x60000020, true); // CODE|EXECUTE|READ
  // Código em raw 0x200 (=VA 0x1000): movabs rax, imm64; nop; ret
  u8[0x200] = 0x48; u8[0x201] = 0xb8;
  dv.setBigUint64(0x202, BigInt(PREFERRED + DATA_RVA), true);
  u8[0x20a] = 0x90;
  u8[0x20b] = 0xc3;
  // Bloco de reloc em VA 0x1100 = raw 0x300: PageRVA=0x1000, BlockSize=10, entry=DIR64 off=2
  dv.setUint32(0x300, 0x1000, true);
  dv.setUint32(0x304, 10, true);
  dv.setUint16(0x308, (10 << 12) | 2, true);
  return buf;
}

const peBytes = buildPe64();
const pe = parsePE(peBytes, 'synthetic64.exe');
check('parse PE32+ sintetico', pe.isPe32Plus === true && pe.entryPointVa === PREFERRED + 0x1000);

const mapped = mm.mapImageToMemory(new BinaryReader(peBytes), pe, ACTUAL);
const as = new AddressSpace();
as.addImage(mapped.memory, 'image');
const stack = createDefaultStack(0x20000, 0x10000);
as.addRegion(stack.region);

const relocated = as.readU64 ? null : null;
void relocated;
// imm64 relocado deve valer ACTUAL+DATA_RVA (mapeado em ACTUAL+0x1002)
const lo = as.readU32(ACTUAL + 0x1002) >>> 0;
const hi = as.readU32(ACTUAL + 0x1006) >>> 0;
check('reloc DIR64 aplicada', ((BigInt(hi) << 32n) | BigInt(lo)) === BigInt(ACTUAL + DATA_RVA));

const cpu = new X64CPU(as, new HleRegistry(), new Map());
cpu.rip = BigInt(ACTUAL + 0x1000);
cpu.regs[4] = BigInt(stack.top);
const r1 = cpu.step();
const r2 = cpu.step();
check('executa movabs+reloc', r1.kind === 'running' && r2.kind === 'running' && cpu.regs[0] === BigInt(ACTUAL + DATA_RVA));

if (fail) { console.log(`FAIL test-pe: ${fail}/${pass + fail} casos`); process.exit(1); }
console.log(`PASS test-pe: ${pass}/${pass} casos`);
