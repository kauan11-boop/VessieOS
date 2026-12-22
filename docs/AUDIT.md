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

---

## Rodada 2 — Prompt Master (2026-12-15): auditoria completa + correções

8 auditores especialistas (arquitetura, React/Vite, kernel, apps, WASM,
UI/UX, DevOps, segurança — somente leitura) + inspeção direta. Defeitos
classificados e tratados:

| Sev | Defeito (evidência) | Correção aplicada |
|---|---|---|
| **P1** | `public/wasm/` ignorado no git → loader WASM 404 em produção, mascarado por catch→`[]` (`wasm-modules.ts:35`) | `public/wasm/` versionado (manifest + 6 `.wasm`); removida a linha do `.gitignore` |
| **P1** | Explorer ≠ Terminal; `createVFS` órfão | `src/os/sharedFs.ts`: Terminal carrega/persiste a árvore do Explorador (preserva id/kind/src/deviceId), recarrega via `vessieos:fs-changed`; teste `test-shared-fs` 9/9. `os/vfs.ts` segue órfão documentado |
| **P1/P2** | Registro 3 camadas divergente: `edu` sem case; `enabled` não bloqueava `openApp`; pinados/recentes sem filtro de superfície | `edu` explícito no `renderApp`; guarda `enabled===false` em `openApp` com aviso; Fixados/Recomendados filtram `isStartVisible` |
| **P2** | CI/deploy sem `npm test`; actions por tag mutável; `ci.yml` sem `permissions`/`concurrency`; perms de deploy vazavam ao job build | `npm test` nos 2 workflows; SHAs pinados (checkout/setup-node v4.4.0, configure-pages v5.0.0, upload-artifact v3.0.1, deploy-pages v4.0.5, via `ls-remote`); least-privilege + concurrency por workflow |
| **P2** | Todos os apps no chunk inicial (821 KB), sem ErrorBoundary | `React.lazy` por módulo em `apps/index.tsx` (Suspense) + `AppErrorBoundary` por janela com retry |
| **P2** | `postMessage '*'`; frame sem checar origem/source; token na URL | Origens explícitas (`location.origin`/`e.origin`/`new URL(game.url).origin`); frame exige `e.origin`+`e.source===parent` além do token. Token na query: mantido (sessão same-origin), documentado |
| **P2** | CSP bloqueia `WebAssembly.instantiate` (sem `wasm-unsafe-eval`); sem `frame-ancestors` | `'wasm-unsafe-eval'` em `script-src` (meta + `_headers`); `frame-ancestors 'self'` no `_headers` |
| **P2** | Sanitizador caseiro (blocklist) nos 2 `innerHTML=` | DOMPurify (allowlist) em `os/sanitizeHtml.ts` |
| **P2** | Discord OAuth órfão (callback `Erro.tsx` sem botão) | Botão real no `DiscordFull` (fluxo implicit, `client_id` do usuário, sem segredo) + status da conta; chat segue local |
| **P2** | Terminal `vessie`/`vl` só ecoavam texto | Interpretadores reais: `runVessieScript` e `executarVl` |
| **P2** | Esc fechava painéis **e** janela ativa | Handler em captura no `App` fecha painéis e interrompe a propagação |
| **P3** | `src/apps/core.tsx` + 33 barrels `<id>/index.ts` mortos (0 importadores) | Deletados |
| **P3** | Drag sem `pointercancel`/cleanup; ícone Desktop só abria com mouse; sem `:focus-visible` global; input de busca sem nome acessível | Cleanup no `WindowFrame`; Enter/Espaço abre ícone; regra global; `aria-label` na busca |
| **P3** | `.gitignore /docs` ignorava docs novos | Linha removida |

### Permanece (documentado, não disfarçado)

- **Tema claro/escuro ilusório (P2):** `settings.dark` não troca tokens;
  unificar exige varredura de cores hardcoded — não feito nesta rodada.
