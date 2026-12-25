FROM node:20-alpine AS dependencies
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:20-alpine AS runtime
LABEL org.opencontainers.image.source=https://github.com/kauan11-boop/VessieOS \
      org.opencontainers.image.description="Vessie IA: servico de IA (generate/analyze/optimize) do ecossistema VessieOS" \
      org.opencontainers.image.licenses=MIT
ENV NODE_ENV=production \
    PORT=3002 \
    AI_ENABLED=0 \
    NODE_OPTIONS=--max-old-space-size=48
WORKDIR /app
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json index.js ./
RUN mkdir -p /models && chown -R node:node /models /app
USER node
EXPOSE 3002
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3002/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "index.js"]
