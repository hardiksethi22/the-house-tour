# The House Tour

An open-source, config-driven homelab observability, mesh topology, and security posture command center built with React, TypeScript, Express, Tailwind CSS, React Flow, and xterm.js.

**[Explore the Live Interactive Demo & Guided Tour →](https://hardiksethi22.github.io/the-house-tour/)** *(no backend required — includes simulated cluster metrics, Tailmesh topology, read-only security audit, SSH shell, and `⌘⇧P` Privacy Mode)*

It unifies multi-host telemetry, SMART & NFS disk health, Docker container monitoring and image upgrade tracking, live container log streaming, interactive architecture & Tailscale mesh topology flows, read-only multi-node security posture checks, five-state service health probes, safe remote filesystem browsing, one-click Privacy Mode, and in-browser SSH terminals inside a responsive Liquid Glass command-center workspace.

---

## Screenshots

> `Overview`, `Apps`, `Flows`, `Tailmesh`, and `Servers` are captured directly from a live 3-node Tailscale cluster with built-in **Privacy Mode (`⌘⇧P`)** enabled (automatically masking IPs, hostnames, paths, and brand text). `Security Audit` is captured from the sanitized **Demo Sandbox** with **Privacy Mode (`⌘⇧P`)** enabled.

| Cluster Overview & Node Health | Apps & Zero-Trust Telemetry |
| :---: | :---: |
| ![Cluster Overview](docs/screenshots/overview.png) | ![Apps & Zero-Trust Telemetry](docs/screenshots/apps.png) |

| Interactive Stack & Data Flows | Tailmesh WireGuard Topology & ACLs |
| :---: | :---: |
| ![Topology Flows](docs/screenshots/flows.png) | ![Tailmesh Topology](docs/screenshots/tailmesh.png) |

| Read-Only Security Posture & Audit | Servers, Disks & NFS Health |
| :---: | :---: |
| ![Security Audit](docs/screenshots/audit.png) | ![Servers & Disks](docs/screenshots/servers.png) |

---

## Features

- **Liquid Glass Adaptive Workspace**:
  - **Collapsible Left Navigation Rail**: Compact icon rail (`70px`) or labeled rail (`220px`), Live/Demo indicator, Quick Jump (`⌘K`), theme switcher (**Graphite**, **Obsidian**, **Warm Carbon**, **Frost White**), and Hardware Rack Blueprint shortcut.
  - **Center Fluid Canvas & Contextual Detail Cards**: Container-query responsive grids (`@container`) paired with slide-over detail cards for inspecting hosts, services, Tailmesh peers, and audit findings across desktop and mobile.
- **Five-State Service Health Model**:
  - `healthy` (green): endpoint reachable AND inner telemetry/API payload verified.
  - `basic` (green + subtle `No API` pill): endpoint HTTP/TCP reachable & healthy, optional inner API key not configured.
  - `degraded` (amber pulse): endpoint reachable but returning an API/auth error (e.g. HTTP 401/403) or telemetry timeout.
  - `unreachable` (red): connection refused, timeout, or HTTP `5xx` (with exact reason surfaced in tooltips & slide-over Detail Cards).
  - `offline` (muted gray): parent host offline.
- **Apps & Auto-Discovered Unmapped Containers**:
  - Category-grouped service launchpad (`Media`, `Photos & Cloud`, `Observability`, `Productivity`, `Network`) plus an **Unmapped Containers** drawer that detects running containers not yet declared in `services[]` and generates copy-ready YAML snippets.
- **Interactive Flows & Container Bindings**:
  - Declarative `@xyflow/react` stack topologies where flow nodes can bind directly to live containers (`boundContainerId`) for real-time CPU/RAM badges and one-click log tailing, plus a rack blueprint diagram (`⌘K` -> Hardware Rack Blueprint).
- **Tailmesh Overlay & Policy Matrix (`Tailmesh`)**:
  - Interactive WireGuard mesh topology (`Self`, `Direct`, `DERP` relay, `Offline`), subnet router zones, declarative zero-trust isolation assertions, HuJSON `acls` + `grants` Reachability Matrix, and on-demand peer RTT latency probing (`tailscale ping`).
- **Strictly Read-Only Security Audit (`Security Audit`)**:
  - Non-mutating multi-node posture engine inspecting UFW/IPv6 firewall exposure, OpenSSH `sshd_config.d` first-match-wins precedence, wildcard listeners (`ss -tulnp`), Docker socket exposure, public port probes, cross-node isolation assertions, drift history diffing, and expiring risk acceptance with copyable remediation commands.
- **Safe Filesystem Explorer (`Files`)**:
  - Explicit `7s` backend / `8.5s`–`9s` frontend SFTP/SSH timeouts for hung NFS mounts, actionable root-cause error cards with **Retry**, backend `realpath` traversal guardrails, **2 MB text / 10 MB image preview caps**, and server-side denial of reading or downloading sensitive files (`.env`, private keys, tokens, `*secret*`, or symlinks resolving to them) unless `ALLOW_SENSITIVE_FILE_READ=true`.
- **One-Click Privacy / Screenshot Mode (`⌘⇧P` / `Ctrl+Shift+P`)**:
  - Persists in `localStorage` and deterministically redacts IPv4/IPv6 addresses (to RFC 5737 / RFC 6598 / RFC 3849 synthetic ranges), workspace brand strings, browser `<a href>` hover targets, private `ghcr.io/<owner>` registries, `DERP` region codes, sequential non-server peers (`peer-01..`), hostnames, SSH usernames inside ANSI terminal prompts, paths, and logs across every view—plus a live-shell warning banner when MOTD output may contain unredacted host text.
- **Built-In Demo Mode (`DEMO_MODE=true` or `?demo=1`)**:
  - Zero-dependency mock telemetry, sample logs, simulated shell, and read-only sample filesystem (Works both via Node backend `DEMO_MODE=true` and `?demo=1` static fallback).
- **Security Hardening**:
  - Defaults `HOST=127.0.0.1` and refuses live non-loopback startup without authentication (`TRUST_PROXY_AUTH` or `ADMIN_PASSWORD_HASH`) unless `ALLOW_INSECURE_NO_AUTH=true`. `READ_ONLY=true` is not a substitute for authentication; it disables SSH WebSocket sessions, secret writes, file uploads, and `/api/mode` switching.
  - Proxy header auth (`TRUST_PROXY_AUTH=true`) checks `Tailscale-User-Login` / `Remote-User` / `X-Forwarded-User` strictly from connecting socket IPs in `TRUSTED_PROXY_IPS` (default `127.0.0.1,::1`, never `X-Forwarded-For`), with optional password session auth (`ADMIN_PASSWORD_HASH` via bcrypt/scrypt + signed `HttpOnly` cookie) and per-IP rate limiting (5 failures / 15 min -> HTTP `429` / closed socket) on logins and `HOMELAB_TERMINAL_PIN` checks.
  - Strict WebSocket & non-GET HTTP `Origin` verification matching `Host` including port (or exact `ALLOWED_ORIGINS` URLs), DNS rebinding `Host` restrictions when unauthenticated (`ALLOWED_HOSTS`), strict OpenSSH `known_hosts` host-key verification across direct and `ProxyJump` connections (`HOMELAB_KNOWN_HOSTS` / `SSH_STRICT_HOST_KEY=false`), SSH idle timeouts (`SSH_IDLE_TIMEOUT_MS`), and server-side sensitive-file read blocks (`ALLOW_SENSITIVE_FILE_READ=true`).

---

## Quick Start (Local Development)

Requires Node.js `20+` (tested on Node `22`).

```bash
git clone https://github.com/hardiksethi22/the-house-tour.git
cd the-house-tour
npm install
cp config/config.example.yaml config/config.yaml
DEMO_MODE=true npm run dev
```

Open `http://localhost:5173` (or explore the hosted **[Live Interactive Feature Tour](https://hardiksethi22.github.io/the-house-tour/)** / run `http://localhost:5173/?demo=1&tour=1`).

---

## Production Docker Deployment (Non-Root + Socket Proxy)

Prebuilt multi-arch images (`linux/amd64` & `linux/arm64`) run as non-root user `node` and are published to GitHub Container Registry:

```text
ghcr.io/hardiksethi22/the-house-tour:latest
```

### 1. Prepare your host directory

```bash
mkdir -p the-house-tour/config the-house-tour/data
cd the-house-tour
curl -fsSL https://raw.githubusercontent.com/hardiksethi22/the-house-tour/main/docker-compose.yml -o docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/hardiksethi22/the-house-tour/main/config/config.example.yaml -o config/config.yaml
curl -fsSL https://raw.githubusercontent.com/hardiksethi22/the-house-tour/main/.env.example -o .env
```

### 2. Configure `.env`

```env
HOST=127.0.0.1
PORT=3000
CONFIG_PATH=/app/config/config.yaml
DEMO_MODE=false
READ_ONLY=false

# Bind to a specific Tailscale IP (e.g. HOST=100.x.y.z) or keep HOST=127.0.0.1 behind a reverse proxy.
# Non-loopback live startups require auth:
# ADMIN_PASSWORD_HASH='$2b$10$...' # generate via: npm run hash-password -- "your-password"
# or reverse-proxy ForwardAuth:
# TRUST_PROXY_AUTH=true
# TRUSTED_PROXY_IPS=127.0.0.1,::1

# Host ~/.ssh folder mounted read-only into /app/keys (keys, config, known_hosts)
HOMELAB_SSH_DIR=~/.ssh

# When using the hardened docker-socket-proxy profile:
DOCKER_HOST=tcp://127.0.0.1:2375
```

> **Note on `network_mode: host`**: `docker-compose.yml` uses host networking so the container can directly reach Tailscale (`100.64.0.0/10`) and LAN (`192.168.x.x`) services, SSH hosts, and `127.0.0.1:2375` (`docker-socket-proxy`). Adjust `HOST` and `PORT` in `.env` (for example, `HOST=<tailscale-ip>` with `ADMIN_PASSWORD_HASH`, or `HOST=127.0.0.1` behind Tailscale Serve / Caddy). Ensure remote server fingerprints are present in `~/.ssh/known_hosts` (mounted to `/app/keys/known_hosts`).

### 3. Pull & start

```bash
# With hardened read-only docker-socket-proxy (recommended):
docker compose --profile docker-proxy up -d

# Or standalone (remote SSH/TCP Docker nodes or DEMO_MODE=true):
docker compose up -d
```

Verify health:

```bash
curl http://127.0.0.1:${PORT:-3000}/api/health
```

### 4. Optional: Keep App API Keys Out of `.env` (`HOMELAB_SECRETS` + `sops`/`age`)

Instead of placing API keys in `.env` (which exposes them in `docker inspect` environment variables), set `HOMELAB_SECRETS=/run/the-house-tour/secrets.json` and mount a RAM-backed `tmpfs` directory read-only (`- /run/the-house-tour:/run/the-house-tour:ro`). Encrypt `secrets.enc.json` on disk with `sops` + `age` (root-only key) and decrypt to `/run/the-house-tour/secrets.json` (`0400`) in a `systemd` `Before=docker.service` unit so no plaintext keys rest on disk or in container env vars.

---

## Configuration (`config/config.yaml`)

Never commit your real `config/config.yaml` or `.env` (both are listed in `.gitignore`). Start from [`config/config.example.yaml`](config/config.example.yaml) (backwards-compatible `config/homelab.yaml` / `HOMELAB_CONFIG` configs remain supported).

### Canonical Top-Level Keys

| Key | Purpose |
| --- | --- |
| `demoMode` | `true` for simulated telemetry; overridden by `DEMO_MODE=true/false`. |
| `pollIntervalMs` | Active polling interval in ms (min `3000`, default `8000`). Pauses when zero browsers connect. |
| `app` | `{ title, subtitle, defaultTheme ('graphite' \| 'obsidian' \| 'warm-charcoal' \| 'white'), showMascots }`. |
| `integrations` | Global UI URLs (`dozzleUrl`, `beszelUrl`, `uptimeKumaUrl`, `portainerUrl`, `wudUrl`, `ntfyUrl`). |
| `nodes[]` | Host definitions (`id`, `name`, `host`, `sshUser`, `sshPort`, `os`, `icon`, `mounts[]`, `dockerEndpoint`). |
| `services[]` | App catalog (`id`, `name`, `category`, `nodeId`, `containerName`, `url`, `lanUrl`, `widgetType`, `healthcheck`, `insightConfig`). |
| `flows[]` | Declarative architecture tabs, nodes (`boundContainerId` optional), and edges. |
| `tailscale` | Optional static peer metadata & route descriptions merged with `tailscale status --json`. |

Supported `widgetType` / `insightConfig.type` adapters: `immich`, `uptime-kuma`, `jellyfin`, `qbittorrent`, `radarr`, `sonarr`, `prowlarr`, `seerr`, `wud`, `beszel`, `nextcloud`, `vaultwarden`, `n8n`, `syncthing`, `dozzle`.

---

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address for HTTP & WebSocket server |
| `PORT` | `3000` | HTTP & WebSocket server port |
| `CONFIG_PATH` | `config/config.yaml` | Declarative YAML config path (falls back to `HOMELAB_CONFIG` / `config/homelab.yaml`) |
| `DEMO_MODE` | `false` | Serves simulated cluster telemetry (`HOMELAB_DEMO` also supported) |
| `READ_ONLY` | `false` | Disables SSH WS endpoints, `/api/secrets` writes, `/api/mode`, and mutation UI controls (not a substitute for auth) |
| `TRUST_PROXY_AUTH` | `false` | Fail-closed proxy header auth (`Tailscale-User-Login`, `Remote-User`, `X-Forwarded-User`) |
| `TRUSTED_PROXY_IPS` | `127.0.0.1,::1` | Comma-separated proxy IPs/CIDRs permitted to set proxy auth headers (`none` disables all proxy headers) |
| `ADMIN_PASSWORD_HASH` | unset | Enables login form & signed session cookies (bcrypt `$2b$` or `$scrypt$`, rate limited 5 / 15 min) |
| `ALLOW_INSECURE_NO_AUTH` | `false` | Explicitly opt in to live non-loopback startup without auth (logs a loud warning) |
| `SESSION_SECRET` | derived | Explicit HMAC secret for session cookie signing |
| `ALLOWED_ORIGINS` | unset | Extra allowed exact `Origin` header URLs (`scheme://host[:port]`, comma-separated) for non-GET HTTP & WebSockets |
| `ALLOWED_HOSTS` | unset | Extra allowed `Host` header hostnames when auth is disabled (beyond IP literals and `localhost`) |
| `SSH_STRICT_HOST_KEY` | `true` | Verifies SSH host keys against `known_hosts` on direct and `ProxyJump` connections (`false` disables) |
| `HOMELAB_KNOWN_HOSTS` | unset | Overrides `known_hosts` path (defaults to `/app/keys/known_hosts` or `~/.ssh/known_hosts`) |
| `SSH_IDLE_TIMEOUT_MS` | `900000` | Auto-closes idle interactive SSH WebSocket sessions (15 min default) |
| `HOMELAB_TERMINAL_PIN` | unset | Optional secondary PIN required for SSH & Files endpoints (rate limited 5 / 15 min per IP) |
| `ALLOW_SENSITIVE_FILE_READ` | `false` | Allow `/api/files/read` & `/api/files/download` on sensitive files & symlinks to them (`true` enables) |
| `DOCKER_HOST` | unset | Optional Docker endpoint override (`tcp://127.0.0.1:2375`) for `local-linux` node |
| Inner-app keys (`.env`) | unset | `IMMICH_API_KEY`, `JELLYFIN_API_KEY`, `RADARR_API_KEY`, `SONARR_API_KEY`, `PROWLARR_API_KEY`, `SEERR_API_KEY`, `BESZEL_EMAIL`, `BESZEL_PASSWORD`, `QBIT_USERNAME`, `QBIT_PASSWORD`, `UPTIME_KUMA_SLUG`, `WUD_USERNAME`, `WUD_PASSWORD` |

---

## Development Scripts

```bash
npm run dev            # Concurrent Express/WebSocket backend + Vite React frontend
npm run lint           # ESLint (--max-warnings=0) across server, client, shared, tests
npm run typecheck      # Typecheck server and client TypeScript projects
npm test               # Run Vitest unit & WebSocket/HTTP integration suite
npm run build          # Production build to dist/client and dist/server
npm run hash-password  # Generate bcrypt or --scrypt password hash for ADMIN_PASSWORD_HASH
```

---

## License & Notices

[MIT](LICENSE) · See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for open-source library and visual diagram attributions.
