# Prompt Master — VessieOS: Boot Imediato, Log Visível, CPU Sã, x16/x32/x64 Honesto

> Copie tudo abaixo da linha `=== INÍCIO DO PROMPT ===` e cole no agente executor.
> Auditoria completa (273 defeitos com `arquivo:linha`): `docs/AUDITORIA-CRITICA-200.md`.
> Rodadas anteriores: `docs/defect-registry.md` (48 causas-raiz), `docs/AUDIT.md`,
> `docs/compatibility-matrix.md`. Working tree tem correções **não commitadas**
> (sessao.ts, emulator-main.ts, memory-manager.ts, EmulatorExe.tsx, package.json,
> test-memory.mjs untracked) — **integre-as, não sobrescreva nem reverta**.

=== INÍCIO DO PROMPT ===

Você é o engenheiro executor do **VessieOS** (React 19 + Vite 6 + TypeScript,
repo `kauan11-boop/VessieOS`, deploy GitHub Pages). O produto é um
**Vessie PC Runtime**: rodar executáveis Windows **sem BIOS/ISO** —
`arquivo → detector → loader → CPU (x16 RetroTick | x32 PE32 | x64 PE32+) →
Win32 compatibility layer → VFS guest → Canvas`, com a engine em iframe
isolado (`?emu=1`) falando com o pai por `postMessage` + token de sessão.

## Sintoma que você deve matar (nesta ordem de prioridade)

1. Usuário executa → "espera 20s" → "120s" → erro → **nem o básico inicia**.
2. Consumo de CPU altíssimo mesmo com guest ocioso.
3. Log não aparece **nem nos apps do SO nem no canvas do emulador**.
4. Conteúdo faltando (janela branca, assets/DLLs da pasta não encontrados).
5. Site publicado desatualizado em relação ao código local.

## Causa-raiz P0 já provada (comece aqui, não re-investigue do zero)

`Web Assembly/Biblioteca/sessao.ts:372-375`: `load()` transfere o `ArrayBuffer`
principal na lista `transfer` do `postMessage` mas **não o inclui no payload**
(`send()` em `sessao.ts:229,239` espalha só o payload). O frame exige `d.bytes`
(`src/frame/emulator-main.ts:807,816-822`). Transferir buffer não referenciado
apenas o destaca e descarta → frame nunca chama `loadPe/loadRetro` → silêncio →
watchdog 20s/120s (`sessao.ts:22,91-96,85-89`). **Correção mínima**: incluir
`bytes` no objeto payload (`{ name, bytes, secondary }`) mantendo o transfer
destacável — e cobrir com teste de ida-e-volta do host (ver Fase 1).

## Restrições invioláveis

- **Sem commit/push/deploy sem autorização explícita.** Ao final, reporte o diff.
- **Escopo mínimo por fase**: corrija só o que a fase pede; não refactor oportunista.
- **Evidência antes de afirmar**: defeito sem `arquivo:linha` lido = hipótese;
  declare `NÃO OBSERVADO` / `NÃO VERIFICADO` quando faltar gate executado.
- **Preserve contratos**: protocolo pai↔frame (`emu:load-pe|load-retro|run-pe|
  step|stop|mem-read|stage|log|loaded|regs|state|retro-state|perf|mem`),
  assinatura pública da Biblioteca, `docs/defect-registry.md` (append, não reescrever).
- **Honestidade de compatibilidade**: o que não executa vira erro nomeado ou
  `NOT_SUPPORTED` explícito — **nunca** retorno de sucesso fabricado (o defeito
  ENG-70/75/76 é justamente stub que finge sucesso).
- Artefatos executáveis de terceiros: só arquivos próprios/licenciados/de teste
  gerados localmente (PEs sintéticos/console mínimos). Sem imagem de Windows/DOS
  sem licença. Rota BIOS/ISO/PC-completo está **fora de escopo** desta rodada.

## Gates (rode todos ao fim de CADA fase; falha bloqueia a próxima)

```bash
npm run typecheck   # tsc -b --noEmit — deve sair limpo
npm test            # suítes Node existentes + novas desta rodada
npm run build       # deve sair verde; registre tamanho dos chunks
```

Expectativa atual (baseline): tudo PASS, mas suíte rasa (~80 casos, zero teste de
`src/`). Seu trabalho inclui engrossar a suíte nos caminhos corrigidos.

