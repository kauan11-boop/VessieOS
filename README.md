# VessieOS

> **VessieOS 2.0 — reconstruído em React + Vite + TypeScript.** O shell (boot → login → desktop, janelas arrastáveis/redimensionáveis, taskbar, Menu Iniciar, notificações) é uma aplicação React tipada em `src/`; as pastas do legado vanilla (`JS/`, `CSS/`, `HTML/`, `systems/`) foram removidas — resta um único `index.html`. Rode com `npm install && npm run dev`.

Sistema operacional web — desktop completo no navegador, com janelas arrastáveis, apps, IA local via LM Studio e hospedagem 100% estática, pronta para o **GitHub Pages**.

## ✨ Principais recursos

- 🖥️ **Desktop completo** — janelas arrastáveis, taskbar, menu iniciar, notificações
- 🤖 **IA integrada (LM Studio)** — chat com streaming, conectado a um modelo rodando localmente
- 💬 **Discord** — chat local + conexão opcional via OAuth implicit (sem segredo no navegador)
- 👥 **Rede social** — posts, comentários, curtidas e seguidores
- 🎮 **Game Hub** — coletor automático de jogos com fallback de proxy
- 📡 **Sem Service Worker** — app não é instalável/offline (limitação do Pages, ver matriz)
- 📱 **Responsivo** — funciona de telas pequenas a ultra-wide

## 🤗 Hugging Face + memória de correções do emulador

- **Vessie IA → provedor Hugging Face:** escolha "Hugging Face", cole o token (`hf_...`) e o modelo; a chamada vai ao `router.huggingface.co/v1/chat/completions` (ou ao proxy `/hf/chat` do backend, que usa `HF_TOKEN`). Sem token, nenhuma chamada é feita e o modo local responde.
- **Memória de correções do emulador:** o painel do Emulador guarda, por executável (fingerprint nome+tamanho+FNV), o histórico real de cargas/paradas, o final do log e correções (manuais ou refinadas pela IA). Persiste em `localStorage` + IndexedDB, exporta/importa JSON e sobrevive a recargas — sem fingir que executou nada.
- **Botão "Refinar com Hugging Face":** envia o histórico real daquele executável e grava até 5 correções estruturadas na memória.

## 🚀 Começando

### Rodar localmente

```bash
git clone https://github.com/<seu-usuario>/VessieOS.git
cd VessieOS
npm install
npm run dev        # http://localhost:5173
npm run build      # gera dist/ (typecheck + bundle de produção)
npm run preview    # serve o dist/ localmente
```

> Estrutura nova: `index.html` (entry do Vite) → `src/main.tsx` → `src/App.tsx` (window manager) + `src/components/` (Desktop, Taskbar, StartMenu, Notifications, WindowFrame, BootLogin) + `src/apps/` (Explorador, Terminal, Vessie IA, Game Hub, Configurações, etc.) + `src/data/apps.tsx` (catálogo de apps). Requer Node 20.19+ ou 22.12+.

> **Integração dos 20 subagents (legado → React):** cada domínio do legado vanilla foi portado para componentes React tipados — versões `*Full` em `src/apps/` (Explorador, Terminal, Vessie IA/LM Studio, Discord, Game Hub+coletor, Emulador EXE (runtime real parcial), Configurações, Gerenciador de Tarefas, Browser, VessieLang Studio, VessieScript, Produtividade, Lojas, apps sistêmicos, Runtime .vl) registradas em `src/apps/index.tsx`; kernel em `src/os/` (`vfs.ts`, `vlInterpreter.ts`, `vessieScript.ts`, `coreServices.ts`, `appBridge.ts`, `runtimeInfo.ts`); widgets/palette/tray em `src/components/WidgetsSearch.tsx` (Ctrl+K); CSS restante do legado em `src/styles/ported/` (importado via `desktop-main.css`). Limitações honestas (atualização rodada 2): `.exe` executa parcialmente no Vessie PC Runtime (ver matriz de compatibilidade), OAuth do Discord usa fluxo implicit opcional (chat local), exemplos VessieLang J3/G5/FULL não rodam no interpretador B1, e Explorador/Terminal compartilham a mesma árvore (`os/sharedFs.ts`); o `vfs.ts` do kernel segue sem consumidor. Headers `Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy: credentialless` estão no `vite.config.ts` (dev/preview) para `crossOriginIsolated`/SharedArrayBuffer em jogos WASM/WebGPU — em hospedagem estática de produção, configure os mesmos headers no servidor; jogos em iframe próprio também têm ponte `postMessage` (`vessie:hello/info/save/load/notify/open-app/fullscreen/exit`) com o sistema operacional.

### Executar com Docker

