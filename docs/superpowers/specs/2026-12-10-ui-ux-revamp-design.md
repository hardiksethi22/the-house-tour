# UI & UX Revamp Design Spec — The House Tour

Date: 2026-12-10
Status: Builder-checked; ready for user sign-off

## 1. Intent & Why

**The House Tour** already ships rich infrastructure capabilities across 8 workspace views, Privacy Mode (`⌘⇧P`), guided demo tour, and an Express/WebSocket backend. However, inspecting the live code and current screenshots (`docs/screenshots/*.png`) reveals heavy visual & structural clutter:

1. **Header & chrome bloat**: The topbar crowds up to 7 icon/pill controls (`Tour`, `Privacy`, `Search ⌘K`, `Sun/Moon`, `Sliders`, `Refresh`, `Logout`), duplicating the theme switcher inside `SlidersPopover`. Meanwhile `TailmeshView` and `SecurityAuditView` stack 3–4 separate header/KPI/filter/legend cards (~250–300px) above their primary workspace.
2. **Repeated data & noisy micro-badges**: `Servers & Disks` duplicates the 4-metric CPU/RAM/Thermal/Storage summary cards already shown on `Overview`. `Apps` cards display stacked micro-pills (`auto`, `No API`, `upd`, `via Docker`) alongside raw `"Awaiting telemetry (Timeout (1.9s))"` or `".env"` hint text across healthy services.
3. **Duplicated & hardcoded sub-surfaces**: `ServerCard` and `ServersAndDisks` maintain duplicate host inspection drawers; `WorkspaceDrawer` hardcodes dark hex backgrounds (`#121215`) in Frost White mode; `GoblinDiagramModal` defaults to a hardcoded static mock (`Goblinmine/homelab-diagram`) with un-themed GitHub colors.
4. **Missing UI for shipped backend features & mobile parity**:
   - `server/index.ts` already implements `POST /api/secrets` and emits `configuredSecretKeys`, yet there is **zero client UI** to configure or verify integration API keys/credentials (`IMMICH_API_KEY`, `JELLYFIN_API_KEY`, `RADARR_API_KEY`, `UPTIME_KUMA_SLUG`, `TAILSCALE_API_KEY`, etc.).
   - No unified **Cluster Attention / Triage** strip connects offline nodes, degraded apps, container image updates, and critical security findings from `Overview`.
   - Mobile bottom navigation hides `Apps`, `Flows`, and `Files` inside the hamburger drawer instead of giving quick, discoverable access to all 8 views.

## 2. Goals, Non-Goals & Anti-Goals

### Goals
- **Elevate Liquid Glass (Approach 1 — chosen)**: Preserve the 4 themes (`graphite`, `obsidian`, `warm-charcoal`, `white`), `Privacy Mode (⌘⇧P)`, `DemoTourGuide`, and `CommandPalette (⌘K)` while radically simplifying hierarchy, reducing card nesting, and unifying control bars.
- **Declutter every primary view** (`Overview`, `Apps`, `Flows`, `Tailmesh`, `Security Audit`, `Servers & Disks`, `Files`, `Terminals`).
- **Add missing high-value features**:
  1. **Integrations & API Keys manager** inside Settings, wired to `POST /api/secrets` + `configuredSecretKeys` (honoring `READ_ONLY=true` and `Demo`/`Static` modes), plus deep links from `Apps` cards/drawers that lack an API key.
  2. **Unified Cluster Attention / Triage bar** on `Overview` summarizing actionable items across hosts, services, container updates, and security audit findings with one-click jump targets.
  3. **Richer Shared Host & Container Inspection**: Deduplicate host `DetailSideCard` into a shared `HostDetailDrawer` and enrich `ContainerDetailDrawer` with update version diff, networks, restart policy, privileged badge, memory limits, and linked app launch.
  4. **Mobile All-Views Navigation**: Clean 5-slot mobile dock (`Home`, `Apps`, `Nodes`, `Mesh`, `More`) where `More` opens a smooth bottom sheet granting 1-tap access to `Security Audit`, `Flows`, `Files`, `Terminals`, `Rack Blueprint`, `Settings`, and `Privacy Mode`.
- **Deploy cleanly**: Update `DESIGN.md` + `.impeccable/design.json`, refresh README screenshots if helpful, verify `lint`, `typecheck`, `test`, and `build` (including `VITE_STATIC_DEMO=true`), and push to `origin/main` so GitHub Actions deploys GitHub Pages and GHCR.

### Non-Goals
- Breaking or altering existing YAML schemas (`config/config.yaml`), removing/changing existing Express `/api/*` contracts, or breaking `docker-compose.yml` (additive optional fields like `envSecretKeys?: string[]` on `/api/config` are allowed while preserving full backwards compatibility).
- Adding heavy per-container `docker inspect` calls inside polling loops (`collectContainersViaDockerApi`), which can be blocked by `docker-socket-proxy` ACLs.
- Mutating host state or container lifecycle (keep strictly read-only observability & safe SFTP/SSH as designed).
- Replacing the Liquid Glass visual world with an unrelated aesthetic.

