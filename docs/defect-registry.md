# Registro de defeitos — Vessie PC Runtime (auditoria extrema, 2026-12-15)

Método (§§2–3 do Prompt Master): 12 auditores somente-leitura + inspeção do
coordenador. **≈280 achados brutos** investigados, consolidados em **48
causas-raiz** (mesma causa em vários arquivos conta uma vez). Severidades:
CRITICAL/HIGH/MEDIUM/LOW. Status: **CORRIGIDO** (com teste/código),
**CORRIGIDO S/ teste em browser**, **LIMITAÇÃO** (documentada, sem correção
nesta rodada), **NÃO VERIFICADO** (precisa de execução real).

| ID | Causa-raiz (síntese) | Sev. máx | Status |
|---|---|---|---|
| RC-01 | x64: VA truncado a 32 bits no fetch (fetchU8/fetchU32/peeks), thunkMap, returnAddress, campos rip de erro/trace | CRITICAL | **CORRIGIDO** (+ teste VA>4GiB) |
| RC-02 | x64: `signExtendBig` (encoding u64) usado como valor com sinal em IMUL imm/reg/1-operando, IDIV, CVTSI2SS/SD | HIGH | **CORRIGIDO** (`signBigVal` + casos negativos) |
| RC-03 | x64: BSWAP consumia ModRM inexistente (dessync de stream) | HIGH | **CORRIGIDO** (+ teste) |
| RC-04 | x64: DIV/IDIV sem overflow de quociente (`#DE` só p/ zero) | MEDIUM | **CORRIGIDO** |
| RC-05 | x64: VEX CVTSS2SI sem NaN/clamp (`BigInt(NaN)` lançava); VMOVSS/SD store escrevia vetor inteiro | MEDIUM/HIGH | **CORRIGIDO** |
| RC-06 | x64: MOVHLPS/MOVLHPS lanes trocadas; PSHUFHW/LW/W tratados como PSHUFD; MOVMSKPS perdia −0.0 | MEDIUM | **CORRIGIDO** |
| RC-07 | x64: BT/BTS/BTC em memória ignoravam byte-offset do bit ≥ tamanho do operando | MEDIUM | **CORRIGIDO** (+ teste bit 40) |
| RC-08 | x64: ROL/ROR sem CF quando count%916==0 (count≠0); 0x90 com REX.B não era XCHG r8; REX retido através de outros prefixos | MEDIUM | **CORRIGIDO** |
| RC-09 | x64: faltavam PUSHF/POPF, LEAVE, MOV moffs A0–A3, POP r/m 8F; VPERM2F128 aceitava L=0 | LOW | **CORRIGIDO** (exceto ENTER, inválido em 64-bit por desenho) |
| RC-10 | x86: prefixo 66 (operand-size 16) ignorado fora do SSE — imm16 lia imm32 e dessincronizava | CRITICAL | **PARCIAL** (B8/accumuladores/C7 imm16 corrigidos; demais formas 66 = limitação) |
| RC-11 | x86: `adc8/sbb8` com OF errado (força-bruta: 256/65536 combos divergem) | MEDIUM | **CORRIGIDO** (OF por faixa com sinal + teste) |
| RC-12 | x86: faltavam ADC/SBB reg/mem/imm (10–1D), grupo C6, LOOP/JECXZ, ENTER, XCHG8 86 | HIGH | **CORRIGIDO** (ENTER só level 0) |
| RC-13 | x86: CMOVcc falso não consumia SIB/disp; tolerante dessincronizava em FE/FF/8F/C7 e no default 0F (imm8/BSWAP/UD2) | HIGH | **CORRIGIDO** |
| RC-14 | x86: LEA somava segBase; COMISS/UCOMISS comparavam bits como unsigned (sem IEEE754/NaN) | MEDIUM/HIGH | **CORRIGIDO** |
| RC-15 | x86: sem x87 (D8–DF), SSE aritmético, segmentos reais, far ops; REP sem fatia de tempo | HIGH | **LIMITAÇÃO** (portar do x64 = rodada própria) |
| RC-16 | Loader: seção com VA<SizeOfHeaders (incl. VA=0) sobrescrevia headers no mapeador | HIGH | **CORRIGIDO** (rejeita no parser) |
| RC-17 | Loader: NumberOfSections>96 só warning (DoS O(n²) no overlap-check) | MEDIUM | **CORRIGIDO** (teto duro 96) |
| RC-18 | Loader: `rvaToFileOffset` lia padding além de VirtualSize (parser≠guest); exports sem teto/ordinal inválido; reloc sem tipo×arch e DIR64 sem ensureVa(8); `delayFieldToRva(0)` gerava RVA bogus (3 cópias) | MEDIUM | **CORRIGIDO** |
| RC-19 | Memória: sem quota total (host OOM cru), `virtualQuery` com regionSize negativo >4GiB, truncamentos `>>>0` em estatísticas, `ensureCapacity` sem try tipado | HIGH | **CORRIGIDO** (quota 2GiB total + tipados) — exceto page-map eager O(páginas) (**LIMITAÇÃO** perf) |
| RC-20 | Memória: NX decorativo (`checkExecute` sem chamadores; fetch usa acesso `read`) | HIGH | **LIMITAÇÃO** (exige acesso de fetch separado nas CPUs) |
| RC-21 | ABI x64: `lerArg` com shadow-space errado (`rsp+8` vs `rsp+40`) em 9 módulos (threads/registry/com ativos; winsock/sync/tls-fls/threadpool/console/unity-stubs latentes) | HIGH | **CORRIGIDO** (9 arquivos) |
| RC-22 | ABI x86: stdcall com `retCdecl`/argBytes errado (user32, gdi, tls-fls, unwind, sync legado, winsock htons/getaddrinfo, factories DXGI/D3D11) | HIGH | **CORRIGIDO** (tabelas por função) |
| RC-23 | ABI: `callGuestFunctionSync` sem guarda x86 (explodia `BigInt(undefined)`); InitOnce/dll-entry sem alinhar RSP (entrada %16≠8) | HIGH/MEDIUM | **CORRIGIDO** |
| RC-24 | Resolver: refCount=0 durante a carga (FreeLibrary no DllMain descarregava em execução); falha de DllMain ignorada (handle válido); unload não-atômico (DETACH antes de validar região); sem referência em forwarder | HIGH | **CORRIGIDO** (pin+defer, ERROR_DLL_INIT_FAILED, validação pré-detach, ref em forwarder) |
| RC-25 | Resolver: TLS callbacks parseados e nunca invocados (attach/detach) | HIGH | **CORRIGIDO** (invocação via sessão dll-entry) |
| RC-26 | Resolver: forwarder p/ DLL de sistema/HLE não resolvia; GetProcAddress ignorava exports do exe principal; `EnumProcessModules` escrevia HMODULE 4B em x64; normalize sem crt→MSVCRT num módulo | HIGH/MEDIUM | **CORRIGIDO** |
| RC-27 | Win32: `TerminateProcess` no-op com sucesso; `GetStringType/LCMapString` retornavam 1 sem escrever; `GetFileType`→0; `VirtualQuery` layout x86 sempre; QPC/QPF com buffer NULL retornavam sucesso | HIGH/MEDIUM | **CORRIGIDO** |
| RC-28 | Win32: `CreateProcess*`/`WinExec` ausentes (retorno 0 silencioso) | HIGH | **CORRIGIDO** (erro explícito NOT_SUPPORTED; processo-filho segue inexistente) |
| RC-29 | Win32: slots COM desalinhados da ordem real (DXGI SwapChain Present/GetBuffer/GetDesc/ResizeBuffers; Factory CreateSwapChain/EnumAdapters1/IsCurrent; D3D11 DeviceChild.GetDevice e Texture2D.GetDesc) | HIGH | **CORRIGIDO** (ordens conferidas nos headers mingw-w64 dxgi.h/dxgi1_2.h/d3d11.h) |
| RC-30 | Win32: `CoInitializeEx` repetido → S_OK (devia S_FALSE); out-pointers NULL → S_OK sem escrever (CoGetApartmentType/Token) | MEDIUM | **CORRIGIDO** |
| RC-31 | Win32: `GetExitCodeProcess/Thread` ausentes | MEDIUM | **CORRIGIDO** |
| RC-32 | Win32: `waveOut/InGetNumDevs` anunciava device inexistente (áudio mudo por desenho) | MEDIUM | **CORRIGIDO** (retorna 0) |
| RC-33 | Win32: D3DCompiler ausente (import virava S_OK silencioso) | HIGH | **CORRIGIDO** (handlers E_FAIL explícitos) |
| RC-34 | USER32: `SendMessage`→0 sem entregar; `TranslateMessage` no-op (WM_CHAR nunca gerado); `SetWindowText`/`InvalidateRect` stubs; `SetWindowPos` sem WM_SIZE | MEDIUM | **CORRIGIDO** |
| RC-35 | GDI: `TextOut` no-op do módulo sobrescrevia inline que desenhava; DCs sintéticos órfãos (`DeleteDC` no-op, `objPorDc` nunca limpo); `CreateCompatibleBitmap` ausente | HIGH/MEDIUM | **PARCIAL** (TextOut desenha via callback; bitmap/DC-compat seguem limitação) |
| RC-36 | Gráficos: DXBC nunca lido (`Create*Shader` aceita qualquer bytecode), blend/depth/samplers ignorados, `Map` com buffer fixo legado | HIGH | **LIMITAÇÃO** (renderer passthrough declarado) |
| RC-37 | RetroTick: DOS COM inalcançável (`parsePE` sem MZ; `parseCOM` sem chamador); PE32+ executado como x86 no núcleo 32-bit | CRITICAL | **CORRIGIDO** (parseCOM na sessão; guarda PE32+ lança) — execução COM em browser **NÃO VERIFICADA** |
| RC-38 | RetroTick: stub IRET compartilhado F000:0500 sobrescrito pelo trampolim do mouse; INT FE colidido XMS×refletor DPMI (refletor inalcançável) | CRITICAL | **CORRIGIDO** (stub→0x0510; FE desambigua por CS=0x38) |
| RC-39 | RetroTick: DOS cego/mudo/sem input na integração (callbacks de vídeo não ligados, `DosAudio.init` sem chamador, `injectHwKey` sem chamador) | CRITICAL/HIGH | **CORRIGIDO** na fiação (callbacks+init+input no frame) — conferência visual/auditiva em browser **NÃO VERIFICADA** |
| RC-40 | RetroTick: tick duplo (núcleo auto-agenda + Sessao fatia síncrona sem teto de parede); 2º load explode/estado sujo; `parar()` mantinha `carregado=true` | HIGH | **CORRIGIDO** (teto 8ms no tick; instância nova por carga; parar limpa estado) — auto-agendamento residual do núcleo |
| RC-41 | RetroTick: INT 21h default fingia sucesso; close de handle inválido reciclava p/ pool (aliasing); DeleteFile sempre CF=0 | MEDIUM | **CORRIGIDO** |
| RC-42 | RetroTick: alocadores EMS/XMS/DPMI sobrepostos sem árbitro; pseudo-V86 fingido; sem checagem de limite de segmento/CPL | HIGH/MEDIUM | **LIMITAÇÃO** (núcleo CC0 de terceiros; não reescrito) |
| RC-43 | Segurança: token sem expiração/rotação e fallback `Math.random`; sem teto de RAM total da sessão/VFS/exe principal; `emu:log` sem truncamento | MEDIUM | **CORRIGIDO** parcial (getRandomValues, tetos 1GiB/8192 entradas/8192 chars) — token continua com vida útil da sessão (**LIMITAÇÃO** documentada) |
| RC-44 | Segurança: `sessao.stop()` durante a carga era ignorado (stop pré-ready descartado + fila executava depois) | MEDIUM | **CORRIGIDO** (unload destrutivo na carga) |
| RC-45 | Performance: trace/memlog do x64 sempre ligados (objeto+slice por instrução), `fetchU32` com 5 acessos, flood de `emu:log` por HLE (postMessage+drawConsole+setState por linha) | HIGH | **CORRIGIDO** (trace opt-in, fetch 1 leitura, batch 100ms + throttle de desenho) |
| RC-46 | Arquitetura: registros triplicados (apps 3+bridge, FS host 3, FS guest 2, CPU x86 3, HLE 3 pilhas, parser PE 3) sem fonte única; barrels mortos; `os/vfs.ts` órfão | HIGH/MEDIUM | **LIMITAÇÃO** estrutural (consolidação = rodada própria; constantes de FS deduplicadas nesta rodada) |
| RC-47 | Testes/CI: harness tolerava erro de tipo; sem teste de Engine/AddressSpace/sessão; contagens citadas defasadas | MEDIUM | **CORRIGIDO** parcial (suítes CPU/PE/loader/seleção; typecheck do app é o gate estrito) — cobertura de Engine/sessão segue ausente |
| RC-48 | Docs: README/AUDIT/matriz/WA-README com paths deletados (`JS/`, `callback.html`), SW inexistente afirmado, contagens velhas, WS2_32 duplicado contraditório | MEDIUM/LOW | **CORRIGIDO** (esta rodada) |
| RC-49 | Boot P0 (BOOT-01): `sessao.load()` punha o ArrayBuffer principal só no `transfer`, fora do payload que `send()` espalha — o frame nunca recebia `bytes` e jamais chamava o loader (silêncio → watchdogs 20s/120s; guest nunca inicializava em browser) | CRITICAL | **CORRIGIDO** (`bytes` no payload {name, bytes, secondary} + teste `test-payload` 9/9 que falhava antes; E2E em browser com PE sintético: carregou, 1,6M steps, EAX=7) |
| RC-50 | Boot (BOOT-02/03/04/13/14): reloadKey não re-anexava; `emu:ready` único sem retry (attach pós-boot = sessão muda); import do frame sem catch (mudez); stop/mem-read pré-ready descartados; postMessage síncrono falho deixava host em loading | HIGH | **CORRIGIDO** (ping de prontidão no attach + `emu:ping` no frame; attach deps [token, reloadKey]; catch no import com erro nomeado ao pai; fila pré-ready; erro de envio sai de loading) |
| RC-51 | Boot (BOOT-11): auto-seleção pegava o 1º PE (CrashHandler/uninstaller virava o "jogo") | MEDIUM | **CORRIGIDO** (auxiliares de nome despriorizados; seleção manual continua possível) |
| RC-52 | Log (BOOT-47/48/49/50/53/54/55): avisos do watchdog fora do anel central; lançador abria vazio tarde; `emu:session` ignorado pelas janelas; limpar log ressuscitava; batch final descartado no teardown; catch vazio engolia listener quebrado; retenções divergentes 300/80 | HIGH/MEDIUM | **CORRIGIDO** (`logLocal` sempre no anel; lançador nasce do host; sessão limpa a UI; limpar zera host+UI; flush do batch no unload; catch com console.warn; retenção única 1000) |
| RC-53 | CPU (BOOT-16/17/20/23): loop PE em setTimeout(0) a ~100% de core; sem pausa hidden; `Sleep` ignorava o argumento e retornava já; `GetMessage` vazio sintetizava WM_PAINT/sem bloquear; args x64 lidos via getArg x86 (RCX ignorado) em Sleep/ExitProcess | HIGH | **CORRIGIDO** (gate de sono real no `engine.run()` + no frame: Sleep(ms) dorme ms de parede sem steps, GetMessage vazio bloqueia com WM_NULL+gate 16ms; hidden pausa; ritmo por parede; arg0 ciente de x64) — `test-sleep` 5/5 (300ms parede, steps congelados); CPU ociosa em browser: NÃO MEDIDA |
| RC-54 | Roteamento (ENG-04/05/06/08, BOOT-61/75/76): machine×magic incoerente aprovado na seleção; .NET/CLR aprovado aqui e rejeitado no loader; DLL selecionada como executável; backendId Win16=retro-dos | MEDIUM | **CORRIGIDO** (mismatch e CLR = unsupported nomeado na seleção; DLL hostKind nulo; `retro-win16` distinto; head de detecção 4KiB→8KiB) — `test-detector` 20/20 |
| RC-55 | Página (BOOT-12/SITE-37): frame monolítico 1.834.552B (gzip ~500KB) com PE+RetroTick sempre juntos | MEDIUM | **CORRIGIDO** (dynamic import por engine no load; chunk público do frame 18,9KB; `emu-pe`/`emu-retro` sob demanda; manualChunks testado e removido por ciclo pe↔retro) |
| RC-56 | Memória (rodada anterior, segue): page-map denso O(páginas) + `createMemoryRegion` eager furando quota | HIGH | **CORRIGIDO** na rodada 7 (mapa esparso + lazy; `test-memory` 32/32) — NX/fetch separado segue limitação (item 1) |
| RC-57 | Janela (F1 §J): Executar abria Jogo+Console+Memória sempre | LOW | **CORRIGIDO** (só o Jogo abre; demais sob demanda) — verificado em browser (2 janelas) |
| RC-58 | DXGI/D3D11: tabela do swapchain em `d3d11.ts` (caminho CreateDeviceAndSwapChain) deslocada vs dxgi.ts — Present real (slot 8) caía em ResizeBuffers, GetBuffer real (9) respondia S_OK sem escrever saída; slot não mapeado = S_OK fabricado nos dois dispatchers | CRITICAL | **CORRIGIDO** (tabela remapeada à ordem real dos headers = dxgi.ts; não-mapeado=E_NOINTERFACE, exceção=E_FAIL; constante DXGI_VTABLE_MINIMA alinhada à instalada) — `test-soft-present` PASS |
| RC-59 | Render: Present copiava frame inteiro mesmo limpo; D3D9/D3D12 inexistentes (import ausente = retorno 0 silencioso no dispatch) | MEDIUM | **PARCIAL** (Present limpo pula cópia/entrega, counts seguem; `handlers/d3d9.ts` e `d3d12.ts` mínimo honesto NOT_SUPPORTED/E_NOTIMPL registrados no runtime — renderer D3D9/D3D12 NÃO implementado) |
| RC-60 | Tooling: `npm run typecheck` com heap ilimitado + include da Biblioteca inteira como raízes (arquivos órfãos checados à toa) → consumo alto/travamentos relatados pelo usuário | MEDIUM | **CORRIGIDO** (heap capado em 3072MB via node --max-old-space-size nos scripts typecheck/build; include só `src` — grafo importado continua checado; incremental explícito) — medido ~25s; fome de CPU residual = grafo real |
| RC-61 | Boot guest: DllMain da UnityPlayer falha (~440k steps sem recovery; longa com recovery) → unload → UnityMain cai no stub no-op → ExitProcess(0) sem criar janela/D3D | CRITICAL | **EM DIAGNÓSTICO** (sonda: slot GuardCFDispatchFuncPtr já vem inicializado na imagem e relocado certo nas 3 DLLs — semente no mapImageToMemory é no-op nesses casos; hipótese anterior de slot-zero refutada p/ estas imagens. Falha real do DllMain segue sem causa nomeada) |

## Não corrigidos nesta rodada (assistant-next)

1. **NX real** (acesso de fetch separado) e **page-map eager** O(páginas) — memória.
2. **x87/SSE-arith/REP-fatiado no x86** + formas 66 restantes (MOV/ALU r/m16 completos) — CPU32.
3. **DXBC/blending/depth/samplers** no soft-D3D11; **CreateCompatibleBitmap**/BitBlt real no GDI.
4. **Consolidação arquitetural**: fonte única de registro de apps, `os/vfs.ts` (adotar ou remover), engines x86, parser PE único.
5. **Validação em browser** de: input ao guest (PE e DOS), persistência do VFS, áudio DOS, callbacks de vídeo DOS — requer sessão interativa com executável real.
6. **Menu FNAF**: bloqueio CRT/CFG inalterado (`_guard_icall_initialize` não escreve o fptr) — TLS callbacks agora são invocados, o que pode alterar o quadro; reteste com harness limitado é o próximo passo natural.
