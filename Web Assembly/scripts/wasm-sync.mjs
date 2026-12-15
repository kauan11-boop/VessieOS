// Sincroniza os módulos WebAssembly da pasta "Web Assembly/" para public/wasm/
// (servidos ao navegador; public/wasm/ É versionado — é o que o GitHub Pages
// serve; Web Assembly/modules/ é cache local regenerável, ignorado no git).
// Os módulos de demonstração são montados byte a byte aqui (sem toolchain
// emcc/clang/rustc no ambiente) — para módulos reais, basta compilar com sua
// toolchain, soltar o .wasm em "Web Assembly/modules/" e registrar no manifest.
import { mkdirSync, writeFileSync, copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const SRC_DIR = join(ROOT, 'Web Assembly', 'modules');
const MANIFEST_SRC = join(ROOT, 'Web Assembly', 'manifest.json');
const DEST = join(ROOT, 'public', 'wasm');

function uleb(n) {
  const out = [];
  do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n);
  return out;
}
function section(id, payload) { return [id, ...uleb(payload.length), ...payload]; }
function vec(items) { return [...uleb(items.length), ...items.flat()]; }
function str(s) { const b = [...Buffer.from(s, 'utf8')]; return [...uleb(b.length), ...b]; }
function moduleBytes(sections) {
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...sections.flat()]);
}
function sleb(n) {
  const out = [];
  let v = n | 0;
  let more = true;
  while (more) {
    let b = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0)) more = false;
    else b |= 0x80;
    out.push(b);
  }
  return out;
}
const i32c = (v) => [0x41, ...sleb(v)];
const lget = (i) => [0x20, i];
const lset = (i) => [0x21, i];
function funcEntry(localGroups, code) {
  const body = [...vec(localGroups), ...code, 0x0b];
  return [...uleb(body.length), ...body];
}
function simpleModule(params, fnName, bodyEntry) {
  const typeSec = section(1, vec([[0x60, params.length, ...params.map(() => 0x7f), 1, 0x7f]]));
  const funcSec = section(3, vec([[0]]));
  const memSec = section(5, vec([[0x00, 1]]));
  const exportSec = section(7, vec([
    [...str('memory'), 0x02, 0],
    [...str(fnName), 0x00, 0],
  ]));
  const codeSec = section(10, vec([bodyEntry]));
  return moduleBytes([typeSec, funcSec, memSec, exportSec, codeSec]);
}

// memchr.wasm — memchr(ptr, byte, start, end) -> índice absoluto ou -1
function buildMemchr() {
  const code = [
    ...lget(2), ...lset(4),                 // i = start
    ...i32c(-1), ...lset(5),                // result = -1
    0x02, 0x40,                             // block $exit
    0x03, 0x40,                             // loop $loop
    ...lget(4), ...lget(3), 0x4f, 0x0d, 1,  // if i>=end br_if $exit
    ...lget(0), ...lget(4), 0x6a, 0x2d, 0x00, 0x00, // load8_u(ptr+i)
    ...lget(1), 0x46,                       // == byte?
    0x04, 0x40,                             // if
    ...lget(4), ...lset(5), 0x0c, 2,        // result=i; br $exit
    0x0b,                                   // end if
    ...lget(4), ...i32c(1), 0x6a, ...lset(4),
    0x0c, 0,                                // br $loop
    0x0b, 0x0b,                             // end loop, end block
    ...lget(5),
  ];
  return simpleModule([0x7f, 0x7f, 0x7f, 0x7f], 'memchr', funcEntry([[2, 0x7f]], code));
}

// strlen.wasm — strlen(ptr) -> comprimento até o NUL
function buildStrlen() {
  const code = [
    0x02, 0x40, 0x03, 0x40,                 // block/loop
    ...lget(0), ...lget(1), 0x6a, 0x2d, 0x00, 0x00, 0x45, 0x0d, 1, // if load8==0 br_if exit
    ...lget(1), ...i32c(1), 0x6a, ...lset(1),
    0x0c, 0, 0x0b, 0x0b,
    ...lget(1),
  ];
  return simpleModule([0x7f], 'strlen', funcEntry([[1, 0x7f]], code));
}

