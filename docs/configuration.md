# Configuration reference

The House Tour is configured with one YAML file plus environment variables. The YAML describes
*what* to show: hosts, services, flows and the Tailscale overlay. Environment variables control
*how* the server runs: bind address, authentication, safety switches and credentials.

The fully commented starting point is [`config/config.example.yaml`](../config/config.example.yaml).
Copy it to `config/config.yaml`, then edit it.

- [Where the file is loaded from](#where-the-file-is-loaded-from)
- [Demo or live mode](#demo-or-live-mode)
- [Top-level keys](#top-level-keys)
- [Hosts: `nodes[]`](#hosts-nodes)
- [Services: `services[]`](#services-services)
- [Flows: `flows[]`](#flows-flows)
- [Tailmesh: `tailscale`](#tailmesh-tailscale)
- [Security Audit: `securityAudit`](#security-audit-securityaudit)
- [Environment variables](#environment-variables)
- [Credentials for service integrations](#credentials-for-service-integrations)
- [Validation errors](#validation-errors)
- [Backward compatibility and migration](#backward-compatibility-and-migration)

## Where the file is loaded from

The first match wins:

1. `CONFIG_PATH`, or the legacy `HOMELAB_CONFIG`. If this is set but the file is missing, startup
   fails; the server never silently falls back.
2. `/app/config/config.yaml` (Docker), then `config/config.yaml`.
3. `/app/config/homelab.yaml`, then `config/homelab.yaml` (legacy names).
4. `config/config.example.yaml`, then `config/homelab.example.yaml`. These example fallbacks
   start in **demo mode** unless `DEMO_MODE=false`, so a fresh checkout never probes the example
   IP addresses.

The configuration is read once at startup. Restart the server after editing it.

## Demo or live mode

`DEMO_MODE` (or the legacy `HOMELAB_DEMO`) set to `true`/`1` or `false`/`0` wins. Otherwise the
`demoMode` key is used. If neither is set, the server runs live, except when it is using an
example fallback file.

Demo mode serves synthetic telemetry generated from your configuration: every node, service
and container name you configure appears with simulated metrics. It never contacts SSH, Docker,
Tailscale or service APIs. All demo addresses come from documentation ranges (RFC 5737, RFC 6598
and RFC 3849).

## Top-level keys

At least one node is required. Everything else is optional.

| Key | Type | Default | Purpose |
| --- | --- | --- | --- |
| `demoMode` | boolean | see above | Serve synthetic telemetry. |
| `pollIntervalMs` | integer | `15000` | Live polling interval. Values below `3000` are raised to `3000`; the in-app control accepts 3–60 s. Polling pauses when no browser is connected. |
| `hostFsPrefix` | string | `/hostfs` behaviour | Container-side prefix of the host root mount, stripped from Disks and Files labels. |
| `app` | object | — | `title`, `subtitle`, `defaultTheme` (`graphite`, `obsidian`, `warm-charcoal`, `white`), `showMascots`. `brand` is accepted as an alias. |
| `integrations` | object | `{}` | Links to companion tools: `dozzleUrl`, `beszelUrl`, `uptimeKumaUrl`, `portainerUrl`, `wudUrl`, `ntfyUrl`, `adguardUrl`, `syncthingUrl`. |
| `nodes` | array | **required** | Hosts. `servers` is accepted as an alias. |
| `services` | array | `[]` | Apps and services. `apps` is accepted as an alias. |
| `flows` | array | `[]` | Architecture diagrams shown on the Flows page. |
| `tailscale` | object | — | Tailmesh overlay, policy source and isolation assertions. |
| `securityAudit` | object | audit enabled | Security Audit checks, per-node overrides and accepted risks. |

Link fields reject `javascript:`, `data:` and `vbscript:` URLs, because they are rendered as
clickable links.

## Hosts: `nodes[]`

| Field | Required | Notes |
| --- | --- | --- |
| `id` | yes | Stable identifier, referenced by services, flows and audit overrides. |
| `name` | yes | Display name. |
| `host` or `tailscaleIp` | one of them | Address used for SSH and probes, usually the Tailscale IP. |
| `hostname`, `role`, `os`, `arch`, `icon`, `accent`, `mascot` | no | Display metadata. `hostname` defaults to `name`. |
| `lanIp` | no | Shown alongside the Tailscale address. |
| `sshUser`, `sshPort` (22), `sshPrivateKeyPath`, `jumpHost` | no | Setting `sshUser` enables SSH metrics, terminals and files for the node. An `ssh:` object (`host`, `port`, `username`, `privateKeyPath`, `jumpHost`, `enabled`) is also accepted. |
| `dockerEndpoint` | no | `tcp://host:2375`, `unix:///var/run/docker.sock`, `ssh` (Docker CLI over SSH) or `none` (the default). A `docker:` object is also accepted. |
| `metricsMode` | no | `ssh-linux`, `ssh-termux` or `local-linux`. Inferred: Termux/Android → `ssh-termux`; SSH configured → `ssh-linux`; otherwise `local-linux` (the machine running the dashboard). |
| `mounts` | no | Mount points to report in Disks, for example `[/, /mnt/media]`. |
| `specs` | no | `cores` (2), `cpuModel`, `memoryGb` (4), `diskGb`, used for capacity context. |
| `externalLinks` | no | Absolute URLs: `consoleUrl` (+ `consoleLabel`, `consoleIcon`), `dozzleUrl`, `beszelUrl`, `portainerUrl`. `casaosUrl` is a legacy alias for `consoleUrl`. |

SSH host keys are verified against `known_hosts`; see
[Operations › SSH](operations.md#ssh-access).

## Services: `services[]`

| Field | Required | Notes |
| --- | --- | --- |
| `id`, `name` | yes | |
| `nodeId` or `serverId` | one of them | The host the service runs on. |
| `url` | yes | The link opened from the dashboard, also used for HTTP health checks. |
| `category` | no | Lowercase: `media`, `photos`, `observability`, `productivity`, `network`. Defaults to `productivity`. |
| `containerName` | no | Binds the service to a Docker container for status, CPU/RAM and logs. |
| `lanUrl`/`altUrl`, `healthcheck`/`healthUrl` | no | Alternative link and a dedicated health endpoint. |
| `healthCheckStrategy` | no | `auto` (default), `http`, `docker` or `ssh-http` (probe from the host itself, for loopback-only services). |
| `widgetType` or `insightConfig.type` | no | Enables an app-specific insight: `immich`, `uptime-kuma`, `jellyfin`, `qbittorrent`, `radarr`, `sonarr`, `prowlarr`, `seerr`, `wud`, `beszel`, `nextcloud`, `vaultwarden`, `n8n`, `syncthing`, `adguard`, `dozzle`. |
| `description`, `icon`, `accent`, `featured`, `dozzleUrl` | no | Display metadata. |

Prefer `insightConfig.apiKeyEnv` and `passwordEnv`, which name an environment variable or a
secrets-file key, over inline `apiKey` values. The server never sends `insightConfig` credentials
to the browser: `/api/config` keeps only `insightConfig.type`.

Health states are `healthy`, `basic` (reachable, no API key configured), `degraded`,
`unreachable` and `offline` (the parent host is down). The README describes each one.

Running containers that no service references appear under **Unmapped Containers** on the
Apps page, with a ready-to-paste YAML snippet.

## Flows: `flows[]`

Each flow has an `id`, a `label`, an optional `description`, and `nodes` and `edges` arrays.

- **Flow nodes** need `id`, `label`, `kind` (`app`, `server`, `external`, `storage`) and `x`/`y`
  positions. Optional fields: `nodeId`/`serverId`, `appId`, `boundContainerId`/`containerName`
  (live CPU/RAM badge and log tailing), `url`, `icon`, `accent` and `sublabel`.
- **Edges** need `id`, `source` and `target`. Optional fields: `label`, `accent`, `animated` and
  label/step offsets.

## Tailmesh: `tailscale`

Tailmesh works without this block, using `tailscale status --json` from the dashboard host or
from `sourceNodeId`. The block adds context:

| Field | Notes |
| --- | --- |
| `tailnetName` | Display name of the tailnet. Privacy Mode masks it as `example.ts.net`. |
| `sourceNodeId` | Node whose `tailscale status` is used, over SSH. Use a node with full peer visibility when the dashboard host is ACL-restricted. |
| `policySource` | `none` (default), `local-file` (reads `policyPath`, HuJSON) or `tailscale-api` (needs `tailnet` and `TAILSCALE_API_KEY`). |
| `peers`, `routes` | Static metadata merged with live peers, such as roles, LAN IPs and route descriptions. |
| `expectedIsolation[]` | Assertions such as "node A must not reach host B on TCP port 22". Fields: `id`, `name`, `fromNodeId`, `targetHost`, `port`, `expect: allowed \| blocked`. The Security Audit tests them with a TCP connect from `fromNodeId` over SSH. |

The reachability matrix is derived from the policy file. It is an interpretation of `acls` and
`grants`, not an observation of traffic. Tailmesh labels it as such, and you should verify
critical paths with `expectedIsolation`.

## Security Audit: `securityAudit`

The audit is read-only: it runs inspection commands such as `ufw status`, `sshd -T`, `ss -tulnp`
and `docker ps` over SSH and never changes host state.

| Field | Notes |
| --- | --- |
| `enabled` | Set to `false` to hide the audit. |
| `maxHistory` | Number of past runs kept for drift comparison (1–100). |
| `checks` | Toggle `firewall`, `ssh`, `listeners`, `docker`, `meshIsolation`, `publicExposure` and `externalProviders`. |
| `nodeOverrides.<nodeId>` | `ignoreUfwInactive` + `ignoreUfwReason` (filtered upstream, for example by a cloud security list), `publicIp`, `expectedOpenPublicPorts`, `expectedClosedPublicPorts`, `isTermux`, `sshPort`. |
| `acceptedRisks[]` | `findingId`, `reason`, optional `expiresAt` (ISO date). Accepted findings are shown but not counted, and reappear after expiry. |
| `externalProviders` | `oci` (`enabled`, `region`, `compartmentId`) and `jsonReportPath` (import findings from another tool). |

Public exposure checks probe `publicIp` from the dashboard host. A port that is filtered for the
dashboard host may still be open to the internet, so the audit reports what it observed and how,
not a guarantee.

## Environment variables

The server also reads a `.env` file from its working directory. Variables already set in the
process environment take precedence.

### Server and safety

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind address. Non-loopback addresses require authentication; see below. |
| `PORT` | `3000` | HTTP and WebSocket port. |
| `CONFIG_PATH` | see above | Configuration file. `HOMELAB_CONFIG` is the legacy name. |
| `DEMO_MODE` | unset | `true` for synthetic data. `HOMELAB_DEMO` is the legacy name. |
| `READ_ONLY` | `false` | Disables SSH terminals, file uploads, secret writes, mode switching and poll-interval changes. It is **not** a substitute for authentication: telemetry, logs and files remain readable. |
| `AUDIT_DATA_DIR` | `/app/data` if present, else `./data` | Where audit history and accepted risks are stored. |
| `LOG_LEVEL` | `info` | Minimum server log level: `debug`, `info`, `warn` or `error`. `debug` also includes stack traces of logged errors. `warn` and `error` go to stderr, the rest to stdout. |
| `LOG_FORMAT` | `text` | `text` for one human-readable line per entry (`<ISO time> LEVEL message key=value`), or `json` for one JSON object per line (`time`, `level`, `msg` and fields) for log collectors. |

### Authentication and request validation

| Variable | Default | Purpose |
| --- | --- | --- |
| `ADMIN_PASSWORD_HASH` | unset | Enables the login form. Generate it with `npm run hash-password -- 'your-password'` (bcrypt, or `--scrypt`). Sessions use a signed `HttpOnly`, `SameSite=Lax` cookie. Five failures per IP per 15 minutes return HTTP 429. |
| `SESSION_SECRET` | derived from the password hash | Explicit cookie-signing key. Set it if you want to rotate sessions without changing the password. |
| `TRUST_PROXY_AUTH` | `false` | Trust `Tailscale-User-Login`, `Remote-User` or `X-Forwarded-User`, but only from socket addresses in `TRUSTED_PROXY_IPS`. Requests without the header are rejected. |
| `TRUSTED_PROXY_IPS` | `127.0.0.1,::1` | Comma-separated IPs/CIDRs of your reverse proxy. `X-Forwarded-For` is never consulted. |
| `ALLOW_INSECURE_NO_AUTH` | `false` | Explicit opt-in to run live on a non-loopback address with no authentication. Logs a warning on every start. |
| `ALLOWED_ORIGINS` | unset | Extra exact origins (`https://dash.example.com`) accepted for state-changing requests and WebSockets, in addition to the same-origin rule. |
| `ALLOWED_HOSTS` | unset | Hostnames accepted in the `Host` header. Without authentication, only `localhost` and IP literals are accepted unless listed here (DNS-rebinding protection). Once set, it is enforced in every auth mode. |
| `REQUIRE_ORIGIN` | `false` | Reject state-changing HTTP requests (anything other than GET, HEAD and OPTIONS) that carry no `Origin` header. Browsers always send one; this only affects scripts and CLI clients. |
| `REQUIRE_WS_ORIGIN` | `false` | Reject WebSocket upgrades that carry no `Origin` header (non-browser clients). |
| `HOMELAB_TERMINAL_PIN` | unset | Second factor for SSH terminals and file access, rate-limited like logins. |

### SSH, Docker and files

| Variable | Default | Purpose |
| --- | --- | --- |
| `SSH_STRICT_HOST_KEY` | `true` | Verify host keys against `known_hosts` for direct and `ProxyJump` hops. Setting `false` disables verification; do not use it outside a lab. |
| `HOMELAB_KNOWN_HOSTS` | `/app/keys/known_hosts` or `~/.ssh/known_hosts` | Explicit `known_hosts` path. |
| `HOMELAB_SSH_KEY` | unset | Extra private key path, tried before per-node keys and `/app/keys`. |
| `HOMELAB_SSH_PASSPHRASE` | unset | Passphrase for encrypted private keys. |
| `SSH_AUTH_SOCK` | inherited | An SSH agent is used when present. |
| `SSH_IDLE_TIMEOUT_MS` | `900000` | Idle interactive terminals are closed after this long (minimum 5000). |
| `DOCKER_HOST` | unset | Docker endpoint for `local-linux` nodes, for example the socket proxy at `tcp://127.0.0.1:2375`. |
| `ALLOW_SENSITIVE_FILE_READ` | `false` | Permit reading or downloading `.env` files, private keys, token files and symlinks to them. |
| `HOMELAB_SECRETS` | `config/secrets.json` | Credentials file (compose sets `/app/data/secrets.json`). |
| `HOMELAB_SECRETS_OVERRIDE` | `data/secrets.override.json` | Where in-app credential edits go when `HOMELAB_SECRETS` is read-only (for example a SOPS-decrypted tmpfs mount). |

## Credentials for service integrations

Insight adapters read these keys: `IMMICH_API_KEY`, `JELLYFIN_API_KEY`, `RADARR_API_KEY`,
`SONARR_API_KEY`, `PROWLARR_API_KEY`, `SEERR_API_KEY`, `BESZEL_EMAIL`, `BESZEL_PASSWORD`,
`QBIT_USERNAME`, `QBIT_PASSWORD`, `UPTIME_KUMA_SLUG`, `WUD_USERNAME`, `WUD_PASSWORD`,
`TAILSCALE_API_KEY`, `ADGUARD_USERNAME`, `ADGUARD_PASSWORD` and `SYNCTHING_API_KEY`.

Each key is looked up in the process environment first, then in the secrets file. The Settings
dialog can write to the secrets file (atomically, mode `0600`) unless `READ_ONLY=true`. The UI
only ever learns *which* keys are set, never their values. To keep credentials out of
`docker inspect`, put them in the secrets file rather than in environment variables. The README
describes a SOPS/age pattern for this.

## Validation errors

The server validates the whole file at startup and refuses to start with a list of problems.
Each problem names the path inside the YAML. These are real outputs.

Schema problems (up to ten are listed, then `…and N more`):

```text
[homelab-dashboard] Configuration error: Invalid configuration in /app/config/config.yaml:
  - nodes.0: Server/node must define either "tailscaleIp" or "host"
  - services.0.category: Invalid option: expected one of "media"|"photos"|"observability"|"productivity"|"network"
[homelab-dashboard] Configuration reference: https://github.com/hardiksethi22/the-house-tour/blob/main/docs/configuration.md
```

YAML syntax errors, with line and column:

```text
[homelab-dashboard] Configuration error: Invalid YAML in /app/config/config.yaml: bad indentation of a sequence entry (4:4)

 1 | nodes:
 2 |   - id: nas
 3 |     name: nas
 4 |    host: 192.0.2.10
--------^
```

A missing file:

```text
[homelab-dashboard] Configuration error: Config file not found at CONFIG_PATH / HOMELAB_CONFIG: /app/config/config.yaml
```

`nodes.0` means the first entry in `nodes`. In Docker, read these messages with
`docker logs the-house-tour`. Other startup failures, such as a port already in use or an
unauthenticated non-loopback bind, print a one-line explanation and the fix; see
[Troubleshooting](operations.md#troubleshooting).

Not validated today: whether a service's `nodeId` refers to a node that exists. A typo shows the
service without host context. Check that IDs match.

## Backward compatibility and migration

Older configurations keep working. The loader accepts both naming generations:

| Current key | Also accepted |
| --- | --- |
| `nodes` | `servers` |
| `services` | `apps` |
| `nodeId` (service, flow node) | `serverId` |
| `app` | `brand` (`name` → `title`, `defaultBackdrop` → `defaultTheme`) |
| `lanUrl`, `healthcheck` | `altUrl`, `healthUrl` |
| `widgetType` | `insightConfig.type` |
| `boundContainerId` | `containerName` (flow node) |
| `host` + `sshUser` | `tailscaleIp` + `ssh:` object |
| `config/config.yaml`, `CONFIG_PATH`, `DEMO_MODE` | `config/homelab.yaml`, `HOMELAB_CONFIG`, `HOMELAB_DEMO` |

No configuration migration is required for the current release. Release notes in
[CHANGELOG.md](../CHANGELOG.md) will call out any future change that requires one.
