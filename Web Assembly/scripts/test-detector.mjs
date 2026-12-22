#!/usr/bin/env node
// Teste do detector de executáveis (Prompt Master §4/§21): headers sintéticos
// MZ/NE/PE32/PE32+/ARM64/COM/desconhecido + header REAL do FNAF (só leitura
// dos primeiros 4 KiB). Uso: node "Web Assembly/scripts/test-detector.mjs"
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const tmpDir = process.env.FNAF_OUT ? path.join(process.env.FNAF_OUT, 'detector-test') : path.join(repo, 'Web Assembly', 'modules', 'detector-test');
fs.mkdirSync(tmpDir, { recursive: true });
// spawnSync por argv via node+tsc local (sem shell): idêntico em Windows e Linux/CI.
const tscBin = path.join(repo, 'node_modules', 'typescript', 'bin', 'tsc');
const tscRes = spawnSync(process.execPath, [tscBin,
  'Web Assembly/Biblioteca/detector.ts',
  'Web Assembly/Biblioteca/runtime-manager.ts',
  '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck', '--outDir', tmpDir,
], { cwd: repo, stdio: 'pipe' });
if (tscRes.status !== 0) {
  console.error(tscRes.stderr?.toString() || tscRes.stdout?.toString() || 'tsc falhou');
  process.exit(1);
}
const req = createRequire(import.meta.url);
// package.json do repo é "type":"module" — o JS compilado (CJS) precisa de .cjs p/ o require funcionar.
const cjsPath = path.join(tmpDir, 'detector.cjs');
fs.copyFileSync(path.join(tmpDir, 'detector.js'), cjsPath);
const { detectarExecutavel } = req(cjsPath);
const rmCjsPath = path.join(tmpDir, 'runtime-manager.cjs');
fs.copyFileSync(path.join(tmpDir, 'runtime-manager.js'), rmCjsPath);
// O require interno './detector' resolveria detector.js (escopo ESM sob
// "type":"module") — apontar a cópia .cjs para detector.cjs.
fs.writeFileSync(rmCjsPath, fs.readFileSync(rmCjsPath, 'utf8').replaceAll('require("./detector")', 'require("./detector.cjs")'));
const { selecionarBackend } = req(rmCjsPath);

function makePe({ machine, magic, entryRva = 0x1000, subsystem = 2, isDll = false, size = 512, clrRva = 0 }) {
  const b = new Uint8Array(size);
  const dv = new DataView(b.buffer);
  b[0] = 0x4d; b[1] = 0x5a;
  dv.setUint32(0x3c, 0x80, true);
  dv.setUint32(0x80, 0x00004550, true);
  dv.setUint16(0x84, machine, true);
  dv.setUint16(0x84 + 18, isDll ? 0x2000 : 0x0022, true);
  dv.setUint16(0x98, magic, true);
  dv.setUint32(0x98 + 16, entryRva, true);
  dv.setUint16(0x98 + 68, subsystem, true);
  if (clrRva) {
    const dirBase = 0x98 + (magic === 0x20b ? 112 : 96);
    dv.setUint32(dirBase + 14 * 8, clrRva, true);
    dv.setUint32(dirBase + 14 * 8 + 4, 72, true);
  }
  return b;
}
function makeNe() {
  const b = new Uint8Array(256);
  const dv = new DataView(b.buffer);
  b[0] = 0x4d; b[1] = 0x5a;
  dv.setUint32(0x3c, 0x40, true);
  b[0x40] = 0x4e; b[0x41] = 0x45; // 'NE'
  return b;
}

