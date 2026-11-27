# Runtime local

Projeto: `src/Runtime/VessieOS.Web` (ASP.NET Core, net9.0).

## Segurança
- Binding fixo: `http://127.0.0.1:5087` (não exposto à rede).
- Token em `VESSIE_LOCAL_TOKEN`; se ausente, gerado aleatoriamente e impresso no console.
- Rotas `/api/*` exigem `X-Vessie-Token`; sem token → 401.
- Rate limit fixed-window: 60 req/min, fila de 2.
- CORS restrito a `http://localhost` e `http://127.0.0.1`.
- A ponte web (`Website/JS/integration/runtime-bridge.js`) nunca reporta disponibilidade
  sem resposta HTTP real do runtime.

## Endpoints
| Método | Rota | Descrição |
|---|---|---|
| GET | `/api/tools` | ferramentas registradas |
| POST | `/api/tools/{id}` | executa ferramenta com parâmetros JSON |
| GET | `/api/health` | health checks |
| GET | `/api/system/info` | plataforma, versão do assembly, UTC |
| GET | `/api/mcp/capabilities` | capacidades do servidor MCP |

## Processos
`VessieOS.ProcessManager` usa `UseShellExecute=false`, captura stdout/stderr e atribui
IDs internos sequenciais (que **não** são PIDs do SO). `StopAsync` usa `CloseMainWindow`;
`KillAsync` encerra à força.

## Launcher
`Scripts/publish.ps1` gera `Build/publish/VessieOS.exe` (win-x64, single-file,
framework-dependent — requer .NET 9 runtime). Componentes externos (ASF, SharpEmu)
permanecem separados por projeto e licença.
