# Changelog

All notable changes to The House Tour are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). While the version is `0.x`, minor
releases may contain behaviour changes; they are always listed under **Changed**.

## [Unreleased]

### Added

- A **Star on GitHub** link in the navigation rail (icon-only when collapsed)
  and the mobile More sheet. It is a plain link; the dashboard makes no
  request to GitHub.
- The host details panel has a **Security Findings** action that opens the
  Security Audit filtered to that host (also used by Tailmesh peer details).
- Documentation: rewritten README, `ARCHITECTURE.md`, `SECURITY.md`,
  `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and `docs/` guides for
  configuration, operations (deployment, upgrade, rollback, troubleshooting),
  the threat model and performance benchmarks.
- Issue forms and a pull request template.
- `npm run bench:scale` and `npm run bench:idle` reproduce the published
  performance measurements with synthetic data.
- `THT_VERSION` in `.env.example` pins the compose image version.

### Security

- Content-Security-Policy and standard security headers on every response;
  JSON error bodies for API 404s and failures; 100 kB request body limit.
- `ALLOWED_HOSTS` is enforced in every authentication mode once configured
  (DNS-rebinding protection).
- WebSocket hardening: malformed frames no longer crash the server, payloads
  are capped at 256 KiB, terminal and log streams apply backpressure, and the
  protocol close code reaches the client.
- Remote files are downloaded as attachments under a sandbox CSP; FIFOs and
  device files are refused; directory listings are capped; sensitive file
  patterns were extended.
- Local uploads open the destination with `O_NOFOLLOW`, closing a race where a
  symlink swapped in after validation could redirect the write.
- Uploads no longer silently replace an existing file on any transport (local,
  SFTP or SSH exec). `POST /api/files/upload` returns `409` with
  `code: "ERR_FILE_EXISTS"` unless `overwrite=1` is passed; creation is
  exclusive (`O_EXCL`, SFTP `wx`, shell `noclobber`), so a file that appears
  between the check and the write is not clobbered either. The Files view lists
  the conflicts and offers **Keep existing** or **Replace**.
- SSH exec output is capped and SFTP channels are released after use.
- HTTP probes: bounded bodies, timeouts that stay armed, DNS pinned for the TLS
  fallback, `http(s)` only. Config URLs reject `javascript:`, `data:`, `file:`
  and `blob:`; client links allow `http(s)` only.
- Secrets and audit data are written atomically with mode `0600`.
- Fonts are self-hosted (no Google Fonts request).
- Container image: `tini` as PID 1, application code owned by root (not
  writable by the runtime user), and npm/npx/corepack/yarn removed from the
  runtime stage (their bundled dependencies were the only fixable HIGH/CRITICAL
  findings in an image scan).
- `docker-compose.yml` runs the dashboard with a read-only root filesystem,
  no Linux capabilities and `no-new-privileges`; the socket proxy is pinned to a
  release tag.

### Fixed

- `scripts/ci/container-smoke.sh` refuses to start when its host port already
  answers. Previously a local server on that port silently received the checks
  meant for the container. A minified-code false positive in git history is
  listed in `.gitleaksignore`, so the full-history secret scan passes.
- The Tailmesh graph no longer loads blank in Firefox. On about 1 in 10 cold
  loads every card stayed hidden and no lines were drawn, because a node
  refresh that landed during React Flow's first measurement discarded the
  measured sizes. The cards now pass their fixed design sizes to React Flow.
  60 consecutive Firefox cold loads rendered every card and line.
- The Tailmesh ping cache is bounded. Results past the 60-second display TTL
  are evicted and at most 512 targets are kept, so repeated manual pings of
  arbitrary IPs no longer grow server memory without limit. When peers come
  from config fallback, a ping older than the TTL no longer shows as the
  current latency or path.
- Host, disk and container metrics use one precision everywhere. Percentages
  are whole numbers (light usage shows `<1%`, not `0%`) and sizes have at most
  one decimal, so the Servers page no longer shows `9.96%` and `3.87/12G` next
  to an Overview that says `10%` and `3.9/12G`. Informational audit findings
  use an info icon instead of the warning triangle.
- Security Audit findings are always listed problems-first (critical, warning,
  info, pass, then accepted risks). Demo results were unsorted, and a live
  result kept a finding in place after its risk was accepted or restored.
- Security Audit no longer reports an unreachable host as "firewall inactive"
  with remediation commands. Transport failures mark the node unreachable and
  produce a single "Audit could not reach" finding.
- Public-exposure findings state that probes originate from the House Tour
  server, not from the internet.
- Tailmesh reports posture-gated rules (`srcPosture`, `defaultSrcPosture`,
  inferred `autogroup:admin`) as conditional with reasons; IPv6 CIDR selectors
  match; selectors cannot resolve through `Object.prototype`.
- Missing host metrics show as unavailable (—) instead of 0%, and unreachable
  hosts no longer inflate the memory denominator.
- Privacy Mode now covers Servers titles, file-explorer names, symlink targets,
  errors, Tailnet endpoints, DERP codes, rule sources and log downloads.
- Docker API calls have timeouts and per-host deadlines; container caches are
  pruned; concurrent refreshes are coalesced; ping-all is single-flight; the
  per-IP rate-limit map is bounded.
- Graceful shutdown on SIGTERM/SIGINT.
- Startup failures are actionable: configuration errors list each invalid key
  (YAML errors include line and column) and link to the configuration
  reference; port-in-use and permission errors are explained instead of
  crashing with a stack trace. Polling starts only after the port is bound.
- Glass surfaces (navigation rail, toolbars, detail panels) regained their
  backdrop blur in Chromium-based browsers: the CSS minifier had dropped the
  unprefixed `backdrop-filter` and shipped only the `-webkit-` form.
- Tailmesh link chips are drawn above the lines they label and stay legible.
- Hover and responsive text colours (`hover:ink-1`, `lg:ink-3`, …) took no
  effect on about 130 controls: the `ink-*` classes were component classes,
  which Tailwind 4 does not combine with variants. They are now utilities.
- In the White theme, hover-only and press-only backgrounds and borders were
  painted permanently, so every inactive navigation item and card action
  looked like a filled button. They now appear only on hover, press or focus.
- The OCI security-list audit treats `::/0` like `0.0.0.0/0`. SSH or
  all-protocol ingress open to the whole IPv6 internet was previously reported
  as "blocks public SSH".
- Tailmesh peer filters (Servers, Direct, DERP) appeared on the Policies and
  Matrix views, which ignore them, and a filter that matched no peer blanked
  those views. The filters now show only on the graph, the table and the
  peer-only matrix.
- Security Audit node scorecards can be focused and toggled with the keyboard,
  and the layer, severity and Accepted toggles announce their pressed state.
- Duplicate `:focus-visible` and `prefers-reduced-motion` rules in the
  stylesheet were merged into one of each.

### Changed
- Say it once: DNS & Sync engines appear only on Overview, no longer repeated
  under Apps. The Security Audit KPI cards were removed, because the verdict
  badge and the severity tabs already show the same counts. Audit layer cards
  sit two per row on phones.
- The Tailmesh matrix and peers table use 10px as the smallest text size.

- README screenshots were recaptured from demo mode to match the current
  interface. `npm run screenshots` regenerates them from a throwaway demo
  server.
- End-to-end journeys and accessibility scans also run in Firefox and WebKit
  (Safari's engine), alongside the Chromium desktop and Pixel 7 projects.
- The sign-in card focuses the password field on load, announces a rejected
  password to screen readers and marks the field invalid. It is covered by a
  new end-to-end journey and an accessibility scan.
- `App.tsx` is about 300 lines shorter. The top bar, mobile bottom navigation
  and sign-in card are now their own components, and page routing lives in
  `client/src/app/navigation.ts`, which also removes a circular import from
  components back to `App`.

- `POST /api/files/upload` refuses to replace an existing file unless
  `overwrite=1` is passed (`409 ERR_FILE_EXISTS`). Scripts that relied on the
  old replace-by-default behaviour must add the flag.
- The Tailmesh graph was redesigned for readability. Devices sit on an even
  grid with uniform gaps, and subnets hang under their router. Lines are
  routed through the gaps and never cross a device. Allow-everything (`*:*`)
  links are unlabelled until traced. Selecting a device or a link dims
  everything else and pans the selection into view beside the details panel.
  On tablet and desktop that panel no longer blurs the page, so the graph
  stays interactive; click empty canvas or press Esc to clear. Device cards
  are keyboard-operable.
- The Tailmesh graph and policy diagrams are spread out. Columns and rows of
  the graph are wider apart, link chips slide along a link's straight run
  instead of sitting on stacked-card links, and the fit keeps clear of the zoom
  controls. Policy diagrams lay out deterministically: cards have fixed heights,
  targets are ordered to reduce crossings, rule labels never overlap cards or
  each other, and the canvas grows with the diagram instead of a fixed 600 px.

- Views and the terminal are code-split: entry JavaScript dropped from 1,218 kB
  to 491 kB (119 kB brotli). Hashed assets are served precompressed with
  `Cache-Control: immutable`.
- API JSON responses of 2 kB or more and the live event streams are gzip
  compressed when the client accepts it. At 25 hosts and 277 containers the
  live stream fell from about 2.35 MB to 0.14 MB per minute per open tab; see
  [docs/performance.md](docs/performance.md).
- The Tailmesh matrix states that it shows what policy permits, not observed
  traffic; "Blocked" is now "Denied by policy", and the legend explains the
  isolation-probe icons.
- The live update stream reconnects with backoff, pauses in hidden tabs and shows
  live, reconnecting or stale state.
- Accessibility: accessible names for navigation, form controls and matrix
  cells; larger hit areas; `prefers-reduced-motion` stops decorative animation.
- CI: new `ci.yml` covering lint, typecheck (including tests), unit tests with
  coverage, build, Playwright and axe end-to-end tests, `npm audit`, dependency
  review, gitleaks, a hardened container smoke test and a Trivy image scan.
  `docker.yml` now publishes only on `main` and version tags, adds SBOM and
  provenance attestations and `major.minor` tags. All actions are pinned to
  commit SHAs. CodeQL, Dependabot and a draft-release workflow were added.
- `docker.yml` no longer runs on pull requests; `ci.yml` validates them.
- `pages.yml` runs lint, typecheck and unit tests before publishing the demo,
  and grants Pages write permissions only to the deploy job.
- Vitest 4 with V8 coverage (`npm run test:coverage`); the server entrypoint is
  included in coverage.

### Upgrade notes

- If you set `ALLOWED_HOSTS`, it now applies with password and proxy auth too.
  Include every hostname you browse to.
- If you run a customised compose file that writes outside `/app/data` (or
  `/tmp`), either keep `read_only: false` or mount that path as a volume.
- Pin an image with `THT_VERSION=<version> docker compose up -d`; roll back by
  setting the previous version. See [docs/operations.md](docs/operations.md).

## [0.1.0] - 2026-12-04

Initial open-source release: multi-host dashboard, Docker monitoring, Tailmesh
topology and policy analysis, Security Audit, Privacy Mode, SSH terminal, file
explorer and demo mode.

[Unreleased]: https://github.com/hardiksethi22/the-house-tour/compare/ad68494...HEAD
[0.1.0]: https://github.com/hardiksethi22/the-house-tour/commit/ad68494