---

## FASE 0 — Baseline e reconciliação (antes de tocar em código)

1. `git status` + `git diff --stat`: liste o que está não commitado e **não
   descarte nada**. O `package.json:11` referencia `test-memory.mjs` untracked
   (SITE-03): se for commitar no futuro, o arquivo vai junto — nesta rodada só
   registre.
2. Rode os 3 gates e anote tamanhos: `emulator-main-*.js`, `main-*.js` em `dist/assets/`.
3. Abra `docs/AUDITORIA-CRITICA-200.md` e use os IDs (BOOT-*, ENG-*, SITE-*) como
   checklist. Marque cada item resolvido na sua entrega.

**Aceite da fase**: baseline registrada; nenhum arquivo do working tree perdido.

## FASE 1 — Boot de verdade (P0 + handshake) ⛔ bloqueia tudo

Objetivo: clicar Executar → primeiro log em **< 2s** → `emu:loaded` → guest roda.
Sem relógio de 20s/120s no caminho feliz.

1. **BOOT-P0-1 (crítico)**: incluir `bytes` no payload de `sessao.load()`
   mantendo-o na lista `transfer`. Conferir os dois tipos (`emu:load-pe`,
   `emu:load-retro`). Teste novo obrigatório: harness que captura a mensagem
   postada pelo host e afirma `payload.bytes instanceof ArrayBuffer` com
   tamanho/conteúdo do principal + secundários — **este teste falhava antes**.
2. **BOOT-02**: "Recarregar frame" re-anexa: `attach` deve rodar quando o nó do
   iframe troca (dep em `reloadKey`/ref callback), não só em `[token]`. Ao
   re-anexar: `ready=false`, filas consistentes.
3. **BOOT-03/04, SITE-54**: `emu:ready` idempotente — frame responde a um
   `emu:ping` do pai **ou** re-posta `ready` por alguns segundos; `import()` do
   frame e do `Erro` com `.catch` que posta log/estado visível (nunca tela muda).
   Falha de chunk = mensagem na UI em < 1s.
4. **BOOT-05, BOOT-S1**: progresso vira mensagem: a cada fatia de trabalho
   síncrono (parse/loadPE, install, DllMain) o frame posta `emu:stage` ou
   heartbeat leve (≤ 4×/s, payload mínimo). O watchdog de silêncio (20s aviso /
   120s kill) continua, mas **só mata silêncio real**. UI consome `emu:stage`
   de verdade (BOOT-52): barra/rótulo com estágio + tempo decorrido.
5. **BOOT-06/07/08**: fatiar o que hoje é um bloco síncrono —
   `engine.loadPE` com yields entre parse/mapa/imports; `installFatiado` cede
   também no miolo de registro de handlers (`runtime.ts:349-422`); 2ª imagem
   fatia parse+mapa+relocs, não só DllMain. Eliminar o parse duplicado
   (`engine/emulator.ts:161,167`).
6. **BOOT-09/10**: cancelamento real do Retro no timeout (flag de abort checada
   pelo núcleo/tick) e try/catch **em toda** cadeia do loop PE (não só na 1ª
   chamada), postando `emu:state{reason}` com a causa.
7. **BOOT-11**: auto-seleção escolhe o executável "do jogo": excluir
   `*CrashHandler*`, `*Uninstall*`, `*-setup` etc. e, havendo ambiguidade,
   mostrar a escolha com opção de troca. Banco de teste com pasta sintética Unity-like.
8. **BOOT-12 ≡ SITE-37 (boot pesado)**: dividir a entrada `src/main.tsx` —
   ramo `?emu=1` **não** pode importar estaticamente `App`/SO inteiro
   (import dinâmico por ramo); `manualChunks` separando `emulator-pe` e
   `emulator-retro` para carregar só o backend do arquivo. Orçamento: frame
   frio < 600KB gzip no caminho feliz; `main` sem o chunk do emulador.
9. **BOOT-13/14/15**: `stop`/`mem-read` pré-ready enfileiram (ou teardown
   imediato nomeado); falha síncrona em `postMessage` sai de `loading` na hora
   com erro no host; `seq` obsoleto sempre responde `emu:state`/`emu:loaded`
   de encerramento — pai nunca espera watchdog para saber de um abort.

