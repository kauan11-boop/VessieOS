// Comparação estrutural entre duas capturas funcionais/visuais do site.
// Uso: node systems/Runtime/compare.mjs baseline.json after.json
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [aPath, bPath] = process.argv.slice(2);
if (!aPath || !bPath) {
  console.error('Uso: node systems/Runtime/compare.mjs <baseline.json> <after.json>');
  process.exit(2);
}
const a = JSON.parse(readFileSync(resolve(aPath), 'utf8'));
const b = JSON.parse(readFileSync(resolve(bPath), 'utf8'));

function flatten(value, prefix = '') {
  if (value === null || typeof value !== 'object') return { [prefix]: value };
  if (Array.isArray(value)) {
    return { [`${prefix}.length`]: value.length, ...flatten(value.slice(0, 60), `${prefix}[]`) };
  }
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    Object.assign(out, flatten(child, prefix ? `${prefix}.${key}` : key));
  }
  return out;
}

const fa = flatten(a);
const fb = flatten(b);
const keys = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].sort();
const diffs = keys.filter((k) => JSON.stringify(fa[k]) !== JSON.stringify(fb[k]))
  .map((k) => ({ key: k, before: fa[k], after: fb[k] }));

console.log(JSON.stringify({ total: keys.length, differences: diffs.length, diffs: diffs.slice(0, 80) }, null, 2));
process.exit(diffs.length ? 1 : 0);
