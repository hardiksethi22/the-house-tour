# The House Tour

An open-source, config-driven homelab command center built with React, TypeScript, Express, Tailwind CSS, React Flow, and xterm.js.

It unifies multi-host telemetry, SMART & NFS disk health, Docker container monitoring and image upgrade tracking, live container log streaming, interactive architecture topology flows, app insights, remote filesystem browsing, and in-browser SSH terminals inside a Graphite-dark three-pane workspace.

---

## Features

- **Full-Viewport Three-Pane Studio Workspace**:
  - **Left Navigation Rail**: Collapsible workspace navigation (`220px` / `70px` icon dock), Live/Demo mode toggle, Quick Jump (`⌘K`), theme presets (`Graphite`, `Obsidian`, `Warm Carbon`), and rack blueprint shortcut.
  - **Center Fluid Canvas**: Container-query responsive grids (`@container`) that reflow smoothly across desktop, laptop, and mobile screens.
  - **Right Live Inspector**: Collapsible control panel surfacing per-host **CasaOS Consoles**, global **Control Planes** (`Beszel`, `Dozzle`, `Uptime Kuma`, `Portainer`, `WUD`, `ntfy`), live **Pulse & Updates** alerts, top CPU/RAM containers with one-click log tailing, and live **Tailnet Mesh** status (`Direct` vs `DERP` relay).