**Gates da fase**: suíte antiga verde + testes novos (payload round-trip,
handshake pós-reload, seleção de exe principal). Smoke manual via
`npm run preview`: console PE mínimo e DOS mínimo chegam a "carregado" com log
inicial < 2s, sem nenhum aviso de 20s.

## FASE 2 — Log que aparece (nos apps E no canvas)

1. **Fonte única**: toda linha — frame, watchdog, stop, lançador — entra em
   `host.logs` **antes** de emitir (BOOT-47/48). `emit('emu:log')` direto do
   host passa pelo mesmo append com cap (1000) e batch (100ms).
2. **BOOT-49/50**: `emu:session` limpa as janelas abertas (ou marca sessão);
   `unloadSession` flusha batch pendente (BOOT-53) e decide explicitamente se
   `logs` morrem com a sessão — consistente nos 3 apps (Lançador/Console/Jogo).
3. **BOOT-51**: ponte de console no frame: capturar `console.*` do núcleo
   RetroTick (e de qualquer engine) para `emu:log` com nível mapeado, sem loop
   (o captador não loga sobre si mesmo). Cap por nível para boot ruidoso.
4. **BOOT-55/58**: um contrato de retenção só: 1000 no host é a fonte; UI exibe
   últimas N com contagem "+M linhas" em vez de sumir em silêncio; canvas
   desenha até 96 col **com ellipsis**, não corte seco.
5. **BOOT-56/57**: ao parar, canvas volta ao console (reset de host/D3D frame e
   de dimensões) mostrando o motivo da parada; modo retro também desenha log.
6. **BOOT-54**: catch de listener loga em `console.error` (nunca engole mudo).
7. **BOOT-27/28** (parte log): throttle **na origem** — coalescer linhas HLE
   repetidas (`[HLE] X ×N em 100ms`), cap de linhas/s por categoria; pai aplica
   1 `setLogs` por batch (não por linha).

**Aceite**: matar um guest travado de propósito → Console aberto **depois**
mostra aviso de 20s, causa do kill e últimas linhas do frame. Console DOS
mostra logs do núcleo. Zero linha some sem contagem.

## FASE 3 — CPU sã (guest ocioso ≈ 0%)

1. **BOOT-16/17/39**: loop PE com espera real — `requestAnimationFrame` ou
   `setTimeout` com budget/alocação de parede; pausar automaticamente com
   `document.hidden`/janela minimizada (retomar ao voltar). Regs/perf com
   throttle maior quando minimizado.
2. **BOOT-20/21/22, ENG-78**: `Sleep(ms)` dorme de verdade (cedendo a fatia,
   não rodando threads dentro do handler); `Wait*` INFINITE **bloqueia** a
   thread guest na fila do scheduler até sinalizar ou timeout — nunca retorna
   `WAIT_TIMEOUT` imediato. Scheduler precisa suportar "thread dormindo até
   evento/tempo", acordada por eventos Win32 reais.
3. **BOOT-23**: `GetMessage` sem fila = bloquear (ceder fatia e re-tentar pelo
   scheduler), sem sintetizar `WM_PAINT` infinito. `PeekMessage` continua
   não-bloqueante honesto.
4. **BOOT-24/25/26, BOOT-41**: todo `runPending`/callback síncrono ganha
   `sliceMs` (deadline de parede) além de steps; waits do threadpool fatiam no
   tempo, não em loop síncrono de 3,2M steps. Em x86, não logar erro por Sleep
   — ou o scheduler ganha suporte x86 ou o wait vira yield simples.
5. **BOOT-18/19**: teto único de tempo por fatia decidido **pelo frame**
   (`maxRunMs = SLICE_MS`), deadline checado dentro de `engine.run`; steps
   executados = retorno real da engine.
6. **BOOT-29/30**: REP x86 fatiável como o x64 (budget de parede dentro do
   `step`, estado retomável); guarda de prefixos x64 com contador (paridade x86).
7. **BOOT-31/32**: RetroTick com **uma** agenda só (desligar auto-agendamento
   interno quando o externo conduz, ou vice-versa); `emu:retro-state` só em
   mudança ou ≤4×/s; `estado()` sem reconstruir/sort por postagem.
