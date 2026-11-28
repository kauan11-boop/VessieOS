// Helpers — analisador/compressedor de código para o Runtime.
// Encontra trechos longos e repetidos (comandos pesados) e os troca por
// tokens curtos \u0001N\u0001; o Runtime reconstrói com VL.decompress().
const MIN_LEN = 10;
const MAX_ENTRIES = 256;

export function analyze(sources) {
  const counts = new Map();
  for (const source of sources) {
    const seen = new Set();
    for (const match of String(source || '').matchAll(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*){0,3}/g)) {
      const token = match[0];
      if (token.length < MIN_LEN || seen.has(token)) continue;
      seen.add(token);
      counts.set(token, (counts.get(token) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([text, count]) => ({ text, count, gain: (count - 1) * (text.length - 5) }))
    .sort((a, b) => b.gain - a.gain)
    .slice(0, MAX_ENTRIES)
    .map(({ text, count, gain }) => ({ text, count, gain }));
}

export function buildDictionary(sources) {
  return analyze(sources).map((entry) => entry.text);
}

export function compress(source, dictionary) {
  let out = String(source ?? '');
  dictionary.forEach((text, index) => {
    if (text && out.includes(text)) out = out.split(text).join(`\u0001${index}\u0001`);
  });
  return out;
}

export function stats(sources, dictionary) {
  const original = sources.reduce((sum, text) => sum + String(text || '').length, 0);
  const packed = sources.reduce((sum, text) => sum + compress(text, dictionary).length, 0);
  const dictBytes = dictionary.reduce((sum, text) => sum + text.length, 0);
  return {
    originalBytes: original,
    compressedBytes: packed,
    dictionaryBytes: dictBytes,
    totalBytes: packed + dictBytes,
    savedBytes: original - packed - dictBytes,
    ratio: original ? +((packed + dictBytes) / original).toFixed(4) : 0,
    entries: dictionary.length
  };
}

if (process.argv[1] && process.argv[1].endsWith('compress.mjs')) {
  const { readFileSync } = await import('node:fs');
  const { join, resolve } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
  const files = process.argv.slice(2).length
    ? process.argv.slice(2)
    : ['JS/core/main.js', 'JS/apps/explorer/explorer.js', 'JS/systems/desktop/main.js'];
  const sources = files.map((file) => readFileSync(join(root, file), 'utf8'));
  const dict = buildDictionary(sources);
  console.log(JSON.stringify({ ...stats(sources, dict), top: analyze(sources).slice(0, 12) }, null, 2));
}
