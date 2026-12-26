# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary**: Self-hosters and homelab operators managing multi-node Tailscale + Docker clusters (cloud VPS, home NAS/compute nodes, edge devices) from desktop or mobile browsers.
- **Secondary**: Open-source evaluators and community visitors exploring the hosted static demo (`VITE_STATIC_DEMO=true` / `?demo=1&tour=1`) without running a backend.

## Product Purpose

**The House Tour** unifies multi-host hardware telemetry, Docker container health and image update tracking, live log streaming, interactive service & Tailscale mesh topologies, strictly read-only multi-node security posture auditing, safe remote filesystem browsing, and in-browser SSH terminals inside a single config-driven command center.

## Positioning

A declarative, single-YAML-configured command center built around Tailscale overlay visibility, strictly read-only security verification, and one-click Privacy Mode (`⌘⇧P`) redaction—offering zero-setup static demo exploration alongside self-hosted production Docker + Socket Proxy deployment.

## Operating Context

- **Live self-hosted mode**: Deployed via Docker Compose (`network_mode: host`, non-root `node` user, optional read-only `docker-socket-proxy` and `sops`/`age` RAM-backed secrets) over Tailscale or Reverse-Proxy ForwardAuth / bcrypt password auth.
- **Static & Demo modes**: Runs with zero backend via `DEMO_MODE=true`, `?demo=1`, or GitHub Pages static build (`VITE_STATIC_DEMO=true`), accompanied by an interactive 9-step guided tour.
- **Desktop & mobile workflows**: Desktop operators monitor telemetry, logs, and SSH shells side-by-side; mobile operators quickly check cluster/node health, Tailmesh connectivity, and audit posture.

## Capabilities and Constraints

- **9 primary workspace views**: `Overview`, `Apps`, `Flows`, `Tailmesh`, `Security Audit`, `Servers & Disks`, `Jobs`, `Files`, and `Terminals`.
- **Privacy Mode (`⌘⇧P`)**: Deterministic client-side redaction of IPv4/IPv6 addresses (RFC 5737 / 6598 / 3849), hostnames, URLs, `<a href>` attributes, DERP region codes, paths, logs, and terminal prompts across every surface.
- **Security guardrails**: `READ_ONLY=true` disables SSH sessions, secret writes (`POST /api/secrets`), file uploads, container/stack controls, scheduled job mutations, and audit risk acknowledgement; security audit checks remain strictly read-only.
- **Visual identity constraint**: Keep and elevate the Apple Liquid Glass aesthetic across its 4 supported themes (`graphite`, `obsidian`, `warm-charcoal`, `white` / Frost White).
- **API & deployment compatibility**: Preserve all `/api/*` endpoints, `config/config.yaml` schema, `docker-compose.yml`, and GitHub Actions deployment workflows (`pages.yml` -> GitHub Pages, `docker.yml` -> GHCR).

## Brand Commitments

- Product name: **The House Tour** (default workspace brand: `Homelab Control`).
- Interactive features to preserve: Guided Walkthrough Tour (`DemoTourGuide`), Privacy Mode (`⌘⇧P`), Command Palette (`⌘K` / `/`), Node Mascots toggle (`AnimeMascots`), and Hardware Rack Blueprint (`GoblinDiagramModal`).

## Evidence on Hand

- Production React/TypeScript client (`client/src/`), Express/WebSocket backend (`server/`), shared schemas (`shared/`), and Vitest suites (`tests/server.test.ts`, `tests/tailmesh_audit.test.ts`).
- Reference captures of all 6 primary views in `docs/screenshots/`.
- Automated GitHub Pages + GHCR CI/CD pipelines in `.github/workflows/`.

## Product Principles

1. **Operate-first clarity**: Scanability, restrained visual weight, and zero redundant chrome outrank decorative containers.
2. **Say it once**: Never repeat identical telemetry strips, noisy placeholder errors, or overlapping filter bars across views.
3. **Safe by default**: Respect `READ_ONLY=true`, `Privacy Mode`, and strict read-only audit semantics everywhere—including newly wired API key configuration.
4. **Every surface works on mobile**: All 9 views and core workflows remain cleanly accessible on 320px–768px screens as well as wide desktops.
