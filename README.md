# The House Tour

**Your entire homelab, one command center.**

A self-hosted operations dashboard for distributed infrastructure. It combines host and container
observability, Tailscale network topology, a read-only security audit and secure remote
administration in one config-driven app.

[![Docker image](https://github.com/hardiksethi22/the-house-tour/actions/workflows/docker.yml/badge.svg)](https://github.com/hardiksethi22/the-house-tour/actions/workflows/docker.yml)
[![Static demo](https://github.com/hardiksethi22/the-house-tour/actions/workflows/pages.yml/badge.svg)](https://github.com/hardiksethi22/the-house-tour/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**[Try the live demo →](https://hardiksethi22.github.io/the-house-tour/)** It runs entirely in
your browser with simulated data: no backend, no sign-up, and nothing it shows is real
infrastructure. Press `⌘⇧P` / `Ctrl+Shift+P` there to see Privacy Mode.

![Cluster overview](docs/screenshots/overview.png)

- [What it does](#what-it-does)
- [Why The House Tour](#why-the-house-tour)
- [Quick start](#quick-start)
- [Supported infrastructure](#supported-infrastructure)
- [Configuration](#configuration)
- [Security model](#security-model)
- [Documentation](#documentation)
- [Project status](#project-status)
- [Contributing](#contributing)
- [License](#license)

## What it does

| View | What you get |
| --- | --- |
| **Overview** | Cluster health at a glance: hosts online, services needing attention, CPU, memory and disk per host, data freshness and a triage bar of the issues to look at first. |
| **Apps** | Your services by category, each with a five-state health check, optional app-specific insights (Immich, Jellyfin, the *arr apps, Uptime Kuma and others), and image-update tracking. Running containers that are not in your config appear under **Unmapped Containers** with a ready-to-paste YAML snippet. |
| **Flows** | Interactive diagrams of how your stacks fit together. Nodes bound to containers show live CPU and memory and open their logs in one click. |
| **Tailmesh** | Your tailnet as a live graph: direct and relayed (DERP) connections, subnet routers, offline peers, on-demand `tailscale ping`, and a reachability matrix derived from your ACL policy. |
| **Security Audit** | Read-only checks across hosts: firewall exposure, effective `sshd` settings, wildcard listeners, Docker socket exposure and your own isolation assertions. Each finding has evidence, history and copyable remediation commands. Findings can be acknowledged with an expiry. |
| **Servers & Disks** | Per-host hardware, disk and NFS mount health, and SMART status where it is available. |
| **Jobs** | Scheduled job viewer and manager for systemd timers and user crontabs: trigger, stop, pause, edit, inspect logs, and edit scripts (disabled in `READ_ONLY` mode; PIN-gated when `HOMELAB_TERMINAL_PIN` is set). |
| **Files** | A file browser for configured hosts with previews, downloads and uploads, guarded against path traversal and symlink escapes. Uploads never silently replace an existing file. Sensitive files (`.env`, private keys and tokens) are refused by default. |
| **Terminals** | In-browser SSH sessions to configured hosts, with strict host-key verification, idle timeouts and an optional PIN. |

Across all views:

- **Service health has five states:**
  - `healthy`: reachable, and the app's API answered.
  - `basic`: reachable, with no API key configured.
  - `degraded`: reachable, but the API returned an error or timed out.
  - `unreachable`: connection refused, timed out, or HTTP 5xx; the reason is shown.
  - `offline`: the parent host is down.

  Metrics that could not be collected are shown as unavailable, never as `0`.
- **Privacy Mode** (`⌘⇧P` / `Ctrl+Shift+P`) masks IP addresses, hostnames, tailnet names, users,
  paths and registry owners in every view, in logs and in terminal prompts, so you can share
  screenshots safely.
- **Failures stay local.** An unreachable host, a stopped Docker daemon or an expired API key
  degrades only the cards that depend on it.
- Four themes (Graphite, Obsidian, Warm Carbon, Frost White), a command palette (`⌘K`), a guided
  tour (`?demo=1&tour=1`), and layouts that work from 320 px phones to wide desktops.

<details>
<summary>More screenshots</summary>

Captured at 1440×900 from the built-in demo mode (`DEMO_MODE=true`), so every host, address
and service shown is synthetic.

| Apps | Flows |
| :---: | :---: |
| ![Apps](docs/screenshots/apps.png) | ![Flows](docs/screenshots/flows.png) |

| Tailmesh | Security Audit |
| :---: | :---: |
| ![Tailmesh](docs/screenshots/tailmesh.png) | ![Security Audit](docs/screenshots/audit.png) |

| Servers & Disks | Jobs |
| :---: | :---: |
| ![Servers and disks](docs/screenshots/servers.png) | ![Jobs](docs/screenshots/jobs.png) |

</details>

## Why The House Tour

Homelab tools tend to cover one layer each. Some are launchers (Homepage, Homarr, Dashy), some
manage containers (Portainer), some monitor hosts (Beszel), and some stream logs (Dozzle). The
House Tour does not replace them; it can link to them. What it adds is the connection between
the layers:

- **Network-aware.** Tailscale is a first-class data source, not just a link. You see which
  peers are directly connected or relayed, and what your ACL policy says should be reachable.
  Your own `expectedIsolation` assertions are tested against what is actually reachable.
- **Security posture next to health.** The audit runs read-only commands on your hosts and links
  findings to the host and service they affect. It never changes anything on the host.
- **Administration in context.** Logs, terminals, files and security findings are one click away
  from where you notice a problem. A service card opens its logs, a host's details panel opens
  its terminal, files, disks and findings, Tailmesh peers open their host, terminal and findings,
  and flow nodes open logs and terminals.
- **Privacy built in.** One shortcut makes every view safe to screenshot.
- **One YAML file, no agents.** It uses SSH, the Docker API and the Tailscale CLI you already
  have. There is nothing to install on monitored hosts, no database and no telemetry. It only
  connects to the hosts and services you configure, plus container registries for image-update
  checks and, if you choose it, the Tailscale API.

## Quick start

**Demo in one command** (needs only Docker; synthetic data, contacts no infrastructure):

```bash
docker run --rm -p 127.0.0.1:3000:3000 -e HOST=0.0.0.0 -e DEMO_MODE=true \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  ghcr.io/hardiksethi22/the-house-tour:latest
```

Open <http://127.0.0.1:3000>. The server warns that it is unauthenticated on a non-loopback
address inside the container. That is expected here: the port is published on `127.0.0.1`
only, and in this state the server refuses to switch to live mode.

**Production** runs on Docker Compose on a Linux host in your tailnet:

```bash
mkdir -p the-house-tour/config the-house-tour/data && cd the-house-tour
base=https://raw.githubusercontent.com/hardiksethi22/the-house-tour/main
curl -fsSLO "$base/docker-compose.yml"
curl -fsSL "$base/config/config.example.yaml" -o config/config.yaml
curl -fsSL "$base/.env.example" -o .env
sudo chown 1000:1000 data
# Edit config/config.yaml and .env (DEMO_MODE=false, THT_VERSION, an access method), then:
docker compose --profile docker-proxy up -d
curl -fsS http://127.0.0.1:3000/api/health
```

Read [docs/operations.md](docs/operations.md) before exposing it beyond the host. It covers
access through Tailscale Serve, a reverse proxy with SSO, or the built-in password, plus SSH
`known_hosts`, upgrades and rollback.

**From source** (Node.js 22):

```bash
git clone https://github.com/hardiksethi22/the-house-tour.git && cd the-house-tour
npm ci
DEMO_MODE=true npm run dev     # http://localhost:5173
```

## Supported infrastructure

| Area | Supported |
| --- | --- |
| Monitored hosts | Linux over SSH, Android via Termux over SSH, and the Linux host running the dashboard (read through `/proc` and `/hostfs` mounts). SSH supports `ProxyJump`. |
| Docker | Docker Engine API over TCP (ideally through the included read-only [socket proxy](docker-compose.yml)), a Unix socket, or the `docker` CLI over SSH. Read-only by default when using the socket proxy or `READ_ONLY=true`; optional start/stop/restart actions require SSH or local shell access, respect `READ_ONLY=true` and `HOMELAB_TERMINAL_PIN`, and block self-control of `the-house-tour`. |
| Tailscale | `tailscale status --json` on the dashboard host or on a chosen node over SSH. ACL policy from a local HuJSON file or the Tailscale API (`acls` and `grants`). |
| App insights | Immich, Jellyfin, qBittorrent, Radarr, Sonarr, Prowlarr, Seerr, Uptime Kuma, WUD, Beszel, Nextcloud, Vaultwarden, n8n, Syncthing, AdGuard Home and Dozzle. Any other HTTP service gets basic health checks. |
| Deployment | Container images for `linux/amd64` and `linux/arm64` on GHCR. Compose uses host networking, which requires Docker on Linux. |
| Browsers | Built for current evergreen browsers on desktop and mobile. End-to-end journeys and axe scans run in Chromium (desktop and Pixel 7 viewports), Firefox and WebKit (Safari engine) on every CI run; real-device Safari on iOS is not tested automatically. |

## Configuration

Everything is described in one file, `config/config.yaml`. Credentials stay in `.env` or a
secrets file and never reach the browser.

```yaml
pollIntervalMs: 15000            # default; minimum 3000

nodes:
  - id: nas
    name: home-nas
    host: 100.64.0.20            # usually the Tailscale IP
    sshUser: admin               # enables SSH metrics, terminals and files
    dockerEndpoint: ssh          # Docker CLI over SSH
    mounts: [/, /srv/media]

  - id: vps
    name: cloud-vps
    host: 100.64.0.10
    sshUser: ops
    dockerEndpoint: tcp://127.0.0.1:2375   # local read-only socket proxy
    metricsMode: local-linux               # the dashboard runs on this host

services:
  - id: jellyfin
    name: Jellyfin
    category: media
    nodeId: nas
    containerName: jellyfin
    url: http://100.64.0.20:8096
    widgetType: jellyfin         # reads JELLYFIN_API_KEY

tailscale:
  tailnetName: example.ts.net
  policySource: local-file       # powers the Tailmesh reachability matrix
  policyPath: /app/config/policy.hujson
```

Start from [config/config.example.yaml](config/config.example.yaml). If the file is invalid, the
server refuses to start and names the offending key, for example
`nodes.1.sshPort: Invalid input: expected number, received NaN`. Every key and environment variable is documented in the
[configuration reference](docs/configuration.md).

## Security model

The House Tour is an administration tool: **anyone who can use it can open SSH sessions and
browse files as your configured SSH users.** Treat access to it like SSH access to your hosts.

- **Private by default.** The server binds `127.0.0.1`. It refuses to start in live mode on any
  other address unless authentication is configured: Tailscale or reverse-proxy identity
  headers (`TRUST_PROXY_AUTH`, accepted only from `TRUSTED_PROXY_IPS`), or a password
  (`ADMIN_PASSWORD_HASH`).
- **Defense in depth.**
  - `Host` and `Origin` checks protect against DNS rebinding, cross-site requests and
    cross-site WebSocket hijacking.
  - Logins and PIN checks are rate-limited.
  - SSH host keys are verified strictly.
  - File access is confined, with sensitive files refused.
  - A strict Content Security Policy applies.
  - `READ_ONLY=true` disables terminals, uploads and settings changes, and
    `HOMELAB_TERMINAL_PIN` adds a second factor for terminals and files.
- **Least privilege.** The container runs as a non-root user on a read-only filesystem with all
  capabilities dropped. Docker access goes through a socket proxy that only allows reads.
  Raw access to the Docker socket is equivalent to root, so avoid mounting it directly.
- **Privacy Mode is visual redaction, not access control.** It changes what the screen shows, not
  what the server sends.
- **Demo mode** never opens SSH, Docker or Tailscale connections.

Read the [threat model](docs/threat-model.md) for trust boundaries, assumptions and residual
risks. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## Documentation

| Document | Contents |
| --- | --- |
| [Operations guide](docs/operations.md) | Deployment, access patterns, Docker and SSH setup, upgrades, rollback, troubleshooting |
| [Configuration reference](docs/configuration.md) | Every config key and environment variable, validation errors, migration |
| [Architecture](ARCHITECTURE.md) | Components, data flow, adapters, failure isolation, invariants |
| [Threat model](docs/threat-model.md) | Trust boundaries, privileged operations, threats and controls |
| [Performance](docs/performance.md) | Measured resource usage from 1 to 25 hosts, and the method |
| [Product principles](PRODUCT.md) | Who it is for and what it will and will not become |
| [Security policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) | |

## Project status

The House Tour is **pre-1.0** and is developed by a single maintainer for a real multi-node
homelab.

- Releases will follow [semantic versioning](https://semver.org/), starting with `v0.x`.
- Configuration is kept backward compatible: older key names such as `servers`, `apps` and
  `HOMELAB_CONFIG` still work (see [migration](docs/configuration.md#backward-compatibility-and-migration)).
- Images are tagged `X.Y.Z` and `X.Y` for releases and `sha-<commit>` for every build;
  `latest` follows `main`.
- Automated tests exercise the SSH, Docker and Tailscale adapters against mocks, local fixtures
  and synthetic demo data, not real infrastructure. Reports from real deployments are welcome.
- Known security limitations are listed under
  [residual risks](docs/threat-model.md#residual-risks-and-limitations).

See [CHANGELOG.md](CHANGELOG.md).

## Contributing

Bug reports and focused pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md)
first; it covers setup, the checks CI runs and what fits the project.

## License

[MIT](LICENSE). Third-party attributions are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