- **Focused Views**:
  - **Overview**: 4-tile cluster bento telemetry strip (`Compute Avg`, `Memory Pool`, `Local Storage`, `Services Reachable`), radial CPU/RAM/Disk rings + smooth area sparklines per node, direct `SSH` / `Files` / `CasaOS` buttons, and host-filterable Key Services.
  - **Apps**: Category-grouped service launchpad (`Media`, `Photos & Cloud`, `Observability`, `Productivity`, `Network`) with host filtering, search, inline app stats, reachability dots, latency badges, LAN fallback links, and quick container logs.
  - **Flows**: Interactive `@xyflow/react` stack & data-flow canvas with live node state, animated edge traffic, and click-to-inspect side panel (plus an interactive [Goblinmine/homelab-diagram](https://github.com/Goblinmine/homelab-diagram) rack blueprint Easter Egg via `⌘K`, the `Rack` dock button, or triple-clicking the brand icon).
  - **Servers & Disks**: Dedicated tabs for **Storage & Disks** (mountpoint bars, SMART pass/fail status, NFS indicators, click-to-browse mountpoints) and **Containers** (CPU/RAM bars, live WebSocket log streaming, registry / WUD update checks with copyable `docker pull` badges).
  - **Files**: Read-only server filesystem explorer opening at each host's SSH login directory (`~`) over SFTP or local rootfs, supporting file previews (syntax/text/images) and downloads.
  - **Terminals**: Docked bottom log/terminal drawer (which can also expand to full-page mode) supporting multi-tab `xterm.js` SSH sessions and WebSocket container logs.
- **Low-Overhead Smart Polling**:
  - Pauses background host polling automatically when zero browser clients are attached via SSE (`/api/stream`).
  - Uses non-overlapping sequential timers (`setTimeout` after completion) and tiered caches (`smartctl` cached 10m, Docker `/stats` & image digests cached 30s with bounded concurrency, app health/insights cached 20s, Tailscale status cached 30s, Termux SSH probes cached 20s) so low-power ARM/edge nodes stay cool.
- **Instant Demo Mode**:
  - Launch immediately with `HOMELAB_DEMO=true` (or `demoMode: true`) to preview live-updating simulated metrics, logs, files, and an interactive shell without touching real servers.

---

## Quick Start (Local Development)

Requires Node.js `20+` (tested on Node `22`).

```bash
git clone https://github.com/hardiksethi22/the-house-tour.git
cd the-house-tour
npm install
cp config/homelab.example.yaml config/homelab.yaml
HOMELAB_DEMO=true npm run dev
```

Open `http://localhost:5173`.

---

## Production Docker Deployment

Prebuilt multi-arch images (`linux/amd64` & `linux/arm64`) are published automatically to GitHub Container Registry:

```text
ghcr.io/hardiksethi22/the-house-tour:latest
```

### 1. Prepare your host directory

```bash
mkdir -p the-house-tour/config the-house-tour/data
cd the-house-tour
curl -fsSL https://raw.githubusercontent.com/hardiksethi22/the-house-tour/main/docker-compose.yml -o docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/hardiksethi22/the-house-tour/main/config/homelab.example.yaml -o config/homelab.yaml
curl -fsSL https://raw.githubusercontent.com/hardiksethi22/the-house-tour/main/.env.example -o .env
```

### 2. Configure `.env`

Edit `.env`:

```env
PORT=3000
HOMELAB_DEMO=false

# Recommended when exposing SSH / File Explorer:
HOMELAB_TERMINAL_PIN=your-strong-pin

# Host ~/.ssh folder mounted read-only into /app/keys inside the container
HOMELAB_SSH_DIR=/home/ubuntu/.ssh

# Optional API keys referenced by insightConfig.apiKeyEnv in config/homelab.yaml
IMMICH_API_KEY=
JELLYFIN_API_KEY=
RADARR_API_KEY=
SONARR_API_KEY=
PROWLARR_API_KEY=
SEERR_API_KEY=
```

> **Note on `network_mode: host`**: `docker-compose.yml` uses host networking so the container can directly reach Tailscale (`100.64.0.0/10`) and LAN (`192.168.x.x`) services, healthchecks, SSH hosts, and Docker TCP proxies without extra bridge routing rules. Change `PORT` in `.env` if port `3000` is already used on your host (for example `PORT=3003`).

### 3. Pull & start

```bash
docker compose pull
docker compose up -d
docker compose logs -f
```

Verify health:

```bash
curl http://127.0.0.1:${PORT:-3000}/api/health
```

---

## Configuration (`config/homelab.yaml`)

Never commit your real `config/homelab.yaml` or `.env` (both are listed in `.gitignore`). Start from [`config/homelab.example.yaml`](config/homelab.example.yaml).

### Top-level keys

| Key | Purpose |
| --- | --- |
| `demoMode` | `true` to serve simulated telemetry; override anytime with `HOMELAB_DEMO=true/false`. |
| `pollIntervalMs` | Active browser polling cadence in ms (minimum `3000`, default `8000`). Pauses automatically when no tabs are open. |
| `brand` | `{ name, subtitle, defaultBackdrop ('graphite' \| 'obsidian' \| 'warm-charcoal'), showMascots }`. |
| `integrations` | Global UI links (`dozzleUrl`, `beszelUrl`, `uptimeKumaUrl`, `portainerUrl`, `wudUrl`, `ntfyUrl`). Shown in Right Inspector, `⌘K`, and image update checks (`wudUrl`). |
| `servers` | Fleet nodes monitored via local Linux procfs, SSH Linux, or SSH Termux. |
| `apps` | Service cards categorized into `media`, `photos`, `observability`, `productivity`, `network`. |
| `flows` | Declarative architecture topologies rendered on the **Flows** tab. |
| `tailscale` | Optional static peer metadata & route descriptions merged with live `tailscale status --json`. |

### Configuring `servers[]`

Each server defines hardware specs, how metrics/Docker are gathered, SSH connection info, and optional host consoles (`externalLinks.casaosUrl`, etc.):

```yaml
servers:
  - id: cloud-node
    name: oci-arm-ts
    hostname: cloud-control
    role: Cloud Control & Photos
    mascot: cloud-chan           # cloud-chan | home-kun | pocket-bot
    accent: sky                  # sky | peach | mint | lavender | rose | amber
    os: Ubuntu 22.04 LTS
    arch: aarch64
    tailscaleIp: 100.64.0.10
    specs:
      cores: 4
      cpuModel: Neoverse-N1
      memoryGb: 24
      diskGb: 200
    docker:
      mode: socket               # socket | tcp | ssh | none
      socketPath: /var/run/docker.sock
    ssh:
      host: 100.64.0.10
      port: 22
      username: ubuntu
      privateKeyPath: ~/.ssh/id_ed25519
      enabled: true
    metricsMode: local-linux     # local-linux | ssh-linux | ssh-termux
    externalLinks:
      casaosUrl: http://100.64.0.10:8088
      beszelUrl: http://100.64.0.10:8090
      dozzleUrl: http://100.64.0.10:8888
      portainerUrl: https://100.64.0.10:9443
```

- **`metricsMode: local-linux`**: Reads `/host/proc` (or `/proc`) + mounts (`/hostfs` / `/`) on the Linux host running the container.
- **`metricsMode: ssh-linux`**: Connects over SSH using keys from `/app/keys` (or `~/.ssh`) to gather CPU, memory, mounts, `smartctl -H`, and thermal zone data.
- **`metricsMode: ssh-termux`**: Designed for Android phones running Termux SSH (`sshd` on port `8022` by default) + `termux-battery-status`.
- **`docker.mode`**:
  - `socket`: Connects directly to `/var/run/docker.sock`.
  - `tcp`: Connects to Docker TCP / `docker-socket-proxy` (`host` & `port`). If the proxy restricts `/stats`, CPU/RAM automatically fall back to cached SSH stats when `ssh.enabled: true`.
  - `ssh`: Collects `docker ps`, `docker stats`, and `docker image ls` over SSH.

### Configuring `apps[]` & Live App Insights

```yaml
apps:
  - id: immich
    name: Immich
    description: Photo & video AI gallery
    category: photos             # media | photos | observability | productivity | network
    serverId: cloud-node
    containerName: immich-server # Enables container state & live Logs drawer
    url: http://100.64.0.10:2283
    altUrl: http://192.168.1.50:2283
    icon: camera
    accent: peach
    featured: true
    insightConfig:
      type: immich               # See supported types below
      apiKeyEnv: IMMICH_API_KEY
```

Supported `insightConfig.type` adapters: `immich`, `uptime-kuma` (`statusSlug`), `jellyfin`, `qbittorrent` (`username`, `passwordEnv`), `radarr`, `sonarr`, `prowlarr`, `seerr`, `wud`, `beszel`, `nextcloud`, `vaultwarden`, `n8n`, `syncthing`, `dozzle`.

API keys referenced via `apiKeyEnv` can be supplied in `.env` or configured dynamically via the runtime secrets store (`HOMELAB_SECRETS=/app/data/secrets.json`).

---

## SSH Keys, Security & Reverse Proxy

1. **Mounting SSH Keys in Docker**:
   `docker-compose.yml` mounts `${HOMELAB_SSH_DIR:-~/.ssh}:/app/keys:ro`. `server/sshClient.ts` reads `/app/keys/config` and tries private keys found in `/app/keys` (in addition to `~/.ssh`). Ensure your target servers trust the mounted key in their `~/.ssh/authorized_keys`.
2. **Terminal & File Browser PIN**:
   Setting `HOMELAB_TERMINAL_PIN` requires interactive WebSocket SSH (`/ws/ssh`) and remote `/api/files/*` endpoints to present `x-terminal-pin` / PIN verification before connecting or listing directories.
3. **HTTPS over Tailscale with Caddy** (optional):
   If you proxy services behind Caddy using Tailscale MagicDNS TLS certs:

   ```caddyfile
   https://your-host.tailnet.ts.net:13003 {
   	reverse_proxy 127.0.0.1:3003
   }
   ```

---

## Development Scripts

```bash
npm run dev        # Concurrent Express/WebSocket backend + Vite React frontend
npm run typecheck  # Typecheck server and client TypeScript projects
npm test           # Run Vitest unit & WebSocket/HTTP integration suite
npm run build      # Production build to dist/client and dist/server
npm start          # Serve compiled production build
```

---

## License

[MIT](LICENSE)