### Anti-Goals
- Packing more knobs or decorative badges onto cards under the guise of "features".
- Leaving `Frost White` or mobile `320px`/`375px` layouts with broken contrast, clipped dropdowns, or hidden horizontal overflow.

## 3. Selected Approach & Tradeoffs

- **Chosen**: **Keep & elevate Liquid Glass** (over full visual replacement or minimal patch-only tweaks).
  - *Tradeoff*: Preserves full user familiarity, existing 4 themes, and docs continuity while requiring careful token cleanup (`glass.css`) and structural layout consolidation across ~10 components rather than a single CSS-only pass.
- **Rejected alternatives**:
  - *Full visual world replacement*: Unnecessary churn that breaks user expectations, existing theme preference (`graphite`/`obsidian`/`warm-charcoal`/`white`), and `Frost White` commitments.
  - *Minimal cosmetic tweaks*: Leaves stacked 4-row headers in `Tailmesh`/`Audit`, duplicate host metrics in `Servers`, and unwired `/api/secrets` untouched.

## 4. Architecture & Design Changes

### A. Global Shell, Chrome & Design Tokens (`glass.css`, `App.tsx`, `LeftNavRail.tsx`, `SettingsModal.tsx`)
1. **Unified Topbar (max 4 primary utility controls + conditional auth/tour)**:
   - Left: Mobile menu/brand (or page title on desktop) + subtle `Read-Only` shield pill when active.
   - Right: Conditional `Tour` chip (only in Demo mode) -> `Privacy` toggle (`⌘⇧P`) -> `Search ⌘K` -> `Settings` (`SlidersHorizontal`, housing Appearance + Theme quick-switch + Telemetry + API Keys & Integrations) -> `Refresh` (with subtle pulse/spinner) -> conditional `Sign out`. Remove the duplicate standalone `Sun/Moon` button from the topbar since Themes live cleanly one click inside `Settings` (and quick theme switching is also added to `CommandPalette`!).
2. **LeftNavRail Grouping & Clarity**:
   - Organize the 8 views into 3 quiet semantic groups without heavy dividers:
     - **Monitor**: `Overview`, `Apps`, `Flows`
     - **Network & Posture**: `Tailmesh`, `Security Audit`
     - **Infrastructure**: `Servers & Disks`, `Files`, `Terminals`
   - Keep active/actionable badges (`auditCriticalCount`, `upgradesCount`, active `tabsCount`) clean and proportional; preserve collapsible `70px` rail and `Rack Blueprint` trigger at bottom.
3. **Mobile Navigation Upgrade**:
   - Bottom navigation bar holds 5 ergonomic `>=44px` touch targets: `Home` (`overview`), `Apps` (`apps`), `Nodes` (`servers`), `Mesh` (`tailmesh`), and `More` (opens a compact mobile action sheet with `Security Audit`, `Flows`, `Files`, `Terminals`, `Rack Blueprint`, `Settings`, and `Privacy`—showing combined alert/tab dot indicators). Keep the top-left `Menu` drawer consistent too or unify them so mobile users never lose `Audit` or `Files`.
4. **Theme & Accessibility Tokens (`glass.css`)**:
   - Add consistent `:focus-visible` outlines (`2px` accent ring with offset), styled `::selection`, clean `tabular-nums`, and fix hardcoded `#121215` chrome in `WorkspaceDrawer.tsx` and `GoblinDiagramModal.tsx` so `Frost White` looks truly native across every modal, drawer, and log toolbar (while keeping xterm/log text canvas high-contrast dark for ANSI readability).
   - Remove unnecessary `.animate-float-slow` decorative bobbing on mascots unless subtle hover or reduced-motion safe; keep `150–220ms` exponential ease transitions.

