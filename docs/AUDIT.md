# Auditoria técnica — VessieOS (2026-12-15)

Método: leitura direta do repo (154 arquivos em `src/`, configs, workflows,
grep de segurança) + 3 auditores em paralelo. Comportamento em runtime só é
declarado onde há gate executado (typecheck/build/testes Node). O working tree
React+Vite está **não commitado**; o `HEAD` commitado ainda é o legado vanilla
(`systems/Runtime/runtime.js`) — commitar é decisão do mantenedor.

## Arquitetura atual (resumo)

- **Entrada única** `index.html` → `src/main.tsx`: sem `?emu=1` monta o SO
  React; com `?emu=1` importa o frame do emulador (mesmo documento, iframe).
- **Shell** em `src/App.tsx` (fases boot/login/desktop/sleep/off; janelas em
  estado React, sem store externa; persistência central em
  `localStorage vessieos_react_v1` = settings+pinned+recent).
- **Registro de apps híbrido (3 camadas):** catálogo `src/data/apps.tsx` (33
  AppDef) → manifestos de superfície `src/apps/<id>/manifest.ts` agregados em
  `src/apps/manifests.ts` → `renderApp` por switch em `src/apps/index.tsx`.
  Os `src/apps/<id>/index.ts` **não são importados por ninguém** (mortos).
- **Engine de executáveis** fora de `src`: `Web Assembly/Biblioteca/`
  (PE loader + CPU x86/x64 + HLE Win32 + RetroTick), falada por postMessage
  com token (`sessao.ts`), executando 100% no cliente.
- **Persistência:** localStorage fragmentado por app (30+ chaves); IndexedDB
  só para handles de pendrive do Explorer. `src/os/vfs.ts` e a maior parte de
  `coreServices.ts` **não têm consumidor** (existem, não conectados).

## Inventário por funcionalidade

| Funcionalidade | Existe | Conectada | Real? | Testes | Limitações / deps externas |
|---|---|---|---|---|---|
| Boot/login/desktop/taskbar/start/search/widgets/notificações | Sim | Sim | Sim | Build+typecheck | — |
| Janelas (mover/redimensionar/min/max, clamp) | Sim | Sim | Sim | Build | Não persistem entre sessões |
| Explorador (VFS localStorage, lixeira, pendrive) | Sim | Sim | Sim | — | FS próprio, não usa `os/vfs.ts`; IndexedDB só p/ handles |
| Terminal (comandos reais, FS em memória isolado) | Sim | Sim | Sim | — | FS não sincroniza com Explorador; `vessie/vl` só ecoam texto |
| Bloco de Notas / Word / Câmera / Música / Calculadora | Sim | Sim | Sim | — | Word/Notas: HTML sanitizado na carga (`os/sanitizeHtml.ts`) |
| Configurações (tema/papel de parede reais) | Sim | Sim | Parcial | — | Toggles de rede/etc. são flags de estado, sem hardware |
| VessieLang Studio (subconjunto B1) | Sim | Sim | Sim (subconjunto) | — | J3/G5/FULL fora do subconjunto TS; motor completo legado em `JS/kernel/modules/vessielang/lib/` fora do boot React |
| VessieScript (comandos de SO reais) | Sim | Sim | Sim | — | — |
| Vessie IA (LM Studio local) | Sim | Sim | Sim, condicional | — | Depende de LM Studio local + CORS; fallback canned sem ele |
| Discord | UI local | Não (sem OAuth/bot) | Simulada por design | — | OAuth real só no legado (`callback.html`, não ligado) |
| GitHub | Só atalho de browser | Não | Não | — | Sem api.github.com no app React |
| Game Hub / Steam import | Sim | Sim | Parcial | — | Import por AppID c/ fallback; jogar = iframe de URL |
| Lojas (VC fictícia) / VessieGPU / VMs | Sim | Sim | Simuladas por design (declarado na UI) | — | Sem driver/hipervisor real |
| Plugin system (`hook/plugins`) | Sim | Registrado no boot | Infra dormente | — | `fetchContent`/MCP/comandos sem chamador na UI |
| Emulador EXE (PE x86/x64 + RetroTick) | Sim | Sim | Parcial (ver matriz) | `test-detector`, `test-soft-present` | x64 bloqueado no init CRT (ver `docs/compatibility-matrix.md`) |
| WASM (módulos do sistema) | Sim | Sim | Sim | via harness | Runtime local :5087 não verificado |
| Runtime local :5087 / Dashboard | Sim | Opcional | Não verificado | — | Mensagem honesta de indisponibilidade |

## Problemas comprovados (priorizados)

1. **ALTO (x64):** DllMain da UnityPlayer/baselib aborta no dispatch CFG
   (`_guard_icall_initialize` não escreve o fptr) → inicializadores estáticos
   perdidos → factory `globalgamemanagers` ausente → guest morre aos ~93,9M
   steps, antes do device D3D11. Menu do jogo: NÃO VERIFICADO.
2. **MÉDIO (segurança):** sem CSP em produção; `_headers` é ignorado pelo
   GitHub Pages (COOP/COEP só valem em dev/preview/hosts compatíveis).
   Corrigido nesta rodada: sanitização nos 2 `innerHTML=` do `src/` + CSP meta.
3. **MÉDIO-BAIXO (performance):** chunk principal único ~797 KB (30+ apps
   estáticos, sem lazy por app); emulador bem isolado (1,76 MB só com `?emu=1`).
4. **BAIXO:** PWA/SW só no legado (registro com caminho absoluto, quebra em
   subcaminho); app atual não instalável. CI sem testes/lint/audit (só
   typecheck+build); actions pinadas por tag major (dependabot ativo).
5. **Dívida:** `src/apps/core.tsx` e exports antigos de `extra.tsx` mortos;
   `os/vfs.ts`/`coreServices.ts` sem consumidor; registro híbrido em 3
   camadas (manifesto não é a única fonte).

> **Atualização (2026-12-15, a pedido do mantenedor):** as pastas legadas
> `JS/`, `CSS/`, `HTML/`, `systems/` e os HTMLs raiz `callback.html` /
> `runtime-status.html` foram **deletados**. Resta **um único HTML**
> (`index.html`); o callback OAuth e a página de erro vivem no componente
> React `src/components/Erro.tsx` (rotas `?callback`/`#access_token`/`?erro=`).

## Legado preservado (fora do build, não servido)

`JS/` (194 arq.), `CSS/` (46), `HTML/` (3), `systems/` (209) estão commitados
e **não entram no `dist/`** do Vite. Atenção: contêm `new Function('return '+code)()`
e 100+ `innerHTML=` — seguros enquanto não forem servidos; se um dia o legado
voltar a ser entry point público, tratar como superfície de risco. Os `.vl`
de `systems/Runtime/modules/` são **gerados** por `convert.mjs` (JS/CSS
embalados), distintos da linguagem VessieLang de `systems/vessielang/examples/`.

## Gates desta rodada

- `npm run typecheck` — limpo (após `tsc -b --force` para invalidar cache incremental stale).
- `npm test` — detector 9/9 PASS + soft-present PASS.
- `npm run build` — verde, entrada única, frame em chunk lazy.
