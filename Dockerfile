# Multi-stage multi-arch build (linux/amd64 & linux/arm64)
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund

COPY tsconfig.server.json tsconfig.client.json ./
COPY shared ./shared
COPY server ./server
COPY client ./client
COPY scripts/precompress.mjs ./scripts/precompress.mjs

RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=127.0.0.1
ENV PORT=3000

# GNU coreutils provides full `df -kP -T -x ...` support for Linux host/NFS volume probes
# iproute2 provides `ss` for live local listening socket security audits
RUN apk add --no-cache coreutils iproute2

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund

COPY --from=builder /app/dist ./dist
COPY config/config.example.yaml ./config/config.example.yaml
COPY config/homelab.example.yaml ./config/homelab.example.yaml

RUN mkdir -p /app/data /app/config && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD sh -c 'H="${HOST:-127.0.0.1}"; if [ "$H" = "0.0.0.0" ] || [ "$H" = "::" ]; then H=127.0.0.1; fi; case "$H" in *:*) H="[$H]" ;; esac; wget -qO- "http://${H}:${PORT:-3000}/api/health" >/dev/null || exit 1'

CMD ["node", "dist/server/server/index.js"]
