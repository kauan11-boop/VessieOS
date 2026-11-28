// Gera runtime.js autocontido: biblioteca + bundle comprimido (Helpers, App, main, manifest).
// Uso: node systems/Runtime/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDictionary, compress, stats } from '../Helpers/compress.mjs';

const runtimeDir = dirname(fileURLToPath(import.meta.url));
const root = join(runtimeDir, '..', '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const write = (file, data) => writeFileSync(join(root, file), data, 'utf8');

const library = read('systems/Runtime/runtime.src.js');
const helpers = read('systems/Helpers/helpers.vl');
const appSystem = read('systems/Helpers/app-system.vl');
const original = read('systems/Runtime/source-index.html');
const body = original.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1];
if (!body) throw new Error('Corpo do index.html original não encontrado');
const interfaceHtml = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').trim();

const main = 'VL.setManifest(VL_BUNDLE.manifest);\nVL.loadAll();\nVL.mobile.fit();';
const manifest = JSON.parse(read('systems/Runtime/manifest.json'));
const sources = [helpers, appSystem, interfaceHtml, main, ...manifest.map((entry) => entry.source)];
const dictionary = buildDictionary(sources);
const bundle = {
  dict: dictionary,
  helpers: compress(helpers, dictionary),
  'app-system': compress(appSystem, dictionary),
  App: compress(interfaceHtml, dictionary),
  main: compress(main, dictionary),
  manifest: manifest.map((entry) => ({ ...entry, source: compress(entry.source, dictionary) })),
  stats: stats(sources, dictionary)
};

write('systems/Runtime/runtime.js', `window.VL_BUNDLE = ${JSON.stringify(bundle)};\n${library}`);
write('systems/Runtime/App.vl', `/* VL 1.0\npath: App.vl\ntype: interface\n*/\n${interfaceHtml}\n`);
write('systems/Runtime/main.vl', `/* VL 1.0\npath: main.vl\ntype: script\n*/\n${main}\n`);
write('systems/Runtime/compression-stats.json', JSON.stringify(bundle.stats, null, 2) + '\n');

console.log(JSON.stringify({ ...bundle.stats, runtimeBytes: read('systems/Runtime/runtime.js').length }));
