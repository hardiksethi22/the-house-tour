# Performance and resource usage

The House Tour is meant to run on small homelab hardware next to the services it watches. This
document records what has been measured, how, and what has **not** been measured. All numbers
were produced by the scripts in [`scripts/bench/`](../scripts/bench) and can be reproduced on any
machine with the commands at the end.

- [Summary](#summary)
- [Method](#method)
- [Results by scale](#results-by-scale)
- [Changes and their measured effect](#changes-and-their-measured-effect)
- [Limitations](#limitations)
- [Reproducing](#reproducing)

## Summary

In demo mode, with 1 to 25 synthetic hosts (13 to 277 containers):

- The server uses **80–134 MB RSS** (peak 133 MB at 25 hosts), and its CPU use stays at the
  measurement floor while a dashboard tab is open.
- `/api/overview` answers in **≤ 7 ms at p95** and sends **2.8–12 kB gzipped**.
- The live stream costs **9.5–143 kB per minute** per open tab at an 8 s poll interval.
- An idle dashboard tab keeps a **4–7 MB** JavaScript heap and uses **21–29 ms** of script time
  per minute.

Cost grows roughly linearly with fleet size and stays small in absolute terms at 25 hosts. The
cost of collecting from real infrastructure (SSH, Docker API, HTTP probes) is **not** included;
see [Limitations](#limitations).

## Method

### Scale benchmark: `scripts/bench/scale.mjs`

For each scenario (hosts × containers: 1×10, 5×50, 10×100, 25×250), the script:

1. Writes a synthetic `config.yaml` with that many hosts and containers, `demoMode: true` and
   `pollIntervalMs: 8000`. The actual container counts (13, 57, 112, 277) also include the
   containers that the demo generator always adds: one monitoring agent per host, plus two on
   the first host.
2. Starts the production build (`dist/server`) with `NODE_ENV=production` and isolated temporary
   secrets and audit directories. It records **startup** as the time from spawn until
   `/api/health` answers, polling every 25 ms.
3. Waits 2 s, then records **idle RSS** with `ps`.
4. Sends 30 sequential requests each to `/api/overview` and `/api/config` and records p50 and p95
   **latency** and the decoded body size.
5. Measures **wire size** with an explicit `Accept-Encoding: gzip`, both for one overview
   response and for the event stream over a 25 s window (3 polls + 1 s). Consecutive stream
   events share one compression window, so measuring over a window is more accurate than
   extrapolating from the first event. The window also contains the full snapshot that is sent on
   connect, so the per-minute figures overstate steady-state volume (one snapshot per poll
   interval) by roughly a quarter. Treat them as upper bounds.
6. Opens Chromium (Playwright, 1440×900) and records:
   - **ready**: navigation until the first overview response has rendered;
   - **Servers view**: click until the last host is visible;
   - **DOM nodes** after a forced garbage collection.
7. Returns to the Overview, waits 3 s, then idles for the measurement window (30 s). During the
   window it records browser **script and task time**, **heap**, server **CPU** (cumulative CPU
   time from `ps`) and **RSS with the client connected**.

Server CPU comes from `ps` CPU time, which has 10 ms resolution. Over a 30 s window, one tick is
0.03% of one core, so values at or below 0.03% mean "below what this method can resolve".

### Idle browser cost: `scripts/bench/idle-cost.mjs`

This script opens one page of a running server and records, through the Chrome DevTools
Protocol:

- time to `DOMContentLoaded` and to ready;
- the initial JavaScript size, from Resource Timing;
- script and task time per minute while the tab sits idle;
- style recalculations, layouts and DOM mutations per minute;
- heap size and DOM node count.

`CPU_THROTTLE=4` slows Chromium's CPU 4× to approximate low-power hardware.

### Environment

| | |
| --- | --- |
| Machine | Apple M4 Max, 16 CPU cores, 48 GB RAM, macOS (arm64) |
| Node.js | v25.9.0. CI and the container use Node 22; numbers on Node 22 have not been recorded. |
| Browser | Playwright Chromium, headless |
| Mode | Demo mode, production build, server and browser on the same machine |

A fast desktop CPU is not representative of a Raspberry Pi or a small NAS. Absolute timings
will be higher there; the relative scaling and the byte counts (payload sizes, stream volume)
do not depend on the CPU.

## Results by scale

Run 3, the final run, after every change described below.

| Hosts × containers | 1 × 13 | 5 × 57 | 10 × 112 | 25 × 277 |
| --- | ---: | ---: | ---: | ---: |
| **Server** | | | | |
| Startup to healthy (ms) | 551 | 567 | 485 | 538 |
| RSS, idle → one client (MB) | 103 → 118 | 105 → 124 | 105 → 80¹ | 108 → 133 |
| CPU with one client, 30 s window | ≤ 0.03% | ≤ 0.03% | ≤ 0.03% | ≤ 0.03% |
| **API** | | | | |
| `/api/overview` p50 / p95 (ms) | 1.5 / 2.2 | 1.8 / 6.5 | 2.1 / 3.7 | 4.0 / 5.7 |
| `/api/overview` body → gzip wire (kB) | 15.4 → 2.8 | 54.1 → 4.6 | 101.8 → 6.5 | 244.9 → 12.0 |
| `/api/config` body (kB) | 2.8 | 12.6 | 25.1 | 62.6 |
| Live stream, identity → gzip (kB/min) | 147.7 → 9.5 | 519.7 → 52.9 | 977.6 → 76.5 | 2351.3 → 143.3 |
| **Browser** | | | | |
| Ready (ms) | 297 | 288 | 294 | 318 |
| Servers view (ms)² | 850 | 832 | 849 | 399 |
| DOM nodes: Servers / Overview | 438 / 707 | 999 / 1130 | 1649 / 1653 | 3599 / 3223 |
| Idle script time (ms/min) | 21.3 | 24.5 | 20.5 | 29.1 |
| Idle task time (ms/min) | 217.6 | 225.8 | 263.2 | 369.1 |
| JS heap (MB) | 3.9 | 4.5 | 5.1 | 6.6 |

¹ RSS fluctuates with V8 garbage collection. Across three runs (six samples per scenario: idle
and with a client), every sample fell within 80–134 MB. The **highest value seen in any run** was
119, 124, 126 and 133 MB respectively. Size memory limits from the peak, not the idle value.

² Servers-view timing does not track fleet size. At 1 host it measured 366 ms in run 1 and
850 ms in run 3, so it is dominated by fixed costs and run-to-run noise rather than by the
amount of data. Treat it as "under one second" rather than a precise figure.

Startup times inside the scale benchmark vary between runs (361–681 ms) because other
scenarios, garbage collection and the 25 ms health-check polling interval add noise. A separate,
isolated measurement gave a median of about **395 ms** to healthy, both with and without response
compression.

## Changes and their measured effect

### Code splitting of heavy views

The Security Audit, Diagnostics, Files, topology, Servers and Tailmesh views and the xterm
terminal are now loaded on demand. Measured with `idle-cost.mjs` on the Overview, in two runs
each, before and after the change:

| | Before | After |
| --- | ---: | ---: |
| Initial JavaScript, uncompressed (KiB) | 1190.3 | 479.6 |
| `DOMContentLoaded` (ms) | 235–243 | 22 |
| Ready (ms) | 300–306 | 74–75 |
| Ready, 4× CPU throttle (ms) | 450–522 | 241–360 |
| Idle script time (ms/min) | 215–220 | 34–43 |
| Idle task time (ms/min) | 744–771 | 440–518 |
| JS heap (MB) | 5.1–5.4 | 3.2 |

The production build also ships Brotli and gzip variants of the static assets
(`scripts/precompress.mjs`). Hashed `/assets/*` files are served with
`Cache-Control: immutable`, so repeat visits do not download JavaScript again.

### Compression of API responses and the live stream

JSON responses of 2 kB or more, and the event stream, are gzip-compressed when the client
accepts it ([server/compression.ts](../server/compression.ts)). The decoded data is identical;
only the bytes on the wire change.

| Hosts × containers | 1 × 13 | 5 × 57 | 10 × 112 | 25 × 277 |
| --- | ---: | ---: | ---: | ---: |
| Overview, before → after (kB) | 15.4 → 2.8 | 54.1 → 4.6 | 101.8 → 6.5 | 244.9 → 12.0 |
| Live stream, before → after (kB/min) | 147.7 → 9.5 | 519.7 → 52.9 | 977.6 → 76.5 | 2351.3 → 143.3 |

Compression costs a little server time: at 25 hosts, the median overview latency went from
2.7 ms (run 1) to 3.8–4.0 ms (runs 2 and 3), because the server now compresses about 245 kB per
response. p95 latency stayed within 2–7 ms in all runs, and RSS did not change measurably.

Browser idle task time was lower in both runs after compression was added than in the run
before it:

| Run | 1 × 13 | 5 × 57 | 10 × 112 | 25 × 277 |
| --- | ---: | ---: | ---: | ---: |
| Run 1, before compression | 426 | 433 | 451 | 731 |
| Run 2, with compression | 188 | 203 | 253 | 408 |
| Run 3, with compression | 218 | 226 | 263 | 369 |

Values are idle task time in ms/min. The mechanism has not been isolated, so this is reported
as an observation, not as a claimed improvement.

### Correction: DOM node counts in run 1

Run 1 reported 9,573 DOM nodes for the Overview at 25 hosts. Chrome's DOM node counter includes
detached nodes that are waiting for garbage collection, such as the previous view. The benchmark
now forces a garbage collection before counting, and the corrected value is 3,223. The run 1
node counts in the scale tables above should not be used.

## Limitations

- **Demo mode only.** Demo mode generates synthetic data in-process. It does not open SSH
  sessions, call the Docker API, run HTTP health probes or query Tailscale. In live mode, the
  cost of those connections (SSH handshakes, `docker stats`, probe timeouts) dominates, and it
  scales with the number of hosts and services and with `pollIntervalMs`. **It has not been
  measured.** The concurrency limits and timeouts that bound it are described in
  [ARCHITECTURE.md](../ARCHITECTURE.md#failure-isolation).
- **One machine and one browser.** No measurements exist for ARM single-board computers,
  Firefox, Safari or real mobile devices. The 4× CPU throttle is only an approximation.
- **One client.** Each additional open tab adds one event stream; stream volume per tab is shown
  above. Behavior with many concurrent clients has not been load-tested.
- **Short windows.** Windows of 30 s show steady-state cost, but they cannot detect slow leaks.
  Long-running memory behavior (days) has not been measured.
- **Poll interval.** The benchmark uses an 8 s poll interval to collect more samples in a short
  window. The default is 15 s, which roughly halves stream volume.
- **Tailmesh and terminals.** The Tailmesh graph, the policy matrix and SSH terminals were not
  part of the scale benchmark.

## Reproducing

```bash
npm ci
npx playwright install chromium
npm run build

# Scale benchmark: all four scenarios, 30 s idle window each (a few minutes in total)
npm run bench:scale -- 30
# Or a subset
npm run bench:scale -- 30 1x10 25x250

# Idle cost of a single page against a running server
DEMO_MODE=true NODE_ENV=production node dist/server/server/index.js &
BASE_URL=http://127.0.0.1:3000 npm run bench:idle -- 30 /
BASE_URL=http://127.0.0.1:3000 CPU_THROTTLE=4 npm run bench:idle -- 30 /
```

Both scripts print JSON. Run each scenario more than once and report ranges; single runs vary by
tens of percent on timing metrics.
