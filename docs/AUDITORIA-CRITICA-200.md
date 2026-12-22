# Auditoria Crítica — VessieOS (rodada "20s → 120s → falha")

> Método: 3 auditorias paralelas somente-leitura (boot/logs · engines x16/x32/x64 ·
> build/Pages/segurança/shell) + gates executados pelo coordenador
> (`npm run typecheck` PASS · `npm test` PASS · `npm run build` PASS c/ warning).
> **282 observações brutas, ~273 defeitos após deduplicar sobreposições entre
> frentes** (marcadas "≡"). Toda linha citada foi lida no arquivo. Sem gate de
> browser nesta rodada: comportamento visual/sonoro em runtime = `NÃO VERIFICADO`.
> Working tree estava sujo (6 arquivos modificados + `test-memory.mjs` untracked)
> — achados referem-se à cópia de trabalho; divergências de HEAD marcadas.

---

## 1. Veredito (sem anestesia)

O emulador **não tem um bug de boot. Tem uma cadeia de defeitos que torna o boot
impossível**, e o sintoma relatado ("espera 20s, depois 120s, falha, nem o básico
começa, CPU alta, sem conteúdo, log invisível") não é uma impressão: é o caminho
exato que o código executa hoje.

1. **O executável principal nunca chega ao frame** (BOOT-P0-1). Um `postMessage`
   transfere o `ArrayBuffer` para o vazio; o frame espera `d.bytes` que nunca vem.
   Nenhum PE, nenhum Retro, nenhum básico. Em dev e no Pages.
2. **O site publicado está atrás do código local** (LIVE-01): o chunk ao vivo
   (`emulator-main-zZ4li8F_.js`, 1.831.949 B) **não contém** `emu:stage` nem
   `trackedPages` — as correções da "Rodada 7" existem só no working tree não
   commitado. Quem testa o site testa o código velho, com timeout por duração total.
3. **Mesmo que o byte chegue**, o parse é síncrono e duplicado (BOOT-06/07/08),
   o frame baixa o SO inteiro antes de emular (SITE-37 ≡ BOOT-12, `src/main.tsx:3`),
   o watchdog pune progresso silencioso (BOOT-05), `Sleep`/`Wait` não dormem
   (BOOT-20/21/22 ≡ ENG-78, CPU em 100% para sempre), o log do watchdog nem entra
   no array que o Console lê (BOOT-47) e o núcleo DOS loga em `console.*` invisível
   (BOOT-51).
4. Os testes passam porque são rasos: **80 casos** de teste para 951 arquivos,
   nenhum teste de `src/`, nenhum teste do caminho `sessao.load → frame` — exatamente
   o caminho que está quebrado (SITE-02, VERIF-03).

Resumindo: typecheck verde e suíte verde medem a parte do sistema que não é o produto.

---

## 2. Smoking guns (P0 — verificados pessoalmente pelo coordenador)

| ID | Defeito | Evidência | Sintoma explicado |
|---|---|---|---|
| BOOT-P0-1 | `bytes` do executável principal fora do payload do `postMessage` | `Web Assembly/Biblioteca/sessao.ts:372-375` monta `{name, secondary}` e transfere `[bytes,…]`; `send()` espalha só o payload (`sessao.ts:229,239`); `src/frame/emulator-main.ts:807,816-822` exige `d.bytes` | Frame loga "Carregando…", nunca chama `loadPe/loadRetro`, silêncio → 20s → 120s → `unloadSession`. **Universal.** |
| LIVE-01 | Site publicado sem as correções locais | Chunk ao vivo sem `emu:stage`/`trackedPages` (busca literal no JS servido); `git status` com 6 modificados + 1 untracked | Usuário no site vê o bug antigo mesmo após "correções" locais |
| BOOT-12 ≡ SITE-37 | Frame `?emu=1` baixa SO inteiro + chunk monolítico | `src/main.tsx:3` importa `App` estaticamente antes do ramo `?emu=1` (`main.tsx:12-17`); `dist/assets/emulator-main-*.js` = 1.834.524 B, `main-*.js` = 405.518 B | Primeira tela demora; relógio de silêncio já corre desde `load()` |
| BOOT-05 | Watchdog por silêncio total vs. trabalho síncrono sem mensagens | `sessao.ts:22-26,80-97`; fatias cedem sem postar estágio (`emulator-main.ts:51,534-542`) | PE grande/DllMain longo morre aos 120s **progredindo** |
| VERIF-02 | Pages sem COOP/COEP (provado ao vivo) | `GET /` e `/?emu=1` → 200 com headers COOP/COEP **vazios**; `vite.config.ts:7-17` só dev/preview | `crossOriginIsolated=false`, SAB/WebGPU degradados, `performance.now()` coarse (BOOT-35/77 ≡ SITE-16) |

---

## 3. Frente BOOT — sequência de boot, handshake, CPU, log, conteúdo (82)

### A. Boot / handshake pai↔frame

- **BOOT-P0-1 [P0]** Bytes principal nunca enviados — ver §2. `sessao.ts:372-375`; `emulator-main.ts:807,816-822`.
- **BOOT-02 [P0]** "Recarregar frame" quebra a sessão para sempre: `reloadKey` troca o `<iframe>` (`src/apps/EmulatorExe.tsx:752,779,793`) mas o attach depende só de `[token]` (`EmulatorExe.tsx:731-734`); `sessao.ts:284` descarta msg do frame novo (`e.source` = iframe morto), `send()` posta para janela morta com `ready=true`.
- **BOOT-03 [P1]** Corrida do `emu:ready`: mensagem única sem retry (`emulator-main.ts:851`) ignorada se postada antes do `attach` (`sessao.ts:284-292`; attach é `useEffect` pós-commit, `EmulatorExe.tsx:732`). Perdeu = silêncio 20s/120s idêntico ao P0-1.
- **BOOT-04 [P1]** Falha de chunk do frame invisível: `void import('./frame/emulator-main')` sem `.catch` (`src/main.tsx:17`); 404 pós-deploy = tela muda. `onError` do iframe não cobre script interno. Top-level `drawConsole/post('emu:ready')` (`emulator-main.ts:800,849-851`) — throw anterior = sem ready.
- **BOOT-05 [P1]** Watchdog pune progresso sem log — ver §2.
- **BOOT-06 [P1]** `loadPE` síncrono + parse duplicado: (`emulator-main.ts:518-528`; `engine/emulator.ts:161,167` parseia no peek e de novo em `loadPeFromArrayBuffer`, `engine/loader/index.ts:54-55`).
- **BOOT-07 [P1]** `installFatiado` cede em poucos pontos: `cederSeNecessario` só em `engine/win32/runtime.ts:317,349`; miolo 349-422 (winsock/gdi/dxgi/d3d11/threads/user32) síncrono.
- **BOOT-08 [P1]** 2ª imagem "fatiada" só fatia o DllMain: parse+mapa+relocs+imports síncronos (`runtime.ts:471-475,489-508`; `engine/loader/second-image.ts:389-408,483-523,526`).
- **BOOT-09 [P1]** Timeout de 6s do Retro deixa zumbi: `Promise.race` (`emulator-main.ts:589-609`) não cancela `sessao.carregar` (`engine/comandos/retrotick.ts:128`); núcleo segue agendando rAF escrevendo no canvas após "parado". Se travar síncrono, nem o timer dispara.
- **BOOT-10 [P1]** Throw em loop agendado perde a causa: `loop()` protegido só na 1ª chamada (`emulator-main.ts:618-664,813-846`); seguintes via `setTimeout` sem try/catch → pai só vê heartbeat genérico de 15s.
- **BOOT-11 [P1]** Seleção automática pega o primeiro PE da pasta, não o jogo (`EmulatorExe.tsx:249-254,454-456`): `*_CrashHandler64.exe`/uninstaller entram como "jogo".
- **BOOT-12 [P1]** ≡ SITE-37: rotação de token força reload completo do frame a cada launch (`sessao.ts:108-119,180`; `EmulatorExe.tsx:779`) + import estático do SO (`src/main.tsx:3-5`). Cada execução baixa/parseia ~2,2 MB.
- **BOOT-13 [P2]** `stop`/`mem-read` pré-`ready` descartados sem enfileirar (`sessao.ts:224-232`).
- **BOOT-14 [P2]** Falha síncrona no `postMessage` da carga deixa host em `loading` (`sessao.ts:372-375` marca antes de `send`; erro só local em `EmulatorExe.tsx:397-404`) → watchdogs redundantes depois do erro real.
- **BOOT-15 [P2]** Retornos silenciosos por `seq` obsoleto (`emulator-main.ts:512,520,529,536,543`) sem `emu:loaded`/`emu:state` fora do `stopLoop`.

### B. CPU alta (busy-loops, esperas falsas, fatiamento)

- **BOOT-16 [P1]** Loop PE `setTimeout(loop,0)` + fatia 8–16ms = ~100% de um núcleo contínuo, sem vsync/backoff (`emulator-main.ts:44-48,618-662`).
- **BOOT-17 [P1]** Nenhuma pausa oculto/minimizado: zero `visibilityState`/`IntersectionObserver` no frame; janela minimizada segue montada (`src/App.tsx:272-279`).
- **BOOT-18 [P1]** Overshoot: `maxRunMs: SLICE_MS*2` (`emulator-main.ts:515`) + deadline por sub-chamada (`engine/emulator.ts:328-333`).
- **BOOT-19 [P1]** Contagem de steps executados errada (conta o pedido, não o real) → recalibração de chunk errada (`emulator-main.ts:626-634`).
- **BOOT-20 [P1]** `Sleep(ms)` ignora o argumento e roda threads aninhadas síncronas (até 60k steps ×2) dentro do handler (`runtime.ts:1820-1824`). ≡ ENG-78.
- **BOOT-21 [P1]** `WaitForSingleObject[Ex]` INFINITE retorna `WAIT_TIMEOUT` imediato após rodar threads (`handlers/sync.ts:660-681`; `onBlockingWait` em `runtime.ts:330-336`). Guest spin amplificado. Idem `WaitForMultipleObjects` (`sync.ts:687-723`).
- **BOOT-22 [P1]** `SleepConditionVariableSRW` retorna TRUE imediato (`sync.ts:509-518`).
- **BOOT-23 [P1]** `GetMessage` nunca bloqueia: sintetiza `WM_PAINT`, `DispatchMessage` limpa, repete (`handlers/user32.ts:452-466,582`). Message-loop ocioso em velocidade máxima.
- **BOOT-24 [P1]** Waits do threadpool: até 16×200k = 3,2M steps síncronos por chamada (`runtime.ts:404-412`; `handlers/threadpool.ts:224-225,663-675,918-958,568`).
- **BOOT-25 [P1]** `runPending` nunca recebe teto de tempo: `sliceMs=0` = deadline infinita (`thread-scheduler.ts:163-168,710,713,736-748`).
- **BOOT-26 [P1]** Em PE32 todo Sleep/Wait loga erro do scheduler x64-only por chamada (`thread-scheduler.ts:586-597,385-388`) = flood + spin.
- **BOOT-27 [P1]** Log por chamada HLE sem throttle na origem: todo dispatch loga (`engine/emulator.ts:462`), `log()` posta toda linha na hora (`emulator-main.ts:65-69`); pai/frame pagam `push+splice` por linha (`sessao.ts:296-297`). Evacua o cap de 1000.
- **BOOT-28 [P1]** Amplificação no lançador: um `setLogs` por linha do batch, O(batch×300) + re-render/linha (`EmulatorExe.tsx:138-139,152-155`).
- **BOOT-29 [P1]** REP x86 sem orçamento dentro de um único `step()`: até 33,5M iterações travam o frame (`engine/cpu/cpu.ts:1425-1434`). x64 tem budget de 8ms correto (`cpu-x64.ts:88,1114-1203`).
- **BOOT-30 [P2]** Prefixos x64 `while(true)` sem contador (`cpu-x64.ts:783-794`); x86 tem guarda de 15 (`cpu.ts:486-488`).
- **BOOT-31 [P1]** RetroTick dupla agenda: loop externo 50ms (`emulator-main.ts:598-609`) + auto-agendamento interno rAF/MessageChannel (`emu/emu-exec.ts:1460-1486` e dezenas de handlers); guard `_tickRunning` não impede cadeias duplicadas; tick não-DOS tem budget de 50ms (`emu-exec.ts:677,826`).
- **BOOT-32 [P2]** `emu:retro-state` a cada 50ms mesmo ocioso, com `estado()` reconstruindo+ordenando DLLs sempre (`emulator-main.ts:600-601`; `retrotick.ts:243-260`).
- **BOOT-33 [P1]** Áudio DOS nunca desligado: `setInterval(fill,10)` (`emu/dos/audio.ts:192,214`); `destroy()`/`destroyAudio()` existem e nunca são chamados; `initAudio` cria `AudioContext` novo por sessão (`retrotick.ts:135-142`) ⇒ acúmulo por carga.
- **BOOT-34 [P2]** Timers de teclado/diálogo não limpos no `stop()` (`emu/emulator.ts:1982-1989,870,2081-2088`).
- **BOOT-35 [P2]** Busy-wait de PIT em `for(;;)` (`emu/emulator.ts:1524-1540`), pior sem `crossOriginIsolated` (Pages).
- **BOOT-36 [P1]** `Present` ignora vsync e copia frame inteiro por chamada (`render/soft-d3d11.ts:1365-1373`; `emulator-main.ts:180-188`).
- **BOOT-37 [P2]** Rasterizador software por pixel/baricêntrico (`soft-d3d11.ts:974-1002`), decodificação RGBA completa no 1º sample (`:471-518,573-582`).
- **BOOT-38 [P2]** `recovery.observe` + `performance.now()` por iteração do loop de steps (`engine/emulator.ts:329-333`).
- **BOOT-39 [P2]** Churn no pai: regs 10×/s (`sessao.ts:253-281`) ⇒ `setRegs/setSteps/setPerf` (`EmulatorExe.tsx:165-192`) + ticker 500ms. Re-render 10×/s minimizado.
- **BOOT-40 [P2]** DllMain ring-buffer com `shift()` O(600) por step, até 600k steps (`engine/win32/dll-entry.ts:183-184,142`).
- **BOOT-41 [P2]** Callbacks guest síncronos: 200k steps × profundidade 8 ≈ 1,6M aninhados (`runtime.ts:1249,1266,1304-1308`; `user32.ts:587`).
- **BOOT-42 [P2]** JIT WASM do RetroTick compila síncrono dentro do tick (`emu-exec.ts:1204-1224`; `wasm-module.ts:42-160,208`).
- **BOOT-43 [P2]** Rejeição do JIT sem `.catch`: `_wasmPending` nunca limpa → JIT inteiro desligado + unhandled rejection (`emu-exec.ts:1221-1224`).
- **BOOT-44 [P2]** `AddressSpace`: scans lineares + `sort` a cada alocação; `virtualQuery` caminha página a página (`memory-manager.ts:508-523,618-619,754-765`).
- **BOOT-45 [P2]** Pilhas de threads guest nunca liberadas — vazamento deliberado documentado (`thread-scheduler.ts:48-50,564-570`).
- **BOOT-46 [P2]** `FlatMemory` de 128MB por instância RetroTick (`emu/x86/flat-memory.ts:16,34-39`), retido por cadeias/timers vazados.

### C. Log que não aparece

- **BOOT-47 [P1]** Avisos do watchdog/stop (`sessao.ts:87,93,102,392`) via `emit` direto não entram em `host.logs` (persistência só no ramo `emu:log` do frame, `:294-306`) → Console montado depois perde exatamente as linhas 20s/120s.
- **BOOT-48 [P1]** Log do lançador é local (`EmulatorExe.tsx:138-139`); diagnóstico de detecção/leitura (`:337,347,386,395,397-404`) nunca entra no host → Console abre sem a fase pré-frame.
- **BOOT-49 [P1]** Reset inconsistente: `beginSession` limpa `host.logs` (`sessao.ts:121`) mas apps não tratam `emu:session` (estado velho persiste); `unloadSession` não limpa `logs` (`:149-183`) → Console mostra sessão morta.
- **BOOT-50 [P2]** "Limpar log" ressuscita: limpa só estado local (`EmulatorExe.tsx:631`); remontar inicializa de `host.logs` (`:78`).
- **BOOT-51 [P1]** Núcleo RetroTick loga em `console.*` sem ponte para os apps: ex. `emu/emu-load.ts:137`, `emu/emulator.ts:2073`, `emu/emu-exec.ts:1059,1412,1430`, `emu/win32/user32/misc.ts:73,96`. Único captador é harness Node (`engine/execution/teste-exe.ts:156-177`).
- **BOOT-52 [P1]** `emu:stage` ignorado pela UI: host guarda/emite (`sessao.ts:309-313`), `EmulatorExe`/`EmulatorGameApp` não têm caso; `loadStage` só anda por regex /carregando/i (`EmulatorExe.tsx:156-163`). Estágios reais (`parsing-headers`, `installing-runtime`) nunca aparecem.
- **BOOT-53 [P2]** Batch final de logs descartado no teardown sem flush (`sessao.ts:172-173,300-306`).
- **BOOT-54 [P2]** Exceções de listeners engolidas: 3× `catch{}` vazios (`sessao.ts:248-251,254-270,272-281`).
- **BOOT-55 [P2]** Retenções divergentes do "mesmo" log: frame 1000, host 1000, lançador 300 estado/80 DOM/22 canvas-espelho, Console 300, canvas do frame 25/26 linhas.
- **BOOT-56 [P2]** Canvas suprime console com janela/D3D visível — inclusive frame congelado pós-stop: `stopLoop` não reseta host/`d3dFrameActive` (`emulator-main.ts:70-79,420-428`); modo retro nunca redesenha console (`:70-73` só `pe`).
- **BOOT-57 [P2]** Tamanho do canvas não restaurado quando só houve D3D/retro (`CanvasWin32Host.reset:287-293`; `syncPrincipal:342-356`).
- **BOOT-58 [P2]** Truncamento agressivo: 8192 chars/linha, 96 colunas no canvas (`emulator-main.ts:66,87,92`).

### D. Conteúdo faltando / "básico" que não funciona

- **BOOT-59 [P1]** PE32 GUI: `WndProc` nunca chamado — handlers externos sobrescrevem user32 inline (`runtime.ts:307` vs `:413`, `Map.set` em `iat-resolver.ts:61-63`) e `callGuestFunctionSync` x86 retorna 0 sem executar (`runtime.ts:1261-1265`): `WM_CREATE`/`WM_DESTROY`/`SendMessage` engolidos (`handlers/user32.ts:432-433,488-489,742-754`). Janela branca eterna.
- **BOOT-60 [P1]** DLL secundária PE32: `dll-entry.ts:40-50,96-127` assume registradores `bigint[]` (x64); em x86 (`Uint32Array`, `cpu.ts:83`) lança `TypeError`; 2ª `LoadLibrary` devolve handle **sem DllMain** (cache `runtime.ts:492-494`).
- **BOOT-61 [P1]** ≡ ENG-08: detector aprova .NET (`detector.ts:94-104`), loader rejeita CLR depois (`loader/index.ts:56-61`). Diagnóstico do lançador contradiz o loader.
- **BOOT-62 [P1]** Console PE nunca recebe entrada: `ReadConsoleW/A` sempre FALSE/0 (`handlers/console.ts:328-342`); teclado do frame só vai à janela principal (`emulator-main.ts:752-763`).
- **BOOT-63 [P1]** Pasta truncada: máx 400 arquivos, profundidade <3 (`pasta.ts:24,30-42`; `EmulatorExe.tsx:36,268-277`), picker alternativo sem limite de profundidade — conjuntos diferentes por picker, faltantes nunca nomeados.
- **BOOT-64 [P1]** Coleta de secundários: tetos 64MiB/arquivo (exc. Unity*), 200 máx, 256–512MiB total; ordenação "DLLs e menores primeiro" faz assets grandes ficarem de fora; pulados só contados (`EmulatorExe.tsx:356-386`; frame mascara com warn `emulator-main.ts:494-497`).
- **BOOT-65 [P1]** Tudo em RAM de uma vez nos dois lados (principal até 1GiB + secundários integrais, `EmulatorExe.tsx:323,339,378`) → OOM de aba vira "nunca inicia" sem erro atribuível.
- **BOOT-66 [P1]** Soft-D3D11 passthrough sem DXBC, só TRIANGLELIST/STRIP, sem instancing/blending/cull/MSAA (`render/soft-d3d11.ts:11-21,879-882`).
- **BOOT-67 [P2]** `BitBlt` no-op retornando sucesso (`handlers/gdi.ts:301-307`).
- **BOOT-68 [P2]** `MessageBox` auto-dispensado com IDOK (`runtime.ts:2458-2481`; host não implementa).
- **BOOT-69 [P2]** Só a janela principal é composta; demais visíveis nunca aparecem (`emulator-main.ts:295-326`).
- **BOOT-70 [P2]** Sem teto total de superfícies/present/backbuffers (`emulator-main.ts:130-131,180-188,206-208`; `soft-d3d11.ts:625-632`).
- **BOOT-71 [P2]** Texturas alocam inteiras (até 512MiB) + cópia RGBA no 1º uso (`soft-d3d11.ts:424,466-473`).
- **BOOT-72 [P2]** Saves guest: quota silenciosa, chave por basename (jogos homônimos compartilham save), tetos 200/2MiB/1MiB (`emulator-main.ts:399-418`; `runtime.ts:226-243`).
- **BOOT-73 [P2]** Alvo do Game Hub ignorado além do nome lido (`GameHubFull.tsx:449` grava `{gameName,url}`; `EmulatorExe.tsx:110-119` usa só o nome).
- **BOOT-74 [P2]** Acesso direto `?emu=1` é beco sem saída: token `''`, ready para si mesmo, "Aguardando executável…" para sempre (`src/main.tsx:12-17`; `emulator-main.ts:22,851,94-97`).
- **BOOT-75 [P2]** HEAD de 4KiB roteia PE válido para backend errado (`EmulatorExe.tsx:41`; `detector.ts:60-62,77-99`).
- **BOOT-76 [P2]** `selecionarBackend` devolve `hostKind` para DLL (`runtime-manager.ts:32-43`). ≡ ENG-05.

### E. Pages / WASM / workers

- **BOOT-77 [P2]** ≡ SITE-16: Pages sem COOP/COEP, `caps.sab` reportado e nunca lido (`emulator-main.ts:851`; `sessao.ts:290-293`); áudio shared morto em silêncio. Nada no caminho PE exige SAB — não é causa do não-boot.
- **BOOT-78 [P2]** Zero Workers na engine (0 matches `new Worker` em `Biblioteca/**` e `src/frame/**`): `emu:stop` não é processado durante handler longo; "Parar" parece ignorado (`sessao.ts:388-402` só envia, sem teardown em `running`).
- **BOOT-79 [P2]** `base:'./'` frágil fora da raiz com barra final (`vite.config.ts:15`; `EmulatorExe.tsx:783`; `src/os/wasm-modules.ts:24`) → 404 cai no silêncio de BOOT-04.
- **BOOT-80 [P2]** Manifesto WASM que falha vira lista vazia silenciosa (`src/os/wasm-modules.ts:28-38`).
- **BOOT-81 [P2]** Fallback TS do accel WASM permanente após qualquer falha; crc32 TS bitwise (`Biblioteca/wasm/accel.ts:48-56,80-117`).
- **BOOT-82 [P2]** Pai não verifica `e.origin` (filho verifica): `sessao.ts:283-286` vs `emulator-main.ts:811`. Mitigado por source+token.

**Frente BOOT — o que está certo:** watchdog de silêncio c/ pausa em aba oculta (`sessao.ts:80`), teardown destruindo o documento (`:180`), secundários no payload+transfer (`:375`), fila pré-ready+flush (`:224-241,290-293`), throttles de regs/log/Present, DllMain retomável entre macrotarefas, montagem de secundários antes do run, REP x64 fatiável, cap de parede entre ticks do Retro, WASM accel embutido, `base:'./'` no build.

---

## 4. Frente ENG — detector, loader, CPU x86/x64, Win32/SEH, RetroTick (95)

Paths relativos a `Web Assembly/Biblioteca/`.

### A. Detector / runtime-manager

- **ENG-01 [MED]** `.com` por extensão contradiz o contrato "nunca só pela extensão" (`detector.ts:2-3` vs `:47,52`).
- **ENG-02 [HIGH]** Head truncado roteia PE → DOS (`detector.ts:55-61`), contra a promessa de `:12-13`.
- **ENG-03 [MED]** LE/LX/ZM não reconhecidos; RetroTick trata LE/LX (`detector.ts:63-68`; `emu/mz-loader.ts:31-44`).
- **ENG-04 [HIGH]** Machine×magic inconsistentes aceitos na seleção e rejeitados no parser (`detector.ts:81-100`; `pe-parser.ts:291-296,357-362`).
- **ENG-05 [MED]** ≡ BOOT-76: DLL selecionada para execução standalone (`runtime-manager.ts:32,37-43`).
- **ENG-06 [LOW]** Win16 rotulado `retro-dos`, sem backend id próprio (`runtime-manager.ts:38-39`).
- **ENG-07 [MED]** `SizeOfOptionalHeader` ignorado; offsets fixos leem section header como optional header (`detector.ts:77-79`).
- **ENG-08 [MED]** ≡ BOOT-61: .NET passa na seleção, loader rejeita (`detector.ts:94-104`; `loader/index.ts:56-61`).

### B. Loader PE / memória / IAT

- **ENG-09 [HIGH]** PE32+ x64 forçado para espaço de 32 bits: base `>0xFFFFFFFF` vira `0x14000000` (`loader/index.ts:62-74`); ramos `bigint` mortos (`types/pe.ts:146` tipa `imageBase:number`). O "x64 BigInt" nunca roda acima de 4GiB por este caminho.
- **ENG-10 [MED]** `imageBaseOverride` sem checagem; `emulator.ts:162` passa `preferred>>>0` antes do loader.
- **ENG-11 [MED]** Parser afirma "PE32+ é Fase 10, rejeita" (`pe-parser.ts:414`) — loader não rejeita. Um dos dois descreve um sistema que não existe.
- **ENG-12 [MED]** Campos u64 perdem precisão >2^53 (`pe-parser.ts:336-340,373,388-391,940-942`; documentado em `types/pe.ts:132-136`).
- **ENG-13 [HIGH]** TLS callbacks descartados em silêncio no parse: RVA negativa ou falha de lookup = lista vazia sem aviso (`pe-parser.ts:767-770`).
- **ENG-14 [HIGH]** Validação de reloc na camada errada: parser não bounds-checka (`pe-parser.ts:783-821`); applier lança em ABSOLUTE além de `SizeOfImage` antes do skip (`memory-manager.ts:1047-1053`); `delta==0` pula validação (`:1044`); bases iguais nem chamam o applier (`:1107`).
- **ENG-15 [MED]** `sectionEffectiveSize=max(vsize,raw)` usada em overlap/entry (`pe-parser.ts:53-55,882-899`): rejeita imagem válida e valida entry point em padding.
- **ENG-16 [LOW]** `isPowerOfTwo` quebra >2^31 (bitwise int32) (`pe-parser.ts:49-51`).
- **ENG-17 [MED]** Tetos arbitrários rejeitam imagem válida: 8192 imports/DLL, 256 chars nome DLL, 512 nome import (`pe-parser.ts:447,496,536,551`).
- **ENG-18 [HIGH]** Proteções de seção decorativas: `VirtualMemory` sem checagem (`memory-manager.ts:193-297`), imagem inteira `PAGE_READWRITE` (`:282-297`); `applySectionProtections` protege o span errado, ignora `MEM_READ`, demite falha a warning (`:778-800,1139`).
- **ENG-19 [HIGH]** Tetos de memória contradizem o discurso 64-bit: 2GiB região/imagem/total (`memory-manager.ts:155,204,415-445`) vs busca até 256GiB (`:513`) e `regionSize` negativo no query (`:737-745`).
- **ENG-20 [MED]** Acessos de tamanho zero furam commit/proteção (`memory-manager.ts:804-808,829-840`).
- **ENG-21 [MED]** `PAGE_WRITECOPY` tratado como gravável direto, sem COW (`memory-manager.ts:314-318`).
- **ENG-22 [MED]** Stack fixa de 1MiB fictício, ignora `SizeOfStackReserve/Commit`, sem guard-page commit (`memory-manager.ts:1025-1029`; `emulator.ts:106-107,176`).
- **ENG-23 [HIGH]** Thunks HLE em `0xFF000000+` colidem com VA legítima: CPU intercepta qualquer fetch na faixa (`iat-resolver.ts:13-23`; `cpu.ts:360-375`); alocador geral não exclui a faixa (`memory-manager.ts:508-523`), o de 2ª imagem precisou excluir à mão (`second-image.ts:198-251`).
- **ENG-24 [MED]** Delay-load inventa handle `0x70000000+…` inexistente em qualquer registro; eager binding mata a semântica lazy (`iat-resolver.ts:196-205`; `second-image.ts:513-522`).
- **ENG-25 [MED]** Entry point PE32+ truncado com `>>>0` (`iat-resolver.ts:229`; `second-image.ts:530`).
- **ENG-26 [LOW]** `virtualQuery` reporta `allocationProtect` inicial obsoleto e é O(páginas) (`memory-manager.ts:754-775`).

### C. CPU x86 — PE32 (`engine/cpu/cpu.ts`)

- **ENG-27 [CRIT]** Prefixo `0x66` ignorado na maioria: MOV/ALU/shifts/FF/F7/TEST executam 32-bit; `66 A9 imm16` dessincroniza o stream (`cpu.ts:532-538,546-551,625-653,657,678-679,733-738`).
- **ENG-28 [HIGH]** String ops word (`66 A5/A7/AB/AD/AF`) executam como dword; overrides de segmento ignorados (`cpu.ts:701-709,1398-1406`).
- **ENG-29 [HIGH]** Opcodes comuns ausentes: CWDE/CDQ (98/99), TEST AL,imm8 (A8), LES/LDS, MOV seg, far CALL/JMP, IN/OUT → throw (`cpu.ts:743-744`). CDQ antes de IDIV é emitido por compiladores rotineiramente.
- **ENG-30 [HIGH]** Mapa 0F com buracos quentes: BSWAP, CMPXCHG8B, grupo 0F AE, 0F 38/3A (SSSE3/SSE4/CRC32), LAR/LSL (`cpu.ts:1353-1364`).
- **ENG-31 [HIGH]** SSE aritmético não implementado e, no modo tolerante, vira NOP silencioso com registradores errados (`cpu.ts:1113-1163`).
- **ENG-32 [MED]** Alinhamento MOVAPS/MOVDQA nunca checado (`cpu.ts:1226-1235,1256-1261`).
- **ENG-33 [HIGH]** Bit-test em memória ≥32 testa o dword errado (índice `%32`) (`cpu.ts:1074-1084`).
- **ENG-34 [MED]** CPUID zera tudo: sem vendor `GenuineIntel`, sem bits SSE (`cpu.ts:1341-1345`).
- **ENG-35 [MED]** RDTSC a 10MHz (`performance.now()*10000`) → guest calibra TSC errado e gira (`cpu.ts:1347-1352`). ≡ ENG-58 (x64).
- **ENG-36 [MED]** HLT tolerante cai para a próxima instrução; INT3/INT sem dispatcher (`cpu.ts:511-529`); INT3 inconsistente com x64 = NOP.
- **ENG-37 [HIGH]** Modo tolerante retoma no meio da instrução com estado corrompido (`cpu.ts:404-414,215-218,782,861,873,907`).
- **ENG-38 [MED]** FS e GS apontam para o mesmo TEB fixo; um `lastError` global; `GetCurrentThreadId()==1` sempre (`cpu.ts:485`; `win32/runtime.ts:129,1775`).
- **ENG-39 [MED]** `LOCK` descartado sem atomicidade/#UD; `0x67` ignorado no tolerante → dessincronia de 16-bit addressing (`cpu.ts:474-489`).
- **ENG-40 [MED]** Default HLE vaza a pilha em stdcall (`retCdecl` em `cpu.ts:458-461`); setters ESP/EIP do x64 truncam a 32 bits (`cpu-x64.ts:106-113`).
- **ENG-41 [MED]** POPF aceita bits privilegiados; TF nunca trava; ENTER nível>0 lança (`cpu.ts:26,574,605-608`).
- **ENG-42 [MED]** Classificação de fault por string em mojibake `'EndereÃ§o...'` que nunca casa com a mensagem UTF-8 real (`cpu.ts:397-401`).

### D. CPU x64 — PE32+ (`engine/cpu/cpu-x64.ts`)

- **ENG-43 [CRIT]** `DIV r/m8` escreve o resto em **RSP** (`regs[4]`) em vez de AH (`:1492` vs `REG64 :59`). Toda divisão de 8 bits corrompe a pilha.
- **ENG-44 [CRIT]** `DIV r/m8` unsigned falha para todo dividendo ≥0x8000 (sign-extend indevido, `:1478,1486-1491`).
- **ENG-45 [HIGH]** `MOVLHPS` move a lane errada (`:1707`).
- **ENG-46 [HIGH]** `VZEROALL` executado como `VZEROUPPER` (`:493-496`).
- **ENG-47 [HIGH]** `VPSHUFD` metade alta lê lanes baixas (`:676`).
- **ENG-48 [HIGH]** Mapa PUNPCK deslocado por um: 61–65 decodificam para operações trocadas; 68–6A não tratadas (`:2082-2100`).
- **ENG-49 [HIGH]** `PACKUSDW` (`66 0F 2B`) misdecodificado como `MOVNTPS` store; formas MMX legadas sobreleem 8 bytes (`:2061-2064,1995-2026,2038-2041`).
- **ENG-50 [HIGH]** Shifts SSE imediatos fazem wrap (`imm&15/&31`) em vez de saturar: `PSLLW xmm,16` vira NOP (`:1834-1876`).
- **ENG-51 [HIGH]** BT/BTS/BTR/BTC perdem byte-offset em operandos RIP-relativos (`:1582-1611` vs `resolveRm :370-378`).
- **ENG-52 [HIGH]** `FCOMI*` atualiza C-bits x87 em vez de EFLAGS; `JA/JB/JE` seguinte lê flags velhas (`:1014-1044`).
- **ENG-53 [MED]** `FSTP ST(i)` faz pop sem copiar (`:861`).
- **ENG-54 [MED]** `FLDENV` só carrega control word; `FNSTENV` fabrica tag word `0xFFFF` (`:902-914`).
- **ENG-55 [MED]** MXCSR gravado e nunca aplicado (rounding/FTZ/DAZ/status ignorados); NaN canonicalizado pelo JS (`:567-589,1768-1779,1796-1817,2108-2110`).
- **ENG-56 [HIGH]** CPUID anuncia PCLMUL/FMA/MOVBE/OSXSAVE/RDRAND/AVX/AVX2 e SYSCALL — todos não implementados → guest confiante crasha (`:1560-1567,2194-2198`). Comentário diz que PCLMUL foi removido; o bit continua.
- **ENG-57 [MED]** `INT3`/`XSETBV` são NOP; `XGETBV` sempre 7 (`:843-845,1641-1645`).
- **ENG-58 [MED]** Prefixo `0x67` ignorado inclusive moffs; `LEA` x64 soma segBase (proibido), x86 subtrai (`:791,817-822,1271-1278`; `cpu.ts:558`). RDTSC 10MHz ≡ ENG-35.
- **ENG-59 [MED]** imm16 não sign-extended sob REX.W+66 (`:1289,1320,1366,1429`).
- **ENG-60 [MED]** `SHLD/SHRD`, PUSH/POP FS/GS, prefetch 0F18–1D sem branch → halt (`:1502-1506,2200`).
- **ENG-61 [MED]** `X64CPU.dispatchHle` retorna sucesso sem handler e usa `require()` CommonJS (`:138-143`).
- **ENG-62 [MED]** `TZCNT` executado como `BSF` (prefixo F3 ignorado) (`:2125-2141`).
- **ENG-63 [LOW]** Flags de `CMPXCHG16B` só do qword baixo (`:2151-2152`).
- **ENG-64 [LOW]** `tolerant` morto no x64: campo declarado, catch sempre halt (`:89,2208-2213`).
- **ENG-65 [LOW]** `MOVMSKPS/PD` VEX perdem NaN negativo (`:644-645`).

### E. Win32 runtime / SEH / threads

- **ENG-66 [CRIT]** **Não existe dispatch SEH/VEH em lugar nenhum.** Faults matam a execução ou vão para skipper de recovery (`emulator.ts:371-394`); `SetUnhandledExceptionFilter` no-op (`runtime.ts:1746-1747`); lista de exceções do TEB inicializada "none" (`memory/process-structures.ts:292,303`). `__try/__except`, vectored handlers e C++ catch sobre exceção de hardware nunca executam.
- **ENG-67 [HIGH]** `RaiseException` engolido (log+return 0, `runtime.ts:1861`): `_CxxThrowException` MSVC nunca desenrola.
- **ENG-68 [HIGH]** `RtlUnwindEx` no-op (`handlers/unwind.ts:660-668`); `RtlVirtualUnwind` não restaura SAVE_XMM128, não segue CHAININFO, zera HandlerData, ignora ContextPointers (`:624-653`).
- **ENG-69 [MED]** `RtlCaptureContext` sem XMM, MXCSR hardcoded `0x1F80` (`handlers/unwind.ts:706-712`).
- **ENG-70 [HIGH]** Chamada HLE desconhecida/que lançou retorna 0 e segue (`emulator.ts:468-482`) — falha fabricada plausível em vez de término honesto. ≡ ENG-40.
- **ENG-71 [MED]** Shim ABI x64 só cobre handlers registrados antes de `installX64AbiShim` (`runtime.ts:1144-1181,315,338-413`); `doRet` trunca RSP/RIP a 32 bits (`:1164-1168`).
- **ENG-72 [MED]** Callbacks guest clobberam XMM6-15/x87 do chamador (`runtime.ts:1278-1324`; `dll-entry.ts:106-127,210-216`). O scheduler salva XMM (`thread-scheduler.ts:647-677`) — a omissão é só destes dois caminhos.
- **ENG-73 [HIGH]** TLS/FLS globais por processo, tabelas compartilhadas; callbacks FLS nunca disparam (`handlers/tls-fls.ts:170-196,236-244,257-265`).
- **ENG-74 [HIGH]** Um único TEB para todas as threads (`thread-scheduler.ts:69-70`; `process-structures.ts:298-309`): ClientId/TLS/LastError compartilhados.
- **ENG-75 [MED]** Stubs Unity/Baselib convertem falha em sucesso: `UnityMain`=0, semáforos sempre "acquired", ponteiros sintéticos `0xFE000100+` fora da faixa de thunks → fault ao chamar (`unity-stubs.ts:150,181,196-210`; `runtime.ts:441`); `GetCurrentThreadId` fixo em 1.
- **ENG-76 [MED]** Stub-success gráfico/COM: `QueryInterface` S_OK p/ qualquer IID (`handlers/dxgi.ts:92,346`), `CheckFeatureSupport` S_OK sempre (`handlers/d3d11.ts:1077`), `Present` no-op (`dxgi.ts:687`).
- **ENG-77 [MED]** Falha ao copiar template TLS reportada como sucesso com bloco zerado (`runtime.ts:815-826`).
- **ENG-78 [LOW]** ≡ BOOT-20: `Sleep` nunca dorme; INFINITE acorda na hora (`runtime.ts:1820-1824`).

### F. RetroTick DOS / Win16

- **ENG-79 [HIGH]** Bit de reloc NE contraditório: comentário diz 0x10 (`ne-loader.ts:7`), código testa 0x0100 (`:336`). Se o código estiver errado, relocações somem em todo NE.
- **ENG-80 [HIGH]** Fixups NE tipos 1 (HIGHBYTE) e 4 (PTR32) não tratados; aditivos ignoram o addend; cadeias param em silêncio a 4096 (`ne-loader.ts:492-538`).
- **ENG-81 [HIGH]** NE loader sem bounds checking: `RangeError` cru em arquivo truncado, `TypeError` em `autoDataSeg` fora de faixa, CS inválido = entry 0 silencioso (`ne-loader.ts:59-256,278-287,422-423`).
- **ENG-82 [MED]** Stack NE: SP=0 c/ segmento 64KiB dá topo na base do segmento; auto-data hardcoda `0xFFFE` (`ne-loader.ts:437-442`).
- **ENG-83 [MED]** Thunks NE sem limite: >16K imports estouram o mapa DOS de 1MiB (`ne-loader.ts:313-333`).
- **ENG-84 [HIGH]** MZ pode escrever além de 640KiB na aperture VGA em vez de falhar EXEC (`mz-loader.ts:74-77,156-158`).
- **ENG-85 [MED]** Reloc MZ truncada em silêncio; alvos sem bounds check (`mz-loader.ts:165-170`).
- **ENG-86 [LOW]** PSP mente: topo `0xA000` fixo, parent PSP = ele mesmo (`mz-loader.ts:110-112`).
- **ENG-87 [MED]** COM oversized corrompe PSP; SP sempre `0xFFFE` (`mz-loader.ts:213-214,288-301`).
- **ENG-88 [HIGH]** Shift OF sempre 0 no RetroTick (`x86/flags.ts:177-236`): count=1 tem OF definido.
- **ENG-89 [MED]** `ROL/ROR` corrompe CF quando count efetivo ≡0 mod size (`x86/shift.ts:13-30`).
- **ENG-90 [MED]** Trap TF single-step só em 16-bit; 32-bit limpa TF em silêncio (`x86/cpu.ts:650-680`).
- **ENG-91 [HIGH]** FPU RetroTick no-op silencioso de `FSTP ST(i)`, `FCLEX`, `FNINIT` (`x86/fpu-d8db.ts:156-257`).
- **ENG-92 [MED]** `FNSTENV` com efeito de `FSAVE`; codec 80-bit trata NaN como ±Inf e denormal pela metade (`fpu-d8db.ts:145`; `x86/fpu.ts:42-58`).
- **ENG-93 [MED]** Stack FPU over/underflow com wrap silencioso, sem bits IE/status (`x86/fpu.ts:8-25`).
- **ENG-94 [HIGH]** PE loader do RetroTick ignora Machine/TLS/delay-load e trunca seções em silêncio; ARM64 é "carregado" para CPU 32-bit (`emu/pe-loader.ts:4-6,66,76,93,126-216`).
- **ENG-95 [MED]** `segLimits` registrados e nunca aplicados (só `LSL` consulta): acessos além do limite leem/escrevem flat em vez de `#GP` (`emu-load.ts:302,1005`; `dos/dpmi.ts:579-686`; `x86/ops-0f.ts:322-331`).

**Frente ENG — o que está certo:** parser com bounds em toda leitura/overlap/caps anti-DoS (`pe-parser.ts:49-51,690-744,823-906`), ARM64/IA64 rejeitados com honestidade, loader rejeita CLR, sparse page-map + guard one-shot + decommit zerando, fórmulas ALU/flags ADD/ADC/SUB/SBB corretas, CMOV sem leitura quando não-taken, 2ª imagem recursiva com TLS→DllMain na ordem certa e unload validado, scheduler salva GP+XMM+eflags, `CreateProcess*`/`TerminateProcess` estrangeiro com erro honesto, offsets NE corretos, conversões FPU honram CW rounding, PSP:50 `INT21;RETF` emitido de verdade. **Não existe nenhum `*.test.*`/`*.spec.*` sob `Biblioteca/`** e nenhuma matriz de compatibilidade na fatia — "PE32+ suportado" sem qualificação onde o usuário olharia.

---

## 5. Frente SITE — build, Pages, segurança, shell, a11y, higiene (105)

### A. Build / deps / TS / CI / deploy

- **SITE-01 [MÉDIA]** Sem lint/format: scripts só dev/build/preview/typecheck/test (`package.json:6-11`); 25 `eslint-disable` em `src/` são comentários mortos sem gate.
- **SITE-02 [MÉDIA]** Zero testes de `src/`; sem vitest/jest/playwright (`package.json:19-26`). Shell, window manager, settings, registry sem nenhum teste.
- **SITE-03 [MÉDIA]** `package.json:11` referencia `test-memory.mjs` **untracked**: commitar só o `package.json` quebra `npm test` em checkout limpo.
- **SITE-04 [BAIXA]** Sem `engines`; CI usa Node 22 genérico vs README pedindo 20.19+/22.12+ (`ci.yml:26`; `deploy.yml:26`).
- **SITE-05 [BAIXA]** `@types/node ^26` vs runtime Node 22 (`package.json:20`; `ci.yml:26`).
- **SITE-06 [BAIXA]** Gerações antigas sem teto de atualização (`vite ^6.0.7`, `plugin-react ^4.3.4`, `typescript ~5.7.2`, `lucide-react ^0.469.0`; lock resolve 6.4.6/4.7.0). Versão mais nova atual: NÃO VERIFICADO.
- **SITE-07 [BAIXA]** `noUnusedLocals/Parameters: false` (`tsconfig.app.json:16-17`) — código morto passa.
- **SITE-08 [BAIXA]** `skipLibCheck: true` (`tsconfig.app.json:8`) esconde erros de tipos de deps.
- **SITE-09 [BAIXA]** `verbatimModuleSyntax` inconsistente entre tsconfigs (`tsconfig.app.json:11` false; `tsconfig.node.json:10` true).
- **SITE-10 [BAIXA]** Sem `noUncheckedIndexedAccess`/`exactOptionalPropertyTypes`/`isolatedModules` (`tsconfig.app.json:2-19`).
- **SITE-11 [MÉDIA]** Tree de ~900 arquivos c/ espaço no caminho dentro do typecheck do app (`tsconfig.app.json:21`); `.mjs` de teste sem checagem (`tsconfig.node.json:15`).
- **SITE-12 [MÉDIA]** Vite sem `sourcemap/chunkSizeWarningLimit/manualChunks/target/minify` explícitos (`vite.config.ts:18-22`): chunk de 1,8MB não quebra nenhum orçamento no CI.
- **SITE-13 [MÉDIA]** CI sem lint/audit/a11y/e2e/budget (`ci.yml:32-39`; `deploy.yml:34-38`).
- **SITE-14 [BAIXA]** Verificação de artefato fraca: só `-s` em index/wasm + `ls` (`ci.yml:41-46`; `deploy.yml:40-45`).
- **SITE-15 [BAIXA]** Deploy repete typecheck/test/build em vez de reusar CI (`deploy.yml:34-38` vs `ci.yml:32-39`) — drift garantido.
- **SITE-16 [MÉDIA]** ≡ BOOT-77: COOP/COEP só dev/preview (`vite.config.ts:7-17`); produção no Pages sem isolamento.
- **SITE-17 [MÉDIA]** `public/_headers` (cache immutable, CSP, Permissions-Policy) ignorado pelo Pages (`public/_headers:1-3,9-13`).
- **SITE-18 [BAIXA]** `Permissions-Policy` permissiva p/ tudo sob a origem (`public/_headers:9`).
- **SITE-19 [BAIXA]** Dependabot sem agrupamento: até 5 PRs/semana npm + 5 actions c/ SHA (`ci.yml:21,24`; `.github/dependabot.yml:4-14`) — churn.
- **SITE-20 [BAIXA]** `.gitignore` sem `.env.*.local`, `coverage/`, `.vite/`, `.DS_Store` (`.gitignore:1-38`).
- **SITE-21 [BAIXA]** `.nojekyll` duplicado (raiz + `public/`).
- **SITE-22 [BAIXA]** Sem `LICENSE` trackeado apesar de README declarar MIT (`README.md:102-104`).
- **SITE-23 [BAIXA]** Binários grandes commitados fora do bundle: `docs/fnaf-trace.json` 155KB, protobufs gerados 553KB+398KB; `git ls-files` = 954 arquivos.
- **SITE-24 [MÉDIA]** `docs/AUDIT.md:5-7` afirma HEAD legado vanilla — falso no HEAD atual (`619892b`).
- **SITE-25 [MÉDIA]** `docs/AUDIT.md:58-62` descreve chunk único sem lazy e CI sem testes — desatualizado.
- **SITE-26 [BAIXA]** `docs/AUDIT.md:19` declara mortos `src/apps/<id>/index.ts` inexistentes.
- **SITE-27 [BAIXA]** `README.md:125-154` documenta pastas deletadas (`CSS/base/main.css`, `JS/systems/...`).

### B. HTML / CSP / headers / Pages

- **SITE-28 [ALTA]** CSP permissiva: `connect-src https:`, `img-src https:`, `frame-src https:` (`index.html:6`) — exfiltração e embed arbitrário por padrão.
- **SITE-29 [MÉDIA]** `style-src 'unsafe-inline'` + `<style>` inline (`index.html:6,13-17`).
- **SITE-30 [MÉDIA]** Sem `frame-ancestors` efetivo no Pages: meta CSP ignora a diretiva; a de `public/_headers:10` é ignorada pelo host.
- **SITE-31 [BAIXA]** `worker-src blob:` + `connect-src http://localhost:*` (`index.html:6`) — superfície de rede local.
- **SITE-32 [BAIXA]** Viewport sem `viewport-fit=cover` (`index.html:5`); safe-area vira 0 no iOS (`src/styles.css:153`; taskbar `:114` nem usa).
- **SITE-33 [BAIXA]** Sem meta description/OG/manifest/noscript (`index.html:1-24`) — página em branco sem JS.
- **SITE-34 [MÉDIA]** Sem Service Worker/PWA apesar de viável same-origin no Pages; README atribui ao host o que é escolha (`README.md:14,84`).
- **SITE-35 [BAIXA]** `src="/src/main.tsx"` absoluto dependente de rewrite (`index.html:22`).
- **SITE-36 [BAIXA]** Canvas do emu 640×400 esticado via CSS 100%, sem DPR (`index.html:15,21`).

### C. Performance / chunks

- **SITE-37 [MÉDIA]** ≡ BOOT-12: `dist` 3.067.534 B/93 arquivos; emulator-main 1.834.524 B num chunk; main 405.518 B; CSS 127.160 B — boot bloqueante.
- **SITE-38 [MÉDIA]** CSS inicial monolítico: `styles.css` + `desktop-main.css` com 17 `@import`s eager (`src/main.tsx:4-5`; `src/styles/ported/desktop-main.css:19-35`).
- **SITE-39 [MÉDIA]** Lazy agrupado por arquivo anula split (SystemAppsFull = 6 apps/60KB; Produtividade = 5) — admitido em `src/apps/index.tsx:7-10,22-44`.
- **SITE-40 [MÉDIA]** Sem `manualChunks` (`vite.config.ts:18-22`): vendor no main de 405KB + dezenas de chunks-ícone de 295–752B (79 arquivos) = waterfall.
- **SITE-41 [MÉDIA]** `filter: brightness()/sepia()` na raiz `.os-root` (árvore inteira) — repaint global (`src/App.tsx:263-266`).
- **SITE-42 [MÉDIA]** `api` em `useMemo` depende de `settings` → identidade nova → todas as janelas re-renderizam (`src/App.tsx:218-220,276`).
- **SITE-43 [MÉDIA]** Escrita síncrona em localStorage a cada settings/pinned/recent, sem debounce (`src/App.tsx:94-96`).
- **SITE-44 [MÉDIA]** Janelas minimizadas seguem montadas com iframes/timers vivos (`src/App.tsx:272-279`).
- **SITE-45 [BAIXA]** Wallpapers Unsplash `w=2400&q=80` ×6 sem srcset (`src/data/apps.tsx:72-77`; `SettingsFull.tsx:204` eager).
- **SITE-46 [BAIXA]** Hotlinks de terceiros em catálogo/Explorer (`src/data/games.ts:12-53`; `ExplorerFull.tsx:247-266`).
- **SITE-47 [BAIXA]** Browser mantém todas as abas montadas; ref do Map nunca apaga chave (`BrowserFull.tsx:109,360-377`).
- **SITE-48 [BAIXA]** Drag/resize sem rAF-throttle: `setWindows` por `pointermove` (`WindowFrame.tsx:31-41`).

### D. Shell / estado / window manager

- **SITE-49 [MÉDIA]** Updaters impuros `++zRef.current` dentro de `setWindows` (`src/App.tsx:117,140`) — StrictMode pode pular z.
- **SITE-50 [MÉDIA]** Persistência sem validação: `p.settings` espalhado cru (`src/App.tsx:52-56`); `s.accent.toUpperCase()` quebra c/ valor adulterado (`SettingsFull.tsx:268`).
- **SITE-51 [BAIXA]** `gameIcon` de localStorage sem validação → `<img src>` (`src/App.tsx:83`; `Taskbar.tsx:104`).
- **SITE-52 [BAIXA]** `<div class="restart-hint">` morta com ícone `size={0}` (`src/App.tsx:329`).
- **SITE-53 [MÉDIA]** Entrada por substring: qualquer `#...access_token...` troca a entrada para a página Erro (`src/main.tsx:11,18`).
- **SITE-54 [MÉDIA]** Imports dinâmicos sem `.catch`: falha de chunk = tela branca (`src/main.tsx:17,20-24`); `createRoot(...!)` sem guarda. ≡ BOOT-04.
- **SITE-55 [BAIXA]** Registro triplo manual (catálogo + 33 manifests + LAZY_APPS) dessincronizável em silêncio (`src/data/apps.tsx:13-47`; `src/apps/manifests.ts:1-72`; `src/apps/index.tsx:48-80`).
- **SITE-56 [MÉDIA]** Busca ignora manifests: app desabilitado aparece na Pesquisa, não no Iniciar (`SearchPanel.tsx:42` vs `StartMenu.tsx:45`).
- **SITE-57 [BAIXA]** Helper `named()` com cast: export errado vira crash de runtime (`src/apps/index.tsx:13-14`).
- **SITE-58 [BAIXA]** Janelas não persistem; "reiniciar" fecha tudo sem aviso (`src/App.tsx:75,197`).

### E. Segurança: iframes, postMessage, tokens, storage

- **SITE-59 [ALTA]** Fallback `'*'` em `postMessage`: `systemInfo()` (userName, deviceMemory, cores, idioma, URL) p/ qualquer origem (`GameHubFull.tsx:1099,994-1008`).
- **SITE-60 [ALTA]** Bridge global `window.VessieOSBridge` exposta a qualquer script same-origin (`GameHubFull.tsx:1054-1063`), cleanup apaga chave de outra instância.
- **SITE-61 [ALTA]** Ponte de jogo valida só `e.source`, nunca `e.origin` (`GameHubFull.tsx:1016`): iframe que redirecionou p/ origem arbitrária segue chamando notify/open-app/save/exit (`:1021-1044`); grava localStorage sem teto (`:1031`).
- **SITE-62 [ALTA]** Sandbox autocancelante `allow-scripts allow-same-origin` no Browser/GameHub/emu (`GameHubFull.tsx:1096`; `BrowserFull.tsx:32`; `EmulatorExe.tsx:784`): conteúdo same-origin remove o sandbox e acessa DOM/storage do pai. Fronteira real admitida = token+origin+source (`emulator-main.ts:7-9`; `sessao.ts:6-7`).
- **SITE-63 [MÉDIA]** Permissões de iframe a `*` (webgpu/midi/gamepad/keyboard-map…) (`GameHubFull.tsx:1097`; `BrowserFull.tsx:33`).
- **SITE-64 [MÉDIA]** Browser com `allow-top-navigation-by-user-activation` + `http://` localhost e qualquer `https://` (`BrowserFull.tsx:32,59-60`): aba navega a página-pai.
- **SITE-65 [MÉDIA]** OAuth implicit token sem state/PKCE; token em localStorage legível por qualquer script same-origin (`DiscordFull.tsx:328`; `Erro.tsx:53`).
- **SITE-66 [BAIXA]** Listener Discord valida `origin` mas não `source` (`DiscordFull.tsx:310-312`).
- **SITE-67 [MÉDIA]** Token do emu na query string (`EmulatorExe.tsx:783`, histórico/log; mitigado por `no-referrer` `:786`).
- **SITE-68 [BAIXA]** Fallback de token `Date.now()+Math.random()` em contexto inseguro (`sessao.ts:118`).
- **SITE-69 [BAIXA]** Token vazio aceito dos dois lados (`emulator-main.ts:22,812,851`; pai se protege em `sessao.ts:225`).
- **SITE-70 [MÉDIA]** Rede local via CSP/apps: POST de chat p/ `http://` digitado (`VessieAIFull.tsx:32,74-77,321`), sonda `localhost:1234` (`TaskManagerFull.tsx:492`) — probing de LAN pelo navegador do visitante em HTTPS pública.
- **SITE-71 [MÉDIA]** Wallpaper customizado = fetch arbitrário com interpolação `url("...")` sem escape (`SettingsFull.tsx:148-152,204`; `Desktop.tsx:139`; `BootLogin.tsx:125`).
- **SITE-72 [BAIXA]** Proxies CORS de terceiros com URL em claro; `collectSingle` explode em URL inválida via `void` → unhandled rejection (`GameHubFull.tsx:128,271,952`).

### F. Leaks / timers / listeners

- **SITE-73 [MÉDIA]** Race de bateria: listeners adicionados após cleanup, nunca removidos (`WidgetsSearch.tsx:497-511`).
- **SITE-74 [BAIXA]** Intervals/timeouts sem cleanup de unmount em SystemAppsFull (`SystemAppsFull.tsx:696-715,898-901`).
- **SITE-75 [BAIXA]** `flashTimer` sem cleanup de unmount (`Produtividade.tsx:676,693-694`).
- **SITE-76 [BAIXA]** `setTimeout(onComplete,350)` fora do guard `cancelled` (`BootLogin.tsx:60-64`).
- **SITE-77 [BAIXA]** Focos agendados sem guardar id p/ cleanup (`StartMenu.tsx:39`; `SearchPanel.tsx:28`; `Produtividade.tsx:117,176`).
- **SITE-78 [BAIXA]** `timersRef` acumula ids para sempre (`DiscordFull.tsx:360-363,400`).

### G. Acessibilidade / mobile

- **SITE-79 [MÉDIA]** 406 `<button>` sem `type` em `src/**` — submit acidental dentro de form; padrão inconsistente.
- **SITE-80 [MÉDIA]** Resize só por ponteiro, handle `aria-hidden` sem teclado (`WindowFrame.tsx:104,121`).
- **SITE-81 [MÉDIA]** Janela sem `role="dialog"`/heading; foco nunca entra ao abrir (`WindowFrame.tsx:95-111`).
- **SITE-82 [MÉDIA]** Esc fecha janela ativa sem confirmação — perda de doc não salvo (`WindowFrame.tsx:77-83`).
- **SITE-83 [BAIXA]** Duplo-clique no ícone + Enter/Espaço = `openItem` 2×; menu de contexto sem teclado completo (`Desktop.tsx:146-166`).
- **SITE-84 [MÉDIA]** `role="listbox"` embrulhando `<button>`s — ARIA inválido (`StartMenu.tsx:83,100`).
- **SITE-85 [MÉDIA]** `div role="button"` c/ `<button>` aninhado; keydown só Enter (`StartMenu.tsx:130-139`).
- **SITE-86 [BAIXA]** Botão de energia sem `aria-haspopup/expanded`; foco cai no body ao fechar (`StartMenu.tsx:30-34,157-163`).
- **SITE-87 [MÉDIA]** Ícones mudos de Wi-Fi/volume/bateria; calendário dialog sem foco (`Taskbar.tsx:116-139`).
- **SITE-88 [BAIXA]** `tablist/tab` sem `tabpanel`/setas (`SearchPanel.tsx:71-74`).
- **SITE-89 [MÉDIA]** Notificações sem `aria-live` p/ leitor de tela (`Notifications.tsx:11-44`; `App.tsx:103-105,300-301`).
- **SITE-90 [MÉDIA]** Foco invisível: `outline:none` em massa sem `:focus-visible`; classe global `v-sys-focus-outline-boost` nunca ligada (`produtividade.css:10-128`; `micro-systems.css:53`).
- **SITE-91 [BAIXA]** Overlays `role="button"` só Enter (sleep/boot) (`src/App.tsx:246`; `BootLogin.tsx:92`).
- **SITE-92 [BAIXA]** ErrorBoundary: retry remonta a árvore que crashou (loop), exibe `error.message` cru (`AppErrorBoundary.tsx:30,37-38`).
- **SITE-93 [BAIXA]** Iframes com título genérico repetido (`BrowserFull.tsx:372`; `extra.tsx:30`).
- **SITE-94 [MÉDIA]** Mobile 481–700px: janela vaza pela direita (left/top inline só resetado ≤480px) (`mobile.css:21,29`).
- **SITE-95 [BAIXA]** Alvos mobile <44px (`mobile.css:23,30`).
- **SITE-96 [BAIXA]** Sem `prefers-reduced-motion` global (só pontual) (`boot.css:12`; `login.css:44`; `widgets-search.css:230`).

### H. Código morto / duplicado / higiene

- **SITE-97 [BAIXA]** `src/os/vfs.ts` (~29,8KB) sem consumidor (admitido em `sharedFs.ts:12`, `README.md:32`).
- **SITE-98 [BAIXA]** `coreServices.ts`: só `processRegistry` usado; resto instancia singletons c/ side-effect na importação (`coreServices.ts:950-979,1063`).
- **SITE-99 [BAIXA]** Plugin system dormente: `initPlugins(_api)` ignora API; status descartado (`runtime/index.ts:24`; `App.tsx:235`).
- **SITE-100 [BAIXA]** Exports mortos em `extra.tsx` ainda usando `execCommand`/`history.back()` do host (`extra.tsx:12-262`).
- **SITE-101 [BAIXA]** `document.execCommand` deprecated no código vivo (`Produtividade.tsx:451`).
- **SITE-102 [BAIXA]** Inventário de ~22 paths legados deletados embarcado (`runtimeInfo.ts:84-105`; consumido em `RuntimeDashboard.tsx:13`).
- **SITE-103 [MÉDIA]** CSS morto no bundle inicial: `settings.css` (14,4KB, namespace `vset-*`) com zero uso (`desktop-main.css:26`; `SettingsFull.tsx:169-185` usa `sf-*`).
- **SITE-104 [BAIXA]** Fallback Suspense seco sem skeleton/status (`src/apps/index.tsx:89`).
- **SITE-105 [BAIXA]** IDs com `Math.random` em vez de `crypto.randomUUID` (Browser/GameHub/VessieLang/Produtividade/SystemApps).

**Frente SITE — o que está certo:** `strict:true`, `any` explícito quase zero em `src/`, zero `dangerouslySetInnerHTML`/`eval` (DOMPurify nos 2 usos de innerHTML), 0 `.map` no dist, `dist/`/`node_modules` fora do git, CI com typecheck+test+build e actions pinadas por SHA, `base:'./'` funcional em subpath, ponte emu com origin+source+token e tetos de log, OAuth com `noopener`, cleanup majoritário, CommandPalette com ARIA correto, limitações de COOP/COEP declaradas honestamente.

---

## 6. Verificações do coordenador (gates executados nesta rodada)

- **VERIF-01** `npm run typecheck` → **PASS** (sem saída). `tsc -b` limpo.
- **VERIF-02** `npm test` → **PASS**: detector 16/16, soft-present, shared-fs 9/9, cpu 20/20, pe 3/3, memory 32/32 (working tree). Total ≈80 casos p/ 951 arquivos — raso (≡ SITE-02).
- **VERIF-03** `npm run build` → **PASS** em 14,3s com warning de chunk >500kB: `emulator-main` 1.834,52 kB (gzip 499,99 kB), `main` 405,52 kB, `main.css` 127,16 kB. `dist` total ≈2.996 KB (medido pós-build local).
- **VERIF-04** Pages ao vivo: `GET /` e `/?emu=1` → HTTP 200, COOP/COEP **ausentes**. Asset servido `main-BqNG5O25.js` (405.244 B) + `emulator-main-zZ4li8F_.js` (1.831.949 B) sem `emu:stage`/`trackedPages` → **deploy atrás do working tree** (LIVE-01).
- **VERIF-05** Inventário: 951 arquivos sob `src`+`Web Assembly`+`public`+`docs` (366 `.ts`, 274 `.cjs`, 93 `.json`, 90 `.proto`, 38 `.css`, 32 `.tsx`, 16 `.wasm`); maiores: `engine/win32/runtime.ts` 158KB fonte, `cpu-x64.ts` 139KB, protobufs Steam gerados >500KB commitados.
- **VERIF-06** Grep de higiene em `src`+`Biblioteca`: `TODO|FIXME` 184 linhas, `catch{}` vazio ~354, `console.log` 339, `while(true)` 48, `setInterval` 37 (contagens brutas de linhas com match — indicador, não defeito individual).

> Nota de honestidade: contagens das frentes (82+95+105=282) incluem sobreposições
> marcadas ≡ (mesma causa vista de dois ângulos: .NET, Sleep, COOP/COEP, chunk
> monolítico, sandbox, token). **Defeitos únicos ≈273** — ainda muito acima dos 200
> pedidos, sem precisar inflar número. Itens marcados CORRIGIDO na rodada anterior
> (`docs/defect-registry.md`, 48 causas-raiz) que reaparecem aqui são **residuais ou
> regressões**, não recontagem: ver BOOT-59/60/61/66, ENG-09/18/19/27/31/66, SITE-12/37.
