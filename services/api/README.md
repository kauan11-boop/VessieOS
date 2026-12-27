# VessieOS API — autenticação

A API unificada protege todas as rotas de jobs (`GET /api/jobs`,
`GET /api/jobs/:id` e `POST /api/jobs`) com token. As rotas de health
continuam públicas para healthchecks e orquestração.

## Produção (padrão)

Defina `API_TOKEN` no ambiente antes de iniciar o perfil backend:

```bash
API_TOKEN="gere-um-segredo-aleatorio-forte"
docker compose --profile backend up --build -d
```

A API encerra a inicialização se `NODE_ENV=production` e `API_TOKEN`
estiver ausente. Não coloque o token no frontend, no repositório ou em
variáveis `VITE_*`.

As chamadas autenticadas usam `Authorization: Bearer <API_TOKEN>`.
O cabeçalho legado `X-Api-Token` continua aceito para compatibilidade.

## Desenvolvimento local

Sem token, as rotas de jobs respondem `503` por padrão. Para um ambiente
local isolado, o bypass precisa ser habilitado explicitamente e não funciona
em produção:

```bash
API_NODE_ENV=development API_AUTH_ALLOW_UNAUTHENTICATED_DEV=1 \
  docker compose --profile backend up --build
```

Não use o bypass em hosts acessíveis pela rede. Preferencialmente, use um
token também durante o desenvolvimento.

## Escopo

- `/health` e `/api/health`: públicos, apenas liveness.
- `/api/status`: público, estado agregado dos serviços.
- `/api/jobs` e `/api/jobs/:id`: token obrigatório.
- `POST /api/jobs`: token obrigatório antes de executar qualquer função.

A comparação do token usa comparação de bytes em tempo constante quando os
comprimentos coincidem. CORS não substitui autenticação.
