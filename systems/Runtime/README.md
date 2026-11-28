# VessieOS Runtime (.vl)

Base da reconstrução do site em uma biblioteca JavaScript própria, com suporte a plugins, comandos e scripts `.vl`.

## Estado atual

- Backup integral do projeto (incluindo `.git`) em `C:\Users\kauat\Documents\GitHub\Backup\` — não é versionado e não deve ser modificado.
- `systems/Runtime/runtime.js` — biblioteca `VL` / `window.VessieRuntime`.
- `systems/Runtime/modules/**/*.vl` — 177 módulos gerados a partir de todo o JS/CSS original (conteúdo preservado, extensão apenas `.vl`, sem `.css.vl`/`.js.vl`).
- `systems/Runtime/source-index.html` — cópia do entrypoint original, usada pelo conversor como fonte da ordem de carregamento.
- `systems/Runtime/manifest.js` — 111 entradas na ordem real de carregamento (22 CSS + 89 JS).
- `systems/Runtime/baseline.json` — captura funcional/visual antes da troca do entrypoint.
- `index.runtime.html` — página de comparação (equivalente ao `index.html` atual).
- `compare.mjs` — compara duas capturas (`node systems/Runtime/compare.mjs baseline.json after.json`).

`index.html` já carrega o Runtime (manifest 111 entradas). A comparação visual pré/pós foi feita no navegador: mesmos 20 ícones, sidebar, toolbar e layout.

Os arquivos JS/CSS originais **não foram apagados**: o entrypoint ES module (`JS/kernel/modules/index.js`) ainda importa arquivos `.js` do disco. Apagar antes de converter esse grafo de imports quebraria o boot.

## Formato .vl

`
/* VL 1.0
path: JS/core/main.js
type: script | style | module
*/
<código JavaScript/CSS original integral>
`

`.vl` é JavaScript completo: `const`, `let`, `async`, `import` (módulos), DOM, etc. continuam disponíveis. A biblioteca só acrescenta comandos e ciclo de vida.

## API

- `VL.command(nome, fn)` / `VL.run(nome, ...args)` / `VL.has(nome)` — comandos customizados.
- `VL.plugin(nome, { install, init, commands, hooks })` / `VL.use(nome)` — plugins com hooks `beforeLoad`, `afterLoad`, `boot`.
- `VL.module(path, type, source)` / `VL.source(path)` — registro e leitura de módulos.
- `VL.inject(entry)` / `VL.load(path)` — injeção ordenada de script/style/module.
- `VL.boot()` — injeta `window.VL_MANIFEST` na ordem original.

Comandos base: `js` (eval global), `css` (injeta estilo), `log`, `wasm` (namespace WebAssembly), `gpu` (namespace WebGPU).

## WebAssembly (`VL.wasm`)

- `supported` — booleano.
- `compile(bytes)` / `instantiate(bytes, imports)` / `fromUrl(url, imports)` — compilação e instanciação; `instantiate` devolve `{ module, instance, exports }`.
- `call(instance, nome, ...args)` — chama um export com erro explícito se não existir.
- `memory(instance)` — devolve o export `memory` (erro claro se ausente).

## WebGPU (`VL.gpu`)

- `supported` / `state()` / `device(options)` — device único e compartilhado (`{force:true}` força novo).
- `shader(code, label)` / `buffer(data, usage)` / `readBuffer(buffer, size)`.
- `compute({ code, entryPoint, bindings, workgroups, label })` — cria pipeline, bind group e dispatch.
- `canvas(elemento)` — configura `getContext('webgpu')` com o formato preferido.

Sem WebGPU, `gpu.device()` rejeita com mensagem explícita — nunca finge sucesso.

## Plugins

`
VL.plugin('meu-plugin', {
  install(api) { api.command('ola', () => 'mundo'); },
  init(api) { api.run('log', 'plugin ativo'); }
});
VL.use('meu-plugin');
`

## Regenerar os .vl

`node systems/Runtime/convert.mjs`

O conversor lê `index.html`, expande `@import` de CSS, lê a lista do loader dinâmico em `JS/systems/desktop/main.js`, reescreve esse loader para `VL.load()` e grava os `.vl` + `manifest.js`. Ele não altera os originais.

## Limitação conhecida antes da substituição total

`JS/kernel/modules/index.js` é um entrypoint ES module com imports relativos encadeados. O conversor reescreve os specifiers do entrypoint para caminhos absolutos do documento, mas, para remover os `.js` originais, é necessário converter também todo o grafo de imports desse módulo. Enquanto isso, os originais permanecem no repositório.