### B. Unified Settings & API Keys / Integrations Manager (`SettingsModal.tsx`, replacing `SlidersPopover.tsx`)
- Convert `SlidersPopover` into a sleek two-tab drawer/dialog (`Appearance` | `Integrations`):
  - **Appearance tab**: 4 theme swatches (`Graphite`, `Obsidian`, `Warm Carbon`, `Frost White`), Background Dim slider, Flow Speed slider, Refresh Interval slider, `Node Mascots` & `Compact Density` switches, Reset Defaults.
  - **Integrations tab** (New):
    - Displays all 14 supported secret keys grouped cleanly by service (`Immich`, `Jellyfin`, `Radarr`, `Sonarr`, `Prowlarr`, `Seerr`, `Beszel`, `qBittorrent`, `Uptime Kuma`, `WUD`, `Tailscale API`), highlighting services configured in `config.apps` / `config.tailscale` first.
    - Reads `config.configuredSecretKeys` and additive `config.envSecretKeys` (`process.env[key]`-sourced keys) to show clear state pills without ever exposing secret values: **`Managed via .env`** (locked/read-only since environment variables take precedence over `secrets.json`), **`Saved`** (editable/clearable via `POST /api/secrets`), or **`Not set`**.
    - In `server/index.ts`, `POST /api/secrets` rejects/short-circuits disk writes when `isReqDemo(req)` is active, clears Beszel/WUD/overview caches on save so updated credentials take immediate effect, and returns updated `configuredSecretKeys` + `envSecretKeys`. On the client, saving updates config (`GET /api/config`) and refreshes overview (`onRefresh()`) so live `appInsights` reflects connection status (`Telemetry OK` / `Auth error`) without adding separate test endpoints.
    - Respects `config.readOnly` (shows read-only explanation + `.env` / `HOMELAB_SECRETS` tip) and `staticDemo` / `demoMode` (shows interactive simulated preview clearly labeled as demo).
- Extend `CommandPalette.tsx` to include quick commands for `Open Integrations & API Keys` and `Switch Theme: ...` (`Graphite`, `Obsidian`, `Warm Carbon`, `Frost White`).

### C. Overview & Cluster Triage (`OverviewInsights.tsx`, `ServerCard.tsx`, `HostDetailDrawer.tsx`)
1. **Cluster Strip + Unified Attention Bar**:
   - Keep the 4 crisp KPI cells (`Compute`, `Memory`, `Storage`, `Services`), making each cleanly clickable/inspectable where relevant.
   - Replace the trailing strip with an actionable **Cluster Attention** bar:
     - Aggregates live signals: offline hosts, disk health warnings, unreachable/degraded apps, pending container image updates, and `auditCriticalCount > 0`.
     - When everything is healthy, displays a single calm status line (`All N nodes, M services, and K containers healthy` + `Tailnet X/Y online →`).
     - When issues exist, renders compact clickable triage pills routing straight to the affected view/drawer (`Security Audit`, `Containers`, `Service Reachability`).
2. **Cleaner `ServerCard` Grid & Shared `HostDetailDrawer`**:
   - Remove the artificial `servers.length === 3` filler `Mesh Pulse` card (`App.tsx` lines 705–739) so grids align naturally.
   - Simplify `ServerCard` metadata lines and unify footer action buttons (`SSH`, `Files`, `Console`, `Inspect`).
   - Extract `HostDetailDrawer` (shared between `ServerCard` and `ServersAndDisks`) so host telemetry, swap, load avg, thermal/battery, Tailnet endpoint, and mounted disks have one canonical implementation.
3. **Key Services & Control Planes (`OverviewInsights.tsx`)**:
   - Clean card layout showing 1 primary health indicator dot, service name, host/latency subtitle, and up to 2 key metrics (or clean description when `insight` is absent, never raw `"Timeout (1.9s)"` clutter on healthy HTTP/Docker-verified services).
   - Keep `Control Planes` compact and balanced as an inline dock strip.

### D. Apps & Services (`AppsAndInsights.tsx`, `client/src/utils/health.ts`)
1. **Single-Row Filter Toolbar**:
   - Combine Host filter pills, Category tabs, `Infra (N)` toggle, reachability counter, and `Filter apps...` search into one compact responsive bar (wrapping cleanly without double glass-card boxing).
2. **Calm, High-Signal App Cards**:
   - Remove redundant stacked micro-badges (`auto`, `No API`, `upd`, `via Docker` all fighting on a small card).
   - Card surface shows: Icon + Health dot, App Name (+ single compact pill *only* when an update is ready or auth/degraded needs attention), clean 1-line insight or app description (`health.ts` maps healthy-via-Docker / unconfigured-API cleanly to `app.description` or container runtime state instead of `"Awaiting telemetry (Timeout (1.9s))"`), and concise `host · latency` footer.
   - Hover/focus reveals quick actions (`Details`, `Logs`).
   - In the App `DetailSideCard`, keep full probe diagnostics (`via Docker`, `No API`, probe reason, container CPU/RAM) AND add a direct **"Configure API Key →"** button *only* when `insight?.status === 'auth-needed'` (or explicit auth error) and the app's `insightConfig.type` maps to `ALLOWED_SECRET_KEYS` (never showing false prompts when `insight.status === 'ok'` via inline `apiKey` or custom `apiKeyEnv`).

