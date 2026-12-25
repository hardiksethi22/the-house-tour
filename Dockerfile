# Multi-stage multi-arch build (linux/amd64 & linux/arm64)
# The base image is pinned by multi-arch index digest for reproducible builds;
# Dependabot (docker ecosystem) proposes digest bumps for security patches.
# Build arch-independent dist/ assets on the native host platform to avoid slow/stalled QEMU emulation.
FROM --platform=$BUILDPLATFORM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tsconfig.server.json tsconfig.client.json ./
COPY shared ./shared
COPY server ./server
COPY client ./client
COPY scripts/precompress.mjs ./scripts/precompress.mjs

RUN npm run build

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=127.0.0.1
ENV PORT=3000

# GNU coreutils provides full `df -kP -T -x ...` support for Linux host/NFS volume probes
# iproute2 provides `ss` for live local listening socket security audits
# tini runs as PID 1: forwards SIGTERM for graceful shutdown and reaps orphaned
# children of the ss/df/ssh helper processes the collectors spawn.
RUN apk upgrade --no-cache && apk add --no-cache coreutils iproute2 tini

COPY package.json package-lock.json ./
# The runtime only needs `node`. Removing the package managers removes their bundled
# dependencies from the final filesystem (they were the only fixable HIGH/CRITICAL
# findings in an image scan); the base layer itself is unchanged, so size is not reduced.
RUN npm ci --omit=dev --no-audit --no-fund \
 && npm cache clean --force \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    /root/.npm

COPY --from=builder /app/dist ./dist
COPY config/config.example.yaml ./config/config.example.yaml
COPY config/homelab.example.yaml ./config/homelab.example.yaml

# Application code stays root-owned so the runtime user cannot modify it; only
# config (legacy default secrets location) and data (secrets, audit history) are writable.
RUN mkdir -p /app/data /app/config && chown -R node:node /app/data /app/config

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD sh -c 'H="${HOST:-127.0.0.1}"; if [ "$H" = "0.0.0.0" ] || [ "$H" = "::" ]; then H=127.0.0.1; fi; case "$H" in *:*) H="[$H]" ;; esac; wget -qO- "http://${H}:${PORT:-3000}/api/health" >/dev/null || exit 1'

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server/server/index.js"]
