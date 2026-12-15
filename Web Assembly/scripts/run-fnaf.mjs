#!/usr/bin/env node
/**
 * Harness headless reutilizável: executa um PE (Unity IL2CPP) na engine em
 * src/hook/api/Biblioteca, de verdade, sem dump/decompilação do binário.
 *
 * Fluxo: lê os bytes do exe (fs) -> EmulatorEngine + Win32Runtime (compilados
 * em FNAF_OUT via compile-fnaf.mjs) -> onLog coletando -> loadPE -> install
 * -> run(maxSteps). Imprime stopReason, steps (snapshot), faults (10 primeiros)
 * e as últimas 40 linhas de log.
 *
 * Uso:
 *   node scripts/run-fnaf.mjs [exe] [maxSteps]
 *   node scripts/run-fnaf.mjs --exe=<caminho> --max-steps=<n> [--compile|--no-compile] [--out=<dir>]
 * Env: FNAF_EXE, FNAF_MAX_STEPS (ou MAX_STEPS), FNAF_OUT, FNAF_COMPILE=1, FNAF_NO_COMPILE=1
 * Exit: 0 se engine.run() retornou (qualquer stopReason); 1 se uma fase lançou exceção.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { compileEngine, DEFAULT_OUT_DIR, isCompiled } from './compile-fnaf.mjs';

const DEFAULT_EXE = 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game\\FAP N.A.F. ARCADE MODE.exe';
const DEFAULT_MAX_STEPS = 2_000_000;
const MAX_STORED_LOGS = 10_000;
const LOG_TAIL = 40;

function parseArgs(argv) {
  const out = {
    exe: process.env.FNAF_EXE || DEFAULT_EXE,
    maxSteps: Number.parseInt(process.env.FNAF_MAX_STEPS || process.env.MAX_STEPS || '', 10) || DEFAULT_MAX_STEPS,
    outDir: process.env.FNAF_OUT || DEFAULT_OUT_DIR,
    forceCompile: process.env.FNAF_COMPILE === '1',
    noCompile: process.env.FNAF_NO_COMPILE === '1',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    const key = eq >= 0 ? a.slice(0, eq) : a;
    const val = eq >= 0 ? a.slice(eq + 1) : argv[i + 1];
    const take = () => { if (eq < 0) i++; return val; };
    if (key === '--site') out.site = true;
    else if (key === '--exe') out.exe = take();
    else if (key === '--max-steps' || key === '--steps' || key === '--maxSteps') out.maxSteps = Number.parseInt(take(), 10) || out.maxSteps;
    else if (key === '--out' || key === '--out-dir') out.outDir = take();
    else if (key === '--compile' || key === '--force-compile') out.forceCompile = true;
    else if (key === '--no-compile') out.noCompile = true;
    else if (a.startsWith('--')) throw new Error(`arg desconhecido: ${a}`);
    else if (/^\d+$/.test(a)) out.maxSteps = Number.parseInt(a, 10);
    else out.exe = a;
  }
  return out;
}

function hexAddr(v) {
  if (typeof v === 'bigint') return '0x' + v.toString(16).toUpperCase().padStart(16, '0');
  if (typeof v === 'number' && Number.isFinite(v)) {
    const u = v >>> 0;
    return '0x' + u.toString(16).toUpperCase().padStart(v > 0xffffffff ? 16 : 8, '0');
  }
  return String(v);
}

function safeJson(v) {
  try {
    return JSON.stringify(v, (_k, val) => (typeof val === 'bigint' ? `0x${val.toString(16)}n` : val), 2);
  } catch {
    return String(v);
  }
}

/** Formata CpuStopReason aceitando tanto o formato x86 (eip) quanto x64 (rip). */
function formatStopReason(r) {
  if (!r) return 'not-run';
  const addr = r.eip ?? r.rip;
  switch (r.kind) {
    case 'halted': return `halted (${r.message})`;
    case 'error': return `error @ ${hexAddr(addr)}: ${r.message}`;
    case 'fault': return `fault(${r.faultKind}) @ ${hexAddr(addr)}: ${r.message}`;
    case 'hle_call': return `hle_call ${r.import?.displayName ?? '?'} (ret=${hexAddr(r.returnAddress)})`;
    case 'interrupt': return `interrupt ${r.vector} @ ${hexAddr(addr)}`;
    case 'breakpoint': return `breakpoint @ ${hexAddr(addr)}`;
    case 'step_limit': return 'step_limit';
    case 'running': return 'running';
    default: return safeJson(r);
  }
}

