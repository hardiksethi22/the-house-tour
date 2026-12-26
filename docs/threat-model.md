# Threat model

This document describes what The House Tour protects, whom it trusts, where the trust boundaries
are and which controls enforce them. It is written from the code, not from intent: every control
links to its implementation or its regression test. Report suspected vulnerabilities as described
in [SECURITY.md](../SECURITY.md).

- [Summary](#summary)
- [Deployment assumptions](#deployment-assumptions)
- [Assets](#assets)
- [Trust boundaries](#trust-boundaries)
- [Privileged operations](#privileged-operations)
- [Threats and controls](#threats-and-controls)
- [Privacy Mode](#privacy-mode)
- [Demo mode isolation](#demo-mode-isolation)
- [Residual risks and limitations](#residual-risks-and-limitations)
- [Regression tests](#regression-tests)

## Summary

The House Tour is a **single-tenant administrative tool**. Anyone who is authenticated to it is
an administrator. It holds SSH keys for your hosts and, depending on how you deploy it, Docker API
access. It offers interactive terminals and a file browser. **A compromise of the dashboard is
equivalent to a compromise of every account it can SSH into.** The design therefore concentrates
on three things:

1. Keeping unauthenticated users out: strict bind defaults, authentication, and Host and Origin
   checks.
2. Treating everything that monitored hosts and external APIs return as untrusted data.
3. Letting operators reduce privilege: read-only mode, a terminal PIN, a read-only Docker socket
   proxy, and least-privilege SSH accounts.

There are no roles or per-user permissions. Privacy Mode is a display filter, not access control.

## Deployment assumptions

The controls below hold only when these assumptions are true. [operations.md](operations.md)
explains how to meet them.

| # | Assumption |
| --- | --- |
| A1 | The dashboard is reachable only over loopback, a tailnet or a LAN you control. It is **not** designed for the public internet; do not expose it with Tailscale Funnel or a public port. |
| A2 | Either authentication is configured (built-in password or a trusted SSO/Tailscale proxy), or the server binds loopback only. The server enforces this at startup in live mode. |
| A3 | If `TRUST_PROXY_AUTH=true`, the proxy listed in `TRUSTED_PROXY_IPS` strips client-supplied identity headers and sets them only after authenticating the user. |
| A4 | The host running the container, its Docker daemon, and the `config/`, `data/` and `~/.ssh` directories are trusted. Anyone who can write to them controls the dashboard. |
| A5 | `known_hosts` entries were verified out of band before first use. |
| A6 | The browser is not compromised; browser extensions can read anything the dashboard displays. |

## Assets

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| SSH private keys and passphrase | `/app/keys` (read-only mount), `HOMELAB_SSH_KEY`, `HOMELAB_SSH_PASSPHRASE` | Shell access to every monitored host. |
| Docker API access | Socket proxy, `DOCKER_HOST`, per-node `dockerEndpoint` | Root-equivalent on that host unless restricted by a proxy. |
| Integration credentials (Tailscale API key, Beszel, AdGuard, Syncthing, …) | Environment or `data/secrets.json` (mode `0600`) | Access to third-party control planes. |
| Admin password hash, session secret, terminal PIN | Environment | Authentication to the dashboard itself. |
| Infrastructure metadata (IPs, hostnames, tailnet names, users, paths, ACLs) | Memory; shown in the UI | Reconnaissance value; personal privacy. |
| Audit history and accepted risks | `data/` | Integrity of the security record. |

## Trust boundaries

```mermaid
flowchart LR
  subgraph Client["Browser (untrusted until authenticated)"]
    UI["React SPA<br/>Privacy Mode = display filter"]
  end

  subgraph Edge["Optional trusted proxy (A3)"]
    P["Tailscale Serve / SSO proxy<br/>sets identity headers"]
  end

  subgraph Server["Dashboard container (trusted, uid 1000, read-only rootfs, cap_drop ALL)"]
    MW["Host check → Origin check (non-GET)<br/>→ auth (/api, /ws) → handlers"]
    T["TelemetryService<br/>(polls only while a client is connected)"]
    S["Secrets: env + data/secrets.json"]
  end

  subgraph Infra["Monitored infrastructure (untrusted data sources)"]
    H["SSH hosts<br/>metrics, audit, terminal, files"]
    D["Docker API<br/>socket proxy / tcp / docker CLI over SSH"]
  end

  subgraph External["External APIs (untrusted responses)"]
    TS["api.tailscale.com"]
    REG["Container registries"]
    INT["Configured service URLs<br/>(Beszel, AdGuard, WUD, health probes)"]
  end

  UI -- "HTTPS or tailnet<br/>REST, SSE, WebSocket" --> P
  UI -. "direct (password mode or loopback)" .-> MW
  P --> MW
  MW --> T
  T -- "ssh2: strict host keys,<br/>timeouts, bounded output" --> H
  T -- "read-only requests" --> D
  T -- "HTTPS, bearer token" --> TS
  T -- "HTTPS, anonymous" --> REG
  T -- "HTTP(S) probes" --> INT
  S -.-> T
```

| Boundary | Direction of trust | Enforced by |
| --- | --- | --- |
| Browser → server | Untrusted until authenticated | `isAllowedHost`, `isAllowedOrigin` ([server/auth.ts](../server/auth.ts)); `/api` auth middleware and WebSocket upgrade checks ([server/index.ts](../server/index.ts), [server/wsHandlers.ts](../server/wsHandlers.ts)) |
| Proxy → server | Trusted only from `TRUSTED_PROXY_IPS` | `evaluateRequestAuth` in [server/auth.ts](../server/auth.ts) |
| Server → SSH host | Host authenticated by key; output untrusted | `hostVerifier` in [server/sshClient.ts](../server/sshClient.ts); output size limits; parsers |
| Server → Docker | Privilege set by the endpoint you configure | Socket proxy (`POST=0` read-only by default); optional stack/container control routes use SSH/local `docker` argv execution, refuse `READ_ONLY=true`, require `HOMELAB_TERMINAL_PIN` when set, and block stopping `the-house-tour` itself |
| Server → external APIs | Responses untrusted | Timeouts, schema validation, size limits |
| Operator → config/data/keys | Fully trusted (A4) | File permissions on the host |

## Privileged operations

Every operation that can change a monitored system, or reveal more than telemetry:

| Operation | Endpoint | Requires | Disabled by |
| --- | --- | --- | --- |
| Interactive SSH terminal | `WS /ws/ssh` | Auth, allowed Origin, PIN if set (rate-limited) | `READ_ONLY=true`; simulated in demo mode |
| Container logs | `WS /ws/logs`, `GET /api/logs/:serverId/:container` | Auth, allowed Origin; container name validated | Simulated in demo mode |
| List, read and download files | `GET /api/files/*` | Auth, PIN if set (rate-limited); sensitive-file denylist | Simulated in demo mode |
| Upload a file | `POST /api/files/upload` | Auth, allowed Origin, PIN if set; 25 MB limit; an existing file is replaced only with `overwrite=1` (symlinks and directories never) | `READ_ONLY=true`, demo mode |
| Control Docker stacks & containers | `POST /api/stacks/control`, `POST /api/containers/control` | Auth, allowed Origin, PIN if set (rate-limited); strict name allowlist; blocks controlling `the-house-tour` unless `ALLOW_SELF_CONTROL=true` | `READ_ONLY=true`; simulated in demo mode |
| Read scheduled jobs, logs & scripts | `GET /api/jobs`, `GET /api/jobs/logs`, `GET /api/jobs/script` | Auth; logs and scripts require PIN if set; script path and unit/cron ID allowlists; sensitive filenames refused | Simulated in demo mode |
| Manage scheduled jobs & scripts | `POST /api/jobs`, `PATCH /api/jobs/:serverId/:cronId`, `PUT /api/jobs/script`, `POST /api/jobs/action` | Auth, allowed Origin, PIN if set (rate-limited); cron/unit/script allowlists; atomic backup writes; `sudo -n systemctl` for timers | `READ_ONLY=true`; simulated in demo mode |
| Store integration credentials | `POST /api/secrets` | Auth, allowed Origin, mutation rate limit; key allowlist | `READ_ONLY=true` |
| Switch demo ⇄ live | `POST /api/mode` | Auth, allowed Origin; live requires auth or loopback | `READ_ONLY=true` |
| Change poll interval | `POST /api/poll-interval` | Auth, allowed Origin; clamped to 3–60 s | `READ_ONLY=true` |
| Run Security Audit, isolation probes | `POST /api/audit/run` | Auth, allowed Origin | Simulated in demo mode |
| Accept or revoke a risk | `POST`/`DELETE /api/audit/ack` | Auth, allowed Origin; finding ID validated | `READ_ONLY=true` |
| Tailscale ping | `POST /api/tailmesh/ping[-all]` | Auth, allowed Origin; target must be an IP literal, source a configured node; per-target rate limit | Simulated in demo mode |

The Security Audit runs a fixed set of read-only commands over SSH. Some of them use `sudo -n`
(`ufw status`, `sshd -T`, `nft list ruleset`, `ss -tulnp`, `smartctl -H`); without passwordless
sudo they report reduced evidence. Container/stack control and scheduled-job mutations are
gated behind `READ_ONLY=true` and `HOMELAB_TERMINAL_PIN` (when configured), and stopping
`the-house-tour` from inside itself is refused unless `ALLOW_SELF_CONTROL=true`.

## Threats and controls

### Browser clients and the HTTP API

| Threat | Control |
| --- | --- |
| Unauthenticated access | Live mode refuses to start on a non-loopback bind without auth (`validateStartupSecurity` in [server/auth.ts](../server/auth.ts)). Every `/api` route except `/api/health` and `/api/auth/*` requires auth, and so do both WebSocket paths. |
| Password guessing | bcrypt or scrypt hashes; 5 failures per IP per 15 minutes → HTTP 429 (`server/rateLimit.ts`). The PIN has its own limiter. |
| Forged identity headers | Proxy headers are honored only from `TRUSTED_PROXY_IPS`. Requests from other peers are treated as unauthenticated. |
| DNS rebinding | `ALLOWED_HOSTS` is enforced in every auth mode once set. Without auth, only loopback names and IP literals are accepted (HTTP 403 `Forbidden Host header`). |
| CSRF | State-changing requests and WebSocket upgrades must carry a same-origin `Origin` or one in `ALLOWED_ORIGINS`. The session cookie is `SameSite=Lax` and `HttpOnly`. `REQUIRE_ORIGIN=true` / `REQUIRE_WS_ORIGIN=true` also reject requests without an `Origin`. There is no CORS: no `Access-Control-Allow-*` headers are sent. |
| XSS from infrastructure metadata | React escapes all rendered text, and the code uses no `dangerouslySetInnerHTML`. A strict CSP (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`) limits the impact of any bypass. Downloads are served with `Content-Disposition: attachment` and a sandboxing CSP. |
| Clickjacking | `frame-ancestors 'none'` and `X-Frame-Options: DENY`. |
| Resource exhaustion | JSON bodies ≤ 100 kB; WebSocket frames ≤ 256 kB with a 16 MB send buffer cap; directory listings ≤ 5,000 entries; previews ≤ 2 MB (text) or 10 MB (images); downloads and uploads ≤ 25 MB; bounded ping-target and rate-limit maps. |
| Information leakage in errors | Unknown `/api` routes return JSON 404s; the final error handler returns a generic message without stack traces. `/api/config` omits SSH settings and key paths, Docker endpoints, service-insight credentials, and policy and report paths (`sanitizeConfig` in [server/config.ts](../server/config.ts)). It does send integration URLs, which the UI links to, and the names of configured secrets, never their values. |

### SSH hosts

| Threat | Control |
| --- | --- |
| Man-in-the-middle | Strict host-key checking against `known_hosts`, including `ProxyJump` hops and `@revoked` markers, using constant-time comparison. Unknown or changed keys abort with the fingerprint and a fix. Disabling it (`SSH_STRICT_HOST_KEY=false`) logs a `[security]` warning at startup. |
| Command injection | Commands are fixed strings. User-supplied paths are base64-encoded and passed as positional arguments (`sh -c '…' _ "$T"`), never interpolated. Container names and node IDs are validated against strict patterns ([server/validation.ts](../server/validation.ts)). Local commands use `execFile` with argument arrays. |
| Hanging or slow hosts | Connection timeouts (4–5.5 s), command deadlines, a 25 s per-host collection deadline, and keepalives. A slow host is shown as unavailable without delaying the others. |
| Output flooding | SSH stdout ≤ 36 MB and stderr ≤ 64 kB per command. Pooled connections close after 90 s idle; idle terminals close after `SSH_IDLE_TIMEOUT_MS` (default 15 min). |
| Over-privileged account | Not enforceable by the app. Use a dedicated account and the sudoers rule in [operations.md](operations.md#ssh-access). Terminals have that account's full rights. |

### Docker

| Threat | Control |
| --- | --- |
| Docker API is root-equivalent | Recommend the read-only `docker-socket-proxy` profile, which refuses `POST` requests. The raw socket mount is commented out in `docker-compose.yml`. |
| Plain-HTTP remote endpoints | `dockerEndpoint: tcp://…` has no TLS support. Use it only over the tailnet or loopback (documented). |
| Secret leakage via `inspect` | Container environment variables are read only to infer a published `PORT` and are never sent to the browser. |

### Remote and local filesystem

| Threat | Control |
| --- | --- |
| Path traversal | Virtual paths are normalized. Local paths must resolve, after `realpath`, inside the host root (`/hostfs` in the container). |
| Symlink escape (local) | Paths are canonicalized with `realpath` and checked against the root. Files are opened with `O_NOFOLLOW`, and the opened descriptor is checked to be a regular file (`fstat`). |
| Devices, FIFOs, sockets | Only regular files can be read or downloaded; FIFOs are opened non-blocking. |
| Sensitive files | Private keys, `.env`, `shadow`, `credentials`, kubeconfigs, `/proc/*/environ`, `tailscaled.state` and names containing `secret` or `token` are refused unless `ALLOW_SENSITIVE_FILE_READ=true`. This is a safety net, not a boundary: the file browser deliberately exposes what the SSH user (or the read-only `/hostfs` mount) can read. |
| Malicious filenames | Upload names are restricted to a single path component without control characters (`sanitizeUploadFilename`). |

### Tailscale and other external APIs

| Threat | Control |
| --- | --- |
| Credential exposure | The Tailscale API key is sent only to `api.tailscale.com` and never to the browser. |
| Malformed or hostile responses | Timeouts and bounded response bodies (512 kB for HTTP probes). Device lists and policies are parsed defensively; a policy that fails to load or parse yields "unknown" for every pair, never "allowed" or "denied", plus a visible warning. |
| Server-side request forgery | Probe and integration URLs come from operator configuration (trusted, A4), not from browser requests. The only browser-supplied target, Tailscale ping, must be an IP literal and is passed as an argument array. |
| Privacy | No telemetry or analytics. Outbound calls go only to services you configure, plus `api.tailscale.com` (if a key is set) and container registries (image update checks). |

### Malicious or compromised monitored hosts

A compromised host can return arbitrary output to every command. It cannot execute code in the
dashboard: output is parsed as data, rendered as text, bounded in size and time-limited. It *can*
send false telemetry or false audit evidence (for example, claim the firewall is active). The
audit therefore presents host-reported data as evidence, not proof. Terminal output goes to
xterm.js, which does not execute what it renders.

### Container runtime

The image runs as uid 1000 under `tini`, with a read-only root filesystem, `cap_drop: [ALL]` and
`no-new-privileges`, and writes only to `/app/data`. CI rebuilds it and scans it with Trivy for
fixable HIGH/CRITICAL vulnerabilities. `network_mode: host` is used so that the container can
reach tailnet addresses; it shares the host's network namespace but gains no capabilities.

### Compression and BREACH

API JSON and event streams are gzip-compressed when the client asks for it. A BREACH-style attack
needs an attacker-controlled value reflected next to a secret in the same compressed response,
plus the ability to observe response sizes and make many authenticated requests. Responses
contain no CSRF tokens or session secrets, and the authenticated attacker would already have the
data, so the risk is not considered practical. See [server/compression.ts](../server/compression.ts).

## Privacy Mode

Privacy Mode is a **display filter for screenshots, screen sharing and demos.** It is **not** an
access-control mechanism.

- It runs entirely in the browser ([client/src/utils/privacy.tsx](../client/src/utils/privacy.tsx))
  and is stored in `localStorage`. The server always sends unredacted data to authenticated users;
  anyone with access can disable it, read network responses or use developer tools.
- When enabled, it replaces IPv4/IPv6 addresses and CIDRs, `*.ts.net` names, configured hostnames
  and node names, usernames in `/home/<user>` and `user@` prompts, email addresses, and cloud
  identifiers (OCI OCIDs, AWS ARNs, GCP project paths) with stable aliases. It applies to cards,
  graphs, tooltips, drawers, the command palette, audit findings, logs and terminal output.
- It is best-effort pattern matching. Arbitrary free-text identifiers (for example, a hostname
  inside a third-party log line that is not in your configuration) can slip through. Review a
  screenshot before you share it.

## Demo mode isolation

Demo mode (`DEMO_MODE=true`, or the toggle) serves synthetic data from
[server/demoData.ts](../server/demoData.ts) and the demo collectors. Terminals, logs, files,
audits and pings are simulated, and uploads are refused. Demo data uses fictional names and documentation
(RFC 5737), private and CGNAT address ranges, plus well-known public DNS resolvers. Switching to live mode requires auth or a loopback bind,
so a publicly reachable demo cannot be turned against real infrastructure
([scripts/ci/container-smoke.sh](../scripts/ci/container-smoke.sh) checks this). The GitHub
Pages demo is a static build with no server at all.

## Residual risks and limitations

These are accepted or still open.

| Risk | Impact | Mitigation available today |
| --- | --- | --- |
| A single admin role; no per-user authorization | Every authenticated user can open terminals | `READ_ONLY=true`, `HOMELAB_TERMINAL_PIN`, a least-privilege SSH account |
| Remote SFTP reads check the path before opening it (time-of-check/time-of-use) | Someone with write access to the browsed directory on the monitored host could swap in a symlink between the check and the read, bypassing the sensitive-file denylist. They cannot exceed the SSH account's permissions. | The SSH account's permissions are the real boundary; keep that account least-privileged |
| `X-Forwarded-Proto: https` sets the cookie `Secure` flag | A client can only weaken its own cookie | Terminate TLS in front of the app |
| Plain-HTTP `tcp://` Docker endpoints | Traffic readable on the path | Use the tailnet (WireGuard-encrypted) |
| Host-reported audit evidence can be forged by a compromised host | False reassurance | Treat the audit as one signal; verify critical controls independently |
| Public exposure probes originate from the dashboard host | Results can differ from the open internet | Each finding states this; confirm from an outside network |
| No independent third-party security review | Unknown unknowns | Reports via [SECURITY.md](../SECURITY.md) |

## Regression tests

Security boundaries are covered by automated tests that run in CI (`npm test`):

| Area | Tests |
| --- | --- |
| Host/Origin checks, auth middleware, proxy header trust, rate limiting, startup refusal | [tests/security_hardening.test.ts](../tests/security_hardening.test.ts), [tests/hardening_regressions.test.ts](../tests/hardening_regressions.test.ts), [tests/server.test.ts](../tests/server.test.ts), [tests/startup_errors.test.ts](../tests/startup_errors.test.ts) |
| WebSocket auth, Origin, PIN, malformed frames, payload limits | [tests/security_hardening.test.ts](../tests/security_hardening.test.ts), [tests/hardening_regressions.test.ts](../tests/hardening_regressions.test.ts) |
| SSH and log transports: failure isolation, container-name validation, cleanup | [tests/ws_transports.test.ts](../tests/ws_transports.test.ts) |
| Path traversal, symlink escapes, FIFOs, sensitive files, upload names and no-clobber uploads (local, SFTP and SSH exec) | [tests/local_files.test.ts](../tests/local_files.test.ts), [tests/remote_files.test.ts](../tests/remote_files.test.ts), [tests/hardening_regressions.test.ts](../tests/hardening_regressions.test.ts) |
| SSH host-key verification (unknown, changed, revoked, ProxyJump) | [tests/security_hardening.test.ts](../tests/security_hardening.test.ts) |
| Privacy redaction | [tests/privacy_and_status.test.ts](../tests/privacy_and_status.test.ts) |
| Policy parsing never over-claims | [tests/tailmesh_audit.test.ts](../tests/tailmesh_audit.test.ts), [tests/policy_and_links.test.ts](../tests/policy_and_links.test.ts) |
| Demo cannot switch to live without auth (container) | [scripts/ci/container-smoke.sh](../scripts/ci/container-smoke.sh) |

CI also runs `npm audit`, GitHub dependency review, Gitleaks, actionlint and a Trivy image scan
([ci.yml](../.github/workflows/ci.yml)), plus CodeQL ([codeql.yml](../.github/workflows/codeql.yml)).
