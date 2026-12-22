# Inventario

## Estado do repositorio

- Branch: main.
- HEAD inicial observado: ff22d28d2c7112924ba669528f0882bb2800a998.
- Existem alteracoes locais preexistentes em Docker, services, fontes, estilos e aplicacoes.
- Nao foram executadas operacoes destrutivas no Git.
- Nenhum push ou commit foi realizado.

## Estrutura principal

- React 19, TypeScript e Vite.
- Shell em `src/App.tsx`, componentes em `src/components/` e aplicativos em `src/apps/`.
- Modulos de sistema em `src/os/`.
- Estilos principais em `src/styles.css` e portados em `src/styles/ported/`.
- Tema Windows 10 em `src/styles/ported/win10-theme.css`.
- Runtime WebAssembly em `Web Assembly/`.
- Workflows em `.github/workflows/`.
- Deploy Docker/nginx em `Dockerfile`, `docker-compose.yml` e `nginx.conf`.

## Implementacao visual existente

- Modo escuro padrao em `src/App.tsx`.
- Troca de `document.documentElement.dataset.theme`.
- Tema claro alternativo no arquivo Windows 10.
- Taskbar com posicoes configuraveis.
- Menu Iniciar com estrutura de fixados, pesquisa e recomendados.

## Validacao executada

- `npm run typecheck`: OK.
- `npm test`: OK.
- `npm run build`: OK.
- Previa local em 1280x720: boot, login, Desktop e Menu Iniciar executados.