8. **BOOT-33/34/46**: `destroyAudio`/`stop` chamando destroy de fato;
   `AudioContext` reutilizado por documento; timers typematic/dialog limpos no
   `stop()`; instância antiga do RetroTick liberada (sem cadeias rAF órfãs).
9. **BOOT-36/37**: `Present` respeita vsync (sync interval) e evita cópia total
   por frame quando possível (transferência/reuso de buffer); early-out no
   rasterizador além de bounding-box quando barato.
10. **BOOT-40/42/43**: ring do DllMain sem `shift()` por step (índice circular);
    JIT WASM fora do caminho quente do tick ou com budget; `.catch` no JIT
    limpando `_wasmPending` e logando uma vez.
11. **BOOT-44/45**: alocador sem `sort` por alocação (inserção ordenada ou
    free-list); `virtualQuery` O(regiões), não O(páginas); pilhas de threads
    liberadas no `clear()`/exit da thread.

**Aceite medido**: guest em message-loop ocioso e guest DOS ocioso →
CPU do frame ≈ 0–2% em 10s (DevTools/Task Manager do SO); `Sleep(1000)` dorme
~1s de parede; nenhum log de erro repetido por Sleep em PE32.

## FASE 4 — Conteúdo: o básico (x16/x32/x64 console e janela mínima)

### 4.1 Roteamento honesto (antes da execução)

1. **ENG-01..08 ≡ BOOT-61/75/76**: detector estrutural de verdade — `.com` só
   com prova (sem MZ **e** arquivo pequeno/compátivel), head ≥8KiB lido para
   decisão, LE/LX roteados ao backend que os carrega, `SizeOfOptionalHeader`
   consultado, machine×magic divergente = `unsupported` nomeado **na seleção**,
   diretório CLR (14) presente = `.NET não suportado` já no lançador, DLL =
   "não executável standalone". Backend ids distintos: `retro-dos`, `retro-win16`.
2. **SITE/BOOT-63/64/65 (pasta)**: coletor com relatório nominal — lista o que
   entrou, o que foi pulado **e por quê** (teto/timamanho/profundidade), mesma
   regra nos dois pickers; prioridade de secundários: DLLs dependentes do
   principal (imports) > assets referenciados > resto, com o total por tier de
   hardware exibido **antes** de ler tudo. Leitura preguiçosa onde der
   (não materializar 1GiB no pai sem necessidade).

### 4.2 x32 (PE32) — consertar o caminho que hoje abre janela branca

1. **BOOT-59 (P1)**: `WndProc` PE32 chamado de verdade — remover a
   sobrescrita que mata o caminho x86 (`runtime.ts:307` vs `:413`) ou dar
   implementação x86 real em `callGuestFunctionSync` (registradores `Uint32Array`,
   convenção stdcall). `WM_CREATE` síncrono, `SendMessage`, `WM_DESTROY` e
   `DispatchMessage` entregam ao guest nos dois arcos.
2. **BOOT-60**: `dll-entry` ciente de arquitetura (ramo x86 sem `BigInt` em
   `Uint32Array`); falha de DllMain **não** pode virar handle cacheado sem
   inicializar — ou inicializa, ou falha nomeada.
3. **BOOT-62**: console guest funcional mínimo: `ReadConsole*` lê de uma fila
   alimentada pelo teclado do frame quando a janela ativa é de console;
   EOF/erro nomeados, sem loop de flood.
4. **ENG-27/28 (CRIT/HIGH)**: prefixo `0x66` honors em todas as formas
   (MOV/ALU r/m, shifts, grupos FF/F7, TEST imm, string ops word) com imm16
   correto (sem dessincronia de stream).
5. **ENG-29/30/31**: opcodes que compilador emite: CWDE/CDQ, TEST imm8,
   BSWAP, CMPXCHG8B, grupo 0F AE básico, 0F38/3A ao menos CRC32; SSE sem
   implementação = **fault `#UD` nomeado** (remover o NOP tolerante silencioso).
6. **ENG-33/34/35/38/39/41/42**: bit-test em memória com deslocamento de byte
   correto; CPUID com vendor e mínimo de features **que a CPU realmente tem**;
   RDTSC com frequência declarada coerente (documentar o valor ou calibrar);
   `LOCK` com `#UD` nas formas inválidas e 0x67 tratado nos dois modos;
   POPF sanitizando bits privilegiados; fault kind por **tipo**, não por string
   (matar o mojibake `'EndereÃ§o...'`).
