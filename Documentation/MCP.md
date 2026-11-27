# MCP

Servidor atual: `src/MCP/VessieOS.MCP` — transporte stdio, subset JSON-RPC:
`initialize`, `initialized`, `ping`, `tools/list`, `tools/call`.
Protocolo declarado: `2024-11-05`. Capacidades: `tools=true`, `resources=false`, `prompts=false`.

Não integrado: SDK oficial C# (fonte em `Sources/ThirdParty/MCP-csharp-sdk`), transporte HTTP,
os 9 servidores especializados da especificação, schemas de permissão e confirmação de ações
destrutivas. Nenhuma ferramenta é iniciada automaticamente pelo CLI/Web nesta revisão.

Segurança: o loop stdio executa ferramentas registradas sem autenticação própria; deve ser
usado apenas como filho de um processo local confiável.
