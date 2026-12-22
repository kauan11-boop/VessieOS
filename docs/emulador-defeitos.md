# Registro de defeitos do emulador (rodada 2026-12-15)

Fonte: 20 subagents `explore` somente-leitura (frentes disjuntas) + verificação do
orquestrador (arquivo:linha conferidos nos itens corrigidos; demais = relatados
pelo auditor da frente). Formato: `ID | severidade | arquivo:linha | defeito |
causa-raiz | correção | gate`. Status: **CORRIGIDO** (gate citado) ou **ABERTO**.

## Baseline medida (antes de corrigir)

- Gates: `npm run typecheck` limpo · `npm test` PASS (6 suítes, ~98 casos) ·
  `npm run build` verde. Contagens (Biblioteca+src, 398 arquivos .ts/.tsx):
  stub×420, console.*×519, throw×354, any×141(+amplo 219), `as unknown as`×206,
  TODO/FIXME×162, catch-vazio/comentário×358, eslint-disable×30.
  Clusters (frente 9): `resolverRegistro` ×19 defs, `lerArg` ×18, catch só-comentário
  win32 ~214, console retrotick×451, eslint-disable steam gerado×218.
- Chunks antes: retrotick 1.250,7KB · main 396,3KB · win32 336,7KB ·
  emulator 156,4KB · emulator-main 1.834,5KB (monolito). WASM: 6 módulos
  hand-assembled (752B distintos) via `wasm-sync.mjs`.
- **Toolchain: cargo/rustc/wasm-pack/wasm-opt/clang/emcc/gcc TODOS AUSENTES**
  no ambiente (verificado por `Get-Command`) → FASE 2 (Rust) **BLOCKED**;
  bench de kernel migrado = NÃO VERIFICADO; fallback TS permanece.

## Fontes web primárias lidas (2026-12-15)

- MDN SharedArrayBuffer (developer.mozilla.org/.../SharedArrayBuffer, mod.
  2026-10-28): SAB exige **contexto seguro + crossOriginIsolated**
  (COOP/COEP); sem os headers o construtor é oculto e postMessage lança.
  WASM shared memory tem a mesma exigência. Decisão: produção GH Pages =
  single-thread declarado; nunca presumir COI.
- wasm-bindgen README (github.com/wasm-bindgen/wasm-bindgen, branch main):
  instalação via `cargo install wasm-bindgen-cli`/binstall, ESM imports,
  licença **Apache-2.0 OR MIT**. Rota padrão quando houver toolchain.
- Busca web (websearch) indisponível nesta sessão (HTTP 402); MDN e README
  foram lidos por fetch direto. GitHub Pages sem headers customizados é
  evidência local prévia (docs/AUDIT.md SITE-16/30, `_headers` ignorado).

## Defeitos corrigidos nesta rodada (com gate)

