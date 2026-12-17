# Baseline Engineering Audit — 2026-12-17

> Outcome of the remediation work, the status of each finding below and the final
> scorecard: [2026-12-17-final-assessment.md](2026-12-17-final-assessment.md).

Scope: full repository at commit `bc84281` (branch `main`), 113 tracked files.
Method: manual source review of every server module, the client shell and
high-traffic components, configuration, Docker assets and workflows; execution
of all supported checks; targeted verification of every finding listed as
**confirmed** below. Items that could not be reproduced or proven from source are
listed separately under *Unverified hypotheses*.

Local environment: macOS, Node v25.9.0, npm 11.12.1, Docker 29.4.2. CI uses
Node 22 (see `.github/workflows/docker.yml`). `trivy`, `gitleaks` and `semgrep`
were not installed locally.

## 1. Baseline check results

| Check | Command | Result |
|---|---|---|
| Install | `npm ci` | ✅ |
| Type check | `npm run typecheck` (client + server tsconfigs) | ✅ 3.6 s — **note: `tests/` is not covered by either tsconfig** |
| Lint | `npm run lint` | ✅ 2.5 s (`@typescript-eslint/no-explicit-any` disabled) |
| Unit/integration tests | `npx vitest run` | ✅ 4 files, 93 tests, 4.6 s |
| Coverage | — | ❌ not configured |
| E2E tests | — | ❌ none exist |
| Production build | `npm run build` | ✅ 4.6 s; single JS chunk **1,214.75 kB (333.75 kB gzip)**, CSS 112.73 kB (19.35 kB gzip); Vite >500 kB warning |
| Dependency audit | `npm audit` | ❌ 5 advisories: 2 critical + 2 moderate in dev-only `vitest@3.2.x` chain, 1 moderate `uuid` via `dockerode` (runtime) |
| Container build | `docker build` | not run at baseline (run in Milestone E) |
| Secret / container scanning | — | ❌ not configured in CI |

## 2. Architecture summary

```
client/ (React 19 + Vite + Tailwind 4, single SPA, Liquid Glass UI)
  └─ fetch /api/*  ·  EventSource /api/stream  ·  WebSocket /ws/ssh, /ws/logs
server/ (Express 5 + ws, single Node process)
  index.ts        createAppRuntime(): Host/Origin guard → JSON → auth gate → routes → static
  auth.ts         none | proxy | password; HMAC stateless sessions; READ_ONLY; PIN
  collectors.ts   TelemetryService (poll, SWR cache, SSE fan-out) + host/docker/tailscale/app probes
  sshClient.ts    pooled ssh2 clients, ProxyJump, strict known_hosts
  files.ts        local-fs (realpath) and remote SFTP/exec file explorer
  wsHandlers.ts   SSH terminal + container log streams
  routes/         tailmesh (topology/policy/ping) and audit (security audit engine)
shared/           types and helpers shared by client and server
```

Strengths:

* Clear `client / server / shared` split with a single typed payload (`shared/types.ts`).
* Config is validated by zod (`server/schema.ts`) with helpful legacy-key normalisation.
* Recent hardening already landed: loopback default bind, Host/Origin checks,
  trusted-proxy IP allowlist, login/PIN rate limiting, strict SSH host-key
  verification (hashed hosts, `@revoked`), sensitive-file denylist with realpath.
* Failure isolation per host in `collectServerLive` (each host yields an offline
  record instead of throwing), stale-while-revalidate snapshot, pooled SSH.
* Demo mode is fully synthetic (RFC 5737 / CGNAT / `example.ts.net` identifiers).
* Distinctive feature set: Tailmesh topology + policy matrix + Security Audit +
  Privacy Mode in one self-hosted UI.

## 3. Confirmed findings

Severity reflects impact under the documented deployment model (authenticated
or loopback-bound dashboard, admin-controlled `homelab.config.json`, monitored
hosts that may be compromised).

### Security