- **`os/vfs.ts`, EventBus/`coreServices`, plugins, `appBridge` (P2):**
  implementados sem consumidores na UI (exceto `processRegistry`).
  Adotar ou remover é decisão de arquitetura separada.
- **Service Worker: NOT IMPLEMENTED** (nenhum registro em `src/`).
  COOP/COEP indisponíveis no GitHub Pages (limitação do host).
- **Sandbox do frame** `allow-scripts allow-same-origin`: necessário ao
  desenho same-origin atual; isolamento real é o guest PE interpretado.
- Menu do jogo FNAF: **NÃO VERIFICADO** (bloqueio CRT/CFG conhecido).

---

## Rodada 3 — Prompt Master Emulação Avançada (2026-12-15)

5 auditores (loader/memória, CPU, superfícies Win32, VFS/gráficos/desktop,
manager/testes) somente leitura + inspeção direta. Implementado:

| Sev | Achado | Correção |
|---|---|---|
| **P1** | x64 sem RDTSC (0F31) e sem POPCNT; CPUID anunciando SSSE3/SSE4/AES/F16C/BMI não implementados | RDTSC+RDTSCP com TSC monotônico do host; POPCNT (F3 0F B8); máscaras CPUID enxutas ao implementado (leaf1 ECX `0x5de2f1fd`, leaf7 AVX2\|ERMS) |
| **P1** | `npm test` não exercitava CPU/loader/seleção de backend | `test-cpu.mjs` (7 casos hand-assembled, incl. RDTSC/POPCNT/fault-limpo) + casos de seleção/sem-extensão/mismatch/truncado no `test-detector` (16/16) — tudo no `npm test` do CI |
| **P1** | Sem interface única de backend (§9) | `Biblioteca/backend.ts`: `ExecutionBackend` (initialize/load/execute/pausa entre fatias/resume/stop/dispose/getDiagnostics) sobre engine PE e RetroTick; `unsupported` lança erro honesto |
| **P1** | WS2_32 inteiro ausente (nem módulo conhecido) | `handlers/winsock.ts`: WSAStartup real, htons/htonl/ntohs/ntohl, inet_addr/ntoa; resto = `WSAENOTSUP` explícito. Módulo registrado |
| **P1** | KERNEL32 env/path/cwd ausentes; savegames sem Delete/Move/Copy | Lote em `handlers/files.ts`: env vars completas, cwd, GetFullPathName, GetFileAttributesW/A, CreateDirectory, DeleteFile, Copy/MoveFile(Ex), GetWindows/SystemDirectory, GetTempPath, OutputDebugString |
| **P1** | Input nunca chegava ao guest | Frame encaminha teclado/mouse (WM_KEYDOWN/UP/CHAR, botões) à janela principal via fila guest; `cursorPos`/`keysDown` no runtime p/ GetCursorPos/GetAsyncKeyState. **NÃO VERIFICADO em browser** |
| **P2** | USER32 `GetSystemMetrics→0`, sem GetWindowRect/IsWindow/texto | Implementados sobre o store de janelas; métricas coerentes com o monitor fake 1280×720 |
| **P2** | OLE32 sem CoTaskMem*; ADVAPI sem RegEnumKeyExW/RegQueryInfoKeyW | CoTaskMemAlloc/Realloc/Free reais (sobre memória guest); CoCreateInstance → REGDB_E_CLASSNOTREG; enumeração/info de chaves reais |
| **P2** | `SizeOfImage`/VirtualAlloc sem teto → RangeError cru do host | Teto de 2 GiB por imagem/alocação com `MemoryError` tipado (antes do `>>>0`) |
| **P2** | Encodings inválidos avançavam em silêncio (FE/FF far, LEA mod=3, 0FBA /0-3, shifts SSE inválidos) | Fault `#UD` nomeado via `faultUnsupported()` |
| **P2** | `listDelayImportEntries` lia VA como RVA | Conversão VA→RVA espelhando `delayFieldToRva` do iat-resolver |
| **P2/P3** | Sem forwarding `api-ms-win-crt-*`; comentários de fiação desatualizados (`files.ts`/`gdi.ts`); `wemu` sem registro | Forwarding p/ MSVCRT; comentários corrigidos; `wemu` registrado como não identificado/não incluído em `LICENSES/NOTICE.md` |

