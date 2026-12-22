#!/usr/bin/env node
// Regressão P0 (Prompt Master Correção Total, F1): sessao.load() transferia o
// ArrayBuffer principal só na lista `transfer`, sem incluí-lo no payload que
// send() espalha — o frame nunca recebia d.bytes e jamais chamava o loader
// (silêncio → watchdog 20s/120s). Este teste exige bytes no payload E no
// transfer, nos caminhos direto (ready) e enfileirado (flush no emu:ready).
// Uso: node "Web Assembly/scripts/test-payload.mjs"
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vessieos-payload-'));
const tsc = path.join(REPO, 'node_modules', 'typescript', 'bin', 'tsc');
const sessaoTs = path.join(REPO, 'Web Assembly', 'Biblioteca', 'sessao.ts');
const run = spawnSync(process.execPath, [tsc, sessaoTs, '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck', '--strict', '--outDir', outDir], { encoding: 'utf8' });
if (run.status !== 0 || run.error || !fs.existsSync(path.join(outDir, 'sessao.js'))) {
  console.log(`FAIL compilar sessao.ts (status=${run.status}): ${run.stdout} ${run.stderr} ${run.error ?? ''}`);
  process.exit(1);
}
process.on('exit', () => { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* tmp */ } });

// Shim mínimo de DOM para o construtor do host (Node não tem window/document).
globalThis.window = {
  addEventListener() { /* captura não necessária */ },
  setInterval: () => 0,
  setTimeout: (fn) => setTimeout(fn, 0),
  location: { origin: 'http://localhost' },
};
globalThis.document = { visibilityState: 'visible' };

const req = createRequire(import.meta.url);
const { EmulatorHost } = (() => {
  const m = req(path.join(outDir, 'sessao.js'));
  return { EmulatorHost: m.EmulatorHost ?? null };
})();
// A classe é interna ao módulo (só o singleton é exportado): usa-se o singleton.
const host = req(path.join(outDir, 'sessao.js')).emulatorHost;
if (!host) { console.log('FAIL singleton emulatorHost ausente'); process.exit(1); }
void EmulatorHost;

let pass = 0; let fail = 0;
const check = (name, cond) => { if (cond) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name}`); } };

function fakeFrame(captured) {
  return {
    contentWindow: { postMessage: (msg, origin, transfer) => captured.push({ msg, origin, transfer: transfer ?? [] }) },
    removeAttribute() { /* noop */ },
    src: '',
  };
}

// Caminho direto: frame ready → postMessage imediato com bytes no payload.
{
  const captured = [];
  host.beginSession();
  host.attach(fakeFrame(captured));
  host.ready = true;
  const main = new ArrayBuffer(16);
  const dep = new ArrayBuffer(8);
  host.load('pe', main, 'prog.exe', [{ name: 'dep.dll', bytes: dep }]);
  const m = captured.find((c) => c.msg.type === 'emu:load-pe');
  check('direto: mensagem emu:load-pe enviada', !!m);
  check('direto: bytes no PAYLOAD (P0)', !!m && m.msg.bytes === main);
  check('direto: secundário com bytes no payload', !!m && m.msg.secondary?.[0]?.bytes === dep);
  check('direto: transfer continua levando os buffers', !!m && m.transfer.includes(main) && m.transfer.includes(dep));
  check('direto: nome no payload', !!m && m.msg.name === 'prog.exe');
  host.unloadSession('fim do caso');
}

// Caminho enfileirado: load antes do ready → flush no emu:ready mantém bytes.
{
  const captured = [];
  host.beginSession();
  const frame = fakeFrame(captured);
  host.attach(frame);
  host.ready = false;
  const main = new ArrayBuffer(32);
  host.load('retro', main, 'dos.com', []);
  check('fila: carga não sai antes do ready (ping de retry pode sair)', captured.every((c) => c.msg.type !== 'emu:load-retro'));
  host.onMessage({ source: frame.contentWindow, origin: 'http://localhost', data: { token: host.token, type: 'emu:ready', payload: {} } });
  const m = captured.find((c) => c.msg.type === 'emu:load-retro');
  check('fila: flush envia emu:load-retro', !!m);
  check('fila: bytes no payload após flush (P0)', !!m && m.msg.bytes === main);
  check('fila: transfer inclui o buffer', !!m && m.transfer.includes(main));
  host.unloadSession('fim do caso');
}

console.log(`test-payload: ${pass}/${pass + fail} casos`);
process.exit(fail ? 1 : 0);
