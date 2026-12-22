# Defeitos confirmados

## EA-2026-01 - Discord usa origem relativa em hospedagem estatica

- Categoria: persistencia/integracao.
- Evidencia anterior: chamadas de `/api/discord/*` nao usavam `backendApiUrl`.
- Status: corrigido nesta rodada anterior por uso de configuracao de backend.
- Validacao: typecheck/build.

## EA-2026-02 - Token OAuth implicit persistido

- Categoria: seguranca.
- Evidencia anterior: callback persistia `VessieOS_Discord_Token` em `localStorage`.
- Status: corrigido removendo persistencia do token e limpando fragmento da URL.
- Validacao: typecheck/build.

## EA-2026-03 - Eventos MCP sem protecao condicionada

- Categoria: seguranca.
- Evidencia anterior: `/events` podia ser servido sem token quando MCP_TOKEN estava configurado.
- Status: corrigido com verificacao de `X-MCP-Token`.
- Validacao: `node --check` do gateway.

## EA-2026-04 - Timeouts React sem cleanup

- Categoria: estabilidade React.
- Evidencia anterior: callbacks temporarios em VessieGPU e BootLogin nao tinham handles cancelaveis.
- Status: corrigido com refs e cleanup.
- Validacao: typecheck/build/testes.

## EA-2026-05 - Teste de tema comparava seletor incorretamente

- Categoria: CI/teste.
- Evidencia: regex nao considerava o `]` do seletor `[data-tbpos="left"]`.
- Status: corrigido.
- Validacao: `npm test` passou.

Nenhum outro defeito novo foi registrado nesta rodada sem evidencia reproduzivel.