### Permanece (documentado)
- **NX decorativo (P1):** fetch compartilha acesso `read` com dados; exigir
  execute quebraria o caminho atual — exige acesso de fetch separado nas CPUs.
- **x86 PE32:** sem x87/SSE aritmético, REP sem fatia de tempo, grupos de
  8 bits (80/F6/FE/86) ausentes — portar do x64 é trabalho próprio.
- **DXBC/blending/D3D11 real, VFS persistente (IndexedDB), janelas guest
  secundárias compostas, clipboard guest:** não implementados (ver matriz).
- Menu FNAF: **NÃO VERIFICADO** (bloqueio CRT/CFG inalterado nesta rodada).

---

## Rodada 5 — Auditoria extrema PC Runtime (2026-12-15)

12 auditores + coordenador: **≈280 achados brutos → 48 causas-raiz** em
`docs/defect-registry.md` (RC-01…RC-48, com severidade e status por grupo).
Correções aplicadas nesta rodada (ver registro por ID): truncamentos de VA
x64 (fetch/thunk/retorno, teste >4 GiB), sinal em IMUL/IDIV/CVTSI, BSWAP,
BT-memória, POPCNT/RDTSC já existentes validados, grupos x86 80/F6/FE/86/
LOOP/ENTER + `66` imm16 parcial + OF exato do ADC/SBB 8-bit + COMISS IEEE +
CMOV/LEA, loader (teto de seções, VA<headers, reloc tipo×arch, delay-field 0,
exports limitados), memória (quota total 2 GiB tipada, VirtualQuery >4 GiB),
ABI (shadow-space `rsp+40` em 9 módulos, tabelas stdcall x86 em
user32/gdi/tls-fls/unwind/sync/winsock/dxgi/d3d11, guarda x86 e alinhamento
em callbacks/dll-entry/InitOnce), resolver (pin de carga, falha de DllMain →
`ERROR_DLL_INIT_FAILED`, unload atômico, TLS callbacks attach/detach,
forwarder de sistema, exports do exe), contratos (TerminateProcess real,
GetStringType/LCMapString/GetFileType reais, CreateProcess honesto,
VirtualQuery 48B x64, QPC/QPF NULL, SendMessage/TranslateMessage/
SetWindowText/InvalidateRect, WM_SIZE, GetExitCode*, D3DCompiler E_FAIL,
`wave*GetNumDevs`→0, CoInitialize S_FALSE/E_POINTER), DXGI/D3D11 vtables
remapeadas à ordem real dos headers (Present/GetBuffer/GetDesc/ResizeBuffers,
Factory, DeviceChild.GetDevice, Texture2D.GetDesc), RetroTick (COM via
parseCOM, guarda PE32+, stub IRET movido, INT FEh desambiguado por CS,
INT 21h default com erro, handles DOS sem aliasing, áudio/vídeo/input DOS
fiados, tick com teto de parede, sessão limpa no stop), performance (trace
opt-in, fetch 1 leitura, batch de log 100ms, throttle de console), segurança
(stop destrutivo na carga, truncamento de logs, token com getRandomValues,
iframe sem `allow` decorativo + referrerPolicy, teto de exe principal e de
entradas do VFS), UI (flags/faults no painel de registradores, stats
`emu:perf` no diagnóstico, drag&drop de EXE).

**Verificação em browser (dev local):** boot→login→desktop→Emulador EXE sem
erros de console; painel de diagnóstico renderiza hardware real (4 núcleos/
16 GB/tier medium). Input/persistência/áudio com guest real: **NÃO VERIFICADO**.

Gates: `npm run typecheck` limpo · `npm test` 5 suítes PASS (detector 16,
soft-present, shared-fs 9, cpu 20, pe 3) · `npm run build` verde.

