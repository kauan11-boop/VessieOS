#!/usr/bin/env node
// Teste do renderer por software (passo 1 do plano do revisor):
// swapchain -> GetBuffer(backbuffer) -> RTV -> OMSetRenderTargets -> Clear
// vermelho -> Present entrega frame RGBA todo vermelho ao sink.
// Uso: node "Web Assembly/scripts/test-soft-present.mjs"
import path from 'node:path';
import { createRequire } from 'node:module';
import { compileEngine, DEFAULT_OUT_DIR } from './compile-fnaf.mjs';

compileEngine({ force: false });
const req = createRequire(import.meta.url);
const outDir = DEFAULT_OUT_DIR;
const { createSoftDevice } = req(path.join(outDir, 'engine', 'win32', 'render', 'soft-d3d11.js'));

const frames = [];
const dev = createSoftDevice({ onPresentFrame: (rgba, w, h) => frames.push({ rgba, w, h }) });

const SC = 0x1000;
const TEX = 0x3000;
const RTV = 0x4000;
dev.registerSwapChain({ addr: SC, width: 4, height: 2, format: 28, bufferCount: 2, deviceAddr: 0x2000 });
dev.attachBackBuffer(SC, 0, TEX, 4, 2, 28);
dev.registerView(RTV, 'rtv', TEX);
const ctx = dev.getOrCreateContext(0x5000, 0x2000);
ctx.setRenderTargets([RTV], 0);
const cleared = ctx.clearRenderTargetView(RTV, [1, 0, 0, 1]);
const hr = dev.presentSwapChain(SC);

const falhas = [];
if (!cleared) falhas.push('clearRenderTargetView retornou false');
if (hr !== 0) falhas.push(`presentSwapChain hr=${hr} (esperado S_OK=0)`);
if (frames.length !== 1) falhas.push(`frames=${frames.length} (esperado 1)`);
if (frames.length === 1) {
  const f = frames[0];
  if (f.w !== 4 || f.h !== 2) falhas.push(`dimensões ${f.w}x${f.h} (esperado 4x2)`);
  for (let i = 0; i < f.w * f.h; i++) {
    const o = i * 4;
    if (f.rgba[o] !== 255 || f.rgba[o + 1] !== 0 || f.rgba[o + 2] !== 0 || f.rgba[o + 3] !== 255) {
      falhas.push(`pixel ${i} = [${f.rgba[o]},${f.rgba[o + 1]},${f.rgba[o + 2]},${f.rgba[o + 3]}] (esperado 255,0,0,255)`);
      break;
    }
  }
}
// Present limpo (nada desenhado desde o último): conta, mas NÃO recopia/entrega.
const hr2 = dev.presentSwapChain(SC);
if (hr2 !== 0) falhas.push(`present limpo hr=${hr2} (esperado S_OK=0)`);
if (frames.length !== 1) falhas.push(`present limpo entregou frame de novo (frames=${frames.length}, esperado 1)`);
if (dev.stats.presents !== 2) falhas.push(`stats.presents=${dev.stats.presents} (esperado 2)`);
if (dev.stats.clears !== 1) falhas.push(`stats.clears=${dev.stats.clears}`);

if (falhas.length) {
  console.log('FAIL test-soft-present:');
  for (const f of falhas) console.log(' -', f);
  process.exit(1);
}
console.log(`PASS test-soft-present: frame 4x2 todo vermelho entregue ao sink 1x, present limpo sem recópia (presents=${dev.stats.presents}, clears=${dev.stats.clears})`);