// fnv1a.wasm — fnv1a(ptr, len) -> hash FNV-1a 32
function buildFnv1a() {
  const code = [
    ...i32c(-2128831035), ...lset(3),       // hash = 2166136261 (0x811C9DC5)
    0x02, 0x40, 0x03, 0x40,
    ...lget(2), ...lget(1), 0x4f, 0x0d, 1,  // i>=len -> exit
    ...lget(3), ...lget(0), ...lget(2), 0x6a, 0x2d, 0x00, 0x00, 0x73, ...lset(3), // hash ^= byte
    ...lget(3), ...i32c(16777619), 0x6c, ...lset(3), // hash *= 16777619
    ...lget(2), ...i32c(1), 0x6a, ...lset(2),
    0x0c, 0, 0x0b, 0x0b,
    ...lget(3),
  ];
  return simpleModule([0x7f, 0x7f], 'fnv1a', funcEntry([[2, 0x7f]], code));
}

// crc32.wasm — crc32(ptr, len) -> CRC32 IEEE (bitwise, polinômio 0xEDB88320)
function buildCrc32() {
  // 8 rodadas desenroladas (sem loop interno): crc = (crc&1) ? (crc>>1)^POLY : crc>>1
  const round = [
    ...lget(3), ...i32c(1), 0x71,          // crc & 1
    0x04, 0x40,                             // if
    ...lget(3), ...i32c(1), 0x76, ...i32c(0xEDB88320|0), 0x73, ...lset(3), // (crc>>1)^0xEDB88320
    0x05,                                   // else
    ...lget(3), ...i32c(1), 0x76, ...lset(3),
    0x0b,
  ];
  const innerBody = [...round, ...round, ...round, ...round, ...round, ...round, ...round, ...round];
  const code = [
    ...i32c(-1), ...lset(3),                // crc = 0xFFFFFFFF
    0x02, 0x40, 0x03, 0x40,                 // block $exit / loop $outer
    ...lget(2), ...lget(1), 0x4f, 0x0d, 1,  // i>=len -> $exit
    ...lget(3), ...lget(0), ...lget(2), 0x6a, 0x2d, 0x00, 0x00, 0x73, ...lset(3), // crc ^= byte
    ...i32c(0), ...lset(4),                 // k = 0
    ...innerBody,
    ...lget(2), ...i32c(1), 0x6a, ...lset(2),
    0x0c, 0, 0x0b, 0x0b,
    ...lget(3), ...i32c(-1), 0x73,          // crc ^ 0xFFFFFFFF
  ];
  return simpleModule([0x7f, 0x7f], 'crc32', funcEntry([[3, 0x7f]], code));
}

// add.wasm — export add(i32, i32) -> i32
function buildAdd() {
  const typeSec = section(1, vec([ // func type: (i32,i32)->i32
    [0x60, 2, 0x7f, 0x7f, 1, 0x7f],
  ]));
  const funcSec = section(3, vec([[0]]));
  const exportSec = section(7, vec([[str('add'), 0x00, 0].flat()]));
  const body = [0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b]; // locals=0; local.get0; local.get1; i32.add; end
  const codeSec = section(10, vec([[body.length, ...body].flat()]));
  return moduleBytes([typeSec, funcSec, exportSec, codeSec]);
}

// counter.wasm — memória exportada + tick(): incrementa byte[0] e retorna o novo valor
function buildCounter() {
  const typeSec = section(1, vec([[0x60, 0, 1, 0x7f]])); // () -> i32
  const funcSec = section(3, vec([[0]]));
  const memSec = section(5, vec([[0x00, 1]])); // memory min 1 page
  const exportSec = section(7, vec([
    [...str('memory'), 0x02, 0],
    [...str('tick'), 0x00, 0],
  ]));
  const body = [
    0x00, // locals 0
    0x41, 0x00, // i32.const 0 (addr)
    0x41, 0x00, 0x2d, 0x00, 0x00, // i32.const 0; i32.load8_u align0 off0
    0x41, 0x01, 0x6a, // +1
    0x3a, 0x00, 0x00, // i32.store8 align0 off0
    0x41, 0x00, 0x2d, 0x00, 0x00, // i32.load8_u(0)
    0x0b,
  ];
  const codeSec = section(10, vec([[body.length, ...body].flat()]));
  return moduleBytes([typeSec, funcSec, memSec, exportSec, codeSec]);
}

mkdirSync(SRC_DIR, { recursive: true });
// Idempotente do zero: apaga o destino inteiro (inclusive arquivos obsoletos
// de módulos removidos do manifesto) e regenera só o que o manifesto declara.
rmSync(DEST, { recursive: true, force: true });
mkdirSync(DEST, { recursive: true });

const generated = [
  ['add.wasm', buildAdd()],
  ['counter.wasm', buildCounter()],
  ['memchr.wasm', buildMemchr()],
  ['strlen.wasm', buildStrlen()],
  ['fnv1a.wasm', buildFnv1a()],
  ['crc32.wasm', buildCrc32()],
];
for (const [name, bytes] of generated) {
  writeFileSync(join(SRC_DIR, name), bytes);
  console.log(`gerado: Web Assembly/modules/${name} (${bytes.length} bytes)`);
}