---

## Rodada 4 — Prompt Master Emulação Avançada §§3–18 (2026-12-15)

Auditoria de delta (CPU x86, GDI, persistência/diagnóstico) + inspeção direta.
Workers/COI-SW (§10): investigado — a CPU já roda isolada do React no iframe
do frame (thread própria do documento + fatias cooperativas); mover p/ Web
Worker exigiria callbacks de host assíncronos (superfícies GDI síncronas) —
reescrita estrutural não feita nesta rodada, modo single-thread preservado.

| Sev | Achado | Correção |
|---|---|---|
| **P1** | x86 sem grupos 80/82, F6, FE, 86, LOOP/JECXZ, ENTER (`cpu.ts` default throw) | Implementados espelhando 81/83/F7/FF (incl. `adc8/sbb8`); ENTER level≥1 = fault nomeado; casos em `test-cpu.mjs` (12/12) |
| **P2** | GDI `TextOutW/A` no-op do módulo sobrescrevia inline que desenhava (regressão por ordem de registro) | `drawTextOut` callback no módulo (leitura segura mantida) + resolvedor dcs→superfície no runtime; BitBlt segue no-op declarado |
| **P2** | VFS guest sem persistência entre sessões (§6) | `Win32Runtime.snapshotGuestVfs/restoreGuestVfs` (delta + tombstones, tetos) + marcação dirty em `storeInVfs/excluirDoVfs` + ganchos no frame (stop, término, pagehide). Browser: NÃO VERIFICADO |
| **P2** | Sem verificação de conteúdo de `dist/` no CI (§13) | Steps `test -f dist/index.html`, `dist/wasm/manifest.json`, `ls dist/wasm/*.wasm` em CI e deploy |
| **P3** | Diagnóstico (§15) espalhado/descarte de campos da detecção | Painel “Diagnóstico do runtime” no lançador com detecção completa, backend, base/entry, seções, secundários e hardware |
| **Teste** | Sem integração loader→CPU (§14) | `test-pe.mjs`: PE32+ sintético → parse/map/reloc DIR64/execução (3/3), no `npm test` (5 suítes) |

Permanece: NX decorativo, x87/SSE e REP-fatiado no x86, DXBC/blending,
VFS persistente no modo retro, Web Worker/COI-SW (§10 acima), janelas guest
secundárias compostas, menu FNAF NÃO VERIFICADO.

---

## Rodada 6 — Prompt Master UI/UX PC Runtime §§1–20 (2026-12-15)

Auditoria de UI em 2 frentes (defeitos do lançador + responsivo/acessibilidade),
só com achados confirmados em código; reconstrução visual restrita ao subsistema
do emulador (`src/apps/EmulatorExe.tsx`, `src/styles/emulator-exe.css`,
`src/components/WindowFrame.tsx`, `Web Assembly/Biblioteca/pasta.ts`). Nenhum
motor, loader ou handler Win32 foi alterado.

