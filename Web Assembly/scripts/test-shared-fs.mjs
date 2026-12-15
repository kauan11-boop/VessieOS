#!/usr/bin/env node
// Teste do adaptador de FS compartilhado (src/os/sharedFs.ts): conversão
// Explorador <-> Terminal preservando id/kind/src/deviceId/content/modified
// e idempotência da ida-e-volta. Uso: node "Web Assembly/scripts/test-shared-fs.mjs"
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const tmpDir = path.join(repo, 'Web Assembly', 'modules', 'sharedfs-test');
fs.mkdirSync(tmpDir, { recursive: true });
// spawnSync por argv via node+tsc local (sem shell): idêntico em Windows e Linux/CI.
const tscBin = path.join(repo, 'node_modules', 'typescript', 'bin', 'tsc');
const tscRes = spawnSync(process.execPath, [tscBin,
  'src/os/sharedFs.ts',
  '--module', 'commonjs', '--target', 'es2022', '--skipLibCheck', '--outDir', tmpDir,
], { cwd: repo, stdio: 'pipe' });
if (tscRes.status !== 0) {
  console.error(tscRes.stderr?.toString() || tscRes.stdout?.toString() || 'tsc falhou');
  process.exit(1);
}
const req = createRequire(import.meta.url);
const cjsPath = path.join(tmpDir, 'sharedFs.cjs');
fs.copyFileSync(path.join(tmpDir, 'sharedFs.js'), cjsPath);
const { explorerTreeToVNode, vnodeToExplorerTree } = req(cjsPath);

let pass = 0;
let fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name}`); }
}

const expRoot = {
  id: 'root-1', name: '', kind: 'folder', modified: '2026-01-01T00:00:00.000Z',
  children: [
    {
      id: 'f-docs', name: 'Documentos', kind: 'folder', modified: '2026-01-02T00:00:00.000Z',
      children: [
        { id: 'f-txt', name: 'notas.txt', kind: 'text', content: 'olá', modified: '2026-01-03T00:00:00.000Z' },
      ],
    },
    { id: 'f-img', name: 'estrada.jpg', kind: 'image', src: 'https://example.com/estrada.jpg', modified: '2026-01-04T00:00:00.000Z' },
    {
      id: 'f-usb', name: 'PENDRIVE', kind: 'folder', deviceId: 'dev-9', modified: '2026-01-05T00:00:00.000Z',
      children: [{ id: 'f-usb1', name: 'foto.png', kind: 'image', content: 'data:image/png;base64,x', modified: '2026-01-06T00:00:00.000Z' }],
    },
  ],
};

const v = explorerTreeToVNode(expRoot, 'ana');
check('wrapper Usuarios/ana', v.children?.[0]?.name === 'Usuários' && v.children?.[0]?.children?.[0]?.name === 'ana');
const userKids = v.children[0].children[0].children;
check('filhos do usuario = filhos da raiz', userKids.length === 3 && userKids[0].name === 'Documentos');
check('preserva src de imagem', userKids[1].src === 'https://example.com/estrada.jpg' && userKids[1].kind === 'image');
check('preserva deviceId', userKids[2].deviceId === 'dev-9');
check('preserva content', userKids[0].children[0].content === 'olá');

const back = vnodeToExplorerTree(v);
check('volta sem wrapper', back.name === '' && back.children.length === 3 && back.children[0].name === 'Documentos');
// Comparação estrutural (ordem de chaves não importa).
const canon = (o) => JSON.stringify(o, (_k, val) => (val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b))) : val));
check('round-trip preserva campos', canon(back) === canon(expRoot));

// Idempotência: segunda ida-e-volta não muda nada.
const v2 = explorerTreeToVNode(back, 'ana');
check('idempotente', canon(v2) === canon(v));

// VNode "cru" estilo buildFS antigo (sem id/kind) ganha campos ao salvar.
const cru = {
  name: '', dir: true,
  children: [{ name: 'Usuários', dir: true, children: [{ name: 'bob', dir: true, children: [{ name: 'a.txt', dir: false, content: 'x' }, { name: 'p.png', dir: false }] }] }],
};
const expCru = vnodeToExplorerTree(cru);
check('vnode cru: unwrap + kinds por extensao', expCru.children.length === 2 && expCru.children[0].kind === 'text' && expCru.children[1].kind === 'image' && typeof expCru.children[0].id === 'string');

if (fail) { console.log(`FAIL test-shared-fs: ${fail}/${pass + fail} casos`); process.exit(1); }
console.log(`PASS test-shared-fs: ${pass}/${pass} casos`);