| ID | Sev | Arquivo:linha | Defeito | Causa-raiz | Correção | Gate |
|---|---|---|---|---|---|---|
| DEF-01 | P0 | Biblioteca/sessao.ts:375 | `bytes` do exe só no transfer, fora do payload → frame nunca carrega | send() só espalha payload | `bytes` no payload {name,bytes,secondary} | test-payload 9/9 (falhava antes) + E2E browser |
| DEF-02 | P1 | sessao.ts send/flushQueue/stop | stop pré-ready descartado; erro síncrono prendia loading; flush derrubava fila; stop sem deadline | fila sem try/catch, stop otimista | fila pré-ready, try/catch por item, stop com deadline destrutivo 3s | test-payload + typecheck |
| DEF-03 | P1 | sessao.ts attach/onMessage | reloadKey não re-anexava; ready único sem retry; sem origin no host | attach só por token | ping `emu:ping` com retry, deps [token,reloadKey], origin conferida* | browser E2E |
| DEF-04 | P1 | src/main.tsx import frame | falha de import = mudez eterna | import sem catch | catch → emu:log error nomeado ao pai | typecheck |
| DEF-05 | P1 | frame/emulator-main.ts loop PE/retro | throw em fatia posterior sem estado terminal; sono sem heartbeat vira "travado" | try só na 1ª fatia | try/catch por iteração + heartbeat no sono | typecheck + browser |
| DEF-06 | P1 | frame handlers globais | erro no setup do módulo = frame mudo | sem onerror | reportFrameFatal 1× → emu:state stopped | typecheck |
| DEF-07 | P1 | win32/runtime.ts Sleep + user32 GetMessage | Sleep ignorava ms; GetMessage vazio girava WM_PAINT/falso-quit; arg x64 lido via [rsp+4] | HLE x86-style no x64, sem gate | gate no engine.run() (Sleep dorme parede; GetMessage bloqueia WM_NULL), arg0 via RCX | test-sleep 5/5 |
| DEF-08 | P1 | win32/runtime.ts restoreGuestVfs | restore sem dirty → save seguinte apaga saves restaurados | delta só de dirty | restaurar marca dirty | code + typecheck (teste relaunch: ABERTO) |
| DEF-09 | P2 | frame guestVfsStorageKey | chave só por basename (jogos homônimos compartilham save) | loadedFileName | chave v2 com fingerprint (nome+tam+amostra FNV) | typecheck |
| DEF-10 | P1 | Biblioteca/wasm/accel.ts writeData/strlen | strlen WASM sem limite lia resíduo (abcd→xy = 4); grow sem checar; catch vazio eternizava fallback | sem terminador/limite | terminador explícito + teto por chamada + fallback por chamada + warn 1×; UTF-8 real no fallback | typecheck (vetor nomeado do auditor: ABERTO p/ teste) |
| DEF-11 | P2 | engine/emulator.ts construtor | SessaoRetroTick construída sempre (mesmo commands off) | construção incondicional | null quando comandos padrão off e sem injeção | typecheck |
| DEF-12 | P2 | vite/main/frame | frame frio pagava OS inteiro (React+CSS) + monolito 1,83MB | entrada única, imports estáticos | emu.html próprio + dynamic import PE/Retro/Win32 em paralelo | build: frame público 20,01KB; E2E browser |
| DEF-13 | P3 | scripts/compile-fnaf.mjs | tsc sem --strict emitia com erros e warn-e-usa | flags fracas + tolerância | --strict + noEmitOnError + falha dura | npm test (7 suítes) |
| DEF-14 | P3 | .github/workflows/ci.yml | sem matrix/timeout/orçamento; package.json sem engines | CI mínimo | matrix Node [20,22], timeout 15m, step orçamento <600KB, engines >=20.19 | YAML lido (CI remoto: NÃO VERIFICADO) |

\* DEF-03: origin no host conferida no código do frame; lado pai já exigia
source+token — item registrado p/ hardening completo na FASE 4.

## Defeitos abertos por frente (relatados, verificação do orquestrador pendente por item)

### F1 CPU (25) — P1: prefixo 66 parcial (cpu.ts:478) · REP retrotick sem fatiamento (string.ts:79) · 0x67 descartado x64 (cpu-x64.ts:791) · DIV8 unsigned sign-extend (1478) · SSE tolerante NOP mudo (cpu.ts:1157) · dispatchHle stub-success (cpu-x64.ts:142). P2: BT memória ≥32 (1075), REP throw meio-mutado (1434), PS/PD NOP (ops-0f.ts:840), SSE2 NOPs (1143), MOVSD/MOVSS zeram high (612), 0F01 não consome ModRM (260), OF de shift=1 (flags.ts:177), emit8bitALU sem lazyB, TF 32-bit, AAM imm0, FBLD/FBSTP NOP, FSINCOS invertido, CVT round-half-up/overflow, 0F BA /0-3 aceito, guardas de prefixo 15B, HleContext x64 (cpu-x64.ts:140), CMPXCHG/BSF/BSWAP ausentes. P3: CPUID vendor vazio, RDTSC Date.now.

