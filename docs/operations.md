# Operations guide

This guide covers deploying, securing, upgrading and troubleshooting The House Tour. Key and
environment-variable reference: [configuration.md](configuration.md). Security model and trust
boundaries: [threat-model.md](threat-model.md).

- [Try the demo in five minutes](#try-the-demo-in-five-minutes)
- [Production deployment](#production-deployment)
- [Choosing how users reach the dashboard](#choosing-how-users-reach-the-dashboard)
- [Docker access](#docker-access)
- [SSH access](#ssh-access)
- [Data and persistence](#data-and-persistence)
- [Upgrades and rollback](#upgrades-and-rollback)
- [Health, logs and diagnostics](#health-logs-and-diagnostics)
- [Resource requirements](#resource-requirements)
- [Troubleshooting](#troubleshooting)
- [Release process (maintainers)](#release-process-maintainers)

## Try the demo in five minutes

You only need Docker. The demo uses synthetic data and contacts no infrastructure.

```bash
docker run --rm --name the-house-tour-demo \
  -p 127.0.0.1:3000:3000 -e HOST=0.0.0.0 -e DEMO_MODE=true \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  ghcr.io/hardiksethi22/the-house-tour:latest
```

Open <http://127.0.0.1:3000>. Inside the container the server binds `0.0.0.0` so that Docker
can publish the port. The `-p 127.0.0.1:` prefix keeps the port on your machine only. The server
logs a warning because it is unauthenticated on a non-loopback address. In this state it refuses
to switch to live mode, so the demo cannot be turned against real hosts. CI checks this with
[`scripts/ci/container-smoke.sh`](../scripts/ci/container-smoke.sh).

You can also run the demo without Docker:

```bash
npm ci && DEMO_MODE=true npm run dev     # http://localhost:5173
```

The static demo at <https://hardiksethi22.github.io/the-house-tour/> runs entirely in the
browser.

## Production deployment

The supported deployment is Docker Compose on a Linux host that is a member of your tailnet.
Images are published for `linux/amd64` and `linux/arm64`.

```bash
mkdir -p the-house-tour/config the-house-tour/data && cd the-house-tour
base=https://raw.githubusercontent.com/hardiksethi22/the-house-tour/main
curl -fsSLO "$base/docker-compose.yml"
curl -fsSL "$base/config/config.example.yaml" -o config/config.yaml
curl -fsSL "$base/.env.example" -o .env
sudo chown 1000:1000 data            # the container runs as uid 1000 (node)
```

1. Edit `config/config.yaml` to describe your hosts and services; see
   [configuration.md](configuration.md).
2. Edit `.env`:
   - Set `DEMO_MODE=false`.
   - Pin a version with `THT_VERSION=X.Y.Z`.
   - Choose an access pattern (next section).
3. Make sure `~/.ssh/known_hosts` on the Docker host contains every monitored host; see
   [SSH access](#ssh-access).
4. Start the stack:
   - With the read-only Docker socket proxy (recommended):
     `docker compose --profile docker-proxy up -d`
   - Without local Docker monitoring: `docker compose up -d`
5. Check that it started: `curl -fsS http://127.0.0.1:3000/api/health` and `docker compose logs`.

The compose file applies these hardening settings, and the image needs nothing more:

- A read-only root filesystem with `/tmp` as tmpfs.
- `cap_drop: [ALL]` and `no-new-privileges`.
- A non-root user (uid 1000).
- `tini` as PID 1 for signal forwarding and zombie reaping.
- Writes only to `/app/data`.

`network_mode: host` lets the container reach tailnet (100.64.0.0/10) and LAN addresses, plus the
socket proxy on `127.0.0.1:2375`. Host networking is a Linux Docker feature. On Docker Desktop,
use bridge networking with `ports:` and set `DOCKER_HOST` and node addresses explicitly.

The compose file also mounts `/proc` and `/` read-only (at `/host/proc` and `/hostfs`). They are
used for local host metrics, disk usage and the Files view of the dashboard host. Remove these
mounts if you do not monitor the dashboard host itself; the Files view then has nothing local to
show.

## Choosing how users reach the dashboard

The server binds `127.0.0.1` by default. **It refuses to start in live mode on any other address
unless authentication is configured.** `ALLOW_INSECURE_NO_AUTH=true` overrides this; do not use
it. Pick one of the three patterns below.

### A. Tailscale Serve with tailnet identity (recommended)

Keep `HOST=127.0.0.1` and let Tailscale terminate HTTPS and identify the user:

```bash
tailscale serve --bg 3000      # https://<machine>.<tailnet>.ts.net
```

```env
TRUST_PROXY_AUTH=true
TRUSTED_PROXY_IPS=127.0.0.1,::1
```

Tailscale Serve adds `Tailscale-User-Login` for tailnet users. The dashboard accepts that header
only from `127.0.0.1`/`::1` and rejects requests that lack it. Do **not** expose the dashboard
with Tailscale Funnel: Funnel traffic carries no identity headers, so every request would be
rejected, and the dashboard is not designed for the public internet.

### B. Reverse proxy with single sign-on (Caddy, Traefik or nginx with Authelia/Authentik)

Keep `HOST=127.0.0.1` and run the proxy on the same host. Set `TRUST_PROXY_AUTH=true` and
`TRUSTED_PROXY_IPS` to the proxy's address. The proxy **must** remove any client-supplied
`Remote-User`, `X-Forwarded-User` and `Tailscale-User-Login` headers. It may set them only after
authentication succeeds. Your SSO provider's integration guide has proxy-specific snippets.

If the proxy rewrites the `Host` header, add the public origin to `ALLOWED_ORIGINS`, for example
`https://dash.example.com`, so the same-origin check for state-changing requests and WebSockets
keeps working.

### C. Built-in password

```bash
npm run hash-password -- 'a long passphrase'     # from a checkout; add --scrypt for scrypt
```

```env
ADMIN_PASSWORD_HASH='$2b$10$...'     # single quotes: compose would expand $ otherwise
HOST=100.x.y.z                       # the host's Tailscale IP, or 127.0.0.1 behind a TLS proxy
```

- The session cookie is `HttpOnly` and `SameSite=Lax`, and lasts 24 hours.
- It is marked `Secure` when the request arrived over HTTPS (directly or with
  `X-Forwarded-Proto: https`).
- Five failed logins per IP in 15 minutes return HTTP 429.

On plain HTTP, the password crosses the network in the clear. That is acceptable only inside the
encrypted tailnet. Use TLS for anything else.

### Additional controls

- **`HOMELAB_TERMINAL_PIN`:** a second secret required for SSH terminals and file access.
- **`READ_ONLY=true`:** removes all write paths, including terminals, uploads, secret edits and
  mode switching. It does **not** hide telemetry, logs or files, so it is never a replacement for
  authentication.
- **`ALLOWED_HOSTS`:** DNS-rebinding protection by hostname. It is enforced in every mode once
  set.

## Docker access

Access to the Docker API is root-equivalent on that host. Anyone who can create containers can
mount the host filesystem. Docker access determines the dashboard's privilege, so choose
deliberately:

| Option | What the dashboard can do | Recommendation |
| --- | --- | --- |
| Socket proxy (`--profile docker-proxy`, `DOCKER_HOST=tcp://127.0.0.1:2375`) | Read-only API: list and inspect containers and images, logs, version, info. `POST` and lifecycle calls are refused by the proxy. | **Recommended** for the dashboard host. |
| `dockerEndpoint: tcp://host:2375` on a remote node | Whatever that endpoint allows. The connection is plain HTTP without TLS. | Only for a socket proxy that is reachable over the tailnet or loopback. Never expose a raw Docker API. |
| `dockerEndpoint: ssh` | Runs `docker ps`, `docker stats` and `docker logs` over SSH as the SSH user. | That user must be in the `docker` group, which is root-equivalent. Prefer a proxy on the node. |
| Raw `/var/run/docker.sock` mount | Full Docker API (root-equivalent). | Avoid. The compose file leaves it commented out. |

The dashboard itself issues read-only Docker requests only: it never starts, stops or removes
containers. Container environment variables are never sent to the browser; the server reads only
`PORT` to infer published ports. The socket proxy is the control that *enforces* read-only access.

## SSH access

SSH powers remote metrics, the Security Audit, terminals and the file browser.

- **Keys.** Compose mounts `${HOMELAB_SSH_DIR:-~/.ssh}` read-only at `/app/keys`. Keys are tried in
  this order: `HOMELAB_SSH_KEY`, the node's `sshPrivateKeyPath`, then keys in `/app/keys`. An
  agent (`SSH_AUTH_SOCK`) is used if present. Encrypted keys need `HOMELAB_SSH_PASSPHRASE`.
- **Host keys.** Host keys are verified strictly against `/app/keys/known_hosts`, including
  `ProxyJump` hops. Add each host by connecting once from the Docker host with
  `ssh user@host` and confirming the fingerprint. `ssh-keyscan` trusts whatever answers, so
  compare its output with the fingerprint on the console of each host
  (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`). `SSH_STRICT_HOST_KEY=false` disables
  verification and should never be used outside a throwaway lab.
- **Least privilege.** Use a dedicated, non-root account. Metrics need no special rights. A few
  audit checks (`ufw status`, `sshd -T`, `nft list ruleset`, `ss -tulnp` process names) and
  SMART disk health use `sudo -n` when it is available. Without it, those checks report reduced
  evidence instead of failing. To grant only those commands, use a sudoers rule such as:

  ```text
  # /etc/sudoers.d/the-house-tour (validate with: visudo -cf /etc/sudoers.d/the-house-tour)
  tht ALL=(root) NOPASSWD: /usr/sbin/ufw status, /usr/sbin/ufw status verbose, /usr/sbin/sshd -T, /usr/sbin/nft list ruleset, /usr/bin/ss -tulnp
  ```

  Remember that the same account is used for **interactive terminals**: whatever it can do, a
  dashboard user can do. Use `READ_ONLY=true` or `HOMELAB_TERMINAL_PIN` if that is too much.
- **Timeouts.** Commands and connections are time-limited. An unreachable or slow host is shown
  as unavailable without blocking other hosts. Idle terminals close after `SSH_IDLE_TIMEOUT_MS`.

## Data and persistence

| Path | Contents | Back up? |
| --- | --- | --- |
| `./config/config.yaml` → `/app/config/config.yaml` (read-only) | Your configuration. | Yes |
| `./data` → `/app/data` | `secrets.json` (credentials entered in Settings, mode `0600`), audit history, accepted risks. | Yes. It contains credentials, so treat backups accordingly. |
| `~/.ssh` → `/app/keys` (read-only) | Keys and `known_hosts`. | Managed outside the app. |

Everything else is in-memory and rebuilt on start.

## Upgrades and rollback

Image tags:

| Tag | Meaning |
| --- | --- |
| `X.Y.Z`, `X.Y` | Release versions. **Pin one of these in production.** |
| `latest`, `main` | The newest build of the `main` branch. Not a release. |
| `sha-<commit>` | An exact build of a commit, useful for rolling back to a known build. |

Images carry an SBOM and SLSA provenance attestation. To check them:
`docker buildx imagetools inspect ghcr.io/hardiksethi22/the-house-tour:X.Y.Z --format '{{json .Provenance}}'`.

To upgrade:

```bash
cp -a data "data.bak.$(date +%F)"          # credentials and audit history
sed -i 's/^THT_VERSION=.*/THT_VERSION=X.Y.Z/' .env
docker compose pull && docker compose up -d
curl -fsS http://127.0.0.1:3000/api/health && docker compose logs --tail 50
```

Read the [CHANGELOG](../CHANGELOG.md) first. Breaking changes and configuration changes are listed
there.

To roll back, set `THT_VERSION` back to the previous version and run `docker compose up -d`. If
the newer version wrote to `data/`, restore the backup taken before the upgrade. Configuration
remains backward compatible across releases unless the CHANGELOG says otherwise.

## Health, logs and diagnostics

- **`GET /api/health`** is unauthenticated and returns
  `{ ok, service, demoMode, readOnly, authMode }` with no infrastructure details. The image's
  `HEALTHCHECK` uses it.
- **Logs** go to stdout/stderr; read them with `docker compose logs`. The server logs little:
  the listen address, security warnings (such as disabled host-key checking) and fatal startup
  errors, which print one explanation and the fix instead of a stack trace. Logs contain no
  credentials. Per-host collection failures are not logged; they appear on the affected cards
  and in Diagnostics.
- **Diagnostics** (the stethoscope icon in the app) runs read-only checks in four groups: host
  health, Docker networking, Tailscale and DNS, and sync. Each check reports pass, warn, fail or
  skipped with a reason. Use it first when a host shows as unavailable.
- **Partial failures stay isolated.** An offline host, a failing Docker endpoint, an expired API
  key or an unreachable Tailscale API affects only the cards that depend on it, which show
  "unavailable" (not 0%) with the reason. A freshness indicator shows how old the data is, and
  the live stream reconnects automatically after interruptions.

## Resource requirements

Measured with `npm run bench:scale` in **demo mode** on an Apple M4 Max with Node 25, with an
8 s poll interval (the default is 15 s) and one browser tab open. Full method and numbers:
[performance.md](performance.md).

| Hosts / containers | Peak server RSS | Overview API (gzip) | Live stream (gzip) | Browser heap |
| --- | ---: | ---: | ---: | ---: |
| 1 / 13 | 119 MB | 2.8 kB | 9.5 kB/min | 3.9 MB |
| 10 / 112 | 126 MB | 6.5 kB | 77 kB/min | 5.1 MB |
| 25 / 277 | 133 MB | 12.0 kB | 143 kB/min | 6.6 MB |

Demo mode does not include the cost of real SSH sessions, Docker API calls and HTTP probes. That
cost has not been benchmarked against real infrastructure. As a starting point, allow 256 MB of
RAM and a fraction of one CPU core for a homelab of up to about 25 hosts, then check
`docker stats`. Polling pauses when no browser is connected.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `Refusing to start: authentication is disabled … HOST=… is non-loopback` | Configure auth (see [access patterns](#choosing-how-users-reach-the-dashboard)) or bind `127.0.0.1`. |
| `Configuration error: …` | The message names the file and the YAML path, for example `nodes.0`. See [validation errors](configuration.md#validation-errors). |
| `Port 3000 on … is already in use` | Another process holds the port. Stop it or set `PORT`. |
| HTTP 403 `Forbidden Host header` | The hostname you browse to is not allowed without auth. Add it to `ALLOWED_HOSTS` or enable auth. |
| HTTP 403 on save, login or terminal behind a proxy | The `Origin` does not match `Host`. Add the public origin to `ALLOWED_ORIGINS`. |
| `Unknown SSH host key for …` | The host is not in `known_hosts`. Verify the printed fingerprint on the host's console, then add it. |
| `SSH HOST KEY MISMATCH / CHANGED for …` | The host presented a different key: a rebuilt host or a man-in-the-middle. Confirm which before running the suggested `ssh-keygen -R`. |
| Containers missing or "Docker unavailable" on a host | The socket proxy is not running (`--profile docker-proxy`), `DOCKER_HOST` is wrong, or the remote endpoint is unreachable. Run Diagnostics. |
| CPU or memory shown as "unavailable" | The metric could not be collected, so the dashboard does not show 0%. Check SSH access and Diagnostics. |
| Live data stops updating behind nginx | Disable buffering for `/api/stream` and `/api/tailmesh/stream` (`proxy_buffering off;`). The app also sends `X-Accel-Buffering: no`. |
| HTTP 429 on login or PIN | Five failures in 15 minutes from your IP. Wait, or restart the container. |
| A value is not masked in Privacy Mode | Please report it, without the real value. Privacy Mode is a display filter; see [threat-model.md](threat-model.md#privacy-mode). |

## Release process (maintainers)

1. Move the `Unreleased` entries in [CHANGELOG.md](../CHANGELOG.md) under `## [X.Y.Z] - YYYY-MM-DD`
   and set `"version": "X.Y.Z"` in `package.json`, using Semantic Versioning.
2. Run the checks in [CONTRIBUTING.md](../CONTRIBUTING.md#checks).
3. Commit, tag and push:

   ```bash
   git tag -s vX.Y.Z -m vX.Y.Z && git push origin vX.Y.Z
   ```

4. Two workflows run on the tag:
   - [`docker.yml`](../.github/workflows/docker.yml) builds and pushes the multi-arch image as
     `X.Y.Z` and `X.Y`, with an SBOM and provenance.
   - [`release.yml`](../.github/workflows/release.yml) checks that the tag, `package.json` and
     the CHANGELOG agree, then creates a **draft** release from the CHANGELOG section.
5. Review the draft, add upgrade notes if needed, and publish it.
