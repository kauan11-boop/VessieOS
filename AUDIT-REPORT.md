# AUDIT-REPORT — Vessie-OS (Fase 1)

Data da auditoria: 2026-11-27
Diretório auditado: `C:\Users\kauat\Desktop\PS5-ISK`
Método: inspeção direta de árvore de arquivos, leitura de configurações e projetos,
build real com `dotnet build`, consulta aos repositórios oficiais via GitHub API/raw.
Nenhum binário foi executado. Nenhum arquivo de terceiros foi modificado.

> **Estado do controle de versão:** não existe diretório `.git` no workspace.
> Não há histórico local preservado; qualquer reorganização deve ser precedida de backup.

---

## 1. Inventário do estado atual

### 1.1 Raiz

| Item | Estado |
|---|---|
| `Directory.Build.props` | Presente (configuração parcial: LangVersion, Nullable, TargetFramework por condição) |
| `VessieOS.slnx` | **Vazio** — `<Solution></Solution>`, nenhum projeto registrado |
| `Sources/` | 4.168 arquivos (~264 MB com `src/`) |
| `src/` | 17 projetos C#, 46 arquivos `.cs` de código (~3.000 linhas), 241 arquivos contando `bin/`/`obj/` |
| `Website/` | **Ausente** |
| `Build/`, `Tests/`, `Documentation/`, `Scripts/`, `.github/`, `LICENSES/` | **Ausentes** |
| `README.md`, `global.json`, `Directory.Build.targets`, `Directory.Packages.props` | **Ausentes** |
| `SOURCES-MANIFEST.json`, `THIRD-PARTY-NOTICES.md`, `DEPENDENCY-AUDIT.md` | **Ausentes** |

SDK instalado: `11.0.100` (com `9.0.317` e `10.0.400` também disponíveis). `git` disponível; `tar` disponível; `curl` não disponível (use `Invoke-WebRequest`).

### 1.2 `src/` — projetos existentes

```
VessieOS.AI                  VessieOS.Kernel
VessieOS.Build.Update        VessieOS.MCP
VessieOS.CLI                 VessieOS.Plugins
VessieOS.Contracts           VessieOS.ProcessManager
VessieOS.Diagnostics         VessieOS.Scripting.VessieLang
VessieOS.Downloads           VessieOS.Steam.ASF
VessieOS.Emulation.SharpEmu  VessieOS.Storage
                             VessieOS.Terminal
                             VessieOS.ToolManager
                             VessieOS.Web
```

Pontos de entrada: `src/VessieOS.CLI/Program.cs` (console) e `src/VessieOS.Web/Program.cs` (servidor local).
`VessieOS.Contracts` contém as interfaces públicas (`IKernel`, `IModule`, `IAIProvider`, `ITool`,
`IMcpServer`, `IDownloadManager`, `IProcessManager`, `ISteamManager`, `IEmulatorManager`, etc.).

Todos os projetos proprietários usam apenas a BCL — **nenhum** `PackageReference` de terceiros
(ausência de MonoTorrent, SDK MCP oficial, ASP.NET, WebAssembly).

### 1.3 `Sources/` — código de terceiros

```
Sources/
├── Executaveis/                 (1.331 arquivos, ~190 MB)
│   ├── ASF-win-x64/             ASF 6.3.11.7 pré-compilado + config/, keys/, logs/, debug/, plugins/, www/
│   └── SharpEmu/                SharpEmu 0.0.8-ember pré-compilado + DLLs nativas FFmpeg, demo/, plugins/
└── Sources/                     (2.837 arquivos) — nível duplicado "Sources/Sources"
    ├── Archi Steam Farm/        (537 arquivos) fonte ASF + plugins oficiais + testes + ASF-ui (vazio)
    ├── SharpEmu/                (2.115 arquivos) fonte completa do emulador + testes + tools
    └── SharpEmu-Site/           (185 arquivos) site Astro de documentação do SharpEmu
```

