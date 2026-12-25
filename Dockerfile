FROM node:20-alpine AS build

WORKDIR /app

# Sem VITE_BACKEND_URL: a URL do backend é configurada no app Configurações
# do VessieOS (runtime, por usuário) — nada de .env embutido no build.

COPY package.json package-lock.json ./
RUN npm ci --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000 --fetch-timeout=300000

COPY . .
RUN npm run build

FROM nginx:1.27-alpine AS runtime
LABEL org.opencontainers.image.source=https://github.com/kauan11-boop/VessieOS \
      org.opencontainers.image.description="VessieOS: shell web estatico + proxy para chat, IA, MCP e API unificada" \
      org.opencontainers.image.licenses=MIT

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
RUN sed -i 's|pid[[:space:]]*/run/nginx.pid;|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf
USER nginx
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:8080/ || exit 1
ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]
