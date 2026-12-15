# Matriz de compatibilidade — Vessie PC Runtime

> Regra (§21 do Prompt Master): **PASS só com evidência de execução**.
> `PARTIAL` = executa até certo ponto com evidência; `FAIL` = testado e falhou;
> `NOT IMPLEMENTED` = recurso inexistente (declarado, nunca disfarçado).
> Atualizado em 2026-12-15 a partir de harness Node + testes automatizados do repo.

## Detecção e seleção de backend (§4/§13)

| Teste | Resultado | Evidência |
|---|---|---|
| Detecção MZ/NE/PE32/PE32+/ARM64/COM/desconhecido | **PASS** | `Web Assembly/scripts/test-detector.mjs` — 16 casos locais (15 no CI, sem o exe real), incl. header real do FNAF (PE32+ AMD64, entryRVA 0x1260) |
| Seleção de backend (pe/retro/unsupported) | **PASS** | `runtime-manager.ts` + log `[DETECT]` no lançador |

## Backends de execução

| Backend | Alvo | Estado | Evidência / limite |
|---|---|---|---|
| PE x64 (engine própria, `Web Assembly/Biblioteca/engine`) | PE32+ AMD64 (Unity IL2CPP) | **PARTIAL** | Exe real executa ~93,9M steps no harness: carrega PE+UnityPlayer+GameAssembly reais (DllMain ok), mapeia `global-metadata.dat`, cria janela Win32. Bloqueio atual: factory `globalgamemanagers` não registrada (init CRT abortado no dispatch CFG) → fault antes do device D3D11/menu. Screenshot do menu: **NÃO VERIFICADO** |
| PE x86 (engine PE x86 da Biblioteca) | PE32 I386 | **PARTIAL** | Engine e loader existem; nenhum exe PE32 real executado até aqui nesta sessão → sem PASS |
| RetroTick (DOS/Win16/PE32 legado) | MZ, NE, COM, PE32 clássico | **PARTIAL** | Núcleo integrado (`engine/retrotick`, CC0); executáveis de teste reais não validados nesta rodada |
| ARM64/IA64 | PE ARM | **NOT IMPLEMENTED** | Detector rejeita honestamente (`unsupported`) |

## Subsistemas