Com Docker Desktop instalado e em execução:

```bash
docker compose up --build -d
```

O site fica disponível em `http://localhost:8080`. Para trocar a porta:

```powershell
$env:VESSIEOS_PORT="3000"
docker compose up --build -d
```

Para parar:

```bash
docker compose down
```

O `Dockerfile` faz o build de produção do Vite e o publica com nginx. Os cabeçalhos COOP/COEP e o cache de assets estão em `nginx.conf`.

### Publicar no GitHub Pages

1. Faça push do repositório para o GitHub
2. Em **Settings → Pages**, selecione a branch de publicação (ex.: `main`)
3. O site fica em `https://<seu-usuario>.github.io/<repositorio>/`

> O arquivo `.nojekyll` já está incluso, e todos os caminhos internos (callback de OAuth na página Erro, assets, `wasm/`) são relativos — o projeto funciona tanto na raiz de um domínio quanto em um subcaminho de projeto do GitHub Pages.

**Deploy automatizado (`.github/workflows/`):** push na `main` roda `deploy.yml` — `npm ci` → typecheck → `npm test` → build → verificação do artefato (`dist/wasm`) → publica `dist/` no GitHub Pages (em **Settings → Pages** escolha **GitHub Actions**). O `ci.yml` roda os mesmos gates em todo push/PR sem publicar; o `dependabot.yml` abre PRs semanais de dependências. Para Cloudflare Pages/Netlify, o arquivo `public/_headers` já leva os headers COOP/COEP (crossOriginIsolated) e o cache dos assets.

### Pontos de entrada

| Arquivo | Descrição |
|---|---|
| `index.html` | Entrada ÚNICA: SO React (`src/main.tsx`), frame do emulador (`?emu=1`) e página Erro/callback OAuth (`#access_token`/`?erro=`) |
| `src/main.tsx` | Bootstrap com os três modos acima |
| `Web Assembly/Biblioteca/` | Engine do PC Runtime (loader PE, CPUs x86/x64, HLE Win32, RetroTick) |

## 📁 Estrutura

```
VessieOS/
├── index.html              → entrada única (SO / frame emu / Erro OAuth)
├── src/
│   ├── App.tsx             → shell (boot→login→desktop, janelas)
│   ├── components/         → Desktop, Taskbar, StartMenu, WindowFrame…
│   ├── apps/               → 33 apps (Explorador, Terminal, Game Hub, Emulador…)
│   ├── os/                 → sharedFs, vlInterpreter, vessieScript, sanitizeHtml…
│   ├── frame/              → host do emulador (iframe ?emu=1)
│   └── styles/             → CSS por app/sistema
├── Web Assembly/
│   ├── Biblioteca/         → engine (loader PE, CPU x86/x64, Win32 HLE, RetroTick, WASM)
│   └── scripts/            → testes Node + harness FNAF + wasm-sync
├── public/                 → favicons, _headers, wasm/ (versionado)
├── docs/                   → AUDIT, matriz de compatibilidade, registro de defeitos
└── LICENSES/               → NOTICE de licenças/atribuições
```

Para configuração de OAuth (Discord/GitHub), integração com LM Studio e mais detalhes de arquitetura, veja a pasta [`docs/`](docs/):

- [`docs/QUICK-START.md`](docs/QUICK-START.md) — guia rápido de uso
- [`docs/README-COMPLETE-SYSTEM.md`](docs/README-COMPLETE-SYSTEM.md) — visão geral técnica dos sistemas
- [`docs/README-ONLINE-SETUP.md`](docs/README-ONLINE-SETUP.md) — setup de autenticação e sincronização online
- [`docs/README-IMPLEMENTATION-STATUS.md`](docs/README-IMPLEMENTATION-STATUS.md) — status de implementação

## ⚠️ Limitações conhecidas

- **GitHub Pages é hospedagem estática:** ele publica apenas arquivos (`dist/`). O Docker do workflow roda só no build do GitHub Actions para gerar o `dist/` — o Pages **não executa containers**, não roda código de servidor e não tem como conectar à sua máquina. Para backend real (IA, proxy Hugging Face), rode `docker compose --profile backend up` no seu PC ou num host com Docker e aponte a URL no app Configurações do VessieOS (Sistema → Backend e serviços).
- A IA (LM Studio) precisa rodar localmente na máquina de quem acessa o site, ou use o provedor **Hugging Face** em Vessie IA (token do usuário no navegador, ou `HF_TOKEN` no backend).
- O sistema de plugins (`src/hook/plugins/`) registra comandos/MCP/conteúdo no boot, mas ainda não tem consumidor na UI (paleta e terminal usam registros próprios) — infraestrutura presente, integração pendente. Ver `docs/AUDIT.md`.
- Discord: a conexão opcional usa o fluxo implicit (`response_type=token`, sem segredo no navegador) com callback na página `Erro` do `index.html` único; exige um app seu no Discord Developer Portal (App ID + redirect URI exata). O chat continua local. GitHub não tem integração no app (apenas atalho de browser).
- Sem Service Worker/PWA instalável e sem COOP/COEP no GitHub Pages (limitações do host estático) — detalhes em `docs/compatibility-matrix.md`.

