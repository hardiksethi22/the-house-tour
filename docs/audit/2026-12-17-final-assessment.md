# Final Engineering Assessment — 2026-12-17

Companion to the [baseline audit](2026-12-17-baseline-audit.md). Scope: branch
`hardening/production-readiness`, 22 commits on top of `main` (`bc84281`),
111 files changed. Nothing has been pushed, tagged or published.

Every result below was produced locally on the final tree. Environment: Apple
M4 Max, macOS, Node v25.9.0 (CI and the image use Node 22), Docker 29 on colima
(arm64, legacy builder). GitHub-hosted workflows have **not** run yet: they were
validated with `actionlint` only.

## 1. Validation results

| Check | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | ✅ 0 warnings (`--max-warnings=0`) |
| Type check | `npm run typecheck` | ✅ server, client and tests (baseline: tests not type-checked) |
| Unit + integration | `npm test` | ✅ 15 files, 203 tests (baseline: 4 files, 93 tests) |
| Coverage | `npm run test:coverage` | 70.12 % lines, 68.11 % statements, 69.2 % functions, 53.96 % branches. Baseline: not configured. See §4 for per-module figures |
| End-to-end | `npm run test:e2e` | ✅ 25 passed, 11 skipped by design (desktop-only journeys on the mobile project and vice versa); Chromium desktop + Pixel 7 |
| Accessibility | `e2e/a11y.spec.ts` (axe, tags `wcag2a/aa`, `wcag21a/aa`, `wcag22aa`) | ✅ no critical or serious violations on overview, apps, Tailmesh (graph and matrix), audit, servers and files. Graph edge labels are excluded; moderate/minor findings are not gated; no manual screen-reader pass |
| Production build | `npm run build` | ✅ entry JS 479.6 KiB (baseline single chunk 1,190 KiB) |
| Container build | `docker build` | ✅ 288 MB (baseline 343 MB). Built locally with a corporate-CA workaround layer that is not part of the repository |
| Container smoke | `scripts/ci/container-smoke.sh` | ✅ healthy, security headers, precompressed assets, gzip API, public demo cannot switch to live mode, non-root + tini + no capabilities + read-only code, graceful SIGTERM |
| Image scan | Trivy 0.77 `--severity HIGH,CRITICAL --ignore-unfixed` | ✅ 0 findings (Alpine 3.25.1 and node packages) |
| Dependency audit | `npm audit --audit-level=high` | ✅ passes; 2 moderate advisories remain (`uuid` via `dockerode`, no fix without a breaking `dockerode` change) |
| Secret scan | gitleaks 8.30.1 on git history (54 commits) | ✅ no leaks. A working-tree scan flags `r.FourKeyMap=r.TwoKeyMap=void` in the gitignored xterm bundle under `dist/` — a false positive |
| Workflow lint | `actionlint` | ✅ |
| Shell lint | `shellcheck` on tracked `*.sh` | ✅ |
| Performance | `npm run bench:scale`, `npm run bench:idle` | See [docs/performance.md](../performance.md) |

## 2. Status of baseline findings

