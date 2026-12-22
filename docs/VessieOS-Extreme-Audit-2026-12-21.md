# VessieOS Extreme Audit - 2026-12-21

## Escopo e método

Esta rodada começou pela Fase Zero, preservando o estado do Git e as alterações locais preexistentes.
O objetivo era uma auditoria ampla do repositório e uma execução de correções baseada em evidência.
Nenhum achado foi criado para alcançar a meta de 600.

## Inventário inicial

- Branch: `main`
- HEAD observado: `ff22d28d2c7112924ba669528f0882bb2800a998`
- Projeto: React 19, Vite, TypeScript.
- Node declarado em `package.json`: `>=20.19`.
- Workflows de CI e Pages presentes em `.github/workflows/`.
- O estado inicial continha modificações locais em vários Dockerfiles, serviços e fontes.

## Baseline

| Verificação | Resultado |
|---|---|
| `npm run typecheck` | OK |
| `npm test` | OK |
| `npm run build` | OK |
| `node --check services/mcp-gateway/index.js` | OK |

Avisos persistentes observados no build:

- imports `node:*` externalizados pelo empacotador em módulos presentes no frontend;
- chunks superiores a 500 KB;
- `retrotick` com aproximadamente 1.27 MB não comprimido.

## Achados confirmados desta rodada

| ID | Área | Evidência | Correção |
|---|---|---|---|
| EA-2026-01 | Integração Discord no Pages | chamadas de `/api/discord/*` não usam configuração externa e falham em hospedagem estática | `DiscordFull.tsx` agora usa `backendApiUrl` |
| EA-2026-02 | Credencial OAuth implícita | callback persistia `VessieOS_Discord_Token` em `localStorage` | token não é persistido e fragmento OAuth é removido da URL |
| EA-2026-03 | Eventos MCP | `/events` não exigia token quando `MCP_TOKEN` estava configurado | rota exige `X-MCP-Token` quando o token do serviço está configurado |
| EA-2026-04 | React/VessieGPU | timeouts de verificação/reinstalação não eram registrados para cleanup | handles cancelados no unmount |
| EA-2026-05 | React/Boot | timeout final do boot não era cancelado no cleanup | handle cancelado no unmount |

Achados adicionais fundados que continuam pendentes de reprodução completa:

- integração Discord permanece indisponível no GitHub Pages sem URL de backend configurada;
- fluxos OAuth implicit podem exigir redesign para autorização code + backend seguro;
- proxies públicos CORS no Game Hub podem vazá-los URLs fornecidas pelo usuário;
- geometria de janelas pode divergir da área útil da taskbar;
- janela mínima pode exceder viewports muito estreitos;
- iframe do Browser pode não apresentar fallback para bloqueios X-Frame/CSP;
- módulo `vfs.ts` foi substituído por `sharedFs.ts` e não possui consumidores encontrados.

## Auditoria visual

Inspeção real no GitHub Pages em 1280x720 confirmou:

- desktop renderiza corretamente;
- Menu Iniciar abre e apresenta fixados/recomendados;
- barra de tarefas e relógio são visíveis;
- a área recomendada ficou parcialmente fora da altura visível na captura e exige validação em tamanhos menores.

Esta inspeção não substitui uma matriz completa em múltiplas resoluções e navegadores.

## Limites desta rodada

- Quantidade efetivamente comprovada: inferior à meta de 600.
- Não foram criados achados fictícios para completar o número.
- Auditoria visual completa, matriz multi-browser, profiling anterior/posterior e validação Docker/Pages em ambiente real continuam pendentes.
- A meta de 600 exigiria varredura, consolidação e rastreabilidade adicionais por 20 especialistas e não foi tratada como caixa de 600 achados brutos.

## Estado final da rodada

- TypeScript: OK.
- Testes: OK.
- Build: OK.
- MCP syntax: OK.
- Correções desta rodada validadas pelo build/teste executado.
- Nenhuma publicação ou push foi realizado.