## 🖥️ Vessie PC Runtime (execução de `.exe` no navegador)

O ambiente executa executáveis Windows **diretamente no navegador**, sem BIOS,
ISO ou instalação de sistema operacional: loader PE próprio + CPU x86/x64
interpretada + camada de compatibilidade Win32 reimplementada
(`Web Assembly/Biblioteca/`), com o RetroTick para DOS/Win16/PE32 legado.
Tudo roda no cliente (iframe isolado); nenhum arquivo do usuário sai da máquina.

- **Detecção automática** da arquitetura pela estrutura binária
  (`detector.ts` + `runtime-manager.ts`), com diagnóstico `[DETECT]` no lançador.
- **Matriz de compatibilidade honesta:** [`docs/compatibility-matrix.md`](docs/compatibility-matrix.md)
  — PASS só com evidência de execução; limitações declaradas, sem suporte fingido.
- **Licenças/atribuições:** [`LICENSES/NOTICE.md`](LICENSES/NOTICE.md).
- Testes: `npm test` (detector PE + present D3D11 + FS compartilhado) ·
  `npm run typecheck` · `npm run build`.

## 📄 Licença

MIT — livre para usar e modificar.

## 🔀 Fusão desta versão (VessieOS-Real + VessieOS-menu-iniciar-v2)

Este pacote junta os dois arquivos enviados:

- **Base estrutural:** `VessieOS-menu-iniciar-v2` — tinha o Menu Iniciar
  reescrito (3 vistas: Fixados/Todos os apps/Busca, tiles maiores, menu de
  energia), a linguagem **VessieLang** (B1/J3/G5/FULL) já integrada ao
  kernel, e o coletor de sites já numa v2 bem mais robusta.
