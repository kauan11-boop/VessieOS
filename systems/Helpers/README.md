# Helpers

Sistema auxiliar do Runtime: compressão por dicionário, compatibilidade mobile e helpers de interface HTML-in-JS.

## Arquivos

- `helpers.vl` — plugin `VL.helpers` registrado no boot do Runtime.
- `compress.mjs` — analisador/compressedor: encontra trechos longos repetidos e monta o dicionário.
- `../Runtime/build.mjs` — gera `runtime.js` com o bundle comprimido (Helpers, App, main e manifest).

## Compressão

O analisador varre os fontes, conta cadeias de identificadores repetidas (`document.body.appendChild`, por exemplo) e monta um dicionário de até 256 entradas (mínimo 10 caracteres, 2+ ocorrências). Cada ocorrência vira `\u0001N\u0001`; o Runtime reconstrói com `VL.decompress()`.

CLI:

`node systems/Helpers/compress.mjs JS/core/main.js JS/apps/explorer/explorer.js`

Números atuais (bundle completo): ~1,65 MB → ~1,59 MB com 256 entradas (≈ 69 KB economizados).

## API (`VL.helpers` / comandos)

- `h` (alias `html`) — template tag HTML → DOM com escape de valores.
- `mount(alvo, conteúdo)` — insere via `DocumentFragment` (uma escrita só no DOM).
- `batch(fn)` — agrupa escritas em `requestAnimationFrame` (evita travamento da interface).
- `debounce(fn, ms)` / `throttle(fn, ms)`.
- `compress(texto)` / `decompress(texto)` / `compressionStats()`.

## Mobile

`VL.mobile` expõe `isTouch`, `breakpoint()`, `fit()` (viewport com `viewport-fit=cover`), `safeArea()` (variáveis `env(safe-area-inset-*)`), `onBreakpoint(fn)` e `swipe(elemento, callback)`.

## Interface

`App.vl` contém todo o HTML do corpo do site; `main.vl` registra o manifest e carrega os scripts na ordem original. `index.html` contém apenas o loader do Runtime.