**Snapshots, não repositórios:** não existe `.git`/`HEAD` em nenhum diretório de terceiros —
commit exato não pode ser recuperado localmente; deve ser registrado na aquisição (Fase 2).

**Conflito de versão ASF:** a fonte local é **7.0.0.11 / net11.0**
(`Sources/Sources/Archi Steam Farm/Directory.Build.props:3,35`, `main` em `:30`),
enquanto o binário pré-compilado é **6.3.11.7 / v6.3.11.7+6dca024** (VersionInfo, Changelog e logs).
O plugin Vessie-ASF precisa declarar explicitamente qual alvo suporta; **não** assumir compatibilidade automática.
Não existe interface `IPluginCore` em ASF ou SharpEmu — o contrato `IPlugin` real exige apenas
`Name`, `Version`, `OnLoaded` (`ArchiSteamFarm/Plugins/Interfaces/IPlugin.cs:32-58`) e descoberta
via `System.Composition` (`Plugins/PluginsCore.cs:209-219`).

**SharpEmu:** fonte `0.0.8-ember`, net10.0, SDK fixado em `10.0.103` (`global.json:2-5`);
executável `SharpEmu.CLI` (`OutputType=WinExe`, single-file) que hospeda GUI em biblioteca e roda
jogos em processos isolados (`src/SharpEmu.GUI/EmulatorProcess.cs:172-205`).
Dependências nativas: Vulkan (`Silk.NET.Vulkan` + EXT/KHR), SDL3 (`ppy.SDL3-CS`), FFmpeg
(`FFmpeg.AutoGen` + binários `ffmpeg-core` baixados no build), SkiaSharp, Iced, P/Invoke Win32.
Requer GPU com Vulkan (`README.md:88,118`). **Não é compilável para WebAssembly.**

**SharpEmu-Site:** site Astro/Tailwind independente (MIT), Node >=22.12, deploy Cloudflare Pages.
Preservar como propriedade web externa; **não** incorporar ao Website do Vessie-OS (que deve ser 100% estático).

**Fontes exigidas pela especificação e AINDA AUSENTES** — disponibilidade verificada na GitHub API:

| Repositório | Branch | Licença detectada | Último push | Observação |
|---|---|---|---|---|
| `JustArchiNET/ASF-PluginTemplate` | main | Apache-2.0 | 2026-11-18 | template compatível com ASF 7.x (verificar ao adquirir) |
| `latop2604/UTorrentClientApi` | master | **nenhuma detectada** | 2022-06-22 | **abandonado e sem licença** — integrar apenas como referência/adaptador próprio |
| `alanmcgovern/monotorrent` | master | MIT | 2026-07-31 | prioritário; verificar compatibilidade WASM (sockets) |
| `Whinarn/TorrentSwifter` | master | MIT | 2018-09-17 | abandonado; não usar como dependência ativa |
| `shadps4-emu/shadPS4` | main | GPL-2.0 | 2026-11-27 | volume grande (~76 MB); isolar como processo externo |
| `modelcontextprotocol/csharp-sdk` | main | NOASSERTION (verificar `LICENSE`) | 2026-11-24 | SDK oficial; ler arquivo de licença na aquisição |

---

## 2. Verificação de build (evidência de defeito)

Comando: `dotnet build src/VessieOS.CLI/VessieOS.CLI.csproj -c Release`
Resultado: **FALHA — 9 erros, 1 aviso**. O repositório, no estado atual, **não compila**.

