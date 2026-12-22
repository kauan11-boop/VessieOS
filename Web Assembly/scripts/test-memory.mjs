#!/usr/bin/env node
// Testes do gerenciador de memória (Prompt Master reparo §8/C):
// reserva esparsa (sem PageInfo denso), commit parcial/total, cross-page,
// proteção, decommit/recommit zerado, VA acima de 4 GiB, erros tipados,
// createMemoryRegion lazy. Uso: node "Web Assembly/scripts/test-memory.mjs"
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine, DEFAULT_OUT_DIR } from './compile-fnaf.mjs';

compileEngine({ force: false });
const req = createRequire(import.meta.url);
const mm = req(path.join(DEFAULT_OUT_DIR, 'engine', 'loader', 'memory-manager.js'));
const {
  AddressSpace, createMemoryRegion,
  MEM_COMMIT, MEM_RESERVE, MEM_DECOMMIT, MEM_RELEASE,
  PAGE_NOACCESS, PAGE_READWRITE, PAGE_READONLY,
} = mm;

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name}`); }
}
function throwsKind(fn, kind) {
  try { fn(); return false; } catch (e) { return kind ? (e.faultKind === kind || e.code === kind) : true; }
}

// 1. Reserva GRANDE esparsa: 64 MiB reservados não materializam páginas.
{
  const as = new AddressSpace();
  const base = as.virtualAlloc(0, 64 * 1024 * 1024, MEM_RESERVE, PAGE_READWRITE, 'big-reserve');
  const s = as.getStatistics();
  check('reserva 64MiB: trackedPages=0 (esparso)', s.trackedPages === 0);
  check('reserva 64MiB: páginas lógicas=16384', s.pages === 16384);
  check('reserva 64MiB: reservedBytes=64MiB', s.reservedBytes === 64 * 1024 * 1024);
  check('reserva 64MiB: leitura fault reserved_not_committed', throwsKind(() => as.readU8(base), 'reserved_not_committed'));

  // 2. Commit parcial de 1 página: só ela materializa; vizinha segue reservada.
  as.virtualAlloc(base, 0x1000, MEM_COMMIT, PAGE_READWRITE);
  const s2 = as.getStatistics();
  check('commit parcial: trackedPages<=1', s2.trackedPages <= 1);
  as.writeU8(base + 0x10, 0xAB);
  check('commit parcial: write/read na página commitada', as.readU8(base + 0x10) === 0xAB);
  check('commit parcial: vizinha ainda reservada (fault)', throwsKind(() => as.readU8(base + 0x1000), 'reserved_not_committed'));
  check('commit parcial: bytes committed=4KiB', as.getStatistics().committedBytes === 0x1000);
}

// 3. Reserva+commit total pequeno: padrão COMMITTED, mapa vazio, cross-page.
{
  const as = new AddressSpace();
  const base = as.virtualAlloc(0, 0x2000, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE, 'full');
  check('commit total: trackedPages=0', as.getStatistics().trackedPages === 0);
  as.writeU8(base + 0x1001, 0x7E);
  check('commit total: write/read', as.readU8(base + 0x1001) === 0x7E);
  as.writeBytes(base + 0xFFE, new Uint8Array([1, 2, 3, 4]));
  check('cross-page: readBytes atravessa fronteira', as.readU32(base + 0xFFE) === 0x04030201);
  const q = as.virtualQuery(base + 0x800);
  check('query: faixa committed única cobre as 2 páginas', q.state === 'committed' && q.regionSize === 0x2000);

  // 4. Protect subrange: retorna proteção anterior; NOACCESS bloqueia leitura.
  const old = as.virtualProtect(base + 0x1000, 0x1000, PAGE_NOACCESS);
  check('protect: retorno = PAGE_READWRITE anterior', old === PAGE_READWRITE);
  check('protect NOACCESS: leitura fault access_violation', throwsKind(() => as.readU8(base + 0x1000), 'access_violation'));
  check('protect: página 0 segue legível', as.readU8(base) === 0);
  as.virtualProtect(base + 0x1000, 0x1000, PAGE_READONLY);
  check('protect READONLY: leitura volta (byte do cross-page)', as.readU8(base + 0x1001) === 4);
  check('protect READONLY: escrita fault access_violation', throwsKind(() => as.writeU8(base + 0x1001, 1), 'access_violation'));

  // 5. Decommit + recommit nasce zerado na página afetada.
  as.virtualFree(base + 0x1000, 0x1000, MEM_DECOMMIT);
  check('decommit: leitura fault reserved', throwsKind(() => as.readU8(base + 0x1001), 'reserved_not_committed'));
  as.virtualAlloc(base + 0x1000, 0x1000, MEM_COMMIT, PAGE_READWRITE);
  check('recommit: página zerada', as.readU8(base + 0x1001) === 0);
  check('recommit: página 0 intacta', as.readU8(base + 0xFFE) === 1);

  // 8b. Release válido libera a alocação inteira; inválido lança INVALID_FREE.
  check('free inválido: lança', throwsKind(() => as.virtualFree(base + 0x10000, 0, MEM_RELEASE)));
  as.virtualFree(base, 0, MEM_RELEASE);
  check('release: query volta free', as.virtualQuery(base).state === 'free');
}

// 6. VA acima de 4 GiB sem truncamento (x64).
{
  const as = new AddressSpace();
  const hi = 0x1_0000_0000 + 0x2_0000;
  const base = as.virtualAlloc(hi, 0x2000, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE, 'hi');
  check('>4GiB: base preservada', base === hi);
  as.writeU32(base + 0xFFC, 0xDEADBEEF);
  check('>4GiB: write/read u32', as.readU32(base + 0xFFC) === 0xDEADBEEF);
  const q = as.virtualQuery(base + 0x1000);
  check('>4GiB: query base>4GiB committed', q.baseAddress === hi && q.state === 'committed');
  check('>4GiB: describeAddress sem truncar', as.describeAddress(base).includes('0x100020000'));
}

// 7. Erros tipados baratos (sem alocar).
{
  const as = new AddressSpace();
  check('oversize >2GiB: INVALID_PARAMETER', throwsKind(() => as.virtualAlloc(0, 0x90000000, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE), 'INVALID_PARAMETER'));
  check('tamanho 0: lança', throwsKind(() => as.virtualAlloc(0, 0, MEM_RESERVE, PAGE_READWRITE)));
  check('leitura não mapeada: fault unmapped', throwsKind(() => as.readU8(0x777000), 'unmapped_memory'));
}

// 9. createMemoryRegion lazy: buffer null até o registro materializar.
{
  const as = new AddressSpace();
  const region = createMemoryRegion('lazy-test', 0x500000, 0x4000);
  check('createMemoryRegion: buffer null (lazy)', region.buffer === null && region.u8 === null);
  as.addRegion(region);
  check('addRegion committed: buffer materializado', region.buffer !== null && region.buffer.byteLength > 0);
  as.writeU8(0x500010, 0x5A);
  check('lazy: write/read após registro', as.readU8(0x500010) === 0x5A);
}

console.log(`test-memory: ${pass}/${pass + fail} casos`);
process.exit(fail ? 1 : 0);