7. **ENG-37**: modo tolerante não retoma com estado meio-mutado — ou desfaz a
   instrução (EIP/regs) antes de pular, ou desliga o tolerante por padrão.

### 4.3 x64 (PE32+) — tirar o "64-bit" do cartaz e pôr no código

1. **ENG-09/10/11/12/19/25 (estrutural)**: fim do rebaixamento para 32 bits —
   imagem PE32+ mapeia no seu `ImageBase` real (espaço de VA `number`
   safe-integer ≤2^53 documentado, ou `BigInt` onde o ganho for real); remover
   `>>>0` de base/entry; alinhar tetos (imagem/região/total) com a capacidade
   anunciada e com `findFreeBase`/`virtualQuery` coerentes (sem `regionSize`
   negativo). Corrigir o comentário falso do parser (ENG-11) no mesmo commit.
2. **ENG-43/44 (CRIT)**: `DIV r/m8` — resto em AH, unsigned sem sign-extend;
   teste por registrador/flags para DIV/IDIV 8/16/32/64, incluindo overflow de
   quociente (`#DE`).
3. **ENG-45..52, 59, 62, 65**: corrigir MOVLHPS, VZEROALL, VPSHUFD-lanes,
   mapa PUNPCK, `66 0F 2B`=PACKUSDW, shifts SSE com saturação, BT* RIP-relativo
   com byte offset, FCOMI→EFLAGS, imm16 sign-extended sob REX.W+66, TZCNT≠BSF,
   MOVMSK com NaN negativo. **Teste dourado por instrução** (vetores de
   registrador/flags antes-depois), espelhando o estilo de `test-cpu.mjs`.
4. **ENG-53/54/55/57**: FSTP ST(i), FLDENV/FNSTENV completos; MXCSR aplicado
   (rounding mode ao menos, bits de status quando barato) ou explicitamente
   documentado como não aplicado em `compatibility-matrix.md`; INT3/XSETBV
   com semântica nomeada (não NOP mudo); XGETBV honesto.
5. **ENG-56 (CRIT de honestidade)**: CPUID só anuncia o que executa — remover
   PCLMUL/FMA/MOVBE/OSXSAVE/RDRAND/AVX2/SYSCALL dos bits **ou** implementar;
   preferir remover (escopo mínimo) e registrar em `compatibility-matrix.md`.
6. **ENG-13/14/17/18/20/21/22/26**: TLS callbacks com erro nomeado quando a
   tabela existe mas está ilegível; reloc validada uma vez, na camada certa;
   tetos de imports parametrizados por tier (não rejeitar kernel32 real);
   proteções de seção aplicadas de verdade (fetch vs read separados = NX real
   ou remoção declarada do marketing "NX"); WRITECOPY com semântica ou
   tratado como READWRITE nomeado; stack dimensionada pelo PE
   (`SizeOfStackReserve/Commit`, crescimento por guard page ou erro nomeado);
   acessos zero-length sem furar checks; `virtualQuery` com
   `allocationProtect` vigente e complexidade por região.
7. **ENG-23/24**: faixa de thunks HLE excluída do alocador geral (como já faz
   `second-image.ts`) ou relocada para espaço reservado; delay-load com handle
   registrado de verdade e falha lazy nomeada.
8. **ENG-58/60/61/63/64**: 0x67 em moffs/a32, LEA sem segBase, SHLD/SHRD e
   PUSH/POP FS/GS (ou `#UD` nomeado — nunca halt genérico), `dispatchHle` sem
   sucesso fabricado e sem `require()` (import ESM), flags CMPXCHG16B 128-bit,
   paridade `tolerant` decidida e documentada.

### 4.4 Win32/SEH/threads — o teto real de compatibilidade

1. **ENG-66 (CRIT)**: dispatch mínimo de exceções — tabela TEB ligada,
   `__try/__except` x86 (frame-based) e diretiva x64 (`.pdata`/unwind) ao menos
   para AV e divide-by-zero, com `SetUnhandledExceptionFilter` respeitado.
   Sem isso, C++ e CRT morrem no primeiro fault: é **o** bloqueador do menu de
   jogos reais. Se a fase fugir do escopo, entregue o desenho + o fault nomeado
   com contexto completo e registre `NOT IMPLEMENTED` na matriz (nunca fingir).