| # | Arquivo:linha | Erro | Causa provável |
|---|---|---|---|
| 1 | `src/VessieOS.Downloads/DownloadManager.cs:17` | CS0104 — `DownloadProgressChangedEventArgs` ambíguo entre `VessieOS.Contracts` e `System.Net` | falta qualificação/namespace alias |
| 2 | `src/VessieOS.Downloads/DownloadManager.cs:11` | CS0738 — evento não implementa `IDownloadManager.DownloadProgressChanged` | consequência de #1 |
| 3 | `src/VessieOS.Downloads/DownloadManager.cs:13` | CS0246 — `ConcurrentDictionary<,>` não encontrado | falta `using System.Collections.Concurrent;` |
| 4 | `src/VessieOS.AI/AIManager.cs:77` | CS4032 — `await` em método não assíncrono | método não marcado `async`/retorno `Task` |
| 5 | `src/VessieOS.ToolManager/ToolManager.cs:43` | CS8852 — atribuição a `ToolResult.Duration` (`init-only`) fora de inicializador | contrato `init` incompatível com mutação |
| 6 | `src/VessieOS.ToolManager/ToolManager.cs:50` | CS8852 — idem | idem |
| 7 | `src/VessieOS.ProcessManager/ProcessManager.cs:6` | CS0260 — tipo `partial` ausente; outra declaração existe em `ProcessManager.Wait.cs` | modificador `partial` omitido |
| 8 | `src/VessieOS.Diagnostics/Diagnostics.cs:34` | CS1061 — tuple não tem membro `Time` | nome de tupla perdido (`UtcNow`) |
| 9 | `src/VessieOS.Diagnostics/Diagnostics.cs:55` | CS8852 — atribuição a `HealthCheckResult.Duration` (`init-only`) | idem #5 |

Aviso: `Diagnostics.cs:87` CS8619 (anulabilidade de `Dictionary<string, object>`).

Não foi possível verificar os projetos `VessieOS.Web`, `MCP`, `Steam.ASF`, `Emulation.SharpEmu` e
outros de forma independente porque a falha ocorre nas dependências transitivas. A solução vazia
impede um build único de todos os projetos.

---

## 3. Projeto-base original (VessieOS) — ausente no workspace

Repositório oficial: `https://github.com/kauan11-boop/VessieOS`
Commit atual da branch `main`: `778c2855c4524f0ab20b478dc097e34a1af2bea8` (2026-10-18).
Licença: **MIT**.
Árvore remota: **246 arquivos** — `.github` (2), `CSS` (25), `HTML` (3), `JS` (193),
`docs` (4), `systems` (15), `index.html`, `callback.html`, `README.md`,
`INTEGRACAO_VESSIELANG.md`.

**Nenhum** desses arquivos está presente no workspace atual. Portanto a diretriz
"preservar o projeto original" não pode ser satisfeita sem antes adquirir esse código.
Sistemas que o README original declara e que devem ser preservados na migração:
desktop/window manager/taskbar/start menu, notificações, boot manager, VessieScript,
VessieLang, VFS unificado, sistema de módulos, LM Studio, Discord OAuth2, rede social,
Game Hub coletor v3 (proxy/circuit breaker), executor de `.exe`, registro JSON
(`localStorage` + IndexedDB), responsividade mobile, Service Worker/offline.

Limitações documentadas no próprio upstream (não devem ser apresentadas como concluídas):
`JS/kernel/module-system.js` espera API `/api/modules/*` inexistente no site estático;
o callback OAuth do GitHub apenas armazena o código, sem troca por token (exige backend).

---

## 4. Segurança — achado crítico (não corrigido nesta auditoria)

`Sources/Executaveis/ASF-win-x64/` contém **dados privados reais**, não apenas binários:

- `config/*.json` — credenciais de login Steam em texto claro e senha de IPC.
- `config/*.db`, `config/*.keys.used` — tokens de acesso/refresh, Steam Guard e chaves de produto já usadas.
- `debug/` — **1.188 dumps `.bin`** de pacotes Steam CM, incluindo logon e chamadas de serviço com campos de credenciais.
- `logs/`, `log.txt`, `plugins/VessieAI/data/` — logs operacionais; um deles contém tokens de pacote Steam.
- `Plugins/VessieAI/VessieAIAsfPlugin.dll` v0.1.0 existe **apenas compilado**; não há fonte correspondente em `src/`.

Nenhum valor secreto foi copiado para este relatório. Recomendações (sem executá-las sem autorização):
1. Rotacionar senhas/tokens Steam e a senha de IPC **antes** de qualquer publicação no GitHub.
2. Remover `config/`, `debug/`, `keys/`, `logs/` e `plugins/VessieAI/data/` de qualquer pacote, commit ou GitHub Pages.
3. Manter os binários locais intactos como backup do usuário, mas nunca versioná-los.
4. Criar `.gitignore` e regras de exclusão no pipeline de publicação.