| Sev | Achado | Correção |
|---|---|---|
| **P1** | Violação de hooks em `EmulatorGameApp` (`if (!token) return` antes de `useRef/useState/useEffect`): troca de sessão com a janela aberta quebrava o invariante do React | Todos os hooks movidos para antes do retorno condicional |
| **P1** | Cancelar o picker FS Access reabria o picker `webkitdirectory` (duplo prompt); fallback não resetava o input | `escolherPasta()` distingue cancelamento (`null`) de indisponibilidade; inputs com `value=''` após picker |
| **P1** | Ações principais enterradas sob a lista (Executar a ~16 mil px com 400 arquivos) | Lista rolável independente (`flex:1; overflow-y:auto`); ações/processo/diagnóstico em rodapé fixo rolável (`.exx-side-foot`) |
| **P1** | Dump de memória cortado <560px; foco anulado nos inputs do emulador (`outline:none` vencia o global) | `overflow-x:auto` no dump; regra `:focus-visible` local com especificidade maior |
| **P2** | Trocar pasta/arquivo rodando misturava estados; parar durante a coleta não cancelava; backend inválido só falhava após ler a pasta | Guards `procState` nos 4 fluxos de seleção; `launchSeqRef` cancela a coleta; pré-check `selecionarBackend` antes dos secundários |
| **P2** | `Esc` fechava a janela digitando no console; logs mudos p/ leitor de tela; alvos <36px; sem `prefers-reduced-motion` | `WindowFrame` ignora `Esc` em campos; `role="log"`; alvos ≥36px; media query de movimento reduzido nas janelas do emulador |
| **P2** | Console: todo estado virava "Parado —"; `mem` com typo lia `0xC0001` em silêncio; exportar ignorava o filtro | Estado real em `emu:state`; `mem` sem/inválido = erro explícito; exportar/copiar respeitam o filtro (nome `-filtrado`) |
| **P2** | Memória: endereço fabricado `0x40001000`, EntryPoint sempre habilitado, Enter não lia, trocar tamanho não relia | Sem endereço fictício; botão desabilitado sem PE; barra em `<form>` (Enter lê); troca de tamanho relê; leituras serializadas por sequência |
| **P3** | Dependências obsoletas após trocar seleção; seleção oculta pelo filtro; canvas-espelho vendido como tela; autoscroll roubando leitura; truncamento de 400 silencioso | `deps` limpa na troca; aviso "selecionado oculto" com limpar filtro; canvas rotulado "espelho do log"; autoscroll só perto do fim; aviso de truncamento (`pasta.ts: truncado`) |

Novos recursos funcionais (todos ligados ao runtime real): dropzone
"Solte seu aplicativo Windows aqui", abrir `.exe/.com` múltiplos, busca +
chips de arquitetura x16/x32/x64 (detecção estrutural, não extensão), inspetor
de dependências via `parsePE` (imports + delay-load, presente/sistema/ausente),
tempo de execução ao vivo, FPS derivado de `emu:perf.presents`, tela cheia real
do jogo (`requestFullscreen`) + tamanho da área, filtros/histórico/exportar no
console, exportar dump de memória, estado de erro/recuperação do frame do jogo.

Gates: `npm run typecheck` limpo · `npm test` PASS (detector, soft-present,
shared-fs 9/9, cpu 20/20, pe 3/3; aviso conhecido do `compile-fnaf` sobre
`erro` em cache tolerado) · `npm run build` verde com `dist/wasm` (7 arquivos).
Verificação em browser (build local, janela maximizada): login→desktop→
Emulador EXE renderiza dropzone, chips x16/x32/x64 e ações fixas; arrastar
`README.md` lista o arquivo (“Outro”) sem auto-selecionar executável suportado;
selecionar + Executar prova o pré-check (`[DETECT] UNSUPPORTED` →
“Formato não suportado”, pill “parado”, sem abrir o frame). O teste também
pegou a lista espremida sob o rodapé em janela baixa — corrigido com
`min-height:120px` na lista e teto de 40% no rodapé. Execução de guest real
nesta rodada: **NÃO VERIFICADA**.

Permanece: guest desktop próprio (janelas guest compostas) NÃO implementado —
a janela Jogo mostra a saída real do engine em iframe; menu FNAF NÃO VERIFICADO;
DXBC/blending e demais tetos da matriz inalterados.

---

## Rodada 7 — Prompt Master Runtime Repair & Performance (2026-12-15)

Sintomas do usuário (§2: espera ~20s → timeout ~120s → sessão morre sem o guest
inicializar; CPU/memória excessivas; logs invisíveis). Baseline antes das
mudanças: `npm test` PASS nas 5 suítes. Sem commit/push (§10 do prompt).

### Causa-raiz dos timeouts (CONFIRMADO em código)

Os dois relógios eram **duração total**, não silêncio:

1. **“20s”** — `EMU_LOAD_SLOW_MS` em `sessao.ts`: timer único de 20s após o
   envio, disparava o aviso “aguardando até 120s” mesmo com a engine
   trabalhando (a análise síncrona de um PE grande, ex.: Unity + DLLs, passa
   fácil de 20s dentro do frame sem poder postar nada).
