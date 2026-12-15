// Loop FNAF: compila a engine -> executa o exe -> mapeia a memória no fault
// (IA local LM Studio ou heurísticas) -> grava a lista completa de correções
// em docs/fnaf-memory-map.json para os agentes de correção consumirem.
//
// Uso: node "Web Assembly/scripts/fnaf-loop.mjs" [maxSteps]  (a partir da raiz do repo)
// Env: FNAF_LM_URL (default http://localhost:1234/v1), FNAF_LM_MODEL, FNAF_EXE
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = process.cwd();
const TMP = join(process.env.TEMP || 'C:\\Users\\kauat\\AppData\\Local\\Temp', 'opencode');
const OUT = join(TMP, 'fnaf-out');
const AI_OUT = join(TMP, 'fnaf-ai-out');
const EXE = process.env.FNAF_EXE || 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game\\FAP N.A.F. ARCADE MODE.exe';
const MAX_STEPS = Number(process.argv[2] || process.env.FNAF_MAX_STEPS || 2000000);
const MAP_PATH = join(ROOT, 'docs', 'fnaf-memory-map.json');

console.log('[loop] compilando engine + mapper IA…');
execFileSync(process.execPath, [join(SCRIPT_DIR, 'compile-fnaf.mjs')], { stdio: 'inherit' });
execFileSync(process.execPath, [
  join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
  join(ROOT, 'src', 'hook', 'api', 'Biblioteca', 'engine', 'decipher', 'ai-mapper.ts'),
  '--module', 'commonjs', '--target', 'es2022', '--moduleResolution', 'node10',
  '--skipLibCheck', '--outDir', AI_OUT,
], { stdio: 'inherit' });

const require = createRequire(import.meta.url);
const { EmulatorEngine } = require(join(OUT, 'engine', 'emulator.js'));
const { Win32Runtime } = require(join(OUT, 'engine', 'win32', 'runtime.js'));
const { analyzeFault } = require(join(AI_OUT, 'ai-mapper.js'));

console.log('[loop] executando', EXE);
const bytes = readFileSync(EXE);
const logs = [];
const engine = new EmulatorEngine({ maxStepsPerRun: 200000 });
engine.onLog((level, msg) => {
  const line = `[${level}] ${msg}`;
  logs.push(line);
  if (logs.length > 400) logs.splice(0, logs.length - 400);
});
let stopReason;
let loadError = null;
let loadedInfo = null;
try {
  const loaded = engine.loadPE(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), 'FAP N.A.F. ARCADE MODE.exe');
  loadedInfo = loaded;
  const runtime = new Win32Runtime(engine, null);
  // Monta as DLLs irmãs no VFS antes do install (UnityPlayer real entra em cena).
  try {
    const exeDir = 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game';
    const mfiles = [];
    for (const nome of ['UnityPlayer.dll', 'GameAssembly.dll', 'baselib.dll']) {
      const p = exeDir + '\\' + nome;
      if (existsSync(p)) mfiles.push({ name: nome, data: new Uint8Array(readFileSync(p)) });
    }
    if (mfiles.length) runtime.mountFiles(mfiles, 'FAP N.A.F. ARCADE MODE.exe');
  } catch { /* segue sem montar */ }
  runtime.install();
  stopReason = engine.run(MAX_STEPS);
} catch (err) {
  loadError = err;
}
const snap = engine.getSnapshot?.() ?? null;
const faults = (engine.getFaults?.() ?? []).map((f) => ({ kind: f.kind, message: f.message, eip: f.eip }));
const sections = (loadedInfo?.image?.sections ?? loadedInfo?.sections ?? []).map((s) => ({
  name: String(s.name ?? '?'), va: Number(s.virtualAddress ?? s.va ?? 0), size: Number(s.virtualSize ?? s.size ?? 0),
}));
const importsMissing = [...new Set(
  logs.filter((l) => /não resolvido|sem handler|stub/i.test(l))
    .map((l) => { const m = l.match(/([A-Z0-9_]+\.DLL!)?([A-Za-z0-9_]+)/i); return m ? l.slice(0, 120) : null; })
    .filter(Boolean),
)].slice(0, 20);

const faultCtx = {
  target: EXE,
  stopKind: stopReason?.kind ?? (loadError ? 'load_error' : 'unknown'),
  stopMessage: loadError ? loadError.message : (stopReason?.message ?? ''),
  eip: snap?.eip ?? stopReason?.eip,
  steps: snap?.steps,
  regs: snap?.regs,
  faults,
  recentLogs: logs.slice(-40),
  sections,
  importsMissing,
};

console.log('[loop] consultando IA local (LM Studio)…');
const report = await analyzeFault(faultCtx, {
  baseUrl: process.env.FNAF_LM_URL || 'http://localhost:1234/v1',
  model: process.env.FNAF_LM_MODEL || 'vessie-e4b@f16',
  timeoutMs: 60000,
});

mkdirSync(join(ROOT, 'docs'), { recursive: true });
let existing = { runs: [] };
if (existsSync(MAP_PATH)) {
  try { existing = JSON.parse(readFileSync(MAP_PATH, 'utf8')); } catch { existing = { runs: [] }; }
}
const runEntry = {
  at: report.generatedAt,
  source: report.source,
  fingerprint: report.fingerprint ?? null,
  fingerprintSource: report.fingerprintSource ?? null,
  model: report.model ?? null,
  steps: faultCtx.steps ?? null,
  stopKind: faultCtx.stopKind,
  stopMessage: faultCtx.stopMessage,
  eip: faultCtx.eip !== undefined ? '0x' + (faultCtx.eip >>> 0).toString(16).toUpperCase() : null,
  suggestions: report.suggestions,
};
const fixList = new Map();
for (const s of [...(existing.fixList ?? []), ...report.suggestions]) {
  const key = `${s.subsystem}|${s.title}`;
  if (!fixList.has(key)) fixList.set(key, s);
}
const doc = {
  updatedAt: report.generatedAt,
  target: EXE,
  currentFault: faultCtx,
  fixList: [...fixList.values()],
  runs: [...(existing.runs ?? []), runEntry].slice(-20),
};
writeFileSync(MAP_PATH, JSON.stringify(doc, null, 2) + '\n');

console.log('\n=== FNAF LOOP ===');
console.log(`steps: ${faultCtx.steps ?? '?'} | stop: ${faultCtx.stopKind} ${faultCtx.stopMessage || ''}`);
console.log(`análise: ${report.source}${report.model ? ` (${report.model})` : ''}`);
console.log(`sugestões (${report.suggestions.length}):`);
for (const s of report.suggestions) console.log(`  [${s.priority}] (${s.subsystem}) ${s.title} → ${s.file}`);
console.log(`mapa completo: docs/fnaf-memory-map.json (fixList total: ${doc.fixList.length})`);
process.exit(0);