2. **ENG-67/68/69**: `RaiseException` desenrola para o handler; `RtlUnwindEx`
   transfere controle; `RtlVirtualUnwind` restaura XMM128/CHAININFO/HandlerData;
   `RtlCaptureContext` captura XMM e MXCSR reais.
3. **ENG-70/71/72/76/77**: handler ausente/que lançou = erro nomeado propagado
   (com `GetLastError` coerente), nunca 0 fabricado; shim x64 cobre **todos**
   os registros (wire-up único) e `doRet` sem truncar RSP/RIP; callbacks salvam
   XMM6-15/x87; `QueryInterface` por IID real; `CheckFeatureSupport` honesto;
   falha de template TLS = falha da chamada.
4. **ENG-73/74/75**: TEB/TLS/FLS **por thread** (índice de thread no TEB,
   arrays separados, FLS callbacks no exit); stubs Unity/Baselib retornando
   falha nomeada em vez de sucesso — e ponteiros sintéticos dentro da faixa de
   thunks interceptável ou removidos.
5. **BOOT-66/67/68/69/70/71**: matriz gráfica honesta — `BitBlt` copia ou
   retorna falha nomeada; `MessageBox` renderiza na janela guest (host
   implementa) ou falha nomeada; compor **todas** as janelas visíveis;
   tetos de memória de superfícies/texturas com erro, não OOM de aba;
   DXBC/blending seguem `PARTIAL` declarados (não prometer menu sem eles).

### 4.5 x16 (DOS/Win16 via RetroTick)

1. **ENG-79/80/81/82/83**: bit de reloc NE conforme spec (decidir comentário vs
   código com teste NE real montado em bytes); fixups HIGHBYTE/PTR32 e aditivo
   com addend; bounds checking total no NE loader (erro tipado, nunca RangeError
   cru); stack-top correto; teto de thunks com erro nomeado.
2. **ENG-84/85/86/87**: MZ falha EXEC por memória insuficiente em vez de escrever
   na VGA; reloc truncada = erro; PSP com valores reais (topo da alocação,
   parent); COM com limite `0xFF00` e SP pela alocação.
3. **ENG-88/89/90/91/92/93**: OF em shifts (count=1), CF preservado em
   ROL/ROR count≡0, TF nos dois modos, FSTP ST(i)/FCLEX/FNINIT implementados,
   FNSTENV sem efeito colateral, codec 80-bit (NaN/denormal), stack FPU com
   IE/#IS nomeado em over/underflow.
4. **ENG-94/95**: PE loader do RetroTick respeita Machine (ARM64 → unsupported),
   seção truncada = erro, TLS/delay-load ou `NOT IMPLEMENTED` explícito;
   `segLimits` aplicados nos acessos PM (ou `#GP` nomeado) — sem flat silencioso.
5. **BOOT-31/33** já cobertos na Fase 3 (agenda única + áudio).

**Aceite da Fase 4** (com binários de teste gerados no repo, sem download):
console "olá mundo" x86 e x64 produz saída; janela Win32 mínima x86 recebe
WM_CREATE/PAINT/input e fecha; DOS .COM mínimo desenha e sai; NE mínimo carrega
com reloc aplicada (teste de bytes esperado); `.NET`/ARM64/DLL rejeitados **no
lançador** com motivo. Cada item acima vira teste (ou `NOT IMPLEMENTED` na matriz
com justificativa) — sem PASS sem execução.

## FASE 5 — Janela, VFS guest e conteúdo da pasta

1. **BOOT-63/64/65** (ver 4.1) + **BIND**: `CreateFile/LoadLibrary` do guest
   encontra secundários pelo path montado realmente usado (registrar no log
   cada miss de DLL com o nome procurado).
2. **BOOT-68/69**: MessageBox e janelas secundárias visíveis (ver 4.4-5).
3. **BOOT-72**: save do guest com erro **visível** em quota (log `warn` com
   bytes tentados), chave por hash do executável completo (não basename),
   migração da chave antiga documentada.
4. **BOOT-73**: Game Hub → emulador: usar a URL/pasta registrada, não só o nome;
   sem pasta alcançável, erro nomeado com o caminho esperado.