### F2 Loader/memória (22) — CRÍTICA reloc pe-loader retrotick sem bounds (pe-loader.ts:90). Alta: blockSize inválido silencioso (:77), clamp truncado (:210), thunkBase overflow (:225), VirtualMemory eager 2GiB sem quota (memory-manager.ts:209), rebase sem reloc (loader/index.ts:69), delay VA-form (pe-parser.ts:612). Média: parser sem bounds (pe-loader.ts:19,185,261,326), findFreeBase >>>0 (emu-load.ts:77), parse duplicado órfão (emu-load.ts:609), addRegion sem rollback (memory-manager.ts:482), seções >96 varridas antes de validar (pe-parser.ts:424), teto global de imports (536), entry fora de seção só warning (901), dirs sem validar vs SizeOfImage (845), assignThunk sem rollback (second-image.ts:477). Baixa: slot extend reloc (1047), pico old+new ensureCapacity (448), catch espelhos delay (iat-resolver.ts:190), descritor nameRva=0 (pe-parser.ts:494), helpers duplicados (second-image.ts:343), TLS callbacks inválidos silenciosos (pe-parser.ts:770).

### F3 Win32 (25+) — contagem: runtime inline 162 handlers (~115 reais, ~20 stub-success sombreados, 3 falhas honestas); audio ~25 stub-success + ~35 slots; d3d11 ~90 slots S_OK genérico. Itens: RaiseException engolida (runtime.ts:1889), OpenEvent/Mutex fabricados (sync.ts:746), GetFileVersionInfoSize fixo (shell.ts:563), catch→S_OK (d3d11.ts:1096), QI qualquer IID (audio.ts:772, d3d11.ts:624), variantes A ausentes = ERROR_SUCCESS (registry.ts:740), Fibers modelo (threads.ts:589), SetThreadContext opaco/APC nunca entregue (652), _initterm no-op + argv NULL (runtime.ts:3225), GDI formato/pixel sempre 1 (gdi.ts:246), waveOut incoerente (audio.ts:449), CoInitialize ignora modo (com.ts:123), winsock pré-startup (winsock.ts:137), DXGI_VTABLE_MINIMA diverge (dxgi.ts:162), mmap sem write-back (files.ts:1152), DuplicateHandle/CreateFileMapping (1095), GetModuleHandleExW 4B em x64 (modules.ts:525), TLS=FLS espaço único (tls-fls.ts:170), WideChar ignores codepage (runtime.ts:1624), LastError global + sucesso apaga (129), user32 sem LastError, AllocConsole sempre TRUE, winsock→LastError mistura domínio, RtlUnwindEx no-op muda (unwind.ts:653).

### F4 RetroTick (16) — agenda dupla host×núcleo (emulator-main.ts:620 CRÍTICA), scheduleImmediate singleton global (emu-exec.ts:100), 50 call-sites rAF sem cancel (641), stop() não destrói áudio/timers (emulator.ts:2081), TimerQueue/WaitableTimer/waits por closure sem dispose (sync.ts:632/503/314), busy-wait PIT (1531), CPU x86 duplicada (x86/cpu.ts:20), memória triplicada + FlatMemory 128MB sempre (memory.ts:189), parser PE triplicado (pe/parse.ts:232), Win32 duplicado com drift (dxgi.ts:8), barrel comandos arrasta núcleo (emulator.ts:10), JIT desligado para sempre com ~9 arquivos wasm-* (emulator.ts:456), JIT sem catch trava pending (emu-exec.ts:1221), invalidação JIT fraca (1157), fast-loops cache global stale (fast-loops.ts:410), syncs mortos flat-memory (42), sessões simultâneas sem isolamento de globais (emulator.ts:105).

### F5 Render (18) — CRÍTICA swapchain CreateDeviceAndSwapChain numeração errada (d3d11.ts:970), slot não mapeado S_OK (596), teto textura furado por decode/depth (soft-d3d11.ts:473). Alta: sem orçamento agregado (1063), Map zera sempre (d3d11.ts:457), decode por linha O(h·w·h) (1162), Present cópia total (1373). Média: DXGI_VTABLE_MINIMA diverge (dxgi.ts:162), shim slot36 errado (d3d11.ts:884), Output slots S_OK + escrita cega (dxgi.ts:544), QI qualquer IID (341), GL type ignorado/luminance WebGL2 (gl-context.ts:973), MAX_TEXTURE_SIZE fixo (967), flushImmediate recopia 4 buffers (1035), mipmap sempre (978), BitBlt/SwapBuffers TRUE sem efeito (gdi.ts:275), pixel format sempre 1 (248). Baixa: argCounts incompletos x86 (dxgi.ts:394), SelectObject/TextOut cch (gdi.ts:344), copySubresource decode cheio (soft-d3d11.ts:1261).

