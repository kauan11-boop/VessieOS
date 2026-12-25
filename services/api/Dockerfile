FROM node:20-alpine AS dependencies
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:20-alpine AS runtime
LABEL org.opencontainers.image.source=https://github.com/kauan11-boop/VessieOS \
      org.opencontainers.image.description="VessieOS API gateway: status unificado, jobs executaveis e OpenAPI sobre chat, IA e MCP" \
      org.opencontainers.image.licenses=MIT
ENV NODE_ENV=production PORT=3004 NODE_OPTIONS=--max-old-space-size=64
WORKDIR /app
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json index.js ./
USER node
EXPOSE 3004
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3004/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "index.js"]