5. **BOOT-74**: `?emu=1` direto mostra estado "sem sessão — abra pelo VessieOS"
   com log do motivo (não "Aguardando…" eterno).
6. **SITE-36**: canvas com DPR e proporção preservada (letterbox), sem stretch.

## FASE 6 — Pages/deploy: o site tem que ser o código que você testou

1. **LIVE-01**: processo — nada de "corrigido local, quebrado no site":
   ao final de cada fase verde, a entrega lista arquivos alterados prontos para
   commit (comando sugerido, **sem executar** sem autorização). `test-memory.mjs`
   entra no mesmo commit de quem o referencia (SITE-03).
2. **SITE-16 ≡ BOOT-77**: COOP/COEP no Pages é impossível por header —
   decidir e implementar **uma**: (a) Service Worker coi (`coi-serviceworker`)
   same-origin registrando antes do boot, com fallback transparente; ou
   (b) declarar Pages sem SAB e garantir degradação total (áudio/timing) sem
   caminho morto silencioso (BOOT-77: `caps.sab` lido e exibido no diagnóstico).
   `public/_headers` continua para Cloudflare/Netlify — documentar qual host usa o quê.
3. **SITE-28/30**: CSP via meta enxuta — remover `https:` genérico de
   `connect-src`/`frame-src` (allowlist por feature: localhost só em dev que não
   vai ao ar), `img/media-src` por esquema específico; `frame-ancestors`
   documentado como header-only (Cloudflare) + `X-Frame-Options` onde aplicável.
4. **SITE-12/13/14/15**: orçamento no CI — falhar se `emulator-main` gzip
   > orçamento da Fase 1 ou se surgir `.map`; `npm audit` como gate (report,
   com exceção justificada); deploy chama o **mesmo** job do CI (reuso, sem drift).
5. **SITE-34**: SW/PWA é viável no Pages (same-origin): registrar SW de cache
   de assets hasheados **ou** declarar explicitamente "não-PWA por escolha" no
   README corrigindo a atribuição ao host.
6. **BOOT-79/80/81**: base resiliente (resolver `index.html` real do frame a
   partir da URL do SO, não string relativa frágil); manifesto WASM com log de
   falha; fallback accel com re-tentativa ao recuperar (não permanente).

**Aceite**: build publicado (após autorização de push) contém `emu:stage`;
headers verificados por `curl -I` e registrados na entrega; chunk dentro do orçamento.

## FASE 7 — Segurança da ponte e do shell (sem quebrar o produto)

1. **SITE-59/61/66**: `postMessage` sempre com origem concreta (nunca `'*'`);
   ponte do GameHub valida `e.origin` **e** `e.source`; listener Discord valida
   os dois. `systemInfo` minimizado (sem identificadores desnecessários).
2. **SITE-60/62/63/64**: aposentar `window.VessieOSBridge` global ou trancá-lo
   atrás de token por sessão de jogo; `allow-same-origin` sai dos iframes
   Browser/GameHub (emu: manter só com a justificativa atual **e** o token fora
   da URL — handshake por canal dedicado/`BroadcastChannel` nomeado, SITE-67);
   `allow=` mínimo por origem embutida, nunca `*`; remover
   `allow-top-navigation` do Browser ou justificar com flag em Settings.
3. **SITE-65/68/69/31**: OAuth com `state` (e PKCE se o provedor permitir),
   token fora de localStorage quando possível (memória de sessão + refresh
   nomeado); token emu com vida curta por sessão e `crypto` obrigatório —
   contexto sem `crypto.getRandomValues` = recusar boot com erro nomeado,
   nunca fallback `Math.random`; token vazio rejeitado no frame.
4. **SITE-70/71/72**: remover probing de localhost/LAN do build público
   (feature flag de dev); wallpaper por URL com escape de CSS + aviso de
   privacidade; proxies CORS de terceiros removidos do caminho padrão.
5. **BOOT-82**: pai valida `e.origin` como o filho já valida (simetria).
6. **SITE-50/51**: persistência validada na leitura (schema mínimo com
   fallback campo-a-campo, nunca spread cru de JSON adulterado).

## FASE 8 — Shell/perf/a11y/itens SITE restantes (o que sobrar, sem pressa)