| ID | Status | Evidence |
| --- | --- | --- |
| SEC-1 | Fixed | Non-regular files (FIFOs, devices) refused for local and SFTP reads; bounded reads. `tests/local_files.test.ts`, `tests/security_hardening.test.ts` |
| SEC-2 | Fixed | TLS fallback only for private/tailnet targets with the resolved IP pinned; credential headers never follow an unverified fallback |
| SEC-3 | Fixed | SSH exec output is byte-capped |
| SEC-4 | Fixed | Close handlers registered before open, 256 KiB `maxPayload`, out-of-range resize rejected, backpressure. `tests/ws_transports.test.ts` |
| SEC-5 | Fixed | CSP and standard headers on every response; asserted by the container smoke test |
| SEC-6 | Fixed | Sensitive-file patterns extended, with tests |
| SEC-7 | Fixed | Config URLs restricted to `http(s)`; client `safeHref` |
| SEC-8 | Fixed | `server/diagnostics.ts:89` validates the DNS server IP and domain before use |
| SEC-9 | Fixed | zod schemas for poll interval, secrets and diagnostics (`server/index.ts:61`, `:301`, `:391`); poll interval gated by `READ_ONLY` |
| SEC-10 | Fixed | 5xx responses return a bounded message (`server/index.ts:636`) |
| SEC-11 | Fixed | `ALLOWED_HOSTS` enforced in every auth mode |
| SEC-12 | Fixed | Atomic `0600` writes (`server/atomicWrite.ts`, 100 % covered) |
| SEC-13 | Fixed | `ping-all` is single-flight |
| SEC-14 | Fixed / documented | Socket proxy pinned; compose read-only, `cap_drop: ALL`, `no-new-privileges`. `inspect` access documented in `docs/threat-model.md` and `docs/operations.md` |
| REL-1 | Fixed | Docker client timeouts and per-host deadlines |
| REL-2 | Fixed | Forced refreshes coalesced |
| REL-3 | Fixed | SSE reconnect with backoff. E2E: "live stream recovers after the server rejects the event stream" |
| REL-4 | Fixed | Root error boundary |
| REL-5 | Fixed | Graceful shutdown closes streams; verified by the container smoke test |
| REL-6 | Fixed | Posture-gated access shown as conditional; IPv6 CIDRs match. E2E matrix journey |
| REL-7 | Fixed | `isSftpUnavailableError` (`server/files.ts:88`) excludes timeouts and policy refusals |
| REL-8 | Partly fixed | Container caches pruned. `latestPingByTarget` (`server/collectors/tailmesh/pingState.ts`) is still never pruned; growth is bounded by validated, rate-limited ping targets |
| REL-9 | Fixed | Missing metrics show "—". E2E: "an unreachable host is isolated and shown as unavailable, not 0%" |
| PERF-1 | Fixed | Views and terminal code-split; measured in `docs/performance.md` |
| PERF-2 | Partly fixed | Freshness timer and stream pause in hidden tabs. The shell still re-renders on every snapshot |
| PERF-3 | **Baseline overstated** | Re-verification: the fallback inspects only the dashboard's own container (`the-house-tour`), not every container, both at baseline and now. Its environment still crosses the SSH channel to read `PORT` and is never sent to the browser |
| PERF-4 | Fixed | Listings capped at 5,000 entries with bounded parallel `lstat` |
| UX-1 | Fixed | Privacy Mode covers logs, errors, file names, symlink targets, host details, titles and exports. E2E privacy sweep |
| UX-2 | Fixed | `prefers-reduced-motion` honoured |
| UX-3 | Fixed | Accessible names; axe gate |
| OPS-1 | Fixed | `npm ci` only; digest-pinned base image |
| OPS-2 | Fixed (not yet run on GitHub) | Least-privilege, SHA-pinned workflows with scanning; Pages deploy gated on tests |
| OPS-3 | Fixed | `tsconfig.test.json` in `npm run typecheck` |
| OPS-4 | Fixed | Vitest 4; no high/critical advisories |
| OPS-5 | Fixed | SECURITY, ARCHITECTURE, CONTRIBUTING, CHANGELOG, CODE_OF_CONDUCT, threat model, templates |
| OPS-6 | Open | Startup errors are actionable and `/api/health` exists, but logging is still nine plain `console.*` calls without levels or structure |

## 3. Defects found during implementation

| Defect | Fix |
| --- | --- |
| Security Audit reported an unreachable host as "firewall inactive", with remediation commands | `2957882`: transport failures mark the node unreachable and infer no posture |
| A symlink swapped in after validation could redirect a local upload | `2957882`: destination opened with `O_NOFOLLOW` |
| WebSocket close codes reached clients as 1006 (test flaky in 3 of 8 runs) | `e36d994` |
| Overview memory % included unreachable hosts' RAM (11 % shown, 32 % actual in the demo outage) | `a1aee3e` |
| **Regression introduced by this work:** a bulk refactor made `errorMessage()` call itself, so every API error path overflowed the stack | Caught by review and fixed in `5e2c736`, with HTTP regression tests that fail on the broken code |
| Startup configuration errors printed stack traces; a busy port crashed on an unhandled `error` event | `50f95a9`: one line per invalid key, plus a link to the configuration reference |
| The Tailmesh matrix labelled policy-denied cells "Blocked", implying observed enforcement | `8b85413` |
| The host details panel had no route to that host's security findings | `0f43a39`, with an E2E journey |

