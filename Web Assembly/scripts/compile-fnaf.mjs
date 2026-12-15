#!/usr/bin/env node
/**
 * Compile helper do harness FNAF: compila a engine (emulator + Win32Runtime)
 * de Web Assembly/Biblioteca para CommonJS em DEFAULT_OUT_DIR.
 *
 * Por que não `--module nodenext` (comando sugerido na tarefa)? Os fontes usam
 * imports relativos sem extensão; com nodenext o tsc falha (TS2834/TS2835) e
 * emite só emulator.js, que o Node ESM não resolve. CommonJS resolve sem
 * extensão — inclusive o `require('./cpu')` dentro do cpu-x64 compilado.
 *
 * Uso: node scripts/compile-fnaf.mjs [--force] [--out=<dir>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Sobe a partir do script até achar a raiz do repo (scripts/ fica dentro de
// "Web Assembly/scripts/" desde a reorganização — '..' simples não basta).
function findRepoRoot() {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'Web Assembly', 'Biblioteca'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
}
export const REPO_ROOT = findRepoRoot();
// Portável: FNAF_OUT explícito ou tmpdir do SO (antes: caminho absoluto Windows
// hardcoded, que quebrava o `npm test` em runners Linux de CI).
export const DEFAULT_OUT_DIR = process.env.FNAF_OUT || path.join(os.tmpdir(), 'vessieos', 'fnaf-out');
export const BIBLIOTECA_DIR = path.join(REPO_ROOT, 'Web Assembly', 'Biblioteca');

const ENTRY_POINTS = [
  'Web Assembly/Biblioteca/engine/emulator.ts',
  'Web Assembly/Biblioteca/engine/win32/runtime.ts',
];

export function enginePaths(outDir = DEFAULT_OUT_DIR) {
  return {
    outDir,
    emulatorJs: path.join(outDir, 'engine', 'emulator.js'),
    runtimeJs: path.join(outDir, 'engine', 'win32', 'runtime.js'),
  };
}

export function isCompiled(outDir = DEFAULT_OUT_DIR) {
  const p = enginePaths(outDir);
  return fs.existsSync(p.emulatorJs) && fs.existsSync(p.runtimeJs);
}

/** true se algum .ts da Biblioteca é mais novo que o emulator.js compilado. */
export function isStale(outDir = DEFAULT_OUT_DIR) {
  const { emulatorJs } = enginePaths(outDir);
  if (!fs.existsSync(emulatorJs)) return true;
  const compiledAt = fs.statSync(emulatorJs).mtimeMs;
  let newest = 0;
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile() && ent.name.endsWith('.ts')) {
        const m = fs.statSync(p).mtimeMs;
        if (m > newest) newest = m;
      }
    }
  };
  try { walk(BIBLIOTECA_DIR); } catch { return true; }
  return newest > compiledAt;
}

/** Compila se faltar/desatualizada (ou se force=true). Retorna { compiled, outDir, emulatorJs, runtimeJs }. */
export function compileEngine({ outDir = DEFAULT_OUT_DIR, force = false } = {}) {
  const paths = enginePaths(outDir);
  if (!force && isCompiled(outDir) && !isStale(outDir)) return { compiled: false, stale: false, ...paths };

  const args = [
    ...ENTRY_POINTS,
    '--module', 'commonjs',
    '--target', 'es2022',
    '--moduleResolution', 'node10',
    '--skipLibCheck',
    '--noEmitOnError', 'false',
    '--esModuleInterop',
    '--outDir', outDir,
  ];
  const tscBin = path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  const res = fs.existsSync(tscBin)
    ? spawnSync(process.execPath, [tscBin, ...args], { cwd: REPO_ROOT, stdio: 'inherit' })
    : spawnSync('npx', ['tsc', ...args], {
        cwd: REPO_ROOT,
        stdio: 'inherit',
        shell: process.platform === 'win32',
      });
  if (res.error) throw res.error;
  // O tsc emite o JS mesmo com erros de tipo (ex.: pré-existentes em
  // retrotick/emu-window.ts, DOM/WebGL): exit != 0 NÃO é fatal se a saída existe.
  if (!isCompiled(outDir)) {
    throw new Error(`tsc falhou (exit ${res.status}) e a saída esperada não existe em ${outDir} (engine/emulator.js)`);
  }
  if (res.status !== 0) {
    console.warn(`[compile-fnaf] aviso: tsc saiu com ${res.status} (erros de tipo), mas a emissão JS foi gerada e será usada.`);
  }
  return { compiled: true, stale: true, tscExit: res.status, ...paths };
}

export const ensureCompiled = compileEngine;

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const argv = process.argv.slice(2);
  const force = argv.includes('--force');
  const outArg = argv.find((a) => a.startsWith('--out='));
  const outDir = outArg ? outArg.slice('--out='.length) : DEFAULT_OUT_DIR;
  try {
    const r = compileEngine({ outDir, force });
    console.log(`compile-fnaf: ${r.compiled ? 'compilado' : 'já compilado (use --force)'} -> ${r.outDir}`);
    console.log(`emulator.js: ${r.emulatorJs}`);
    console.log(`runtime.js : ${r.runtimeJs}`);
  } catch (err) {
    console.error(`compile-fnaf FALHOU: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