| ID | Sev | Location | Finding |
|---|---|---|---|
| SEC-1 | High | `server/files.ts` `readLocalRaw` (~462), `readLocalFile` (~380) | Local-fs reads never check `stat.isFile()`. `/dev/zero` reports size 0 so the size cap passes and `fs.promises.readFile` grows until OOM; FIFOs block a libuv thread indefinitely. Any authenticated user (or anyone in `AUTH_MODE=none` on loopback) can crash the server. **Fix:** reject non-regular files for read/download (local + SFTP); bounded reads. **AC:** regression test reading a FIFO / char device returns 4xx without hanging. Complexity: S. |
| SEC-2 | High | `server/httpProbe.ts:188`, `server/appInsights.ts:26-49` | The self-signed TLS fallback (`rejectUnauthorized:false`) is gated by `isPrivateOrTailnetHost(host) \|\| Boolean(code)`; any TLS error with a code bypasses the private-host restriction. `fetchJsonWithTimeout` sends API keys (`X-API-Key`, `Authorization`) through this path, so a network attacker presenting any certificate can capture integration credentials. **Fix:** fall back only when the target resolves to a private/tailnet address (pin the resolved IP) or when no credential headers are sent. **AC:** unit tests for the decision function. Complexity: S. |
| SEC-3 | Medium | `server/sshClient.ts` `runExecOnPooledEntry` (~1010-1070) | Remote stdout/stderr are accumulated without limit. A compromised monitored host can stream unbounded output and exhaust dashboard memory. **Fix:** byte cap with truncation error. Complexity: S. |
| SEC-4 | Medium | `server/wsHandlers.ts` (~95-320) | (a) close listeners are attached only after `await openSshShell` / exec stream open, so a client disconnecting during connect leaks an SSH channel; (b) `WebSocketServer` uses the 100 MiB default `maxPayload`; (c) `resize` cols/rows are unvalidated; (d) no output backpressure. **Fix:** register close first + abort after open, small `maxPayload`, clamp resize, pause on `bufferedAmount`. Complexity: M. |
| SEC-5 | Medium | `server/index.ts` | No anti-framing / security headers (`X-Frame-Options`, CSP `frame-ancestors`, `nosniff`, `Referrer-Policy`) and `X-Powered-By` is exposed. With proxy auth the UI (terminal, file upload) can be click-jacked. **Fix:** header middleware. Complexity: S. |
| SEC-6 | Medium | `server/files.ts` (~38-50) | Sensitive-file denylist misses `/etc/ssh/ssh_host_*_key`, `.aws/credentials`, `.git-credentials`, `.netrc`, `.pgpass`, `.htpasswd`, `.kube/config`, `.docker/config.json`, `tailscaled.state`, `/proc/*/environ`. README documents this as a guarantee. **Fix:** extend patterns + tests. Complexity: S. |
| SEC-7 | Medium | `server/schema.ts` (~145-149, 279-285), `client/src/utils/privacy.tsx` (~85-91) | App / integration URLs accept any string and are rendered as raw `href`; `javascript:` URLs become stored XSS. Config is admin-controlled, so this is defence in depth (config file → script execution in every viewer). **Fix:** http(s)-only schema refinement + client `safeHref`. Complexity: S. |
| SEC-8 | Medium | `server/diagnostics.ts:84-88` | DNS diagnostic interpolates `domain` (derived from Tailscale peer `dnsName`) and `dnsServerIp` into a shell command. Tailscale normalises machine names so exploitation is unlikely, but the value is infrastructure-provided. **Fix:** validate with `HOSTNAME_RE` / `net.isIP` and skip otherwise. Complexity: S. |
| SEC-9 | Low | `server/index.ts` `/api/secrets`, `/api/diagnostics/run`, `/api/poll-interval` | Bodies are cast, not validated: non-string secret values throw → 500; unknown `serverId` silently runs all diagnostics; `poll-interval` is not READ_ONLY-gated. **Fix:** zod schemas, READ_ONLY gate. Complexity: S. |
| SEC-10 | Low | `server/index.ts`, `server/routes/*.ts` | 500 responses return raw `err.message` (may include internal paths, hostnames, stderr). **Fix:** log detail server-side, return a bounded message. Complexity: S. |
| SEC-11 | Low | `server/auth.ts` `isAllowedHost` (~380) | `ALLOWED_HOSTS` is ignored unless `AUTH_MODE=none`. Operators who set it expect it to be enforced. **Fix:** enforce whenever set. Complexity: S. |
| SEC-12 | Low | `server/secrets.ts`, `server/collectors/securityAudit/runner.ts` | Non-atomic writes; secret file mode only applied on create. Crash mid-write corrupts the store. **Fix:** temp file + `rename`, `chmod 600`. Complexity: S. |
| SEC-13 | Low | `server/routes/tailmesh.ts:210-236` | `ping-all` has no in-flight lock; repeated calls fan out N pings each. **Fix:** single-flight + cooldown. Complexity: S. |
| SEC-14 | Info | `docker-compose.yml` | `socket-proxy:latest` unpinned; `CONTAINERS=1` allows `inspect`, which exposes container env vars to the dashboard; compose lacks `no-new-privileges` / `cap_drop`. Document + harden. |