2. **“120s”** — `EMU_LOAD_TIMEOUT_MS`: `unloadSession()` incondicional aos
   120s, ignorando `lastFrameAt` (que já era atualizado a cada mensagem).
   Pior: o frame ainda rejeitava um `loadPE` **bem-sucedido** se ele tivesse
   durado >120s (`emulator-main.ts`, checagem pós-sin­crônica). Ou seja: PE
   grande/lento morria em qualquer um dos dois relógios, no estágio de parse,
   antes da primeira instrução — exatamente o sintoma relatado.
3. **CPU/memória**: `registerPages()` materializava um `PageInfo` por página
   de 4 KiB em toda região (reserva de 512 MiB ≈ 131 mil objetos) e
   `createMemoryRegion()` alocava o `ArrayBuffer` inteiro de uma vez,
   furando a quota de 2 GiB que só era checada em `ensureBuffer`.

### Correções

| Sev | Achado | Correção |
|---|---|---|
| **Crítico** | Timeout total 120s mata sessão com progresso; frame rejeita sucesso lento | Watchdog por **silêncio**: só ~120s sem NENHUMA mensagem do frame encerram (com o estágio nomeado); aviso aos 20s de silêncio, repetido; frame só avisa se a análise foi lenta |
| **Alto** | Sem estágios estruturados: falha não diz onde parou | `emu:stage` do frame (`preparing`/`parsing-headers`/`installing-runtime`/`ready`) guardado no host (`stage`/`stageLabel`/`stageAt`) e citado nos avisos de watchdog |
| **Alto** | Mapa de páginas denso + buffer eager | Mapa **esparso**: padrão por região (`pageState`/`pageProtection`), entradas só divergentes (`pageInfoFor` sintetiza, `mutablePageInfo` materializa); `createMemoryRegion` lazy (materialização no `addRegion` com teto/quota); `trackedPages` na estatística |
| Médio | Logs somem: anel de 300 no host/frame; lançador abria vazio se montado tarde | Anel de 1000 nos dois lados; lançador inicializa do log central do host (console já fazia) |
| Médio | `>>>0` truncava VA nos caminhos da imagem (`VirtualMemory`, `mapImageToMemory`, reloc, fault) | Removidos dos VAs (validação safe-integer); mantidos apenas em valores de dados de 32 bits (writeU32/reloc HIGHLOW — semântica correta) |
| Baixo | Executar abria 3 janelas sempre (§J) | Modo Virtual PC: só a janela do Jogo; Console/Memória sob demanda pelo Iniciar |

### Evidência
- `test-memory.mjs` (novo, 32 casos): reserva de 64 MiB com `trackedPages=0`,
  commit parcial/total, cross-page, protect/decommit/recommit zerado, VA
  `0x100020000` sem truncar, erros tipados, lazy buffer — **32/32 PASS**.
- Gates: `npm run typecheck` limpo · `npm test` PASS (6 suítes) ·
  `npm run build` verde (`dist/wasm` OK).
- Browser (build local): lançador + pré-check de formato revalidados
  (`[DETECT] UNSUPPORTED` → parado). Console aberta tarde: **NÃO VERIFICADA**
  via UI — a busca do Iniciar não surfaceou “Console do Emulador” (alvo abaixo);
  o mecanismo (estado inicial a partir de `emulatorHost.logs`) é o mesmo do
  lançador, agora também coberto.

### Alvos NÃO VERIFICADOS / restantes
- Busca do menu Iniciar não encontra Console/Memória/Jogo do emulador
  (observado em browser; “Emulador” só lista o EXE-Runner) — investigar índice.
- `VirtualMemory` (imagem linear) segue com buffer único de `SizeOfImage`
  (teto 2 GiB tipado): esparsificar a imagem é refactor do loader inteiro.