function formatFault(f, i) {
  const addr = f?.eip ?? f?.rip;
  const bytes = Array.isArray(f?.bytes) && f.bytes.length
    ? ' bytes=' + f.bytes.slice(0, 16).map((b) => (b & 0xff).toString(16).padStart(2, '0')).join('')
    : '';
  return `#${i + 1} ${f?.kind ?? '?'} @ ${hexAddr(addr)} (count=${f?.count ?? 1}): ${f?.message ?? ''}${bytes}`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.site) {
    console.log('[run-fnaf --site] teste no navegador (mesmo exe, via site):');
    console.log('  1) servidor do jogo:  node "Web Assembly\\scripts\\serve-game.mjs"');
    console.log('  2) dev server do OS:  npm run dev');
    console.log('  3) abra:              http://localhost:5173/?autoexe=http://localhost:8791/game/');
    console.log('  (o Emulador baixa o manifesto+arquivos e lança o PE sozinho;');
    console.log('   as janelas Jogo/Console/Memória mostram o estado real ao vivo.)');
  }
  console.log('[run-fnaf] exe      :', opts.exe);
  console.log('[run-fnaf] maxSteps :', opts.maxSteps);
  console.log('[run-fnaf] outDir   :', opts.outDir);

  const logs = [];
  const logTail = [];
  let totalLogs = 0;
  const onLog = (level, message) => {
    totalLogs++;
    const entry = { level, message: String(message) };
    if (logs.length < MAX_STORED_LOGS) logs.push(entry);
    logTail.push(entry);
    if (logTail.length > LOG_TAIL) logTail.shift();
  };

  let engine = null;
  let runtime = null;
  let stopReason;
  let phaseError = null; // { phase, err }
  let loadMs = null;
  let runMs = null;
  let exeBytes = 0;

  const phases = [];
  try {
    // compila (se faltar) / importa / lê / carrega / instala / roda, registrando a fase do erro
    phases.push('compile');
    if (!opts.noCompile || opts.forceCompile) {
      const r = compileEngine({ outDir: opts.outDir, force: opts.forceCompile });
      console.log(r.compiled ? '[run-fnaf] compilação: feita (fonte nova ou --compile).' : '[run-fnaf] compilação: reutilizada (já atual; --compile força).');
    } else if (!isCompiled(opts.outDir)) {
      throw new Error(`engine não compilada em ${opts.outDir} e --no-compile foi dado; rode scripts/compile-fnaf.mjs`);
    }

    phases.push('import');
    const requireCjs = createRequire(import.meta.url);
    const { EmulatorEngine } = requireCjs(path.join(opts.outDir, 'engine', 'emulator.js'));
    const { Win32Runtime } = requireCjs(path.join(opts.outDir, 'engine', 'win32', 'runtime.js'));
    if (typeof EmulatorEngine !== 'function' || typeof Win32Runtime !== 'function') {
      throw new Error('imports compilados não expõem EmulatorEngine/Win32Runtime como construtores');
    }

    phases.push('read');
    const buf = fs.readFileSync(opts.exe);
    exeBytes = buf.byteLength;
    const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

    phases.push('construct');
    engine = new EmulatorEngine({ maxStepsPerRun: opts.maxSteps });
    engine.onLog(onLog);
    // host.log: Win32Runtime.log() encaminha p/ host.log (sem host, logs da API se perdem)
    runtime = new Win32Runtime(engine, { log: onLog });

    phases.push('loadPE');
    let t = performance.now();
    engine.loadPE(arrayBuffer, path.basename(opts.exe));
    loadMs = Math.round(performance.now() - t);

    phases.push('mount');
    // Monta as DLLs irmãs do exe (UnityPlayer/GameAssembly/baselib) no VFS
    // ANTES do install: é o que permite ao runtime ligar a UnityPlayer real.
    try {
      const dir = path.dirname(opts.exe);
      const files = [];
      for (const nome of ['UnityPlayer.dll', 'GameAssembly.dll', 'baselib.dll']) {
        const p = path.join(dir, nome);
        if (fs.existsSync(p)) files.push({ name: nome, data: new Uint8Array(fs.readFileSync(p)) });
      }
      // Arquivos pequenos do _Data (boot.config/app.info/levels/sharedassets
      // miúdos): o init da Unity lê vários deles; os assets gigantes ficam de
      // fora (streaming real exigiria FS sob demanda).
      try {
        const dataDirName = fs.readdirSync(dir).find((n) => /_Data$/i.test(n));
        if (dataDirName) {
          const dataDir = path.join(dir, dataDirName);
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
          console.log(`[run-fnaf] VFS: +${files.length} arquivo(s) do _Data (menores)`); 
        }
      } catch (e) {
        console.log('[run-fnaf] mount do _Data falhou (segue sem):', e instanceof Error ? e.message : String(e));
      }
      if (files.length) {
        runtime.mountFiles(files, path.basename(opts.exe));
        console.log(`[run-fnaf] VFS: ${files.length} DLL(s) montada(s) (${files.map((f) => f.name).join(', ')})`);
      }
    } catch (e) {
      console.log('[run-fnaf] mount de DLLs falhou (segue sem):', e instanceof Error ? e.message : String(e));
    }

    phases.push('install');
    runtime.install();

    phases.push('run');
    t = performance.now();
    stopReason = engine.run(opts.maxSteps);
    runMs = Math.round(performance.now() - t);
  } catch (err) {
    phaseError = { phase: phases[phases.length - 1] ?? 'setup', err };
  }

  // ---- relatório (sempre que a engine existir) ----
  let snapshot = null;
  let faults = [];
  try { snapshot = engine?.getSnapshot?.() ?? null; } catch { snapshot = null; }
  try { faults = engine?.getFaults?.() ?? []; } catch { faults = []; }
  if (!Array.isArray(faults)) faults = [];
  const steps = snapshot?.steps ?? engine?.cpu?.steps ?? null;

  const line = (s = '') => console.log(s);
  line('');
  line('=== RESULTADO ===');
  line(`exeBytes   : ${exeBytes}`);
  line(`arch       : ${engine?.arch ?? 'NÃO OBSERVADO'}`);
  line(`stopReason : ${formatStopReason(stopReason)}`);
  line(`stopReason(raw): ${safeJson(stopReason)}`);
  line(`steps      : ${steps}`);
  line(`snapshot   : ${safeJson(snapshot)}`);
  line(`exitCode   : ${runtime?.processExitCode ?? null} (processExited=${runtime?.processExited ?? 'NÃO OBSERVADO'})`);
  line(`loadMs=${loadMs} runMs=${runMs}`);
  if (phaseError) {
    line(`ERRO fase=${phaseError.phase}: ${phaseError.err instanceof Error ? `${phaseError.err.name}: ${phaseError.err.message}` : String(phaseError.err)}`);
  }
  line('');
  line(`--- faults (${faults.length} únicos; mostrando os primeiros ${Math.min(10, faults.length)}) ---`);
  if (faults.length === 0) line('(nenhum fault registrado)');
  faults.slice(0, 10).forEach((f, i) => line(formatFault(f, i)));
  line('');
  line(`--- log: ${totalLogs} linhas no total (armazenadas: ${logs.length}) ---`);
  line('--- primeiras 20 linhas de log ---');
  logs.slice(0, 20).forEach((e) => line(`[${e.level}] ${e.message}`));
  line(`--- últimas ${LOG_TAIL} linhas de log ---`);
  logTail.forEach((e) => line(`[${e.level}] ${e.message}`));

  return phaseError ? 1 : 0;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  // process.exit explícito: a engine mantém timers/handles que seguram o
  // event loop do Node após o fim do run (o processo não terminaria sozinho).
  try {
    process.exit(await main());
  } catch (err) {
    console.error(`[run-fnaf] FALHOU antes do relatório: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`);
    process.exit(1);
  }
}