### Correctness / reliability

| ID | Sev | Location | Finding |
|---|---|---|---|
| REL-1 | High | `server/collectors.ts:521-560, 605` | Dockerode clients are created without `timeout`. A TCP Docker host that is offline on the tailnet (SYNs dropped) stalls `listContainers` for the OS connect timeout (~2 min). `collectLiveOverview` awaits all hosts with `Promise.all` and polls are deduplicated on the in-flight task, so **one offline TCP Docker host freezes telemetry for every host**. **Fix:** client timeout + per-host deadline. **AC:** test with a never-responding TCP server. Complexity: S. |
| REL-2 | Medium | `server/collectors.ts:2448-2468`, `server/index.ts` `/api/overview?refresh=1` | Forced refreshes bypass in-flight dedup; each request starts a full SSH/Docker sweep (amplification). **Fix:** coalesce forced refreshes. Complexity: S. |
| REL-3 | Medium | `client/src/App.tsx:1320-1336` | No `onerror` on `EventSource`. A non-200 response (proxy 502 during restart, 401 after session expiry) puts it in `CLOSED` permanently; live updates stop silently. **Fix:** reconnect with backoff. Complexity: S. |
| REL-4 | Medium | `client/src/main.tsx` | No React error boundary; any render exception blanks the whole UI. Complexity: S. |
| REL-5 | Medium | `server/index.ts` shutdown (~600-632) | Graceful shutdown leaves SSE/WS connections open, `server.close()` never completes, process force-exits after 2 s with code 0. Complexity: S. |
| REL-6 | Medium | `server/collectors/tailmesh/policyParser.ts:576-620` | Grants with `srcPosture` are rendered as unconditional access; IPv6 CIDRs never match. UI presents uncertain policy interpretation as fact. **Fix:** mark posture-gated access as conditional, IPv6 CIDR matching. Complexity: M. |
| REL-7 | Low | `server/files.ts` SFTP fallback (~983, 1081, 1140, 1196) | Fallback to exec triggers on any message containing "sftp", including timeouts — doubles latency and can re-run uploads. Complexity: S. |
| REL-8 | Low | `server/collectors.ts:51-85`, `server/collectors/tailmesh/pingState.ts` | Module-level maps keyed by container/peer ID are never pruned (slow growth with container churn). Complexity: S. |
| REL-9 | Low | `client/src/components/ServersAndDisks.tsx:209-218, 830`, `NetworkSyncWidgets.tsx:417`, `OverviewInsights.tsx:232`, `HostDetailDrawer.tsx:144,153`, `ServerCard.tsx:174` | Missing metrics are displayed as `0` (or can become `NaN`), indistinguishable from real zero utilisation. Complexity: S. |

### Performance

| ID | Sev | Location | Finding |
|---|---|---|---|
| PERF-1 | Medium | `client/src/App.tsx` imports | Single 1.21 MB chunk; `@xyflow/react`, `xterm` and the Tailmesh/Audit views load on first paint even when unused. **Fix:** `React.lazy` for heavy views. |
| PERF-2 | Medium | `client/src/App.tsx:1210-1224, 1375` | Whole tree re-renders on every SSE tick; a 1 s age timer keeps ticking while the tab is hidden. |
| PERF-3 | Low | `server/collectors.ts:774` | SSH container fallback runs `docker inspect` pulling every env var of every container, only to read `PORT`. Also an env-leak surface. |
| PERF-4 | Low | `server/files.ts` `listLocalDirectory` (~320) | Sequential `lstat` per entry, no entry cap — large directories are slow and unbounded. |

### UX / accessibility / privacy