### F6 Carregamento (16) — ALTA stop sem ack já corrigido (DEF-02); flushQueue já corrigido; loops já corrigidos (DEF-05); gate de sono sem heartbeat já corrigido. Abertos: watchdog só por silêncio (logs sem progresso renovam — sessao.ts:83), ping esgota mudo (224), send sem token calado (262), fila pré-ready sem teto (277), timeout retro 6s sem cancelar carregar (emulator-main.ts:597), token na query (24, em ambos), token vazio fail-open (24), setup síncrono antes do listener (30), load sem bytes calado (845), aba oculta renova watchdog p/ sempre (sessao.ts:79), readMemory sem ready = [] mudo (455), caps.sab ignorado (337), #screen hidden sem fallback (index.html:21).

### F7 WASM atual (14) — além do DEF-10: catch inicial eterno sem retry (accel.ts:114, mitigado c/ warn), wasm-sync apaga destino antes de validar (wasm-sync.mjs:10), manifesto lista arquivo não copiado (191), manifesto sem sha256/size/version (manifest.json), sem script wasm nem --check (package.json:6), triplicação versionada dos bytes (180,241), módulos hand-assembled sem fonte .wat (15), prova fraca tick sem assert (200), init all-or-nothing (accel.ts:86), grow sem checar retorno (73, corrigido DEF-10), source:'wasm' mente abaixo do limiar (90), 3 registries manuais (172), wasm-modules fallback silencioso (src/os/wasm-modules.ts:30), encodeUtf8 Latin-1 (accel.ts:120, corrigido DEF-10).

### F8 Testes (14) — ALTA 3 testes untracked na cadeia (package.json:11; commit atômico exigido p/ qualquer commit futuro), compile warn-e-usa corrigido (DEF-13), test-payload sem checar status corrigido, fnaf-* paths/VAs hardcoded (fnaf-vacheck.mjs:8 e pares; fnaf-loop.mjs:26 path inexistente), exits sempre 0 nos fnaf-* (fnaf-watch.mjs:53), exe real hardcoded no detector (test-detector.mjs:81), assert tautológico no test-sleep (119 — este teste é desta rodada; apertar faixa), soft-present happy-path único (21), test-pe só PE32+ feliz + código morto (76,85), shared-fs sem guardas (54), memory asserts frouxos (test-memory.mjs:42).

### F9 Qualidade (15) — clusters na baseline acima; piores: resolverRegistro×19 (handlers/shared.ts único), runtime.ts any×18+casts×22 monkeypatch shim (1156), unwind.ts any×21 (210), require CJS em cpu-x64.ts:140, console incondicional retrotick×451, catch{} literal×4 (message.ts:906...), QI S_OK qualquer IID (dxgi.ts:346), catch só-comentário win32~214, eslint-disable deps src/apps×20, `undefined as unknown as Win32Surface` (emulator-main.ts:215), any no vlInterpreter (936), eslint-disable steam gerado×218 (falso positivo), throw loader tipado (legítimo), TODO chaining JIT (wasm-codegen), console coreServices = sink legítimo.

### F10 Segurança (14) — same-origin+sandbox autocancelante (EmulatorExe.tsx:796, decisão documentada: fronteira real é token+source+origin), zero Worker (engine na thread do iframe), GameHub ponte só source + origem '*' fallback (GameHubFull.tsx:1016,1099), sandbox/allow permissivos GameHub/Browser (1096, BrowserFull.tsx:32), token na URL + fallback Math.random (sessao.ts:116), frame não revalida cotas do payload (emulator-main.ts:529), janelas guest sem teto (202), SizeOfImage 2GiB por imagem sem agregado (memory-manager.ts:204), VFS só conta entradas (files.ts:491), restore sem reaplicar tetos (runtime.ts:252), save GameHub sem teto (GameHubFull.tsx:1031), abas Browser sem teto sempre montadas, OAuth token em localStorage sem limpar fragmento (Erro.tsx:53).

