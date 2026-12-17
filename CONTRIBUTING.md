# Contributing

Thanks for your interest in The House Tour. Bug reports, documentation fixes and focused
improvements are welcome. This is a small, volunteer-maintained project, so please read this
first. It keeps reviews quick and avoids wasted work.

- [Before you start](#before-you-start)
- [Development setup](#development-setup)
- [Checks](#checks)
- [Pull requests](#pull-requests)
- [Coding guidelines](#coding-guidelines)
- [Reporting bugs and requesting features](#reporting-bugs-and-requesting-features)

## Before you start

- Read [PRODUCT.md](PRODUCT.md). It defines what the project is and is not. Changes that turn it
  into a generic dashboard, add mandatory cloud services, or weaken a security default will be
  declined, however well they are built.
- For anything larger than a bug fix, open an issue first to agree on the approach.
- **Security vulnerabilities go through [SECURITY.md](SECURITY.md), never a public issue or pull
  request.**
- Never include real hostnames, IP addresses, tailnet names, keys or screenshots of your own
  infrastructure in issues, pull requests, tests or fixtures. Use demo mode, or the documentation
  ranges `192.0.2.0/24`, `198.51.100.0/24` and `203.0.113.0/24`, and `100.64.0.0/10` for tailnet
  addresses.

## Development setup

You need Node.js 22 (the version CI and the container use) and npm. Docker is optional; you
only need it for the container checks.

```bash
git clone https://github.com/hardiksethi22/the-house-tour.git
cd the-house-tour
npm ci
DEMO_MODE=true npm run dev
```

- `npm run dev` starts the API on `http://localhost:3000` with `tsx watch`, and Vite on
  `http://localhost:5173`, which proxies `/api` and `/ws` to the API. Open the Vite URL.
- With no `config/config.yaml`, the example configuration is used and demo mode is forced, so
  everything works without infrastructure.
- To develop against real hosts, copy `config/config.example.yaml` to `config/config.yaml` and
  `.env.example` to `.env`; see [docs/configuration.md](docs/configuration.md). Both files are
  ignored by git.

Orientation: [ARCHITECTURE.md](ARCHITECTURE.md) explains how the pieces fit together, and
[docs/threat-model.md](docs/threat-model.md) explains which boundaries must not regress.

## Checks

CI runs all of these on every pull request ([.github/workflows/ci.yml](.github/workflows/ci.yml)).
Run the relevant ones locally before pushing:

```bash
npm run lint            # ESLint, zero warnings allowed
npm run typecheck       # server, client and tests
npm test                # Vitest unit and integration tests
npm run test:coverage   # the same, with a coverage report in coverage/
npm run build           # client + precompression + server
```

End-to-end journeys and accessibility checks (Playwright + axe) run against the production build
in demo mode on port 3920 (`E2E_PORT` changes it). They run in four Playwright projects:
`desktop` and `mobile` (Chromium), `firefox` and `webkit`.

```bash
npx playwright install chromium firefox webkit   # once
npm run build && npm run test:e2e
npm run test:e2e -- --project=desktop             # a faster single-engine loop
```

Container, supply-chain and workflow checks (need Docker):

```bash
docker build -t the-house-tour:local . && scripts/ci/container-smoke.sh the-house-tour:local
npm audit --omit=dev --audit-level=high
docker run --rm -v "$PWD":/repo:ro --workdir /repo rhysd/actionlint:1.7.12 -color
docker run --rm -v "$PWD":/repo:ro --workdir /repo ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --redact --no-banner
```

README screenshots in `docs/screenshots/` come from demo mode. After a visible UI change,
recapture them (starts its own demo server on port 3940):

```bash
npm run build && npm run screenshots
```

Performance benchmarks (optional; numbers depend on your machine). See
[docs/performance.md](docs/performance.md):

```bash
npm run build && npm run bench:scale -- 30   # 1–25 synthetic hosts, 30 s per scenario
BASE_URL=http://127.0.0.1:3000 npm run bench:idle   # idle tab cost; needs a running server
```

## Pull requests

- Keep each pull request to one logical change. Unrelated refactors make review slow.
- Add or update tests for behavior changes. Security-relevant changes (auth, Host or Origin
  checks, SSH, files, WebSockets, anything that reaches a shell) **need** a regression test that
  fails without the fix.
- Update the documentation the change affects (README, `docs/`, `ARCHITECTURE.md`), and add a
  line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for user-visible changes.
- UI changes: include before and after screenshots **taken in demo mode** for desktop and mobile
  widths, and check them with Privacy Mode on as well.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/), as in the
  existing history: `fix(security): …`, `feat(tailmesh): …`, `docs: …`, `test: …`, `ci: …`.
- By contributing, you agree that your contribution is licensed under the [MIT License](LICENSE).

## Coding guidelines

- **TypeScript everywhere**, in strict mode. Avoid `any` and non-null assertions on data from
  outside the process; validate it with zod at the boundary
  ([server/schema.ts](server/schema.ts), [server/validation.ts](server/validation.ts)).
- **Treat infrastructure output as untrusted data.** Never interpolate it, or anything from a
  request, into a shell command. Use `execFile` with an argument array locally, or the
  base64-and-positional-argument pattern in [server/files.ts](server/files.ts) remotely.
- **Bound everything:** every network call needs a timeout, and every buffer, list or cache needs
  a size limit.
- **Failures stay local.** A failing host, check or integration must degrade only its own card.
  Show missing data as unavailable, never as `0`.
- **Demo mode must never reach real infrastructure.** New data sources need a demo branch and
  synthetic data.
- **Privacy Mode:** render new identifiers (IPs, hostnames, users, paths) through the privacy
  helpers in [client/src/utils/privacy.tsx](client/src/utils/privacy.tsx).
- **Accessibility:** use real buttons and links, labels for icon-only controls, and visible focus.
  Never rely on color alone to convey status. The axe checks in `e2e/a11y.spec.ts` must stay clean.
- **Dependencies:** prefer the standard library and existing dependencies. A new runtime
  dependency needs a clear justification in the pull request.
- There is no automatic formatter. Match the surrounding style (2-space indentation, single
  quotes, semicolons, trailing commas) and keep diffs free of unrelated reformatting.

## Reporting bugs and requesting features

Use the issue templates. For bugs, include the version (image tag or commit), the deployment
mode, steps to reproduce, and the relevant `docker compose logs` output, with any identifiers
redacted. Feature requests should describe the problem you are trying to solve; see
[PRODUCT.md](PRODUCT.md) for what fits the project.

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