| ID | Sev | Location | Finding |
|---|---|---|---|
| UX-1 | Medium | `WorkspaceDrawer.tsx:389-390, 706-711, 724-726, 795`; `FileExplorer.tsx:219, 370`; `HostDetailDrawer.tsx:79, 194`; `App.tsx:1270` | Privacy Mode gaps: log lines, error messages, container names, file paths, host-detail fields and `document.title` render unredacted. |
| UX-2 | Medium | `client/src/styles/glass.css` | No `prefers-reduced-motion` handling for animations. |
| UX-3 | Medium | `FileExplorer.tsx:604-615`, `ServerCard.tsx:291`, `ServersAndDisks.tsx:804-808`, `WorkspaceDrawer.tsx:522-533` | Icon-only buttons have `title` but no accessible name; placeholder-only inputs (`FileExplorer.tsx:825`, `ServersAndDisks.tsx:663`, `SecurityAuditView.tsx:728`). |

### Deployment / CI / maintainability

| ID | Sev | Location | Finding |
|---|---|---|---|
| OPS-1 | Medium | `Dockerfile` | `npm ci \|\| npm install` silently ignores the lockfile on failure (non-reproducible builds). |
| OPS-2 | Medium | `.github/workflows/docker.yml` | No top-level `permissions` (verify job inherits default token scope), no `concurrency`, no dependency / secret / container scanning; `pages.yml` deploys without running tests. |
| OPS-3 | Medium | `tsconfig.*.json` | `tests/` is not type-checked; type errors in tests go unnoticed. |
| OPS-4 | Low | `package.json` | `vitest@3.2.x` carries 2 critical dev-only advisories (`npm audit`). |
| OPS-5 | Low | repo root | Missing `SECURITY.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `CODE_OF_CONDUCT.md`, issue/PR templates, threat model. |
| OPS-6 | Low | `server/` | Logging is four ad-hoc `console.*` calls; no readiness endpoint, no log levels. |

## 4. Unverified hypotheses

* **DNS rebinding with proxy auth over plain HTTP.** Depends on proxy routing
  behaviour (Tailscale Serve routes by its own hostname). Mitigated by SEC-11.
* **Session secret fallback.** When `SESSION_SECRET` is unset the HMAC key is
  derived from `ADMIN_PASSWORD_HASH`, readable by anyone with `docker inspect`.
  This requires host access that already implies compromise; documented rather
  than changed (changing it invalidates sessions on every restart).
* **Memory growth over days of uptime.** No long-running soak test was performed.
* **Real-infrastructure behaviour** of SSH/Tailscale/Docker adapters could only
  be exercised with mocks and demo data.

## 5. Baseline score (before changes)

| Category | Weight | Score | Evidence |
|---|---:|---:|---|
| Security & trust boundaries | 20% | 6.0 | Solid auth/host-key/denylist foundation; SEC-1, SEC-2 (High) open; no headers; no SECURITY.md or scanning |
| Architecture & maintainability | 15% | 6.0 | Clean layering and zod config; 2.5k-line `collectors.ts`, 1.6k-line `App.tsx`; tests untyped |
| Testing & regression protection | 15% | 5.0 | 93 meaningful tests, but no coverage, no WS/files/probe tests, no E2E |
| Reliability & failure handling | 10% | 6.0 | Per-host isolation exists; REL-1 can freeze all telemetry; no SSE recovery; no error boundary |
| UI/UX & accessibility | 10% | 6.5 | Polished, consistent visual language; privacy and a11y gaps; missing-vs-zero ambiguity |
| Performance & efficiency | 10% | 6.0 | Server caching is thoughtful; 1.2 MB bundle; no measurements |
| Deployment & CI/CD | 8% | 5.5 | Non-root image + healthcheck + socket-proxy; non-reproducible install; CI lacks permissions and scanning |
| Documentation & onboarding | 7% | 6.0 | Good README/PRODUCT; no security/contributing/architecture docs |
| Product differentiation | 5% | 7.5 | Tailmesh + policy matrix + audit + privacy mode is unique among homelab dashboards |
| **Weighted** | | **5.9** | |

## 6. Prioritised plan

1. **Milestone B:** SEC-1, SEC-2, REL-1, SEC-3, SEC-4, SEC-5, SEC-6, SEC-7, SEC-8, SEC-9–13 with regression tests.
2. **Milestone C:** REL-2, REL-5, REL-6, REL-7, REL-8, OPS-3, error boundary.
3. **Milestone D:** PERF-1/2 with before/after bundle numbers, synthetic scale benchmark, REL-3, REL-9, UX-1–3.
4. **Milestone E:** OPS-1, OPS-2, OPS-4, OPS-5, OPS-6, compose hardening, container build + demo smoke test.
5. **Milestone F:** full re-validation and final scorecard.
