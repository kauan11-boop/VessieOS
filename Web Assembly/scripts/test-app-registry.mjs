import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [catalogSource, manifestSource, registrySource] = await Promise.all([
  readFile(new URL('../../src/data/apps.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../../src/apps/manifests.ts', import.meta.url), 'utf8'),
  readFile(new URL('../../src/apps/index.tsx', import.meta.url), 'utf8'),
]);

const catalogIds = [...catalogSource.matchAll(/\{\s*id:\s*'([^']+)'/g)].map((match) => match[1]);
const manifestIds = [...manifestSource.matchAll(/^\s{2}([a-z0-9]+):\s*manifest_/gm)].map((match) => match[1]);
const lazyBlock = registrySource.match(/const LAZY_APPS:\s*Record<string,\s*AppComp>\s*=\s*\{([\s\S]*?)\n\};/)?.[1] ?? '';
const lazyIds = [...lazyBlock.matchAll(/^\s{2}([a-z0-9]+):\s*[A-Z][A-Za-z0-9]+,/gm)].map((match) => match[1]);

assert.ok(catalogIds.length > 0, 'catalog should contain app IDs');
assert.deepEqual(
  catalogIds.filter((id) => !manifestIds.includes(id)).sort(),
  [],
  'every catalog app should have a manifest',
);
assert.deepEqual(
  manifestIds.filter((id) => !catalogIds.includes(id)).sort(),
  [],
  'every manifest should have a catalog entry',
);

const catalogSet = new Set(catalogIds);
const manifestSet = new Set(manifestIds);
const lazySet = new Set(lazyIds);
for (const id of ['trash', 'edu']) assert.ok(catalogSet.has(id), `${id} should remain in the catalog`);
assert.ok(manifestSet.has('edu'), 'edu should have a manifest');
assert.ok(!lazySet.has('edu'), 'edu intentionally uses the generic fallback');

console.log(`PASS test-app-registry: ${catalogIds.length} catalog apps, ${manifestIds.length} manifests, ${lazyIds.length} lazy entries`);