| Subsistema | Estado | Evidência / limite |
|---|---|---|
| Loader PE (seções, relocs DIR64, imports, delay-load, TLS, DllMain de dependências) | **PARTIAL** | Carrega UnityPlayer/GameAssembly/baselib reais e religa IATs; DllMain da UnityPlayer aborta no CFG (ver acima); TLS callbacks agora invocados (attach/detach), falha de DllMain vira `ERROR_DLL_INIT_FAILED` com unload, validações de seção/reloc endurecidas |
| Kernel32 (memória, heap, arquivos VFS, threads, sync, módulos) | **PARTIAL** | Handlers reais exercitados pelo guest até 93,9M steps; `FreeLibrary` com unload real |
| User32 (janelas, mensagens, DispatchMessage síncrono, monitores) | **PARTIAL** | Janela real criada pelo guest; loop de mensagens mínimo funcional |
| GDI32 | **PARTIAL** | Caps/stubs seguros; sem BitBlt real de guest ainda |
| Áudio WinMM (`handlers/audio.ts`) | **PARTIAL** | Superfície waveOut mapeada; sem AudioContext = no-op logado (por desenho); `waveOut/InGetNumDevs` agora retornam 0 honesto (sem device) |
| DXGI/D3D11 (renderer por software) | **PARTIAL** | Clear+Present provados por teste (`test-soft-present.mjs` PASS, frame RGBA correto no sink); sem execução DXBC — shaders são passthrough (sem shading correto); slots de vtable remapeados p/ a ordem real dos headers |
| VFS do guest (arquivos da pasta do jogo) | **PARTIAL** | Monta pasta importada/download (teto por hardware) + snapshot delta persistido em localStorage (ver linha §6) |
| Recuperação de faults (memória de estratégias) | **PARTIAL** | `recovery.ts` ativo no frame (map-on-demand com guardas); skip-instruction desligado até a CPU expor comprimento decodificado |
| Módulos WASM via fetch (`public/wasm/`) | **PARTIAL** | `manifest.json` + 6 `.wasm` agora versionados (antes 404 em produção); loader instância no navegador — execução em browser **NÃO VERIFICADA** nesta rodada |
| Bytes WASM embutidos (`accel.ts`) | **PARTIAL** | Instancia síncrono de `modules.bytes.ts` com fallback TS idêntico; CSP ganhou `'wasm-unsafe-eval'` |
| Service Worker / PWA instalável | **NOT IMPLEMENTED** | Nenhum SW registrado em `src/`; sem offline além do cache do navegador |
| COOP/COEP + SharedArrayBuffer em produção | **NOT IMPLEMENTED** no GitHub Pages | Headers só em dev/preview e hosts com `_headers` (Cloudflare/Netlify); GH Pages não os entrega — fallbacks single-thread |
| Discord OAuth (fluxo implicit) | **PARTIAL** | Botão real no app Discord (client_id do usuário, redirect p/ `Erro.tsx`); exige app criado no Developer Portal com a redirect_uri exata — não testado com conta real nesta rodada |
| FS Explorer↔Terminal | **PARTIAL** | Árvore compartilhada via `os/sharedFs.ts` (teste Node 9/9); `os/vfs.ts` do kernel segue sem consumidor |
| CPU x64: RDTSC/POPCNT/CPUID | **PARTIAL** | RDTSC (0F31) e POPCNT (F3 0F B8) implementados e testados (`test-cpu.mjs` 20/20 c/ x86); CPUID enxuto só ao implementado (sem SSSE3/SSE4/AES/F16C/BMI/FSGSBASE); fetch sem truncamento de RIP a 32 bits (execução >4 GiB testada); RDMSR/SYSENTER/EVEX seguem fault nomeado |
| CPU x86 (PE32) | **PARTIAL** | Grupos 80/82 (imm8 c/ ADC/SBB), F6 (TEST/NOT/NEG/MUL/IMUL/DIV/IDIV 8-bit), FE (INC/DEC 8), 86 (XCHG8), E0–E3 (LOOP/JECXZ) e ENTER level 0 implementados e testados (`test-cpu.mjs`); sem x87/SSE aritmético, REP sem fatia de tempo, ENTER level≥1 fault nomeado; nenhum PE32 real executado em teste |
| Integração loader→CPU (PE sintético) | **PARTIAL** | `test-pe.mjs`: PE32+ montado à mão → parse → map → reloc DIR64 aplicada → `movabs` executado com endereço relocado (3/3) |
| GDI TextOut | **PARTIAL** | Handlers do módulo agora desenham via callback `drawTextOut` (dcs→superfície) em vez de no-op que sobrescrevia o inline; BitBlt segue no-op declarado (sem leitura de superfície) |
| Persistência do VFS guest (§6) | **PARTIAL** | Snapshot delta por executável em localStorage (`snapshotGuestVfs`/`restoreGuestVfs`, tetos 200/2MiB/1MiB, tombstones) com ganchos stop/término/pagehide; modo retro fora; **NÃO VERIFICADO em browser** |
| Diagnóstico do lançador (§15) | **PARTIAL** | Painel no Emulador EXE com detecção completa, backend, base/entry VA, seções, secundários e perfil de hardware — dos dados já existentes, sem novo protocolo |
| Encodings inválidos x64 (FE/FF far, LEA mod=3, 0FBA /0-3, shifts SSE) | **PARTIAL** | Convertidos de avanço silencioso para fault `#UD` nomeado |
| Memória: quotas/tipos | **PARTIAL** | Teto de 2 GiB/alocação, por imagem e total materializado no host com `MemoryError` tipado; `VirtualQuery` correto >4 GiB; NX (execute) segue decorativo — fetch e dados compartilham o acesso `read` |
| WS2_32 | **PARTIAL** | `WSAStartup` real + `htons/htonl/ntohs/ntohl/inet_addr/inet_ntoa`; sockets retornam `WSAENOTSUP` explícito (sem rede real no navegador) |
| KERNEL32 env/path/cwd | **PARTIAL** | `Get/SetEnvironmentVariable`, `ExpandEnvironmentStrings`, `Get/SetCurrentDirectory`, `GetFullPathName`, `GetFileAttributesW/A`, `CreateDirectory`, `DeleteFile`, `Copy/MoveFile(Ex)`, `GetWindows/SystemDirectory`, `GetTempPath` implementados sobre o VFS do guest |
| USER32 métricas/janela/texto | **PARTIAL** | `GetSystemMetrics` (mapa real 1280×720), `GetWindowRect`, `IsWindow`, `GetWindowText(Length)`, `GetCursorPos`, `GetAsyncKeyState` |
| OLE32/ADVAPI32 extras | **PARTIAL** | `CoTaskMemAlloc/Realloc/Free` sobre a memória guest; `CoCreateInstance` → `REGDB_E_CLASSNOTREG` honesto; `RegEnumKeyExW`/`RegQueryInfoKeyW` reais |
| Input teclado/mouse → guest | **PARTIAL** | Frame encaminha WM_KEYDOWN/UP/CHAR e botões do mouse à janela principal (`postMessage` da fila guest) + `cursorPos/keysDown`; execução em browser **NÃO VERIFICADA** nesta rodada |
| Backend único (§9) | **PARTIAL** | `Biblioteca/backend.ts` (`ExecutionBackend`: initialize/load/execute/pause/resume/stop/dispose/getDiagnostics) sobre engine PE e RetroTick; pause vale entre fatias; `stop` do RetroTick é terminal no núcleo |

## Honestidade de escopo

- Nenhum backend externo (Boxedwine/Wine/v86) está integrado — estudados na auditoria
  (§18), com licenças verificadas (ver `LICENSES/NOTICE.md`); o único x64 funcional
  em navegador hoje seria via Puter/gex (AGPL-3.0), não adotado.
- Sem toolchain Rust/Emscripten neste ambiente: os módulos WASM atuais são
  montados byte-a-byte (`wasm-sync.mjs`) e usados onde há ganho comprovado
  (fingerprints); o hot-loop permanece em TS/JIT.