## 4. Scorecard

Scores reflect only what was implemented and verified. They are deliberately
not rounded up to the 9.5 target.

| Category | Weight | Baseline | Final | Evidence | Gaps keeping it below 9.5 |
| --- | ---: | ---: | ---: | --- | --- |
| Security and trust boundaries | 20 % | 6.0 | **8.5** | All High/Medium findings fixed with regression tests; CSP/headers; WebSocket limits; file-boundary tests; audit commands asserted read-only; hardened image and compose; Trivy, gitleaks and npm audit clean at high severity; threat model | No independent review; remote SFTP check-then-use race; uploads overwrite existing files; a missing `Origin` is accepted unless `REQUIRE_ORIGIN=true`; `x-forwarded-proto` sets the cookie Secure flag; private vulnerability reporting not yet enabled |
| Architecture and maintainability | 15 % | 6.0 | **7.0** | Focused modules (`compression`, `httpSecurity`, `atomicWrite`, `validation`); shared callbacks; typed tests; no new runtime dependencies | `collectors.ts` grew to 2,659 lines, `App.tsx` to 1,747; `runDockerSecurityCheck` mutates shared objects; hard-coded tokens in `redactText`; no formatter |
| Testing and regression protection | 15 % | 5.0 | **8.0** | 93 → 203 tests; 25 E2E journeys plus axe; mutation-checked audit tests. Boundary modules: schema 96.9 %, secrets 94.7 %, auth 87.9 %, policy parser 87.5 %, WebSocket handlers 87.0 %, SSH client 82.0 %, privacy 82.4 %, validation 80.5 %; firewall, SSH, listener, isolation and exposure rules 81.9–100 % | 70 % lines and 54 % branches overall; Docker and external-provider audit rules 63 % and 47 %; `collectors.ts` 56 %, `files.ts` 66 %, Tailmesh collector 16 %, diagnostics 1 %; no real-infrastructure tests; Chromium only |
| Reliability and failure handling | 10 % | 6.0 | **8.5** | Per-host deadlines; isolated outages (E2E); SSE recovery (E2E); error boundary; graceful shutdown (smoke test); actionable startup failures | No soak test; live-mode polling cost unmeasured; Docker inspect race timers |
| UI/UX and accessibility | 10 % | 6.5 | **8.0** | axe WCAG 2.2 AA gate (critical and serious); reduced motion; Privacy Mode coverage; missing data distinct from zero; freshness state; host → findings link; honest policy wording | No manual screen-reader or keyboard audit; Firefox and Safari untested; screenshots not recaptured; audit node filter persists across navigation |
| Performance and resource efficiency | 10 % | 6.0 | **8.0** | Measured at 1–25 hosts: entry JS −60 %; DOMContentLoaded 235 → 22 ms; stream 2.35 → 0.14 MB/min per tab at 25 hosts; peak RSS 133 MB; no polling without listeners | Demo data only; measured on a fast workstation rather than homelab hardware; full re-render per snapshot |
| Deployment and CI/CD | 8 % | 5.5 | **7.5** | Reproducible, digest-pinned, non-root image with tini; hardened compose; smoke test; SHA-pinned least-privilege workflows with scanning, SBOM and provenance; draft-only releases | New workflows never executed on GitHub; arm64 build not exercised through `docker.yml`; no image signing |
| Documentation and onboarding | 7 % | 6.0 | **9.0** | README, architecture (Mermaid), security, threat model, configuration, operations (upgrade/rollback/troubleshooting), performance, contributing, changelog; claims checked against code | Screenshots predate this work; the five-minute quick start was not timed with a new user |
| Product differentiation | 5 % | 7.5 | **8.0** | Tailmesh + policy + audit + privacy in one tool; health, findings and administration now cross-linked | No "show in Tailmesh" from host details |
| **Weighted** | | **5.9** | **8.0** | | |

Weighted: 0.20·8.5 + 0.15·7.0 + 0.15·8.0 + 0.10·8.5 + 0.10·8.0 + 0.10·8.0 +
0.08·7.5 + 0.07·9.0 + 0.05·8.0 = **8.03**.