### F11 Áudio/tempo (15) — CRÍTICA backend principal sem AudioContext (waveOut sucesso falso descarta samples, audio.ts:43), emu.audioContext nunca atribuído no retrotick (comandos/retrotick.ts:130), relógios incompatíveis Date.now vs performance.now (runtime.ts:1801 + cpu.ts:1348). Alta: destroyAudio zero chamadores/timers vazam (emulator.ts:2081), DirectSound falso (audio.ts:825), enumeração incoerente numDevs=0 com open OK (413), QPC/RDTSC Date.now retrotick (sysinfo.ts:70), msg.time epoch (runtime.ts:1341). Média: mic ecoa no alto-falante gain=20 (winmm.ts:868), pause global suspende contexto (693), timers divididos entre relógios (emu-exec.ts:689), posição fictícia (audio.ts:544), PlaySound síncrono não bloqueia (winmm.ts:392), DOS fill desacoplado dos ciclos (dos/audio.ts:155). Baixa: timeBeginPeriod no-op + TIMECAPS absurdo.

### F12 FS (15) — DEF-08/09 corrigidos. Abertos: mmap sem write-back nem FlushViewOfFile (files.ts:1187), alias basename sequestra lookup (502), handles do mesmo arquivo divergem no crescimento (595), seek sem teto de bytes → OOM (722), snapshot parcial substitui bom anterior + quota silenciosa (runtime.ts:244), excluirDoVfs apaga alias alheio (files.ts:1299), SetCurrentDirectory não resolve relativo (1409), cwdDisplay ignorado (1263), pasta depth3 sem aviso (pasta.ts:35), loadPe sem salvar sessão anterior (emulator-main.ts:543), diretório marcador listado como arquivo (1334), tombstones nunca expurgados (runtime.ts:248), SetEndOfFile não registrado (files.ts:202).

### F13 Threads/sync/TLS (14) — TID fantasma=1 (sync.ts:334 CRÍTICA), Enter de outra thread não bloqueia (398), Leave/Release sem checar dono (423), SRW exclusive+shared simultâneos (457), SleepCV SRW TRUE imediato + Wake não registrados (509), Wait INFINITE = TIMEOUT imediato (663), handle de thread nunca sinaliza em Wait (671), TLS/FLS globais fundidos (tls-fls.ts:170), callbacks FLS nunca disparam (236), TID/handle mintados em 3 lugares colidem (thread-scheduler.ts:316), CloseThreadpool descarta fantasma (threadpool.ts:610), callback pool só RCX (537), Sleep gate congela produtoras/thread guest envenena gate (runtime.ts:1832 — interação com DEF-07), pseudo-handle -2 sempre main (threads.ts:335), estado sync em Map de módulo compartilhado (sync.ts:177).

### F14 Steam (9) — 450 arquivos (271 .cjs, 90 .proto, 89 json), steam-user 5.3.0 declarado sem LICENSE na pasta e omitido do NOTICE (index.cjs:7); deps não declaradas (file-manager/@doctormckay/lzma-native; cliente.ts:123); vendor Node-only exposto no browser (tcp.cjs:1); instancia sem dataDirectory null (index.cjs:75); gerador de protos quebrado .cjson vs .json (generate-protos.cjs:7); generate-enums baixa sem pin/hash e interpola remoto em JS executado (generate-enums.cjs:67); enums stale 2024-09 com 2 órfãos (01-enums.cjs:2); require dinâmico por scheme (cdn.cjs:611); stdin readline trava sem TTY (09-logon.cjs:694); superfície excessiva p/ contrato mínimo (cdn.cjs:611).

### F15 Comandos/HLE (14) — register duplicado last-wins silencioso (iat-resolver.ts:61), registrarVarios não-atômico (registro.ts:29), nomes case-sensitive (12), canonicalização DLL incompleta (iat-resolver.ts:34), flags duplicadas/desconhecidas silenciosas (padrao.ts:39), carregar destrói sessão antes de validar (retrotick.ts:107), resolverRegistro ×19 divergente (user32.ts:65), lerArg ×19 divergente (modules.ts:112), numeroAceito wrap silencioso (retrotick.ts:72), listas *_HANDLERS_ESPERADOS hardcoded (heap.ts:544), SteamID sem 17 dígitos (farm.ts:221), renderizar sem guarda BigInt/circular (renderizar.ts:113), IAT parcial sem rollback (iat-resolver.ts:160), helpers duplicados second-image (103).