Priorize nesta ordem: SITE-44 (pausar minimizados — junto à Fase 3),
SITE-41/42/43/48 (re-render/filtros globais/debounce/rAF no drag),
SITE-02 (testes de `src/`: registry, sanitização, window manager),
SITE-53/55/56/57 (entrada por substring, registro único de apps com fonte só
— catálogo deriva de manifest, não o contrário),
SITE-73..78 (cleanups de timers/listeners listados),
SITE-79..96 (a11y: `type` em botões, dialog semantics, foco, aria-live em
notificações, `:focus-visible` global ligando a classe existente, teclado no
resize/menus, mobile 481–700px e alvos 44px, `prefers-reduced-motion` global),
SITE-01/04..11/19..27 (lint de verdade com gate, `engines`, tsconfig mais
estrito por arquivo, dependabot agrupado, `.gitignore`, `LICENSE`, limpeza de
docs stale — `AUDIT.md`/`README.md` descrevendo o repo que existe),
SITE-97..105 (código morto: `vfs.ts`, `settings.css` no bundle, exports de
`extra.tsx`, `execCommand`, paths legados em `runtimeInfo.ts` — remover com
`grep` de prova de zero consumo),
SITE-29/32/33/35/38/39/40/45/46/47/49/52/58 (CSP inline, viewport-fit,
noscript/meta, CSS sob demanda, lazy por app não por arquivo, imagens locais
com srcset, abas do Browser com unload sob pressão, updaters puros em `App.tsx`).

## FASE 9 — Documentação honesta e entrega

1. Atualizar `docs/compatibility-matrix.md`: cada linha vira
   `PASS` (só com teste executado citado) | `PARTIAL` (com o ponto exato de
   parada) | `FAIL` | `NOT IMPLEMENTED` (nomeado). Proibido "suportado" genérico.
2. Append em `docs/defect-registry.md`: novos RC-49+ mapeando IDs
   BOOT/ENG/SITE resolvidos nesta rodada, com status e evidência (teste/gate).
3. `docs/AUDIT.md`: nova rodada com baseline, causas-raiz, correções por ID,
   gates (com números reais de teste/build) e alvos `NÃO VERIFICADO`.
4. README: corrigir paths/fatos (SITE-24..27), COOP/COEP por host, SW/PWA real.
5. **Entrega final** exatamente neste formato:

```
Resumo (fases concluídas; estado: COMPLETED|PARTIALLY_COMPLETED|BLOCKED)
Alterações (arquivo — motivo — IDs BOOT/ENG/SITE cobertos)
Validação (typecheck/test/build com números; smoke de browser feito ou NÃO VERIFICADO)
Orçamento (tamanhos de chunk antes/depois; qualquer regressão)
Não verificado / riscos residuais (um por linha, com o que falta para verificar)
Próximos passos sugeridos (só o que a evidência sustenta)
```

## Critérios de aceite globais (todos obrigatórios)

- [ ] Executar PE32 console mínimo: primeiro log < 2s, saída correta, sem avisos de 20s/120s.
- [ ] Executar PE32+ console mínimo: idem; DIV 8-bit e leaves de CPUID batem com o esperado nos testes.
- [ ] Executar DOS .COM/.EXE mínimo (RetroTick): desenha, lê teclado, sai limpo; sem auto-agendamento duplicado.
- [ ] Guest ocioso (PE e DOS) ≈ 0% CPU; `Sleep(1000)` ≈ 1s de parede.
- [ ] Console do emulador montado **depois** de um kill mostra causa + últimas linhas; canvas mostra o motivo ao parar.
- [ ] Guest com fault de memória/divisão: erro nomeado (e SEH mínimo se a Fase 4.4-1 coube) — nunca morte silenciosa nem sucesso fabricado.
- [ ] Pasta de jogo sintética: DLLs/assets encontrados ou miss nomeado no log; nada some por teto sem relatório.
- [ ] `npm run typecheck && npm test && npm run build` verdes; suíte cobre payload, handshake, seleção .NET/DLL, DIV8, prefixo 66, Sleep/Wait e log pós-kill.
- [ ] Chunk do frame dentro do orçamento; site publicado (quando autorizado) contém o código novo — verificado no JS servido, não na fé.
- [ ] `compatibility-matrix.md` sem nenhuma afirmação sem evidência executada.

=== FIM DO PROMPT ===
