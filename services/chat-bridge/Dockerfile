FROM node:20-alpine AS dependencies
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:20-alpine AS runtime
LABEL org.opencontainers.image.source=https://github.com/kauan11-boop/VessieOS \
      org.opencontainers.image.description="VessieChat bridge: relay de chat ao vivo, historico persistente e catalogo da comunidade" \
      org.opencontainers.image.licenses=MIT
ENV NODE_ENV=production PORT=3001 STATE_DIR=/app/state NODE_OPTIONS=--max-old-space-size=96
WORKDIR /app
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json index.js ./
RUN mkdir -p /app/state && chown -R node:node /app
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3001/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "index.js"]