### F16 HW/pasta (10) — teto principal 1GiB fixo vs tier (EmulatorExe.tsx:333), inspectDeps lê arquivo inteiro sem teto (524), autoexe essenciais furam teto antes do download (444), maxSecondaryBytes ignora tier (hw.ts:56), pasta depth3 silencioso (pasta.ts:35), getFile sem catch por entrada (38), head truncado roteia PE→DOS (runtime-manager.ts:41 + detector.ts:60), pré-check depois de ler principal inteiro (EmulatorExe.tsx:349), Explorer depth3 sem sinalizar (ExplorerFull.tsx:772), drop >50 sem warn (EmulatorExe.tsx:506), memoryGb=null promove medium (hw.ts:49).

### F17 CI (14) — DEF-14 parcial; abertos: @types/node ^26 vs Node 20/22 CI (package.json:20), staleness frágil do compile (compile-fnaf.mjs:50), tmp compartilhado sem lock (34), fallback npx tsc não pinado (90), layout hardcoded de raiz (21), CI/deploy duplicados (ci.yml:29/deploy.yml:31), artefato sem validar manifesto/orçamento (41), scripts .mjs fora de tsconfig (tsconfig.node.json:15), skipLibCheck/noUnused false (tsconfig.app.json:8), cadeia && de 8 testes (package.json:11).

### F18 Bundle (9) — DEF-12 corrigido; abertos: entrada única paga OS no frame (mitigado por emu.html; main.tsx ainda importa App estático p/ o OS — frame via emu.html não passa por main), barrel comandos arrasta retrotick no PE (emulator.ts:10 — construção corrigida DEF-11, import estático segue), banco/farm construídos mesmo com comandos off (emulator.ts:99), win32 import agora paralelo (corrigido), sem split vendor react (vite.config.ts:18), 36 chunks-ícone <1KB (dist), Erro import sem catch (main.tsx:31), `?emu` substring aceita emu=0 (main.tsx:12).

### F19 UI/CSS frame (11) — #screen sem letterbox (index.html:15), composição sem DPR (emulator-main.ts:330), erro congelado (EmulatorExe.tsx:800 — mitigado DEF-06 no frame; onLoad limpa cedo segue), overlay sem timeout (809), canvas outline none sem foco visível (706 — emu.html já traz :focus-visible do #screen), busca sem foco visível (emulator-exe.css:43), alvos <44px no frame (55,39), espelho só por largura (94), tools bloqueiam clique ao guest (126), emulator.css portado latente (55).

### F20 Docs (16) — README-COMPLETE-SYSTEM.md:21 estrutura legada inexistente; README-ONLINE-SETUP.md:12 SW/callback.html falsos; README-IMPLEMENTATION-STATUS.md:200 métricas <2s sem relatório; QUICK-START.md:11 guia de arquivos deletados; README.md:134 seções Fargo/PathRegistry/C:\Windows sem consumidor; README.md:32 ponte documentada com direção trocada; vite.config.ts:4 alegação WASM multithread; WA README:3 "sem intérprete/performance real"; WA README:32 fluxo genérico de .wasm; ui-strings.ts:253 JIT exibido como ativo (wasmJitEnabled=false emulator.ts:456); README-INTEGRACAO.md:45 scripts test:universal inexistentes; criador/README.md:124 vitest fantasma; ported/README.md:88 "nada importado" falso (main.tsx:5 importa); hook/plugins/README.md:12 initPlugins descarta api; AUDIT.md:58 snapshot inicial contradiz rodadas seguintes.

## Totais honestos

- Ocorrências vinculáveis medidas por grep: **~2.200** (stub 420 + console 519 +
  throw 354 + any 219 amplo + as-unknown 206 + TODO 162 + catch-comentário ~358 ≈ 2.238).
- Defeitos distintos relatados pelas 20 frentes: **~300 itens** (acima do piso
  executável de leitura, abaixo da meta de ~500 da auditoria anterior — não
  inventei os restantes; clusters de padrão entram como 1 causa-raiz com
  ocorrências vinculadas na baseline).
- Corrigidos nesta rodada: DEF-01…14 (com gates). O resto segue ABERTO com
  dono = próxima fase indicada (FASE 1 restante → FASE 3 → FASE 4 → FASE 5).
