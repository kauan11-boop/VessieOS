# src/hook/plugins — sistema de plugins do VessieOS

Conjunto de ferramentas e registros para liberar/integrar MCPs, APIs,
comandos internos/externos e novos conteúdos ao sistema operacional web.

| Pasta | O que faz |
|---|---|
| `mcp/` | Registro de servidores MCP (HTTP/JSON-RPC): `registerMcpServer`, `listMcpTools`, `callMcpTool`. Persistido em `vessieos_plugins_mcp_v1`. |
| `api/` | Conectores HTTP externos (LM Studio, Steam Store, FreeToGame): `registerApiConnector`, `apiFetchJson`. Persistido em `vessieos_plugins_api_v1`. |
| `commands/` | Comandos internos do SO (abrir apps, alternar Wi-Fi/Bluetooth/etc.): `registerCommand`, `runCommand`, `searchCommands`. |
| `content/` | Provedores de conteúdo (catálogo GAMES, wallpapers, destaques Steam): `registerContentProvider`, `fetchContent`. |
| `runtime/` | `initPlugins(api)` — liga tudo na inicialização (`App.tsx`) e publica `pluginStatus()`. |

A Biblioteca de emulação (PE/Win32/DOS + pasta do jogo) fica em
`Web Assembly/Biblioteca/` — ver `pasta.ts` (`escolherPasta`) e
`engine/execution` (`executePe`).

## Como adicionar

```ts
import { registerCommand } from '../commands';
import { registerApiConnector } from '../api';

registerCommand({ id: 'meu.cmd', label: 'Meu comando', run: ({ api }) => api.openApp('games') });
registerApiConnector({ id: 'minha-api', name: 'Minha API', baseUrl: 'https://api.exemplo.com/v1' });
```
