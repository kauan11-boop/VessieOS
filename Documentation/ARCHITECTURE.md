# Arquitetura

Camadas (especificação §4) e onde vivem no repositório:

| Camada | Diretório | Estado |
|---|---|---|
| Core | `src/Core`, `src/Shared`, `src/Kernel` | config, catálogo, ativação de módulos, eventos, DI |
| Runtime | `src/Runtime` | CLI (`VessieOS.exe`), processo, terminal, API HTTP local |
| Integration | `src/Integration`, `src/ArchiSteamFarm`, `src/Torrent`, `src/Emulation` | ferramentas, plugins, IPC ASF, µTorrent, SharpEmu |
| Intelligence | `src/Intelligence` | registro de provedores; provider LM Studio ainda ausente |
| Epistemic | `src/Epistemic` | motor epistêmico |
| Reasoning | `src/Reasoning` | planejador recursivo |
| MCP | `src/MCP` | servidor stdio mínimo (subset de ferramentas) |
| Website | `Website/` | site estático original + ponte de runtime |
| Diagnostics/Monitoring | `src/Diagnostics`, `src/Monitoring` | logging/health; monitor central pendente |
| Storage | `src/Storage` | arquivos e fila HTTP (sem VFS) |
| WebAssembly | `src/Core` (contratos) | não compilado para browser |

`Sources/` contém exclusivamente código de terceiros preservado. Nenhum código
proprietário foi colocado nesses diretórios. O executável não incorpora GPL.

Fluxo de inicialização do CLI: `Program.Main` → `ServiceContainer` → serviços →
Kernel → registro de ferramentas → health check → REPL → shutdown.

Fluxo web: `WebApplication` → DI (interfaces + concretos) → auth/rate limit →
registro de ferramentas → endpoints REST.
