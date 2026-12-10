# UI & UX Revamp Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Declutter every view of **The House Tour**, wire up the missing in-app Integrations & API Keys manager and Cluster Attention triage, enrich mobile/container/host UX while keeping and elevating the Apple Liquid Glass 4-theme aesthetic, verify visually and via automated checks, and deploy via `git push` to `origin/main`.

**Architecture:** Preserve all existing Express `/api/*` endpoints, `config/config.yaml` schema, `READ_ONLY=true` guardrails, and `Privacy Mode (⌘⇧P)` redaction while adding non-breaking `envSecretKeys` metadata and cache invalidation on `POST /api/secrets`. On the frontend, extract shared `HostDetailDrawer` and `ContainerDetailDrawer` primitives, unify settings + secrets into `SettingsModal`, simplify top-level chrome/navigation (with a 5-slot mobile dock + `More` sheet), and collapse multi-row header stacks across `Apps`, `Tailmesh`, `Security Audit`, and `Servers & Disks`.

**Tech Stack:** React 19, TypeScript 5.8, Tailwind CSS v4, Express 5, `@xyflow/react`, `@xterm/xterm`, `lucide-react`, Vitest, ESLint (`--max-warnings=0`).

**Spec:** [2026-12-10-ui-ux-revamp-design.md](file:///Users/sethi/IdeaProjects/sethihomelab/docs/superpowers/specs/2026-12-10-ui-ux-revamp-design.md)

## Global Constraints

- Preserve all 4 backdrop themes (`graphite`, `obsidian`, `warm-charcoal`, `white` / Frost White), `Privacy Mode (⌘⇧P)`, `DemoTourGuide`, and `CommandPalette (⌘K / /)`.
- Preserve `READ_ONLY=true` protections: block `POST /api/secrets` with HTTP `403`, disable SSH terminals, file uploads, and audit risk acknowledgements.
- Preserve existing `config/config.yaml` schema and `/api/*` request/response backwards compatibility; never add heavy per-container `docker inspect` calls to overview polling.
- Never mislabel `ContainerInfo.restartPolicy` (`HostConfig.NetworkMode`) as a container restart policy; display accurate `Network Mode` and only show `Privileged` when `c.privileged === true`.
- Keep all tests, ESLint (`--max-warnings=0`), TypeScript (`tsconfig.server.json` & `tsconfig.client.json`), production build, and `VITE_STATIC_DEMO=true` static build green.
- Never commit untracked workspace files unrelated to this task (`.agents/`, `demo/`, `openscreen-demo-plan.md`, `reddit-post.md`, `skills-lock.json`, `config/homelab.yaml`, `config/secrets.json`).

## Review Focus

- **Env-managed secret overwrite confusion**: When a key exists in `process.env`, saving or clearing it via `POST /api/secrets` cannot override `process.env` — verify `envSecretKeys` locks `.env`-managed rows in UI with a clear `Managed via .env` badge.
- **Demo Mode disk mutation on `/api/secrets`**: Submitting the Integrations form while `DEMO_MODE=true` on the backend must return simulated success without writing `config/secrets.json` on disk.
- **False-positive `"Configure API Key"` prompts**: Services authenticating via inline `apiKey` or custom `apiKeyEnv` (stripped by `sanitizeApp`) return `insight.status === 'ok'` — only surface `"Configure API Key →"` when `insight.status === 'auth-needed'` (or auth error) and mapped to `ALLOWED_SECRET_KEYS`.
- **Docker-fallback healthy services looking broken**: Services reachable via `docker-fallback` while HTTP widget timeouts occur must show clean descriptions / container stats on cards rather than `"Awaiting telemetry (Timeout (1.9s))"`.
- **Frost White readability & mobile z-index layering**: `WorkspaceDrawer`, `FileExplorer` preview headers, and `GoblinDiagramModal` must use theme-aware chrome tokens in `white` mode, and mobile `More` sheet (`z-[95]`) must layer cleanly above bottom nav / docked drawer (`z-40`) and below `CommandPalette`/`SettingsModal` (`z-[100]`).

---

### Task 1: Backend Secret Origin Metadata, Demo Guard & Cache Busting

**Files:**
- Modify: `shared/types.ts` (around line 229)
- Modify: `server/secrets.ts` (around line 112)
- Modify: `server/config.ts` (around line 147)
- Modify: `server/imageUpdates.ts` (around line 85)
- Modify: `server/index.ts` (lines 175–188)
- Test: `tests/server.test.ts`

**Interfaces:**
- Produces: `getEnvSecretKeys(): string[]` in `server/secrets.ts`, `clearWudCache(): void` in `server/imageUpdates.ts`, optional `envSecretKeys?: string[]` on `SanitizedHomelabConfig` in `shared/types.ts`, and `POST /api/secrets` response `{ ok: true, demoMode?: boolean, configuredSecretKeys: string[], envSecretKeys: string[] }`.

- [ ] **Step 1: Write failing tests in `tests/server.test.ts`**
  Add tests verifying:
  1. `sanitizeConfig()` includes `envSecretKeys` containing keys set in `process.env` and excludes keys set only in `secrets.json`.
  2. `POST /api/secrets` with `DEMO_MODE=false` saves allowed keys, ignores unknown keys, clears Beszel/WUD caches, and returns updated `configuredSecretKeys` + `envSecretKeys`.
  3. `POST /api/secrets` with `DEMO_MODE=true` (and `READ_ONLY=false`) returns `200` with `demoMode: true` without creating or mutating `HOMELAB_SECRETS` on disk.

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run tests/server.test.ts -t "envSecretKeys|POST /api/secrets"`
  Expected: FAIL (`envSecretKeys` missing, demo guard absent).

- [ ] **Step 3: Implement backend secret helpers & route updates**
  - Add `envSecretKeys?: string[];` to `SanitizedHomelabConfig` in `shared/types.ts`.
  - Add `export function getEnvSecretKeys(): string[]` in `server/secrets.ts` returning `ALLOWED_SECRET_KEYS.filter((k) => Boolean(process.env[k]?.trim()))`.
  - Populate `envSecretKeys: getEnvSecretKeys()` in `sanitizeConfig()` in `server/config.ts` (and `envSecretKeys: []` in `client/src/utils/staticDemo.ts`).
  - Export `clearWudCache(): void` in `server/imageUpdates.ts` (`wudCache = null; updateCache.clear();`).
  - In `server/index.ts` `POST /api/secrets`: keep `isReadOnlyMode()` check first (`403`), add `if (isReqDemo(req))` short-circuit returning `{ ok: true, demoMode: true, configuredSecretKeys: getConfiguredSecretKeys(), envSecretKeys: getEnvSecretKeys() }`, then after `saveSecrets(body || {})` call `clearBeszelMetricsCache()`, `clearWudCache()`, `await telemetry.getOverview(true)`, and return `{ ok: true, configuredSecretKeys: getConfiguredSecretKeys(), envSecretKeys: getEnvSecretKeys() }`.

- [ ] **Step 4: Run tests to verify pass**
  Run: `npx vitest run tests/server.test.ts`
  Expected: PASS (all existing + new tests green).

- [ ] **Step 5: Commit**
  ```bash
  git add shared/types.ts server/secrets.ts server/config.ts server/imageUpdates.ts server/index.ts client/src/utils/staticDemo.ts tests/server.test.ts
  git commit -m "feat(secrets): expose envSecretKeys, demo-mode write guard & cache invalidation"
  ```

---

### Task 2: Design Tokens, Shared Inspection Drawers, Nav Rail & Mobile More Sheet

**Files:**
- Modify: `client/src/styles/glass.css`
- Create: `client/src/components/HostDetailDrawer.tsx`
- Create: `client/src/components/ContainerDetailDrawer.tsx`
- Create: `client/src/components/MobileMoreSheet.tsx`
- Modify: `client/src/components/LeftNavRail.tsx`
- Modify: `client/src/App.tsx`
- Test: `tests/ui_helpers.test.ts` (client utility/helper assertions as needed)

**Interfaces:**
- Produces:
  - `HostDetailDrawer({ open, server, telemetry, readOnly, hostFsPrefix, onClose, onOpenTerminal, onBrowseFiles, onInspectDisks })`
  - `ContainerDetailDrawer({ open, container, linkedApp, readOnly, onClose, onOpenLogs, onCopyPullCmd })`
  - `MobileMoreSheet({ open, activePage, readOnly, demoMode, privacyEnabled, auditCriticalCount, tabsCount, onClose, onNavigate, onOpenSettings, onOpenGoblin, onTogglePrivacy })`

- [ ] **Step 1: Refine `client/src/styles/glass.css` accessibility & browser surface tokens**
  - Add `:focus-visible` ring styling (`outline: 2px solid rgba(141, 199, 255, 0.72); outline-offset: 2px;` dark, `rgba(37, 99, 235, 0.65)` in `[data-theme="white"]`), `::selection` tokens for dark & white themes, `--surface-terminal-chrome` / `--surface-panel-header` tokens so toolbars adapt smoothly in Frost White, and remove decorative `.animate-float-slow` from idle mascots (or restrict to subtle hover).

- [ ] **Step 2: Create `HostDetailDrawer.tsx` and `ContainerDetailDrawer.tsx`**
  - Consolidate the duplicate host inspection drawers from `ServerCard.tsx` and `ServersAndDisks.tsx` into `HostDetailDrawer.tsx` (status & uptime, CPU & load, memory & swap, thermal & battery, Tailscale IP/endpoint, processor model, mounted storage list with redacted paths, error card, and `Open SSH` / `Browse Files` / optional `Disks & Stack` footer actions).
  - Build `ContainerDetailDrawer.tsx` with runtime status, CPU/RAM + `memoryLimitMb`, image ref + `imageUpdate` target tag (`formatImageUpdateLabel`), `networks`, `networkMode` (labeling `c.restartPolicy === 'host'` or `'bridge'` accurately as **Network Mode** rather than Restart Policy), conditional `Privileged` warning badge when `container.privileged === true`, port chips, volume mounts, and footer actions (`Stream Logs`, `Copy Pull`, and `Open App` anchor when `linkedApp` exists).

- [ ] **Step 3: Refactor `LeftNavRail.tsx`, create `MobileMoreSheet.tsx`, and declutter `App.tsx` topbar + mobile dock**
  - Group `WORKSPACE_NAV_ITEMS` in `LeftNavRail.tsx` into 3 quiet groups (`Monitor`: Overview, Apps, Flows; `Network & Posture`: Tailmesh, Security Audit; `Infrastructure`: Servers & Disks, Files, Terminals) with subtle group spacing and single-line active/badge clarity.
  - Declutter `App.tsx` header: remove the redundant standalone `Sun/Moon` theme button (keeping `Tour` [demo only], `Privacy`, `Search ⌘K`, `Settings`, `Refresh`, and `Sign out` [password auth only]).
  - Update mobile bottom nav (`App.tsx`) to 5 balanced destinations: `Home` (`overview`), `Apps` (`apps`), `Nodes` (`servers`), `Mesh` (`tailmesh`), and `More` (opens `MobileMoreSheet` at `z-[95]` with `Security Audit`, `Flows`, `Files`, `Terminals`, `Rack Blueprint`, `Settings`, and `Privacy Mode`, surfacing alert/tab indicators).

- [ ] **Step 4: Run `npm run typecheck && npm run lint`**
  Expected: PASS with 0 errors and 0 warnings.

- [ ] **Step 5: Commit**
  ```bash
  git add client/src/styles/glass.css client/src/components/HostDetailDrawer.tsx client/src/components/ContainerDetailDrawer.tsx client/src/components/MobileMoreSheet.tsx client/src/components/LeftNavRail.tsx client/src/App.tsx
  git commit -m "ui: extract shared detail drawers, declutter topbar/nav & add mobile More sheet"
  ```

---

### Task 3: Unified Settings & Integrations Vault (`SettingsModal` + `CommandPalette`)

**Files:**
- Create: `client/src/components/SettingsModal.tsx` (replacing `client/src/components/SlidersPopover.tsx`)
- Modify: `client/src/components/CommandPalette.tsx`
- Modify: `client/src/App.tsx`
- Delete: `client/src/components/SlidersPopover.tsx` (after updating imports)
- Test: `tests/ui_helpers.test.ts`

**Interfaces:**
- Produces:
  - `INTEGRATION_SECRET_GROUPS` metadata helper mapping `insightConfig.type` (`immich`, `jellyfin`, `radarr`, `sonarr`, `prowlarr`, `seerr`, `beszel`, `qbittorrent`, `uptime-kuma`, `wud`, `tailscale`) -> secret key definitions (`IMMICH_API_KEY`, etc.).
  - `SettingsModal({ open, initialTab, highlightSecretKey, settings, config, appInsights, staticDemo, onChangeAppearance, onResetAppearance, onSaveSecrets, onClose })`
  - `CommandPalette` callbacks: `onOpenIntegrations: () => void`, `onSelectTheme: (theme: CanonicalBackdropTheme) => void`.

- [ ] **Step 1: Write unit tests for `getIntegrationSecretMeta` / secret group resolution in `tests/ui_helpers.test.ts`**
  Verify every backend `ALLOWED_SECRET_KEYS` entry maps cleanly to a human label, service group, and `insightConfig.type` lookup (e.g., `immich` -> `IMMICH_API_KEY`, `beszel` -> `BESZEL_EMAIL` / `BESZEL_PASSWORD`, `tailscale` -> `TAILSCALE_API_KEY`).

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run tests/ui_helpers.test.ts`
  Expected: FAIL until helper is implemented.

- [ ] **Step 3: Build `SettingsModal.tsx` and update `App.tsx` + `CommandPalette.tsx`**
  - Implement `SettingsModal.tsx` with two clean tabs (`Appearance` | `Integrations`):
    - **Appearance tab**: preserves all 4 theme swatches, Background Dim, Flow Speed, Refresh Interval, `Node Mascots`, `Compact Card Density`, and `Reset to Defaults`.
    - **Integrations tab**: orders configured services first (`config.apps` + `config.tailscale`), displays `Managed via .env` (locked input when in `config.envSecretKeys`), `Saved` (editable/clearable write-only input when in `config.configuredSecretKeys` and not in `envSecretKeys`), or `Not set`, plus live `appInsights` health hint (`Telemetry OK` / `Auth error`) and `Save & Sync Telemetry` button calling `onSaveSecrets(updates)` (`POST /api/secrets` -> `fetchConfig()` + `fetchOverview(true)`).
    - Respects `config.readOnly` (disables mutations, shows `.env` / `HOMELAB_SECRETS` guidance) and `staticDemo` / `config.demoMode` (shows interactive simulated state clearly labeled).
  - Add `Open Integrations & API Keys` and `Switch Theme: Graphite / Obsidian / Warm Carbon / Frost White` actions in `CommandPalette.tsx`.
  - Wire `SettingsModal` in `App.tsx` and remove obsolete `SlidersPopover.tsx`.

- [ ] **Step 4: Run `npm run lint && npm run typecheck && npm test`**
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add client/src/components/SettingsModal.tsx client/src/components/CommandPalette.tsx client/src/App.tsx tests/ui_helpers.test.ts
  git rm client/src/components/SlidersPopover.tsx
  git commit -m "feat(ui): add unified SettingsModal with Integrations & API Keys manager"
  ```

---

### Task 4: Overview Cluster Triage, Cleaner `ServerCard` & Calm `Apps` Cards

**Files:**
- Modify: `client/src/utils/health.ts`
- Modify: `client/src/components/OverviewInsights.tsx`
- Modify: `client/src/components/ServerCard.tsx`
- Modify: `client/src/components/AppsAndInsights.tsx`
- Modify: `client/src/utils/staticDemo.ts`
- Modify: `client/src/App.tsx`
- Test: `tests/ui_helpers.test.ts`

**Interfaces:**
- Produces: `buildClusterAttentionItems(...)` helper in `OverviewInsights.tsx` (testable pure function), refined `getServiceHealthPresentation(...)` in `client/src/utils/health.ts`, and `onConfigureSecret?: (insightType: string) => void` prop on `AppsAndInsights`.

- [ ] **Step 1: Write failing tests in `tests/ui_helpers.test.ts`**
  Test:
  1. `getServiceHealthPresentation` returns calm non-timeout copy when `health.probeSource === 'docker-fallback'` even if `insight.summary` starts with `"Awaiting telemetry (Timeout"`, while preserving `reason` for the detail drawer.
  2. `buildClusterAttentionItems` aggregates offline hosts, disk warnings, degraded/down apps, pending container image updates, and `auditCriticalCount > 0` in priority order, returning empty array when cluster is healthy.

- [ ] **Step 2: Run test to verify it fails**
  Run: `npx vitest run tests/ui_helpers.test.ts`
  Expected: FAIL.

- [ ] **Step 3: Implement `Overview`, `ServerCard`, `AppsAndInsights`, and `staticDemo.ts` updates**
  - `OverviewInsights.tsx`: upgrade `OverviewClusterStrip` bottom strip into the **Cluster Attention** bar (accepting `auditCriticalCount`, `onNavigateAudit`, `onNavigateApps`) showing calm healthy summary when clear or clickable triage chips when attention items exist. Keep `Key Services` + `Control Planes` crisp and balanced.
  - `App.tsx`: remove the artificial `config.servers.length === 3` filler `Mesh Pulse` card (`lines 705–739`), pass `auditCriticalCount` & `onNavigateAudit` into `OverviewClusterStrip`, and pass `onConfigureSecret` to `AppsAndInsights` (opening `SettingsModal` to `'integrations'` focused on that key).
  - `ServerCard.tsx`: swap internal `DetailSideCard` for shared `HostDetailDrawer` and streamline metadata/footer buttons.
  - `AppsAndInsights.tsx` & `health.ts`: collapse header controls into one responsive bar; remove noisy stacked micro-badges (`auto`, `No API`, `via Docker` cluttering every card), surfacing only essential update/attention indicators on cards while moving full diagnostics + `"Configure API Key →"` (gated on `insight.status === 'auth-needed'` or auth error + supported key mapping) into the `DetailSideCard`.
  - `staticDemo.ts`: include sample `imageUpdate` (`update-available`) on 1–2 demo containers and an active critical/warn finding in `buildStaticDemoAuditLatest` so the static demo cleanly showcases Cluster Attention & update pills (respecting existing tests).

- [ ] **Step 4: Run `npm run lint && npm run typecheck && npm test`**
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add client/src/utils/health.ts client/src/components/OverviewInsights.tsx client/src/components/ServerCard.tsx client/src/components/AppsAndInsights.tsx client/src/utils/staticDemo.ts client/src/App.tsx tests/ui_helpers.test.ts
  git commit -m "feat(ui): add Cluster Attention triage bar, calm Apps cards & cleaner ServerCard"
  ```

---

### Task 5: Declutter Tailmesh, Security Audit & Servers/Disks Views

**Files:**
- Modify: `client/src/components/tailmesh/TailmeshView.tsx`
- Modify: `client/src/components/tailmesh/TailmeshGraph.tsx`
- Modify: `client/src/components/audit/SecurityAuditView.tsx`
- Modify: `client/src/components/audit/AuditHistoryPanel.tsx`
- Modify: `client/src/components/ServersAndDisks.tsx`

- [ ] **Step 1: Collapse `TailmeshView.tsx` + `TailmeshGraph.tsx` stacked chrome**
  - Combine title, tailnet pill, `Graph | Matrix | Table` segmented control, `Ping All`, `Auto`, and `Refresh` into one streamlined command bar.
  - Combine the 5-metric summary strip with the peer filter pills (`All | Servers | Direct | DERP`) and Graph overlay toggles (`Zones`, `ACL Ports`, `Blocked`) into a single tight inline toolbar.
  - Move the `Direct / DERP / Blocked / Subnet` legend inside `TailmeshGraph.tsx` as a compact floating frosted pill so the graph gains ~140px of vertical height.

- [ ] **Step 2: Streamline `SecurityAuditView.tsx` & `AuditHistoryPanel.tsx`**
  - Unify Posture Header + 4 clickable Severity Summary chips (`Critical`, `Warnings`, `Passed`, `Accepted`) inside one structured top card.
  - Consolidate Perimeter Layers & Node Scorecards behind a compact `By Node` | `By Layer` scope strip (dense single-row cards) so Findings Explorer appears directly above the fold.
  - Replace native `<select>` dropdowns in the Findings toolbar with crisp themed filter chips/menu controls matching the Liquid Glass palette.
  - Make `AuditHistoryPanel` collapsed by default (`useState(false)`) showing latest timestamp, counts, and delta diff summary inline on the header button.

- [ ] **Step 3: Declutter `ServersAndDisks.tsx`**
  - On `Storage & Disks`, replace the duplicated 4-box telemetry grid per server with a sleek 1-line host header (`status dot`, name, IP, OS/arch, inline `CPU · RAM · Temp · Uptime` pills, and `Console`, `Files`, `SSH`, `Inspect` buttons) directly above the Disks & NFS Mounts grid.
  - Remove accidental card-body host filter toggling on `Storage & Disks`; wire `Inspect` to shared `HostDetailDrawer` and Container rows to shared `ContainerDetailDrawer` (with `linkedApp` resolution).

- [ ] **Step 4: Run `npm run lint && npm run typecheck && npm test`**
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add client/src/components/tailmesh/TailmeshView.tsx client/src/components/tailmesh/TailmeshGraph.tsx client/src/components/audit/SecurityAuditView.tsx client/src/components/audit/AuditHistoryPanel.tsx client/src/components/ServersAndDisks.tsx
  git commit -m "ui: declutter Tailmesh, Security Audit & Servers/Disks layouts"
  ```

---

### Task 6: Theme-Consistent Flows, Files, Terminals & Rack Blueprint + Demo Tour Sync

**Files:**
- Modify: `client/src/components/FlowTopology.tsx`
- Modify: `client/src/components/FileExplorer.tsx`
- Modify: `client/src/components/WorkspaceDrawer.tsx`
- Modify: `client/src/components/GoblinDiagramModal.tsx`
- Modify: `client/src/components/DemoTourGuide.tsx`

- [ ] **Step 1: Adapt `WorkspaceDrawer.tsx` and `FileExplorer.tsx` chrome to CSS theme tokens**
  - Replace hardcoded `bg-[#121215]` / `text-zinc-*` on `WorkspaceDrawer` tab bar, logs toolbar, and empty state (`tabs.length === 0`) and `FileExplorer` preview header with theme variables (`glass-chrome`, `surface-chip`, `ink-1`, `ink-2`, `ink-3`) so Frost White renders cleanly while keeping xterm/log text areas dark `#0c0c0e` for ANSI readability.

- [ ] **Step 2: Refine `FlowTopology.tsx`, `GoblinDiagramModal.tsx`, and `DemoTourGuide.tsx`**
  - `FlowTopology.tsx`: tighten header padding and ensure mobile pipeline inspector cards flow cleanly without cramped edges.
  - `GoblinDiagramModal.tsx`: default `mode` to `'live'` (`Your Live Mesh`) and label secondary tab `Reference Blueprint`, theming top bar with CSS chrome tokens.
  - `DemoTourGuide.tsx`: update step copy to match the 4 themes (`Graphite`, `Obsidian`, `Warm Carbon`, `Frost White`) and highlight Integrations/Secrets & Cluster Attention.

- [ ] **Step 3: Run full code verification**
  Run: `npm run lint && npm run typecheck && npm test && npm run build && VITE_STATIC_DEMO=true npm run build:client`
  Expected: All checks and both builds succeed cleanly.

- [ ] **Step 4: Commit**
  ```bash
  git add client/src/components/FlowTopology.tsx client/src/components/FileExplorer.tsx client/src/components/WorkspaceDrawer.tsx client/src/components/GoblinDiagramModal.tsx client/src/components/DemoTourGuide.tsx
  git commit -m "ui: harmonize Frost White chrome in Drawer/Files, default live Rack Blueprint & sync tour"
  ```

---

### Task 7: Visual Inspection, Finish Review, Design System Docs & GitHub Deploy

**Files:**
- Create: `DESIGN.md`
- Create: `.impeccable/design.json`
- Modify (if captured): `docs/screenshots/*.png`

- [ ] **Step 1: Visual & interactive verification across breakpoints and themes**
  - Launch local preview (`DEMO_MODE=true npm run dev` or production build `DEMO_MODE=true node dist/server/server/index.js`) and inspect desktop (`1440px`), tablet (`768px`), and mobile (`375px`) across Dark (`graphite`) and `Frost White` (`white`) using `.agent/skills/impeccable/scripts/impeccable shot` (or Playwright/browser capture + `read_file`), verifying all 8 views, `SettingsModal` (`Appearance` + `Integrations`), `HostDetailDrawer`, `ContainerDetailDrawer`, `MobileMoreSheet`, and `Privacy Mode (⌘⇧P)`.
  - Run `.agent/skills/impeccable/scripts/impeccable detect --json` on modified frontend targets and resolve any mechanical findings.

- [ ] **Step 2: Independent review gate (`impeccable-finish-reviewer` & `code-reviewer`)**
  - Run a fresh `code-reviewer` pass on the full diff and a fresh finish-review pass (`impeccable/reference/craft-floor.md` + screenshots) fixing any material gaps before finalizing.

- [ ] **Step 3: Document Design System & Refresh Screenshots**
  - Generate `DESIGN.md` and `.impeccable/design.json` matching `impeccable/reference/document.md`.
  - Update `docs/screenshots/*.png` (with Privacy Mode enabled and Tour closed) so README screenshots reflect the revamped UI accurately.

- [ ] **Step 4: Final verification, commit, push to `origin/main` & verify CI/CD deploy**
  - Run `npm run lint && npm run typecheck && npm test && npm run build && VITE_STATIC_DEMO=true npm run build:client`.
  - Stage only task-related files (plus `PRODUCT.md`, `DESIGN.md`, `.impeccable/design.json`, `docs/superpowers/`, `docs/screenshots/`), verify `git status` excludes untracked scratch/config files, commit, and `git push origin main`.
  - Watch `gh run list` / `gh run watch` until both **Deploy Static Demo to GitHub Pages** (`pages.yml`) and **Build & Push Docker Image** (`docker.yml`) complete cleanly with green status!