- `loadPE` segue síncrono no frame: PE patológico trava o frame (o pai
  reporta o estágio), mas não a aba do SO. Fatiar o parse é trabalho futuro.
- Worker dedicado (§H): não implementado — o iframe já é thread de documento
  separada com fatias cooperativas de CPU; mover exigiria RPC assíncrono das
  superfícies GDI. BigInt x64 completo (§5): NÃO feito — VA segue `number`
  safe-integer (≤2^53); nenhum `>>>0` de VA restou nos caminhos auditados.
- Menu FNAF e execução de guest real nesta rodada: NÃO VERIFICADOS.

---

## Rodada 8 — Prompt Master Correção Total (2026-12-15)

F0 baseline: typecheck limpo · `npm test` PASS (6 suítes) · build verde
(frame monolítico 1.834.552B/gzip 499,99KB; main 405.518B). Working tree da
Rodada 7 integrado, nada revertido.

**P0 (RC-49):** `sessao.load()` transferia o `ArrayBuffer` principal só na
lista `transfer` do postMessage, sem incluí-lo no payload que `send()`
espalha — o buffer destacado era descartado e o frame, exigindo `d.bytes`,
nunca chamava o loader: silêncio total → avisos 20s/120s → sessão morta sem
o guest inicializar. Era ESTE o sintoma 1 (e o "guest nunca inicializa" em
browser; o harness Node não usa postMessage, por isso as rodadas anteriores
viam progresso). Correção mínima: `bytes` no payload mantendo o transfer.

Evidência E2E (browser, build local): PE32+ sintético gerado no repo
(`mov eax,7; jmp $`) arrastado ao lançador → carregou na engine real
(logs `[ok] PE carregado`, entry 0x40001000), executou (1.606.754 steps,
EAX=7, EIP no laço), pill “rodando”, só a janela do Jogo aberta; fechar o
Jogo encerrou a sessão (ocioso, steps zerados). Botão Parar coberto pela
janela do Jogo no clique automatizado — Parar: **NÃO VERIFICADO** por clique.

F1 demais: ping de prontidão (attach/reloadKey), catch no import do frame,
stop/mem-read enfileirados pré-ready, erro síncrono de envio nomeado,
auto-seleção sem CrashHandler/uninstaller, UI consome `emu:stage`.
F2: `logLocal` no anel central (watchdog visível ao Console tardio), sessão
limpa as janelas, flush do batch no teardown, retenção única 1000.
F3: gate de sono no `engine.run()` (Sleep dorme de verdade; GetMessage
vazio bloqueia com WM_NULL+gate), pausa com aba oculta, ritmo por parede,
arg0 x64 (RCX) em Sleep/ExitProcess. `test-sleep`: Sleep(300) ≈353ms de
parede com steps congelados — 5/5. CPU ociosa % em browser: NÃO MEDIDA.
F4.1: mismatch machine×magic e CLR rejeitados na seleção; DLL sem hostKind;
`retro-win16`; head 8KiB — `test-detector` 20/20.
F6: split por dynamic import (frame público 18.911B/gzip ~7,4KB; chunks
`emulator-*`/`win32-*`/`retrotick-*` sob demanda; manualChunks removido por
ciclo pe↔retro medido).

Gates finais: typecheck limpo · `npm test` PASS (7 suítes: detector 20,
payload 9, sleep 5, memory 32, cpu 20, pe 3, soft-present, shared-fs) ·
build verde. Sem commit/push (não autorizado).

Não verificado/pendente (IDs no catálogo do prompt): fatiar loadPE/install/
2ª imagem (BOOT-06/07/08), WndProc PE32 (BOOT-59), SEH mínimo (ENG-66),
instruções x64/x86 pontuais (ENG-27..65), RetroTick interno (ENG-79..95),
segurança Pages/OAuth (SITE-16/28/58..72), Worker/BigInt completos, menu
FNAF. Matriz de compatibilidade: nenhuma promoção sem execução citada —
o E2E acima cobre só o boot de PE sintético mínimo.
