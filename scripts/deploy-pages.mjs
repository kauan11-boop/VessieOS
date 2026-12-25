#!/usr/bin/env node
/**
 * Deploy local em um comando: build do site + Docker (nginx estático).
 *
 * O GitHub Pages em si é hospedagem ESTÁTICA: ele publica o `dist/` gerado
 * pelo workflow `.github/workflows/deploy.yml` quando há push na `main`.
 * Este script monta e sobe o site via Docker na sua máquina e verifica a
 * resposta HTTP. Use `--push` para também commitar e enviar `main` ao GitHub
 * (dispara o deploy do Pages), se você pedir isso explicitamente.
 *
 * Uso:
 *   node scripts/deploy-pages.mjs            # build + docker compose up --build -d
 *   node scripts/deploy-pages.mjs --no-docker  # só build
 *   node scripts/deploy-pages.mjs --push       # também commit + push (main)
 */
import { execSync, spawnSync } from 'node:child_process';

const args = new Set(process.argv.slice(2));
const useDocker = !args.has('--no-docker');
const doPush = args.has('--push');
const PORT = process.env.VESSIEOS_PORT || '8081';
const URL_LOCAL = `http://127.0.0.1:${PORT}/`;

function run(cmd, opts = {}) {
  console.log(`\n$ ${cmd}`);
  const res = spawnSync(cmd, { shell: true, stdio: 'inherit', ...opts });
  if (res.status !== 0) throw new Error(`Comando falhou (${res.status}): ${cmd}`);
}

async function main() {
  run('npm run build');

  if (useDocker) {
    const info = spawnSync('docker info --format "{{.ServerVersion}}"', { shell: true, encoding: 'utf8' });
    if (info.status !== 0) {
      console.error('\nDocker daemon não está respondendo. Inicie o Docker Desktop (ou rode `docker desktop start`) e tente de novo.');
      console.error('Alternativa sem Docker: `npm run preview` (serve dist/ em http://127.0.0.1:4173/).');
      process.exitCode = 1;
      return;
    }
    run(`docker compose up --build -d`);
    let ok = false;
    for (let i = 0; i < 30; i++) {
      try {
        const r = await fetch(URL_LOCAL, { signal: AbortSignal.timeout(2000) });
        if (r.ok) { ok = true; break; }
      } catch { /* subindo */ }
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (ok) console.log(`\nSite no ar via Docker: ${URL_LOCAL}`);
    else console.error(`\nContainer subiu mas ${URL_LOCAL} não respondeu em 30s. Veja: docker compose logs vessieos`);
  } else {
    console.log('\nBuild concluído (dist/). Use `npm run preview` para servir localmente.');
  }

  if (doPush) {
    const status = execSync('git status --porcelain', { encoding: 'utf8' }).trim();
    if (status) {
      run('git add -A');
      run('git commit -m "chore: deploy VessieOS (render GPU + API + memoria IA)"');
    } else {
      console.log('\nNada para commitar.');
    }
    run('git push origin main');
    console.log('\nPush feito: o workflow Deploy (GitHub Pages) vai buildar e publicar dist/ no Pages.');
  } else {
    console.log('\nPara publicar no GitHub Pages, faça commit + push na branch main (ou rode com --push).');
  }
}

main().catch((err) => {
  console.error(`\nDeploy falhou: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