The project does **not** meet the 9.5 definition of done. The largest
remaining contributors are architecture (two oversized modules), the absence of
an independent security review and of real-infrastructure validation, and CI
that has not yet run on GitHub.

## 5. Remaining technical debt (prioritised)

| # | Item | Impact | Next step |
| --- | --- | --- | --- |
| 1 | CI, CodeQL and release workflows have never run on GitHub | Regression protection is unproven in CI | Push the branch, open a PR and fix anything the hosted runners reveal; then add the CI badge |
| 2 | No independent security review; private vulnerability reporting disabled | Residual risk on an admin tool with SSH and Docker access | Enable private reporting; request an external review of `auth.ts`, `files.ts`, `wsHandlers.ts` and `sshClient.ts` |
| 3 | Remote SFTP check-then-use race; uploads overwrite existing files | A compromised host could race a symlink; accidental overwrite | Server-side `O_EXCL` / conflict prompt; document the remote race as inherent to SFTP |
| 4 | `collectors.ts` (2,659 lines) and `App.tsx` (1,747 lines) | Change risk, review cost | Split host, Docker and app-probe collectors; extract the page router from `App.tsx` |
| 5 | Live-mode cost and long-running memory unmeasured | Unknown behaviour on small hardware | Run `bench:idle` against a real lab for 24 h on a Raspberry Pi-class host |
| 6 | Structured, levelled logging | Harder field diagnosis | Small logger with levels and redaction; no external service |
| 7 | 2 moderate `uuid` advisories via `dockerode` | Low; not reachable in the current code paths | Track the `dockerode` upgrade |
| 8 | Missing `Origin` accepted by default | Non-browser clients can call the API when otherwise authorised | Consider defaulting `REQUIRE_ORIGIN=true` in the next minor release |
| 9 | Coverage gaps (`collectors.ts`, Tailmesh collector, diagnostics) | Lower protection for polling logic | Transport-mocked tests like `tests/audit_checks_transport.test.ts` |
| 10 | Screenshots, Firefox/Safari, manual accessibility pass | Lower confidence on first impression | Recapture from the demo; add WebKit and Firefox Playwright projects |

## 6. Release readiness verdict

**Public beta-ready.**

- **Requirements met:**
  - No known unresolved Critical or High findings within the assessed scope.
  - Security boundaries have regression tests.
  - All local checks pass.
  - Critical journeys pass in a browser.
  - Partial outages are isolated.
  - Demo mode is synthetic and cannot switch to live mode publicly.
  - Upgrade and rollback are documented.
- **Not a stable release candidate, because:**
  - CI has not run on GitHub.
  - There has been no independent security review.
  - Real-infrastructure and long-running behaviour are unverified.
  - The weighted score is 8.0, not 9.5.

## 7. Maintainer handoff

- **Reproduce validation:**
  - `npm ci && npm run lint && npm run typecheck && npm run test:coverage && npm run build && npx playwright install chromium && npm run test:e2e`
  - Then `docker build -t the-house-tour:local . && scripts/ci/container-smoke.sh the-house-tour:local`.
- **Before the first release:**
  - Enable private vulnerability reporting.
  - Disable CodeQL *default setup* (it conflicts with `codeql.yml`).
  - Let `ci.yml` run on a pull request.
  - Add its badge to the README.
  - No tags exist yet, locally or on `origin`. `release.yml` requires the tag to match `package.json`, so to release this work: set `version` to `0.2.0` in `package.json`, rename `[Unreleased]` in `CHANGELOG.md` to `[0.2.0] - <date>`, commit, then tag `v0.2.0`.
  - `release.yml` only drafts the release; publish it manually.
- **Breaking changes:** none to the API or configuration. Behaviour changes are listed under *Upgrade notes* in `CHANGELOG.md`:
  - `ALLOWED_HOSTS` now applies in every auth mode.
  - The compose service runs with a read-only root filesystem.
- **Deploy, upgrade and roll back:** see [docs/operations.md](../operations.md). Pin `THT_VERSION`; roll back by setting the previous version.