const casos = [];
function caso(nome, head, nameHint, esperado) {
  const d = detectarExecutavel(head, nameHint);
  const ok = d.format === esperado.format && d.arch === esperado.arch && d.backend === esperado.backend;
  casos.push({ nome, ok, d });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${nome}: ${d.format}/${d.arch} backend=${d.backend} — ${d.detail}`);
}

caso('PE32 I386 GUI', makePe({ machine: 0x014c, magic: 0x10b }), 'app.exe', { format: 'PE32', arch: 'x86', backend: 'pe' });
caso('PE32+ AMD64 GUI', makePe({ machine: 0x8664, magic: 0x20b }), 'app.exe', { format: 'PE32+', arch: 'x64', backend: 'pe' });
caso('PE32+ DLL', makePe({ machine: 0x8664, magic: 0x20b, isDll: true }), 'lib.dll', { format: 'PE32+', arch: 'x64', backend: 'pe' });
caso('PE ARM64 (unsupported honesto)', makePe({ machine: 0xaa64, magic: 0x20b }), 'app.exe', { format: 'PE32+', arch: 'arm64', backend: 'unsupported' });
caso('WIN-NE', makeNe(), 'win16.exe', { format: 'WIN-NE', arch: 'x16', backend: 'retro' });
caso('DOS MZ puro', new Uint8Array([0x4d, 0x5a, ...new Array(126).fill(0)]), 'dos.exe', { format: 'DOS-MZ', arch: 'x16', backend: 'retro' });
caso('DOS COM sem MZ', new Uint8Array([0xb8, 0x01, 0x00, 0xcd, 0x21, 0xc3]), 'prog.com', { format: 'DOS-COM', arch: 'x16', backend: 'retro' });
caso('desconhecido', new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4]), 'elf', { format: 'UNKNOWN', arch: 'unknown', backend: 'unsupported' });

// Exe real do alvo (leitura estática dos primeiros 4 KiB — sem executar nada).
const exeReal = 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game\\FAP N.A.F. ARCADE MODE.exe';
if (fs.existsSync(exeReal)) {
  const fd = fs.openSync(exeReal, 'r');
  const head = new Uint8Array(4096);
  fs.readSync(fd, head, 0, 4096, 0);
  fs.closeSync(fd);
  caso('FNAF real (PE32+ AMD64)', head, 'FAP N.A.F. ARCADE MODE.exe', { format: 'PE32+', arch: 'x64', backend: 'pe' });
} else {
  console.log('SKIP FNAF real (arquivo não encontrado)');
}

// Casos estruturais adicionais (auditoria loader PM): sem extensão, mismatch
// machine×magic (caracterização: detector roteia, loader rejeita depois) e
// e_lfanew além do head lido (caracterização: vira DOS-MZ).
caso('PE32+ sem extensao', makePe({ machine: 0x8664, magic: 0x20b }), '', { format: 'PE32+', arch: 'x64', backend: 'pe' });
caso('mismatch I386+PE32+ (rejeita na seleção)', makePe({ machine: 0x014c, magic: 0x20b }), 'x.exe', { format: 'PE32+', arch: 'x86', backend: 'unsupported' });
caso('mismatch AMD64+PE32 (rejeita na seleção)', makePe({ machine: 0x8664, magic: 0x10b }), 'x.exe', { format: 'PE32', arch: 'x64', backend: 'unsupported' });
caso('.NET CLR (rejeita na seleção)', makePe({ machine: 0x014c, magic: 0x10b, clrRva: 0x2000 }), 'app.exe', { format: 'PE32', arch: 'x86', backend: 'unsupported' });
{
  const trunc = new Uint8Array(128);
  trunc[0] = 0x4d; trunc[1] = 0x5a;
  new DataView(trunc.buffer).setUint32(0x3c, 0x800, true);
  caso('e_lfanew truncado', trunc, 'x.exe', { format: 'DOS-MZ', arch: 'x16', backend: 'retro' });
}

// Seleção de backend (runtime-manager): o teste não exercitava esta camada.
function casoSel(nome, head, hint, esperado) {
  const s = selecionarBackend(head, hint);
  const ok = s.backendId === esperado.backendId && s.hostKind === esperado.hostKind;
  casos.push({ nome, ok, d: { format: s.detection.format, arch: s.detection.arch, backend: s.hostKind ?? 'unsupported', detail: s.backendId } });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${nome}: backendId=${s.backendId} hostKind=${s.hostKind}`);
}
casoSel('sel PE32+', makePe({ machine: 0x8664, magic: 0x20b }), 'a.exe', { backendId: 'pe-x64', hostKind: 'pe' });
casoSel('sel PE32', makePe({ machine: 0x014c, magic: 0x10b }), 'a.exe', { backendId: 'pe-x86', hostKind: 'pe' });
casoSel('sel NE retro-win16', makeNe(), 'w.exe', { backendId: 'retro-win16', hostKind: 'retro' });
casoSel('sel ARM64 unsupported', makePe({ machine: 0xaa64, magic: 0x20b }), 'a.exe', { backendId: 'unsupported', hostKind: null });
casoSel('sel DLL sem hostKind', makePe({ machine: 0x8664, magic: 0x20b, isDll: true }), 'lib.dll', { backendId: 'unsupported', hostKind: null });
casoSel('sel CLR sem hostKind', makePe({ machine: 0x014c, magic: 0x10b, clrRva: 0x2000 }), 'app.exe', { backendId: 'unsupported', hostKind: null });

const falhas = casos.filter((c) => !c.ok);
if (falhas.length) {
  console.log(`FAIL test-detector: ${falhas.length}/${casos.length} casos`);
  process.exit(1);
}
console.log(`PASS test-detector: ${casos.length}/${casos.length} casos`);