---

## 5. Licenças e redistribuição

| Componente | Licença | Evidência | Implicação |
|---|---|---|---|
| VessieOS original | MIT | README oficial | redistribuição livre com aviso |
| ArchiSteamFarm (fonte e binário 6.3.11.7) | Apache-2.0 | `LICENSE.txt` | atribuição/NOTICE; compatível com projeto proprietário |
| ASF plugin template | Apache-2.0 (declarado na spec; fonte ainda não adquirida) | — | verificar ao baixar |
| SharpEmu (fonte e binário 0.0.8) | **GPL-2.0-or-later** | `LICENSE.txt:1-2`, `REUSE.toml:3-18`, `LICENSES/GPL-2.0-or-later.txt` | **risco**: redistribuir binário exige oferta de fonte e texto GPL; isolar como processo externo |
| FFmpeg DLLs no SharpEmu pré-compilado | LGPL/GPL (sem aviso explícito no pacote) | `licenses/` incompleto | não redistribuir sem auditoria |
| SharpEmu-Site | MIT | `LICENSE` | site de documentação separado |
| LibAtrac9 | MIT | `licenses/LibAtrac9.txt` | atribuição |
| MonoTorrent | MIT (declarado) | fonte não adquirida | verificar |

Conclusão: SharpEmu deve ser tratado como **subsistema nativo isolado**, iniciado por API local,
sem incorporação de código GPL no produto proprietário. Nenhum firmware, chave de console ou
jogo proprietário deve ser distribuído.

---

## 6. Inventário técnico detalhado — `src/` (46 arquivos `.cs`)

### 6.1 Estado por projeto

| Projeto | Estado real | Evidência |
|---|---|---|
| `Contracts` | Contratos/DTOs funcionais (sem comportamento) | 14 arquivos; `Result.cs`, `IModule.cs`, `IAIProvider.cs` etc. |
| `Kernel` | **Parcial** — eventos e DI funcionam; carregamento de módulos é máquina de estados sem instanciação | `Kernel.Lifecycle.cs:72-77` só muda estado para `Loaded`; `entry.Instance!` em `:53` → NRE; ciclos de dependência não verificados (`Kernel.Shutdown.cs:8-19`) |
| `Plugins` | Funcional mas **nunca usado** — `PluginLoader` não é instanciado por nenhum entry point | `PluginLoader.cs:40-134`; descoberta instancia tipos em construtores (`:72-89`), sem allowlist/assinatura |
| `ToolManager` | Registro funcional; 2 erros de compilação | `ToolManager.cs:43,50` (atribuição a `Duration` init-only) |
| `ProcessManager` | Parcial; erro CS0260 + ID interno ≠ PID do SO | `ProcessManager.cs:6,9` vs `ProcessManager.Wait.cs:6`; `StopAsync` só `CloseMainWindow` (`:69-87`) |
| `Diagnostics` | Logging a arquivo + health checks parciais; 2 erros de compilação | `Diagnostics.cs:34,55`; sync-over-async em `:54`; exceções I/O engolidas |
| `Storage` | Arquivos locais OK; **sem VFS real**; `StorageOptions` lança `NotSupportedException` | `Storage.cs:84-88` aceita caminhos absolutos e `../` (path traversal); `:94-111` |
| `Downloads` | Fila HTTP, **sem torrent**; 12 erros de compilação; pause/resume falso | `DownloadManager.cs:8-9` (comentário), `:13`, `:42-108`; `ResumeAsync` reinicia do zero (`:52`) |
| `AI` | **Stub** — `LocalAIProvider` devolve eco simulado; `await` em método não-`async` | `AIManager.cs:75-80,84-109`; nenhum provider LM Studio/OpenAI existe |
| `CLI` | REPL com ferramentas reais, mas não compila; shell arbitrário via `cmd.exe` | `Program.cs:18-94`, `:84,104,122-126`, `:88,98-105` |
| `Web` | API ASP.NET Core mínima (5 endpoints), mas não compila e falharia no DI | `Web.csproj:10-18` sem referência a Kernel; `Program.cs:12-33`; `WebTools.cs:91`; versão falsa `"1.0.0"` em `Program.cs:52` |
| `MCP` | Subconjunto JSON-RPC stdio (`initialize`/`ping`/`tools/*`); nunca iniciado | `McpServer.cs:27-33,54-72`; sem HTTP, resources, prompts ou cliente externo |
| `Scripting.VessieLang` | Lexer/parser/interpreter parciais; erros CS0260 e `bool && double` | `Parser.cs:5` vs `Parser.Expressions.cs:5`; `Interpreter.Expressions.cs:25-28`; keyword `tool` não parseado; `!x` produz `null` |
| `Steam.ASF` | Wrapper de processo; `SendCommandAsync` é stub explícito; verificação `IsRunning()` sempre falsa | `ASFManager.cs:32,76,84-89` (erro `not_implemented`); compara PID do SO com ID sequencial interno |
| `Emulation.SharpEmu` | Apenas launcher de `SharpEmu.exe` externo; sem vínculo com a fonte GPL | `SharpEmuManager.cs:46-70`; `csproj:10-11`; argumento do jogo é citado duas vezes (`:59` + `ProcessManager.cs:20`) |
| `Build.Update` | Consulta GitHub Releases real; `ApplyUpdateAsync` é stub (só escreve arquivo pendente) | `BuildUpdate.cs:39-58,79-93`; sem verificação de hash/assinatura |
| `Terminal` | Wrapper de shell; TCS de input quebrado; não usado | `Terminal.cs:77-90` vs `ITerminal.cs:45-48` |