const manifestPath = existsSync(MANIFEST_SRC) ? MANIFEST_SRC : null;
if (!manifestPath) {
  console.error('manifest.json não encontrado em Web Assembly/');
  process.exit(1);
}
const manifest = JSON.parse(readFileSync(MANIFEST_SRC, 'utf8'));
for (const entry of manifest) {
  const src = join(SRC_DIR, entry.file);
  if (!existsSync(src)) { console.warn(`aviso: arquivo do manifesto ausente: ${entry.file}`); continue; }
  copyFileSync(src, join(DEST, entry.file));
  console.log(`copiado: public/wasm/${entry.file}`);
}
writeFileSync(join(DEST, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// Prova de execução em Node (mesmo runtime do navegador):
const addMod = await WebAssembly.instantiate(readFileSync(join(DEST, 'add.wasm')), {});
const add = addMod.instance.exports.add;
const counterMod = await WebAssembly.instantiate(readFileSync(join(DEST, 'counter.wasm')), {});
const tick = counterMod.instance.exports.tick;
console.log(`prova: add(20,22)=${add(20, 22)} tick()=${tick()} tick()=${tick()}`);
if (add(2, 3) !== 5) { console.error('FALHA na prova add'); process.exit(1); }

function loadWithData(file, data) {
  const inst = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(join(DEST, file))), {});
  const mem = inst.exports.memory;
  new Uint8Array(mem.buffer).set(data, 0);
  return inst.exports;
}
let failures = 0;
const check = (label, got, want) => {
  const g = got >>> 0; const w = want >>> 0;
  if (g !== w) { console.error(`FALHA ${label}: got 0x${g.toString(16)} want 0x${w.toString(16)}`); failures++; }
  else console.log(`prova ok: ${label} = 0x${g.toString(16)}`);
};
{
  const ex = loadWithData('memchr.wasm', Buffer.from('hello\0world', 'latin1'));
  check('memchr o@0', ex.memchr(0, 0x6f, 0, 11), 4);
  check('memchr o@5', ex.memchr(0, 0x6f, 5, 11), 7);
  check('memchr ausente', ex.memchr(0, 0x7a, 0, 11), -1);
  const sl = loadWithData('strlen.wasm', Buffer.from('abc\0def\0', 'latin1'));
  check('strlen@0', sl.strlen(0), 3);
  check('strlen@4', sl.strlen(4), 3);
  const fv = loadWithData('fnv1a.wasm', Buffer.from('a', 'latin1'));
  check('fnv1a vazio', fv.fnv1a(0, 0), 2166136261);
  check('fnv1a "a"', fv.fnv1a(0, 1), 0xe40c292c);
  const crc = loadWithData('crc32.wasm', Buffer.from('123456789', 'latin1'));
  check('crc32 "123456789"', crc.crc32(0, 9), 0xcbf43926);
  check('crc32 vazio', crc.crc32(0, 0), 0);
}
if (failures) process.exit(1);

// Artefatos compilados dentro da Biblioteca (Web Assembly/Biblioteca/wasm/):
// .wasm copiados + modules.bytes.ts embutido para o loader TS (engine/browser).
const BIB_WASM = join(ROOT, 'Web Assembly', 'Biblioteca', 'wasm');
const BIB_MODS = join(BIB_WASM, 'modules');
mkdirSync(BIB_MODS, { recursive: true });
const accelNames = ['memchr.wasm', 'strlen.wasm', 'fnv1a.wasm', 'crc32.wasm'];
for (const name of accelNames) {
  copyFileSync(join(SRC_DIR, name), join(BIB_MODS, name));
  console.log(`biblioteca: Web Assembly/Biblioteca/wasm/modules/${name}`);
}
const byteArrays = accelNames.map((name) => {
  const bytes = readFileSync(join(SRC_DIR, name));
  const constName = name.replace('.wasm', '').toUpperCase() + '_WASM';
  const arr = Array.from(bytes).join(',');
  return `export const ${constName}: Uint8Array = new Uint8Array([${arr}]);`;
}).join('\n\n');
writeFileSync(join(BIB_WASM, 'modules.bytes.ts'),
  `// GERADO por "Web Assembly/scripts/wasm-sync.mjs" — não editar à mão.\n// Módulos WASM compilados (montados byte a byte) usados pelo accel.ts da Biblioteca.\n\n${byteArrays}\n`);
console.log('biblioteca: Web Assembly/Biblioteca/wasm/modules.bytes.ts');
console.log('wasm-sync OK');