- **Trazido de volta do `VessieOS-Real`:** a integração do **VessieScript**
  (motor + comandos reais + adaptador de kernel + adaptador de C#), o
  comando `vessie` no Terminal, a unificação do filesystem
  (`window.VessieOS.FileSystem`), e 4 módulos extras do kernel
  (power-management, search-spotlight, widgets-board, clipboard-manager)
  que a v2 do menu ainda não tinha.

**Resultado:** as duas linguagens do ecossistema coexistem — `vessie` no
Terminal roda VessieScript, `vl`/o runtime do VessieLang continua
funcionando como estava. Ambas compartilham o mesmo filesystem real.

**Bug de CSS encontrado e corrigido durante a fusão:** `CSS/base/main.css`
tinha uma regra `#sm { display: none; ... }` antiga (do Menu Iniciar v1),
carregada *depois* da nova `start-menu.css` — isso fazia o Menu Iniciar v2
nunca aparecer, mesmo com a classe `.open` sendo aplicada corretamente.
Removida a regra antiga (mantidas as sub-regras de scrollbar, que ainda
são usadas). Confirmado com screenshot que o menu abre normalmente agora.

### Coletor de sites aprimorado (v3)

`JS/systems/game-hub-collector.js` e `JS/kernel/web-content-fetcher.js`
ganharam mais uma rodada de melhorias nesta fusão, testadas com um mock de
`fetch` no Node (assertivas sobre formato de URL, cache, circuito e
forceRefresh, todas passando):

- **`corsproxy.io` corrigido** — a API deles mudou em 2024 e passou a
  exigir o parâmetro `?url=`; a chamada antiga (sem esse parâmetro) vinha
  retornando 400 silenciosamente e caindo pro próximo proxy sem avisar.
- **`codetabs.com` adicionado** como 4ª camada de fallback de proxy.
- **`User-Agent` removido** dos headers — é um cabeçalho proibido pela
  Fetch API (o navegador o descarta sozinho); não fazia nada além de
  poluir o console. Substituído por `Accept`, que é respeitado de verdade.
- **Circuit breaker por fonte/motor de busca** — depois de N falhas
  seguidas (padrão 3), a fonte fica em cooldown por alguns minutos e é
  **pulada instantaneamente** nas coletas seguintes, em vez de gastar o
  timeout inteiro de novo numa fonte que acabou de provar estar fora do
  ar. Consultável via `collector.getSourceStatus()` — dá pra ligar isso a
  um painel de diagnóstico em Configurações.
- **`forceRefresh`** — `collectAll({ forceRefresh: true })` e
  `search(query, { forceRefresh: true })` ignoram o cache pontualmente,
  sem precisar de `clearCache()` (que apaga tudo).

## 📱 Compatibilidade mobile + Registro JSON + Pasta Windows bloqueada + Easter egg renomeado

Mais uma rodada de melhorias, todas testadas com Playwright (desktop e
emulação de iPhone 13 real, incluindo diálogos nativos interceptados):

### Compatibilidade com celular/tablet
- **Bug real corrigido:** o texto "VessieOS" da tela de boot estourava a
  largura da tela em qualquer celular (`font-size` fixo de 3.6rem +
  letter-spacing de 16px). Agora usa `clamp()` responsivo.
- **Arrastar janela por toque** — antes só funcionava com mouse
  (`mousedown/mousemove/mouseup`); adicionados os equivalentes de toque
  (`touchstart/touchmove/touchend`).
- **Janelas em tela cheia no celular** (`CSS/base/mobile.css`, abaixo de
  700px) — redimensionar/arrastar uma janela de 680px numa tela de 390px
  não é usável; agora cada janela ocupa a tela inteira, como um app
  mobile de verdade. Layouts internos com sidebar (Explorador de
  Arquivos, Execute Exes) empilham verticalmente em vez de espremer.
- **Menu Iniciar em tela cheia** no celular, pelo mesmo motivo.
- Dica de atalho de teclado (Alt+setas pra dividir tela) escondida em
  dispositivos touch — não existe tecla Alt pra apertar num celular.
- Alvos de toque maiores em menus de contexto e itens de lista
  (`@media (pointer: coarse)`).

### Sistema de Registro em JSON (localStorage + IndexedDB)
`window.VessieOS.PathRegistry` — exatamente no formato pedido:
```json
{ "path": "C:\\Windows\\explorer.exe", "cmd": "Abrir Explorador de Arquivos" }
```
- **2 entradas padrão** (não removíveis, como atalhos de fábrica do
  Windows) + entradas de usuário (adicionáveis/removíveis).
- Tag **`%User%`** resolvida em tempo real pro usuário logado — um item
  pode apontar pra `C:\Users\%User%\Desktop\...` e continuar válido pra
  qualquer sessão.
- **Persistência dupla de verdade**: localStorage (síncrono, fonte da
  verdade em leitura) + espelho em IndexedDB (assíncrono, mais espaço) —
  confirmado com teste lendo o banco IndexedDB depois de gravar.
- Acessível pela GUI (app "Execute Exes" → seção "Registro (JSON)", botão
  "+ Novo") e pelo Terminal (`reg list` / `reg add "<path>" "<cmd>"` /
  `reg remove <id>` / `reg run <id>`).

### Pasta C:\Windows bloqueada
- Aparece com **"104 item(s)"**, mas não é uma pasta de verdade com 104
  entradas fake — é um marcador leve (`{__locked:true, __fileCount:104}`)
  que `VFS.stat()` sabe reportar corretamente.
- **Clique esquerdo E direito** nela mostram "🔒 Acesso Negado — peça ao
  administrador ou digite o código" (também bloqueado no `cd`/`ls` do
  Terminal).
- Código de administrador: **"Vessie"**. Acerta uma vez, libera o acesso
  pelo resto da sessão (reseta ao recarregar a página, como o UAC real) e
  revela um conteúdo de verdade (System32, WinSxS, System.ini) em vez de
  continuar com os metadados internos do cadeado aparecendo como arquivo.
- Bloqueio também vale para escrita programática (`fs.write`/`mkdir`/
  `delete` de dentro de um script VessieScript ou VessieLang não
  conseguem "vazar" pra dentro da pasta por baixo dos panos).
- Endereçamento Windows-style: `C:\Users\%User%\Desktop\...` e
  `C:\Windows\...` agora resolvem pros lugares certos automaticamente
  (`VFS.normalize()`), sem quebrar nenhum caminho "solto" que já
  funcionava antes (`Desktop/arquivo.txt` continua igual).

### Easter egg: "veesie" → "vessie" + visual próprio
A palavra secreta (digite em qualquer lugar do desktop) tinha um erro de
digitação ("veesie") e mostrava um GIF de terceiros (Michael Myers, de
Halloween — problema de direitos autorais). Trocada para **"vessie"**
(nome correto) e o visual agora é 100% original do VessieOS: glitch de
texto, estática de TV velha e o coração-mascote piscando em vermelho —
assustador na estética, mas continua sendo o mesmo coração fofo de
sempre, sem nenhum jump-scare de verdade.