### 6.2 Defeitos adicionais detectados por inspeção (não confirmados por build porque a compilação para antes deles)

- `VessieOS.Web/VessieOS.Web.csproj:10-18` — falta `ProjectReference` para `VessieOS.Kernel`, mas `Program.cs:33` usa `new Kernel.Kernel()`.
- `VessieOS.CLI/Program.cs:84,104,122-126` — `JsonSerializer` sem `using System.Text.Json`; retorno `ProcessResult` vs `CommandResult`; `System.JsonValueKind` inexistente.
- `VessieOS.CLI/Tools.Integration.cs:57` e `VessieOS.Web/WebTools.cs:91` — argumento nomeado `cancellationToken:` mas o parâmetro é `ct` (`AIManager.cs:35-37`).
- `VessieOS.Scripting.VessieLang/Parser.cs:5`/`Parser.Expressions.cs:5` e `Interpreter.cs:33`/`Interpreter.Expressions.cs:7` — `partial` ausente.
- `VessieOS.Scripting.VessieLang/Interpreter.Expressions.cs:25-28` — operador inválido `bool && double`.
- `VessieOS.Downloads/DownloadManager.cs:42,51,60,72,77,87,94,95,103,107,108` — 11 atribuições a propriedades `init` de `DownloadItem`.
- DI em `VessieOS.Web/Program.cs:12-25` registra tipos concretos, mas `ASFManager`/`SharpEmuManager` exigem `IProcessManager` e `AIManager` exige `IDiagnostics` → `GetRequiredService` falharia em runtime.

### 6.3 Funcionalidades ausentes do todo

Torrent (`ITorrentEngine` e adaptadores), config subsystem, VFS com namespaces/permissões,
Epistemic, Reasoning recursivo, Monitoring centralizado, MCP com 9 servidores e schemas/permissões,
provider LM Studio real, WebAssembly/WebGPU, Website estático, testes automatizados, CI,
build centralizado, documentação técnica, autenticação local.

### 6.4 Segurança no código C# (riscos altos)

