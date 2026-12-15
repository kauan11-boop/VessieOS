# Web Assembly — módulos WASM + scripts de teste do VessieOS

Pasta-fonte dos módulos WebAssembly executados nativamente pelo navegador
(performance real, sem intérprete) **e** dos scripts Node de diagnóstico da
engine. O código-fonte (`Biblioteca/`, `scripts/`) É versionado; só
`Web Assembly/modules/` (cache regenerável) fica no `.gitignore`.
`public/wasm/` também é versionado — é o que o loader serve em produção.

## Scripts (`scripts/`)

Ferramentas Node da engine de emulação (rodar a partir da raiz do repo):

| script | uso |
|---|---|
| `scripts/wasm-sync.mjs` | gera/compila os `.wasm` desta pasta, prova em Node, sincroniza para `public/wasm/` **e** para `Web Assembly/Biblioteca/wasm/` (artefatos + `modules.bytes.ts`) |
| `scripts/run-fnaf.mjs` | harness headless: executa um PE (Unity) na engine e reporta steps/fault |
| `scripts/fnaf-loop.mjs` | loop de correção: compila → executa → mapeia o fault com IA local (LM Studio/heurística) → `docs/fnaf-memory-map.json` |
| `scripts/fnaf-trace.mjs` | trace por instrução (poll pós-step) com proveniência do VA do fault |
| `scripts/fnaf-watch.mjs` | watchpoint por poll em qwords críticos (cookie/tabela CFG) |
| `scripts/fnaf-dllwatch.mjs` | dirige o entry point da UnityPlayer com trace |
| `scripts/fnaf-headwatch.mjs` | watchpoint na cabeça da pilha lock-free (`0x81ADDCC0`) |
| `scripts/fnaf-dllcheck.mjs` | diagnóstico rápido do DllMain da UnityPlayer |
| `scripts/fnaf-vacheck.mjs` | despeja o layout de VA na primeira falha de `VirtualAlloc` |
| `scripts/compile-fnaf.mjs` | compila a engine TS para o diretório temporário dos harnesses |

## Módulos WASM (`modules/`)

1. Coloque os `.wasm` compilados (emcc/clang/rustc/AssemblyScript) em
   `Web Assembly/modules/`;
2. Registre cada um no `manifest.json` desta pasta (`id`, `file`,
   `description`, `exports`);
3. Rode `node "Web Assembly/scripts/wasm-sync.mjs"` — ele gera os módulos
   hand-assembled (sem toolchain no ambiente), copia tudo para
   `public/wasm/`, prova a execução em Node e escreve os artefatos da
   Biblioteca;
4. No sistema, `src/os/wasm-modules.ts` lê o manifesto servido e instancia
   os módulos sob demanda; na Biblioteca, `Web Assembly/Biblioteca/wasm/accel.ts`
   usa os aceleradores (memchr/strlen/fnv1a/crc32) com fallback TS idêntico.

| id | arquivo | exports |
|---|---|---|
| `wasm-demo-add` | `add.wasm` | `add(i32, i32) -> i32` |
| `wasm-demo-counter` | `counter.wasm` | `memory`, `tick() -> i32` |
| `wasm-accel-memchr` | `memchr.wasm` | `memory`, `memchr(ptr, byte, start, end) -> i32` |
| `wasm-accel-strlen` | `strlen.wasm` | `memory`, `strlen(ptr) -> i32` |
| `wasm-accel-fnv1a` | `fnv1a.wasm` | `memory`, `fnv1a(ptr, len) -> i32` |
| `wasm-accel-crc32` | `crc32.wasm` | `memory`, `crc32(ptr, len) -> i32` |

Para mapear um módulo real (ex.: núcleo de emulação compilado em C),
basta seguir os passos acima — o loader aceita qualquer `.wasm` com
exports numéricas/simples e memória exportada.
