#!/usr/bin/env node
// Servidor estático mínimo (localhost) para o teste ponta-a-ponta no site:
// serve a pasta do jogo com CORS e gera /manifest.json com exe + DLLs +
// arquivos pequenos do _Data (os mesmos limites do launcher: <=64MB/arquivo,
// <=512MB total). Uso:
//   node "Web Assembly/scripts/serve-game.mjs" [gameDir] [port]
// depois abra no navegador: http://localhost:5173/?autoexe=http://localhost:8791/game/
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const gameDir = process.argv[2] || 'C:\\Users\\kauat\\Pictures\\Vessie-OS\\Fnaf\\Game';
const port = Number(process.argv[3] || process.env.GAME_PORT || 8791);
const MAX_FILE = 64 * 1024 * 1024;
const MAX_TOTAL = 512 * 1024 * 1024;

function walk(dir, relBase, out, budget) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    const rel = relBase ? `${relBase}/${e.name}` : e.name;
    if (e.isDirectory()) { walk(abs, rel, out, budget); continue; }
    if (!e.isFile()) continue;
    let size = 0;
    try { size = fs.statSync(abs).size; } catch { continue; }
    const isExe = /\.exe$/i.test(e.name);
    const isDll = /\.dll$/i.test(e.name);
    const inData = /_Data[\\/]/i.test(abs);
    if (!isExe && !isDll && !(inData && size <= 16 * 1024 * 1024)) continue;
    if (size > MAX_FILE && !isExe) continue;
    if (budget.used + size > MAX_TOTAL && !isExe) continue;
    budget.used += size;
    out.push({ path: rel, size });
  }
}

const files = [];
walk(gameDir, '', files, { used: 0 });
files.sort((a, b) => {
  const rank = (p) => (/\.dll$/i.test(p) ? 0 : /\.exe$/i.test(p) ? 1 : 2);
  return rank(a.path) - rank(b.path) || a.size - b.size;
});
const manifest = JSON.stringify(files);

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  const url = new URL(req.url || '/', 'http://localhost');
  const rel = decodeURIComponent(url.pathname.replace(/^\/game\//, ''));
  if (rel === 'manifest.json' || rel === '') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(manifest);
    return;
  }
  const abs = path.join(gameDir, rel);
  if (!abs.startsWith(gameDir) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    res.writeHead(404); res.end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': fs.statSync(abs).size });
  fs.createReadStream(abs).pipe(res);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`serve-game: http://localhost:${port}/game/ (${files.length} arquivo(s) no manifesto)`);
  console.log(`teste: abra http://localhost:5173/?autoexe=http://localhost:${port}/game/`);
});