- **Nenhuma autenticação/autorização** em `VessieOS.Web`: endpoints em `Program.cs:43-53` são anônimos.
- **Escrita arbitrária de arquivo**: `WebTools.cs:43-48` → `DownloadManager.cs:73,79` — `url` + `destinationPath` controlados pelo chamador; `Storage.cs:84-88` aceita caminhos absolutos/`../`.
- **Execução arbitrária de comando**: CLI REPL `Program.cs:88,98-105`, `Terminal.cs:35-37`; cotação ingênua de argumentos em `ProcessManager.cs:20`.
- **Scripts sem política**: `Interpreter.Expressions.cs:50-55` permite chamar qualquer ferramenta registrada via `:script`/`script.run`.
- **Plugins sem allowlist/assinatura** e instanciados na descoberta (`PluginLoader.cs:60-100`).
- Atualizações aplicadas sem hash/assinatura (`BuildUpdate.cs:71-87`).
- Nenhum segredo hardcoded em `src/`; `BuildUpdate.cs:39` tem URL externa fixa e `ASFManager.cs:98` caminho fixo.

---

## 7. Duplicações, incompatibilidades e dependências abandonadas

1. `Sources/Sources/` — nível de diretório duplicado; a especificação exige `Sources/<Projeto>/`.
2. `Sources/Executaveis/ASF-win-x64/ArchiSteamFarm.exe.bak` — cópia idêntica (≈47,5 MB) do executável.
3. `Sources/Executaveis` mistura binários com dados privados de execução — não é uma fonte versionável.
4. `VessieOS.slnx` vazio vs. 17 projetos reais — nenhuma compilação integrada é possível.
5. `Directory.Build.props` define `TargetFramework` em três `PropertyGroup`s condicionais
   sobrepostos, sem `BaseIntermediateOutputPath`/`BaseOutputPath` centralizados — `bin/`/`obj/`
   estão espalhados por cada projeto (violando a Fase 9).
6. Diretórios `bin/`/`obj/` versionados no workspace (artefatos de build com DLLs/PDBs).
7. `SharpEmu-Site` é um projeto Astro (Node) — não pode ser exigido no GitHub Pages estático;
   deve permanecer em `Sources/` como referência, não como Website.
8. `Sources/Sources/Archi Steam Farm/ASF-ui` e `wiki` aparecem com 0 arquivos (submódulos vazios).

---

## 7.1 Pontos de integração confirmados no ASF (para a Fase 5)

- IPC: Kestrel em `ArchiSteamFarm/IPC/ArchiKestrel.cs:63-107`; autenticação **apenas** em `/Api`
  (`:240-241`), via header `Authentication`, com 5 tentativas + cooldown de 1h
  (`IPC/Integration/ApiAuthenticationMiddleware.cs:47-54`); endpoints de plugins em `:259-266`;
  Swagger/Scalar em `:275-290`.
- Rotas: `Api/ASF` (`Controllers/Api/ASFController.cs:43`; `Update` `:175`, `Exit`/`Restart` `:157,166`),
  `Api/Bot` (`BotController.cs:47`; `Start` `:518`, `Stop` `:536`, `Pause`/`Resume` `:365,500`),
  `Api/Command` (`:40`), `Api/Plugins` (`:40`, update `:64`), `Api/NLog` (`:46`),
  `Api/Storage/{key}` (`:34`), `/HealthCheck` (`:37`).
- Config global e senha IPC: `Storage/GlobalConfig.cs:49,87-90,244-254`; bots lidos de `config/*.json`
  em `Core/ASF.cs:665-700`; logs via `NLog/ArchiLogger.cs:39-85` + `HistoryTarget.cs:35`;
  atualizações via GitHub releases em `Core/ASF.cs:703-956`.
- Submódulos `ASF-ui` e `wiki` declarados em `.gitmodules:1-8`, mas **vazios** (0 arquivos, sem gitlinks).

---

## 8. Plano de migração (sequencial, reversível)

