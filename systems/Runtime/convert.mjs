// Converte JS/CSS do site para módulos .vl + manifest do Runtime.
// Uso: node systems/Runtime/convert.mjs
// Não apaga nem modifica os arquivos de origem.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const outDir = join(root, 'systems', 'Runtime', 'modules');
const runtimeDir = dirname(fileURLToPath(import.meta.url));
const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');
const vlName = (p) => p.replace(/\.(css|js)$/i, '') + '.vl';
const read = (p) => readFileSync(join(root, p), 'utf8');
const write = (p, data) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, data, 'utf8'); };

function listFiles(dir, ext) {
  const out = [];
  const walk = (d) => {
    if (!existsSync(d)) return;
    for (const entry of readdirSync(d)) {
      const p = join(d, entry);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith(ext)) out.push(norm(relative(root, p)));
    }
  };
  walk(join(root, dir));
  return out.sort();
}

function expandCss(file, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  const css = read(file);
  const out = [];
  for (const m of css.matchAll(/@import\s+(?:url\()?\s*['"]([^'"]+)['"]\s*\)?/g)) {
    const imported = norm(join(dirname(file), m[1]));
    if (existsSync(join(root, imported))) out.push(...expandCss(imported, seen));
  }
  out.push(file);
  return out;
}

const index = readFileSync(join(runtimeDir, 'source-index.html'), 'utf8');
const cssLinks = [...index.matchAll(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/g)]
  .map((m) => m[0]).filter((tag) => /stylesheet/.test(tag))
  .map((tag) => norm(tag.match(/href=["']([^"']+)["']/)[1]))
  .filter((p) => p.startsWith('CSS/'));
const cssOrder = [...new Set(cssLinks.flatMap((p) => expandCss(p)))];

const scriptTags = [...index.matchAll(/<script\b([^>]*)>/g)].map((m) => {
  const attrs = m[1];
  const src = attrs.match(/src=["']([^"']+)["']/)?.[1];
  return src ? { path: norm(src), type: /type=["']module["']/.test(attrs) ? 'module' : 'script' } : null;
}).filter((s) => s && !/^https?:\/\//.test(s.path));

const desktop = read('JS/systems/desktop/main.js');
const loaderBlock = desktop.match(/(let idx = 0;[\s\S]*?document\.head\.appendChild\(script\);\s*\})/);
const scriptsArray = desktop.match(/const scripts\s*=\s*\[([\s\S]*?)\];/);
const dynamic = scriptsArray
  ? [...scriptsArray[1].matchAll(/['"]([^'"]+\.js)['"]/g)].map((m) => norm(m[1]))
  : [];
const patchedLoader = desktop
  .replace("const ROOT = new URL('../../../', document.currentScript.src).href;", 'const ROOT = document.baseURI;')
  .replace("const script = document.createElement('script');\n", '')
  .replace('script.src = ROOT + scripts[idx++];', 'VL.load(ROOT + scripts[idx++]).then(loadNext, () => loadNext());')
  .replace('script.async = false;\n', '')
  .replace('script.onload = loadNext;\n', '')
  .replace("script.onerror = () => { console.error('[Loader] falhou:', script.src); loadNext(); };\n", '')
  .replace('document.head.appendChild(script);\n', '');

if (!dynamic.length || !loaderBlock || !patchedLoader.includes('const ROOT = document.baseURI;')) {
  throw new Error('Não foi possível converter o loader dinâmico — abortei a conversão');
}

const allJs = listFiles('JS', '.js');
const allCss = listFiles('CSS', '.css');
const loaded = new Set([...cssOrder, ...scriptTags.map((s) => s.path), ...dynamic]);

// Reescreve imports relativos do entrypoint ES module para URLs absolutas
// resolvidas contra o documento (necessário quando o módulo vem de Blob URL).
function rewriteModuleSource(path, source) {
  if (path !== 'JS/kernel/modules/index.js') return source;
  const base = `new URL('${path}', document.baseURI)`;
  return source
    .replace(/import\s+([A-Za-z_$][\w$]*)\s+from\s+['"](\.\.?\/[^'"]+)['"];?/g,
      (_, name, spec) => `const ${name} = (await import(new URL('${spec}', ${base}).href)).default;`)
    .replace(/import\s+\{([^}]+)\}\s+from\s+['"](\.\.?\/[^'"]+)['"];?/g,
      (_, names, spec) => `const {${names}} = await import(new URL('${spec}', ${base}).href);`);
}

function vlSource(path, type) {
  let source = read(path);
  // Os @import são expandidos em entradas separadas na ordem da cascata;
  // mantê-los aqui duplicaria as regras.
  if (type === 'style') source = source.replace(/@import\s+[^;]+;/g, '');
  if (path === 'JS/systems/desktop/main.js') {
    if (!patchedLoader.includes('VL.load(ROOT + scripts[idx++])')) {
      throw new Error('Falha ao patchar o loader dinâmico — abortei a conversão');
    }
    source = patchedLoader;
  }
  if (type === 'module') source = rewriteModuleSource(path, source);
  return `/* VL 1.0\npath: ${path}\ntype: ${type}\n*/\n${source}`;
}

// Grava todos os fontes como .vl (sem .css.vl / .js.vl no nome).
for (const file of allCss) write(join(outDir, vlName(file)), vlSource(file, 'style'));
for (const file of allJs) {
  const type = scriptTags.find((s) => s.path === file)?.type || 'script';
  write(join(outDir, vlName(file)), vlSource(file, type));
}

const manifest = [
  ...cssOrder.map((path) => ({ path, type: 'style', source: vlSource(path, 'style') })),
  ...scriptTags.map((s) => ({ path: s.path, type: s.type, source: vlSource(s.path, s.type) })),
  ...dynamic.filter((p) => !scriptTags.some((s) => s.path === p)).map((path) => ({ path, type: 'script', source: vlSource(path, 'script') }))
];

const manifestText = '// Gerado por systems/Runtime/convert.mjs — não editar à mão.\n' +
  'window.VL_MANIFEST = ' + JSON.stringify(manifest, null, 2) + ';\n';
write(join(runtimeDir, 'manifest.js'), manifestText);
write(join(runtimeDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

console.log(JSON.stringify({ vlFiles: allCss.length + allJs.length, manifestEntries: manifest.length, cssOrder, loaded: loaded.size }));