### E. Tailmesh (`TailmeshView.tsx`, `TailmeshGraph.tsx`)
1. **Collapse 4 Header Rows into 1 Compact Command Bar + Inline Filter Strip**:
   - Combine Title + Tailnet pill + `Graph | Matrix | Table` segmented control + `Ping All` + `Auto · 15s` + `Refresh` into a single tight top bar.
   - Combine the 5 summary metrics (`Online`, `Direct/DERP`, `Tagged`, `Routers`, `Isolation`) into a crisp single-line inline strip alongside peer filters (`All | Servers | Direct | DERP`) and Graph Layer toggles (`Zones`, `ACL Ports`, `Blocked`), recovering ~130–160px of vertical height for the graph!
   - Move the `Direct / DERP / Blocked / Subnet` legend inside a floating frosted pill inside `TailmeshGraph` rather than an extra toolbar strip above it.

### F. Security Audit (`SecurityAuditView.tsx`, `AuditHistoryPanel.tsx`)
1. **Collapse Stacked Overview Cards**:
   - Unify the Posture Header (`Posture badge`, drift delta pills, `Run Full Audit`, `Export JSON`) with the 4 Severity Summary counters (`Critical`, `Warnings`, `Passed`, `Accepted`) inside one structured header card.
   - Combine Perimeter Layers + Node Scorecards into a clean compact selector strip with a view toggle (`Nodes` | `Perimeter Layers`) or sleek compact single-row cards so the **Findings Explorer** starts cleanly above the fold!
   - Replace OS-inconsistent native `<select>` dropdowns with custom glass filter controls/pills matching the rest of the app (accessible button/menu or cleanly styled controls with consistent chevron).
   - Make `AuditHistoryPanel` collapsible by default (showing latest run timestamp + diff summary on its header row, expanding smoothly on click).

### G. Servers, Disks & Containers (`ServersAndDisks.tsx`)
1. **Remove Duplicate 4-Box Telemetry Grid on `Storage & Disks`**:
   - Each server panel leads with a clean 1-line host header (`status dot`, name, Tailscale IP, OS/arch, inline `CPU · RAM · Temp · Uptime` pill metrics, and `Console / Files / SSH / Inspect` actions) followed directly by its **Disk & NFS Mounts Grid**.
   - Remove accidental host-filter toggling when clicking anywhere on a server card in `Storage & Disks`; add explicit filter pills on the `Containers` tab and clean `Inspect` button for the shared `HostDetailDrawer`.
2. **Enrich Container Inspector & Static Demo Parity**:
   - Surface image update target tag (`currentTag → latestTag`), `networks`, `networkMode` (accurately displaying `c.restartPolicy === 'host'` or network bindings without mislabeling `HostConfig.NetworkMode` as a container restart policy, keeping `server/collectors.ts` poll-light and `autoApps.ts`/`dockerSecurityCheck.ts` intact), `memoryLimitMb`, `privileged` warning badge (rendered when `c.privileged === true`), `ports`, `mounts`, and a direct `"Open App"` link (when mapped to an app in `config.apps`) inside the Container `DetailSideCard`.
   - Enrich `client/src/utils/staticDemo.ts` containers & findings so the static demo also cleanly showcases pending container image updates and Cluster Attention triage badges.

### H. Flows, Files, Terminals & Rack Blueprint (`FlowTopology.tsx`, `FileExplorer.tsx`, `WorkspaceDrawer.tsx`, `GoblinDiagramModal.tsx`)
- **`FlowTopology.tsx`**: Slightly tighten header spacing, add clean theme-aware canvas dot contrast, and ensure `selectedNode` inspector card flows smoothly on tablet/mobile.
- **`FileExplorer.tsx`**: Keep existing SFTP safety guardrails (`7s`/`8.5s` timeout, `.env` confirmation, 2 MB/10 MB caps, drag-and-drop upload), polish breadcrumb/toolbar spacing and empty/error recovery cards.
- **`WorkspaceDrawer.tsx`**: Adapt tab bar, logs toolbar, and empty state chrome to CSS design tokens (`--surface-chrome`, `--surface-chip`, `--ink-*`) for Frost White compatibility while preserving dark `#0c0c0e` terminal/log canvas readability.
- **`GoblinDiagramModal.tsx`**: Default to `'live'` (`Your Live Mesh`) on open, label the secondary tab `'Reference Blueprint'`, and clean up theme contrast.

## 5. Verification & Deployment Plan

- Update `DESIGN.md` and `.impeccable/design.json` to match the final design system.
- Run `npm run lint`, `npm run typecheck`, `npm test` (plus add unit/component tests if needed for new helpers/API interactions), `npm run build`, and `VITE_STATIC_DEMO=true npm run build:client`.
- Visually verify rendered screenshots across both desktop and mobile viewports (dark + Frost White) via local dev server + headless browser / `.agent/skills/impeccable/scripts/impeccable shot` (and refresh `docs/screenshots/` if appropriate).
- Commit cleanly and push to `origin/main` to trigger GitHub Actions (`pages.yml` -> GitHub Pages live demo, `docker.yml` -> GHCR image) and confirm both workflows pass.