| Fase | Ação | Critério de verificação |
|---|---|---|
| 1 | **Auditoria** — este relatório | evidências com caminhos/erros verificáveis |
| 2 | Aquisição: VessieOS original (246 arquivos), ASF-PluginTemplate, UTorrentClientApi, MonoTorrent, shadPS4, SDK MCP; manifesto com commit/licença | `SOURCES-MANIFEST.json` + hashes |
| 3 | Backup → criar `src/` com exatamente 15 diretórios → mover projetos (sem excluir) → corrigir `ProjectReference` | `dotnet build` da solução |
| 4 | Corrigir os 9 erros de compilação; implementar Core/Runtime/Kernel com eventos, config, logging, DI | build verde + testes unitários |
| 5 | Integrações: ASF IPC + plugin, adaptadores torrent, bridge de emulação, monitoramento | testes de integração com mocks |
| 6 | Epistemic, Reasoning, MCP (9 servidores), provedores de IA | testes de raciocínio e tools |
| 7/8 | Website estático preservado do upstream + runtime WASM/WebGPU com fallback + GitHub Pages | publicação em subdirectory |
| 9 | `Directory.Build.props/targets`, `global.json`, scripts, `VessieOS.exe` win-x64 | publish com launcher único |
| 10 | Suíte completa de testes e relatório final | sem itens marcados sem evidência |

**Ordem obrigatória de segurança:** antes de qualquer `git add`/push/publicar, remover/excluir
credenciais de `Sources/Executaveis` e confirmar a rotação pelo usuário.

---

## 9. Critérios de aceitação — situação honesta no início

Nenhum item pode ser marcado como concluído neste momento. Evidências:
- ❌ original preservado: fonte do website ausente no workspace
- ❌ diretórios organizados / `src` com 15 pastas / `Sources` organizado: não
- ❌ Core e Runtime funcionais: parcialmente (C# existente, mas build quebrado)
- ❌ executável principal, Build/obj/bin centralizados: não
- ❌ ASF integrado / IPC / plugin compilado: apenas binários soltos + DLL de plugin sem fonte
- ❌ UTorrentClientApi / MonoTorrent / emulação / shadPS4 / MCP / epistêmico / recursivo: não
- ❌ WebAssembly / WebGPU / Website / GitHub Pages / documentação / licenças / testes: não

---

*Relatório gerado a partir de evidências locais verificáveis. A análise detalhada do código
C# e da arquitetura ASF/SharpEmu foi integrada nas seções 6 e 7.1.*

---

## 10. Evolução após a auditoria (registro de alterações)

Executado após o inventário acima, com backup prévio em
`C:\Users\kauat\AppData\Local\Temp\opencode\vessie-backup-2026-11-27` (296 arquivos, SHA-256 manifestado):

1. **Fase 2** — adquiridos VessieOS original (246 arquivos, commit `778c2855`), ASF-PluginTemplate,
   UTorrentClientApi, MonoTorrent, TorrentSwifter, MCP C# SDK e shadPS4; hashes em `SOURCES-MANIFEST.json`.
2. **Fase 3** — `Sources/Sources/` desdobrado em `Sources/<Projeto>/`; `src/` reorganizado em
   exatamente 15 diretórios; 17 projetos movidos (nenhum excluído) e todos os `ProjectReference` corrigidos.
3. **Fases 4/6/5** — 9 erros de compilação corrigidos; Core (config/catálogo/ativação),
   Epistemic, Reasoning, `ITorrentEngine` + adaptador µTorrent e `AsfIpcClient` implementados.
4. **Fase 8** — site original preservado em `Website/` com `.nojekyll`, ponte de runtime sem
   conexão simulada e workflow de GitHub Pages.
5. **Fase 9** — build centralizado, `global.json`, scripts e launcher `VessieOS.exe` publicado.
6. **Fase 10 (parcial)** — 10 testes determinísticos passando; pendências listadas em KNOWN-ISSUES.md.

Evidências de verificação: `dotnet build VessieOS.slnx -c Release` → 0 erros;
`Scripts/test.ps1` → `Passed: 10, Failed: 0`; `Scripts/publish.ps1` → `Build/publish/VessieOS.exe`.
