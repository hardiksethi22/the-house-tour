# Architecture

The House Tour is one Node.js process that serves a React single-page app and a JSON/streaming
API. It collects telemetry from your infrastructure over SSH, the Docker API, Tailscale and HTTP,
then pushes snapshots to the browser. There is no database, no message broker and no background
worker. State lives in memory, plus a few JSON files in `data/`.

This document describes the code as it is. Security boundaries are covered in depth in
[docs/threat-model.md](docs/threat-model.md); configuration in
[docs/configuration.md](docs/configuration.md).

- [Repository layout](#repository-layout)
- [System overview](#system-overview)
- [Request pipeline and authentication](#request-pipeline-and-authentication)
- [Telemetry: polling and the live stream](#telemetry-polling-and-the-live-stream)
- [Infrastructure adapters](#infrastructure-adapters)
- [Tailmesh](#tailmesh)
- [Security Audit](#security-audit)
- [Interactive channels: terminals and logs](#interactive-channels-terminals-and-logs)
- [Configuration lifecycle](#configuration-lifecycle)
- [Client](#client)
- [Failure isolation](#failure-isolation)
- [Invariants](#invariants)
- [Build and packaging](#build-and-packaging)

## Repository layout

| Path | Contents |
| --- | --- |
| `server/index.ts` | Express app factory (`createAppRuntime`), middleware, REST routes, startup and graceful shutdown. |
| `server/routes/` | Route modules for the Security Audit and Tailmesh. |
| `server/collectors.ts` | `TelemetryService` (polling, snapshot coalescing) and `collectLiveOverview`, which assembles the `OverviewPayload`. Re-exports the public API of the modules below, so callers import from `collectors.js`. |
| `server/collectors/hostCollector.ts` | Per-host live collection: containers, host probe, disk/SMART and service-health checks, with their caches. |
| `server/collectors/hostProbe.ts` | Host probe shell scripts and pure parsers (CPU, memory, disks, battery, Android edge and Linux service health). |
| `server/collectors/docker.ts` | Docker client with connect/request timeouts; container collection over the Docker API or `docker` CLI over SSH; per-container caches. |
| `server/collectors/appHealth.ts` | Service health probes (`http`, `docker`, `ssh-http`, `auto`) and reconciliation with app insights. |
| `server/collectors/tailscaleOverview.ts` | Tailscale peers for the overview (SSH CLI, local CLI, REST API, config fallback), subnet-route filtering, peer cache. |
| `server/collectors/deadline.ts` | Per-host collection deadline and forced-refresh throttle. |
| `server/collectors/tailmesh/` | Tailmesh snapshot, policy parser (ACLs and grants), ping, demo data. |
| `server/collectors/securityAudit/` | Audit runner and checks: firewall, SSH hardening, listeners, Docker, mesh isolation, public exposure, external providers. |
| `server/sshClient.ts` | SSH connection pool, host-key verification, `ProxyJump`, bounded command execution. |
| `server/files.ts` | File browser: local (`/hostfs`) and remote (SFTP, with an exec fallback). |
| `server/wsHandlers.ts` | WebSocket upgrade, `/ws/ssh` terminals and `/ws/logs` log streaming. |
| `server/auth.ts`, `server/httpSecurity.ts`, `server/rateLimit.ts` | Authentication, Host/Origin checks, security headers, rate limiting. |
| `server/schema.ts`, `server/config.ts`, `server/secrets.ts` | Config schema (zod), loading and sanitization; secrets storage. |
| `server/compression.ts`, `server/staticAssets.ts` | gzip for API responses and event streams; precompressed static assets. |
| `server/logger.ts` | Dependency-free leveled logger (`LOG_LEVEL`, `LOG_FORMAT=text\|json`); warnings and errors go to stderr. |
| `server/demoData.ts` | Synthetic data for demo mode. |
| `shared/` | Types and pure helpers used by both server and client (`types.ts`, `tailmesh.ts`, `audit.ts`, `autoApps.ts`, `url.ts`). |
| `client/src/App.tsx` | Application shell: data loading, live stream, navigation, top-level state. |
| `client/src/app/navigation.ts` | Page ids, hash routing and page titles. |
| `client/src/components/` | Views (Overview, Apps, Flows, Tailmesh, Security Audit, Servers & Disks, Files, Terminals), drawers and widgets. |
| `client/src/utils/` | Formatting, health derivation, Privacy Mode, static demo, URL helpers. |
| `tests/` | Vitest unit and integration tests. |
| `e2e/` | Playwright journeys and axe accessibility checks against a demo server. |
| `scripts/` | Build helpers, password hashing, benchmarks, CI smoke test, release notes. |

The server has seven runtime dependencies: `express`, `ws`, `ssh2`, `dockerode`, `js-yaml`,
`zod` and `bcryptjs`. React, React Flow, xterm.js and Tailwind are bundled into the client at
build time.

## System overview

```mermaid
flowchart TB
  subgraph Browser
    SPA["React SPA (App.tsx)"]
  end

  subgraph Server["Node.js process"]
    MW["Middleware<br/>headers · Host/Origin · JSON · gzip · auth"]
    REST["REST routes<br/>/api/*"]
    SSE["Event streams<br/>/api/stream · /api/tailmesh/stream"]
    WS["WebSockets<br/>/ws/ssh · /ws/logs"]
    TEL["TelemetryService<br/>(latest snapshot + listeners)"]
    TM["Tailmesh collector"]
    AUD["Audit runner"]
    FILES["File browser"]
    DEMO["Demo data"]
  end

  subgraph Adapters
    SSH["sshClient<br/>pooled ssh2"]
    DOCK["dockerode<br/>socket / tcp"]
    HTTP["httpProbe<br/>bounded fetch"]
    TSCLI["tailscale CLI<br/>(local or over SSH)"]
  end

  subgraph Infra["Your infrastructure"]
    HOSTS["Hosts"]
    DAEMON["Docker daemons / socket proxy"]
    SVC["Services, Beszel, AdGuard, Syncthing, WUD"]
    TSAPI["api.tailscale.com"]
  end

  SPA -- "fetch JSON" --> MW --> REST
  SPA -- "EventSource" --> MW --> SSE
  SPA -- "WebSocket" --> WS
  REST --> TEL & TM & AUD & FILES
  SSE --> TEL & TM
  WS --> SSH & DOCK
  TEL --> SSH & DOCK & HTTP & TSCLI
  TEL -. "demo mode" .-> DEMO
  TM --> TSCLI & HTTP
  AUD --> SSH & DOCK & HTTP
  FILES --> SSH
  SSH --> HOSTS
  DOCK --> DAEMON
  HTTP --> SVC & TSAPI
  TSCLI --> HOSTS
```

## Request pipeline and authentication

Middleware runs in this order (`createAppRuntime` in [server/index.ts](server/index.ts)):

```mermaid
flowchart LR
  R["Request"] --> H["securityHeaders<br/>CSP, frame, nosniff"]
  H --> HOST{"Host allowed?"}
  HOST -- no --> F403["403 Forbidden Host header"]
  HOST -- yes --> ORI{"Non-GET:<br/>Origin allowed?"}
  ORI -- no --> O403["403 Forbidden Origin header"]
  ORI -- yes --> JSON["express.json<br/>≤ 100 kB"]
  JSON --> GZ["gzip (/api, ≥ 2 kB)"]
  GZ --> PUB{"/api/health or<br/>/api/auth/*?"}
  PUB -- yes --> HANDLER["Route handler"]
  PUB -- no --> AUTH{"Authenticated?"}
  AUTH -- no --> U401["401"]
  AUTH -- yes --> HANDLER
  HANDLER --> ERR["JSON 404 / JSON error handler"]
```

WebSocket upgrades are handled outside Express (`attachWebSockets` in
[server/wsHandlers.ts](server/wsHandlers.ts)). They apply the path allowlist, Origin and auth
checks, then the read-only and PIN rate-limit checks, before the socket is accepted.

`evaluateRequestAuth` ([server/auth.ts](server/auth.ts)) resolves one of three modes:

| Mode | Selected when | A request is authenticated when |
| --- | --- | --- |
| `proxy` | `TRUST_PROXY_AUTH=true` | It comes from `TRUSTED_PROXY_IPS` and carries `Tailscale-User-Login`, `Remote-User` or `X-Forwarded-User`. A valid session cookie is also accepted. |
| `password` | `ADMIN_PASSWORD_HASH` is set | It carries a valid HMAC-signed session cookie from `POST /api/auth/login`. |
| `none` | Neither | Always. Live mode allows this only on a loopback bind. |

## Telemetry: polling and the live stream

`TelemetryService` ([server/collectors.ts](server/collectors.ts)) owns the latest
`OverviewPayload`. It polls **only while at least one client is subscribed**, so an idle
dashboard does no collection.

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as /api/stream (SSE)
  participant T as TelemetryService
  participant C as collectLiveOverview
  participant I as Hosts / Docker / Tailscale / HTTP

  B->>S: GET /api/stream (EventSource)
  S->>T: subscribe(listener)
  T-->>S: latest snapshot (if any)
  S-->>B: data: {...}
  loop every pollIntervalMs (default 15 s, 3–60 s)
    T->>C: collect (one in flight at a time)
    C->>I: per host, in parallel, each with a 25 s deadline
    I-->>C: results or errors
    C-->>T: OverviewPayload (newer snapshots win)
    T-->>S: listener(payload)
    S-->>B: data: {...} (gzip, flushed per event)
  end
  B--xS: tab closed
  S->>T: unsubscribe; polling stops with the last listener
```

- `GET /api/overview` returns the latest snapshot, or collects one on demand. The client uses it
  for the first paint and for forced refreshes.
- A sequence number ensures that a slow, older collection never overwrites a newer snapshot.
- Service health probes and integration snapshots are cached for 20 s, so a short poll interval
  does not multiply HTTP probes.
- A separate watcher refreshes Tailscale peer state between polls and pushes a snapshot only when
  the peer signature changes.
- The client reconnects the stream with exponential backoff (2 s to 30 s) and shows a freshness
  indicator. It closes the stream 5 s after the tab is hidden, which stops polling when nobody
  is watching, and reconnects as soon as the tab is visible again.

## Infrastructure adapters

| Adapter | Implementation | Used for | Limits |
| --- | --- | --- | --- |
| SSH | `ssh2` via [server/sshClient.ts](server/sshClient.ts). One pooled connection per host, closed after 90 s idle. Strict `known_hosts` verification, `ProxyJump` support, keys from env, config or `/app/keys`, and the SSH agent. | Host metrics (one probe script per poll), Docker over SSH, Tailscale status, audit commands, terminals, files, logs fallback | 4–5.5 s connect timeout; per-command deadlines; stdout ≤ 36 MB, stderr ≤ 64 kB |
| Docker API | `dockerode` over a Unix socket or `tcp://` (the socket proxy) | Container list and stats; image digests; log streaming | Stats: 4 at a time, 2.2 s timeout each |
| Docker over SSH | `docker ps`, `docker stats` and `docker logs` through the SSH adapter | Hosts without a reachable Docker API | Cached per host between polls |
| Tailscale | `tailscale status --json` locally (`execFile`) or over SSH; the Tailscale API for devices and the policy file | Peer list, online state, relay or direct path, Tailmesh policy | 2.5 s local CLI timeout |
| HTTP | [server/httpProbe.ts](server/httpProbe.ts): bounded `fetch` with timeouts | Service health, Beszel metrics, AdGuard, Syncthing, WUD, registry update checks | Response bodies ≤ 512 kB |
| Local host | `/host/proc` and `/hostfs`, mounted read-only | Metrics and files for the dashboard host (`metricsMode: local-linux`) | Paths are canonicalized inside the mount root |

## Tailmesh

[server/collectors/tailmesh/collector.ts](server/collectors/tailmesh/collector.ts) builds a
`TailmeshSnapshot`:

1. **Peers:** from the Tailscale CLI (local or over SSH) or the API, merged with configured
   nodes.
2. **Policy:** from a local HuJSON file or the Tailscale API (`policySource`), parsed by
   [policyParser.ts](server/collectors/tailmesh/policyParser.ts). Both ACLs and grants are
   supported, including groups, tags, autogroups and `hosts` aliases.
3. **Reachability matrix:** for every source and destination pair, the cell is `allowed`,
   `denied`, `self` or `unknown`, with the matching rules and ports. If no policy loaded, every
   pair is `unknown`.
4. **Isolation evidence:** results of the Security Audit's isolation probes are attached to
   matching cells, so the UI can show where an observed probe agrees or disagrees with the policy.

The matrix describes **what policy permits**, not observed traffic. Probes are the only observed
signal, and they are labeled as such. `GET /api/tailmesh/stream` re-collects every 3.5–4.5 s while the view is open and pushes
a snapshot only when it changed. `POST /api/tailmesh/ping` runs `tailscale ping` from a chosen
node.

## Security Audit

[server/collectors/securityAudit/runner.ts](server/collectors/securityAudit/runner.ts) runs the
selected checks per node, up to three nodes at a time; every remote command has a timeout. Each check returns
`AuditFinding`s with a severity (`crit`, `warn`, `pass`, `info`), evidence, remediation and a
verification command. An unreachable node produces a single finding for that node without
affecting the others.

Checks are read-only. They cover the firewall (ufw, nftables), SSH daemon hardening
(`sshd -T`), listening sockets (`ss`), Docker configuration, mesh isolation probes, public
exposure probes from the dashboard host, and optional external providers (an OCI CLI or a JSON
report). Results, history and accepted risks are stored as JSON in `AUDIT_DATA_DIR`
(`audit-latest.json`, `audit-history.json`, `audit-acks.json`).

## Interactive channels: terminals and logs

| Channel | Protocol | Behavior |
| --- | --- | --- |
| `/ws/ssh?serverId=…&cols=…&rows=…` | The client sends `{type:'input'}` and `{type:'resize'}`; the server sends `{type:'data'}`, `{type:'status'}` and `{type:'error'}` | Opens a PTY shell through the SSH pool. Sizes are clamped. Closes on idle (`SSH_IDLE_TIMEOUT_MS`), on socket close, or on shell exit. |
| `/ws/logs?serverId=…&container=…&tail=…` | The server sends `{type:'line'}`, `{type:'status'}` and `{type:'error'}` | Streams Docker logs over the API, falling back to `docker logs -f` over SSH. The container name is validated. The stream is destroyed on disconnect. |

Both channels accept messages of up to 256 kB. When the browser stops draining the socket, the
server pauses the SSH channel or log stream (backpressure), and it drops output rather than
buffering more than 16 MB per socket.

In demo mode, both channels are simulated and never open a transport.

## Configuration lifecycle

```mermaid
flowchart TD
  START["Process start"] --> ENV["Load .env (without overriding existing env)"]
  ENV --> RES{"CONFIG_PATH / HOMELAB_CONFIG set?"}
  RES -- yes --> FILE["That file (must exist)"]
  RES -- no --> SEARCH["/app/config/config.yaml → config/config.yaml<br/>→ homelab.yaml → example files"]
  SEARCH --> EX{"Only an example found?"}
  EX -- yes --> DEMO["Force demo mode<br/>(unless DEMO_MODE=false)"]
  EX -- no --> PARSE
  FILE --> PARSE["Parse YAML → zod schema<br/>(aliases: nodes/servers, services/apps)"]
  DEMO --> PARSE
  PARSE -- invalid --> FATAL["Exit 1 with file, YAML path and fix"]
  PARSE -- valid --> SEC["validateStartupSecurity<br/>(bind address vs. auth)"]
  SEC -- refused --> FATAL
  SEC -- ok --> RUN["createAppRuntime → listen"]
  RUN --> SAN["GET /api/config → sanitizeConfig<br/>(no keys, endpoints or credentials)"]
  SECRETS["data/secrets.json (0600)<br/>process env wins"] -. "read on use" .-> RUN
  UI["Settings → POST /api/secrets"] -. "allowlisted keys, atomic write" .-> SECRETS
```

The configuration is read once at startup; edits require a restart. Credentials entered in
Settings take effect without a restart.

## Client

- **Shell and state.** [client/src/App.tsx](client/src/App.tsx) owns the top-level state: config,
  the overview snapshot, stream status, the active view, theme and the poll interval. It passes
  data down as props. There is no global state library. Views own only their local UI state.
  Shell chrome (top bar, mobile bottom navigation, sign-in card) lives in presentational
  components that receive state and callbacks from the shell.
- **Code splitting.** Secondary views (Security Audit, Tailmesh, Flows, Servers & Disks, Files,
  Diagnostics, the hardware blueprint) are loaded with `React.lazy` on first use, which keeps the
  initial JavaScript at about 480 kB uncompressed.
- **Live data.** One `EventSource` for `/api/stream`. Tailmesh opens its own stream only while its
  view is open. Terminals and log viewers open one WebSocket each and close it on unmount.
- **Missing data.** Health and metric helpers ([client/src/utils/health.ts](client/src/utils/health.ts),
  [hostMetrics.ts](client/src/utils/hostMetrics.ts)) distinguish "unavailable" from zero, so a failed
  collection is never shown as 0%. `formatPercent` and `formatGb` give every view the same
  precision whatever the source.
- **Privacy Mode.** [client/src/utils/privacy.tsx](client/src/utils/privacy.tsx) provides a React
  context that redacts addresses, names and identifiers at render time. It is not a security
  boundary; see the [threat model](docs/threat-model.md#privacy-mode).
- **Static demo.** Building with `VITE_STATIC_DEMO=true` (the GitHub Pages build) replaces every
  API call with synthetic data from [client/src/utils/staticDemo.ts](client/src/utils/staticDemo.ts),
  so it runs without a server.
- **Error containment.** An `ErrorBoundary` around the active view keeps one failing view from
  blanking the app. It resets when you switch views.

## Failure isolation

| Failure | Effect |
| --- | --- |
| A host is offline, slow or rejects SSH | That host is marked unavailable with the reason, and its last-seen time is kept. Other hosts are collected normally (per-host 25 s deadline). |
| A Docker endpoint is down or blocks stats | That host's containers are missing, or shown without stats. The SSH fallback is tried where configured. |
| The Tailscale CLI or API fails | Peers fall back to the next source or the configured nodes, with a warning. The policy becomes `unknown`. |
| A service health probe fails | Only that service is shown as down or unknown. |
| An audit check fails | A finding for that node or check reports the error; the run completes. |
| The client loses the stream | The UI shows "reconnecting" and keeps the last data with its age, then reconnects with backoff. |
| An uncaught error in a request handler | A JSON 500 response for that request; the process keeps running. |
| A malformed WebSocket frame | That socket is closed with the protocol status code; the process keeps running. |
| SIGTERM | Polling stops, WebSockets close with 1001, open requests get 1.5 s to finish; the process exits within 5 s. |

## Invariants

- The server never sends credentials, private key paths or Docker endpoints to the browser.
  `/api/config` always goes through `sanitizeConfig`.
- Values from monitored hosts and external APIs are data. They are never interpolated into shell
  commands, and they are rendered as text.
- User-supplied paths reach remote shells only base64-encoded, as positional arguments.
- An unknown policy result is shown as unknown, never as allowed or denied.
- Missing metrics are `undefined`, never `0`.
- Demo mode never opens an SSH, Docker or Tailscale connection.
- Collection stops when no client is connected.

## Build and packaging

- `npm run build` runs three steps: `vite build` for the client into `dist/client`;
  [scripts/precompress.mjs](scripts/precompress.mjs), which writes `.gz` and `.br` copies of the
  static assets; and `tsc` for the server into `dist/server`.
- The [Dockerfile](Dockerfile) is a two-stage build on a digest-pinned `node:22-alpine`. It
  installs production dependencies only, runs as `node` (uid 1000) under `tini`, and has a
  `HEALTHCHECK` on `/api/health`.
- CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) lints, type-checks, tests, builds,
  runs E2E, audits dependencies, scans for secrets, lints workflows, and builds, smoke-tests and
  scans the image. [docker.yml](.github/workflows/docker.yml) publishes multi-arch images to
  GHCR. [release.yml](.github/workflows/release.yml) drafts releases from tags.
