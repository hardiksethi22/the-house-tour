# Security policy

The House Tour holds SSH keys and can open terminals on your hosts, so security reports are
taken seriously and handled before feature work.

## Reporting a vulnerability

**Please do not open a public issue, discussion or pull request for a vulnerability.**

Report it privately through GitHub:
<https://github.com/hardiksethi22/the-house-tour/security/advisories/new>
(Security tab → **Report a vulnerability**).

If that link is unavailable, open an issue titled "Security contact request" with no details, and
the maintainer will arrange a private channel.

Please include:

- The affected version (image tag or commit) and deployment mode: auth mode, `READ_ONLY`, demo
  or live, and whether a proxy is used.
- Steps to reproduce, or a proof of concept, against a demo or test setup.
- The impact as you understand it.

Do not include real credentials, IP addresses or hostnames from your infrastructure. Synthetic
values are fine.

### What to expect

This is a volunteer-maintained project, so these are goals, not guarantees:

- An acknowledgement within 7 days.
- An initial assessment, including whether the report is accepted, within 14 days.
- Coordinated disclosure: a fix is released before details are published, with credit to you
  unless you prefer otherwise. Please allow up to 90 days before public disclosure.

## Supported versions

Fixes are made on `main` and shipped in the next release. Only the latest release is supported.
Pin a release tag in production and upgrade promptly when a security release is published; see
[upgrades](docs/operations.md#upgrades-and-rollback).

## Scope

In scope:

- Authentication or authorization bypass, including over WebSockets.
- Host-header, Origin, CSRF or DNS-rebinding bypasses.
- Command injection, path traversal or symlink escapes in the terminal, file browser, audit or
  collectors.
- Credentials or secrets exposed through the API, logs, the client bundle or the container image.
- A monitored host or external API being able to execute code in the dashboard or the browser.
- Demo mode reaching real infrastructure.
- Vulnerabilities in the published container image that are fixable by us.

Out of scope, because they are documented behavior (see the
[threat model](docs/threat-model.md#residual-risks-and-limitations)):

- Anything an authenticated user can do. There is a single admin role, and terminals have the
  SSH account's rights.
- Deployments that ignore the documented assumptions, such as `ALLOW_INSECURE_NO_AUTH=true`,
  `SSH_STRICT_HOST_KEY=false`, a public port without authentication, or an untrusted proxy in
  `TRUSTED_PROXY_IPS`.
- Privacy Mode failing to hide a value from someone who can open developer tools. It is a display
  filter. A value that is shown **unmasked on screen** while Privacy Mode is on is a bug; please
  report it as a normal issue, without the real value.
- Missing hardening headers with no demonstrated impact, and self-XSS.
- Denial of service that requires authentication.

## Security model in brief

- The server binds `127.0.0.1` by default and refuses to start in live mode on another address
  without authentication.
- Authentication is a built-in password (bcrypt or scrypt, rate-limited) or a trusted proxy that
  supplies the user's identity (Tailscale Serve or SSO).
- Host and Origin checks protect against DNS rebinding and CSRF; a strict CSP limits script
  sources.
- SSH host keys are verified strictly. Commands are fixed, and user input is passed as data.
- The container runs as non-root with a read-only filesystem and no capabilities.

Full details, trust boundaries and the tests that enforce them:
[docs/threat-model.md](docs/threat-model.md). Hardened deployment:
[docs/operations.md](docs/operations.md).

## Automated checks

Every pull request runs dependency auditing, dependency review, CodeQL, secret scanning with
Gitleaks and a container image scan with Trivy. Dependabot proposes dependency and action updates
weekly.
