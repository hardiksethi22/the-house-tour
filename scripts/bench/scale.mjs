#!/usr/bin/env node
// Scale benchmark: runs the production server in demo mode against synthetic configs of
// increasing size and measures server and browser cost. No real infrastructure is contacted.
//
// Usage: npm run build && npm run bench:scale -- [windowSeconds] [scenario...]
//   scenarios: 1x10 5x50 10x100 25x250 (hosts x containers, default: all)
// Requires `npx playwright install chromium`.
/* global setTimeout, fetch, AbortController, TextDecoder, performance, requestAnimationFrame -- Node 20+ globals; requestAnimationFrame runs inside page.evaluate */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium } from '@playwright/test';

const windowSeconds = Number(process.argv[2] || 30);
const requested = process.argv.slice(3);
const SCENARIOS = [
  [1, 10],
  [5, 50],
  [10, 100],
  [25, 250],
].filter(([h, c]) => requested.length === 0 || requested.includes(`${h}x${c}`));
const POLL_MS = 8000;
const SERVER_ENTRY = path.resolve('dist/server/server/index.js');
const CATEGORIES = ['media', 'photos', 'observability', 'productivity', 'network'];

if (!fs.existsSync(SERVER_ENTRY)) {
  console.error('Run `npm run build` first.');
  process.exit(1);
}

function syntheticConfig(hosts, containers) {
  const perHost = Math.max(1, Math.round(containers / hosts));
  const lines = [`demoMode: true`, `pollIntervalMs: ${POLL_MS}`, `app:`, `  title: Scale Bench`, `nodes:`];
  for (let h = 1; h <= hosts; h++) {
    const id = `host-${String(h).padStart(2, '0')}`;
    lines.push(
      `  - id: ${id}`,
      `    name: ${id}`,
      `    hostname: ${id}`,
      `    os: Ubuntu 24.04 LTS`,
      `    arch: x86_64`,
      `    host: 100.64.${Math.floor(h / 250)}.${(h % 250) + 1}`,
      `    sshUser: ops`,
      `    dockerEndpoint: tcp://127.0.0.1:2375`,
      `    metricsMode: local-linux`,
      `    mounts: [/]`,
      `    specs: { cores: 8, memoryGb: 32, diskGb: 500 }`,
    );
  }
  lines.push('services:');
  for (let h = 1; h <= hosts; h++) {
    const hostId = `host-${String(h).padStart(2, '0')}`;
    for (let c = 1; c <= perHost; c++) {
      const id = `${hostId}-svc-${String(c).padStart(2, '0')}`;
      lines.push(
        `  - id: ${id}`,
        `    name: Service ${h}.${c}`,
        `    category: ${CATEGORIES[c % CATEGORIES.length]}`,
        `    serverId: ${hostId}`,
        `    containerName: ${id}`,
        `    url: http://100.64.${Math.floor(h / 250)}.${(h % 250) + 1}:${8000 + c}`,
      );
    }
  }
  lines.push('flows: []');
  return `${lines.join('\n')}\n`;
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// macOS and Linux `ps` both support rss (KiB) and cumulative cpu time.
function procStats(pid) {
  return new Promise((resolve) => {
    const ps = spawn('ps', ['-o', 'rss=,time=', '-p', String(pid)]);
    let out = '';
    ps.stdout.on('data', (d) => (out += d));
    ps.on('close', () => {
      const [rss, time] = out.trim().split(/\s+/);
      const parts = (time || '0').split(':').map(Number);
      const cpuSeconds = parts.reduce((acc, v) => acc * 60 + v, 0);
      resolve({ rssMB: Number(rss) / 1024, cpuSeconds });
    });
  });
}

async function timeRequests(url, n) {
  const samples = [];
  let bytes = 0;
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    const res = await fetch(url);
    const body = await res.arrayBuffer();
    samples.push(performance.now() - t);
    bytes = body.byteLength;
  }
  samples.sort((a, b) => a - b);
  const pct = (p) => +samples[Math.min(samples.length - 1, Math.floor(p * samples.length))].toFixed(1);
  return { p50: pct(0.5), p95: pct(0.95), bytes };
}

async function firstSseMessageBytes(url) {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal });
  const reader = res.body.getReader();
  let buf = '';
  while (!buf.includes('\n\n')) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += new TextDecoder().decode(value);
  }
  ctrl.abort();
  return Buffer.byteLength(buf.slice(0, buf.indexOf('\n\n') + 2));
}

// fetch() decodes transparently, so wire sizes are measured with node:http and an explicit header.
function gzipWireBytes(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, { headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
        let wire = 0;
        res.on('data', (c) => (wire += c.length));
        res.on('end', () => resolve({ wire, encoding: res.headers['content-encoding'] || 'identity' }));
      })
      .on('error', reject);
  });
}

// Steady-state stream cost: consecutive snapshots share one deflate window, so measure a window
// spanning several polls rather than extrapolating from the first event.
function sseWireOverWindow(url, ms, acceptEncoding) {
  return new Promise((resolve, reject) => {
    const headers = acceptEncoding ? { 'Accept-Encoding': acceptEncoding } : {};
    const req = http.get(url, { headers }, (res) => {
      let wire = 0;
      let decoded = 0;
      let events = 0;
      res.on('data', (c) => (wire += c.length));
      const body = res.headers['content-encoding'] === 'gzip' ? res.pipe(zlib.createGunzip()) : res;
      body.on('data', (c) => {
        decoded += c.length;
        events += (c.toString().match(/^data: /gm) || []).length;
      });
      body.on('error', () => {});
      setTimeout(() => {
        req.destroy();
        resolve({ wire, decoded, events });
      }, ms);
    });
    req.on('error', (err) => {
      if (!req.destroyed) reject(err);
    });
  });
}

async function runScenario(browser, hosts, containers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tht-bench-'));
  const configPath = path.join(dir, 'config.yaml');
  fs.writeFileSync(configPath, syntheticConfig(hosts, containers));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  const t0 = performance.now();
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      CONFIG_PATH: configPath,
      DEMO_MODE: 'true',
      HOMELAB_SECRETS: path.join(dir, 'secrets.json'),
      AUDIT_DATA_DIR: dir,
      NODE_ENV: 'production',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  let startupMs = null;
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) {
        startupMs = Math.round(performance.now() - t0);
        break;
      }
    } catch {
      /* not listening yet */
    }
    await sleep(25);
  }
  if (startupMs === null) throw new Error(`server did not start: ${stderr}`);

  try {
    await sleep(2000);
    const idle = await procStats(child.pid);
    const overview = await timeRequests(`${base}/api/overview`, 30);
    const configRes = await timeRequests(`${base}/api/config`, 30);
    const sseBytes = await firstSseMessageBytes(`${base}/api/stream`);
    const overviewJson = await (await fetch(`${base}/api/overview`)).json();
    const overviewGzip = await gzipWireBytes(`${base}/api/overview`);
    const sseWindowMs = POLL_MS * 3 + 1000;
    const [sseGzip, ssePlain] = await Promise.all([
      sseWireOverWindow(`${base}/api/stream`, sseWindowMs, 'gzip'),
      sseWireOverWindow(`${base}/api/stream`, sseWindowMs),
    ]);
    const perMin = (bytes) => +((bytes / 1024) * (60_000 / sseWindowMs)).toFixed(1);

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const metrics = async () =>
      Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
    // CDP's Nodes/heap include detached nodes awaiting GC (e.g. the previous view); collect first.
    const settledMetrics = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      return metrics();
    };

    const tNav = performance.now();
    const firstOverview = page.waitForResponse((r) => r.url().includes('/api/overview'), { timeout: 30_000 });
    await page.goto(base, { waitUntil: 'load' });
    await firstOverview;
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const readyMs = Math.round(performance.now() - tNav);

    const lastHost = `host-${String(hosts).padStart(2, '0')}`;
    const tServers = performance.now();
    await page.getByRole('button', { name: /^Servers/ }).first().click();
    await page.getByText(lastHost, { exact: true }).first().waitFor({ timeout: 30_000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const serversViewMs = Math.round(performance.now() - tServers);
    const serversDomNodes = (await settledMetrics()).Nodes;

    await page.getByRole('button', { name: /^Overview/ }).first().click();
    await page.waitForTimeout(3000);

    const cpuBefore = await procStats(child.pid);
    const before = await metrics();
    await page.waitForTimeout(windowSeconds * 1000);
    const after = await metrics();
    const cpuAfter = await procStats(child.pid);
    const settled = await settledMetrics();
    await page.close();

    const d = (k) => after[k] - before[k];
    return {
      scenario: `${hosts}x${containers}`,
      hosts: Object.keys(overviewJson.hosts || {}).length,
      containers: (overviewJson.containers || []).length,
      startupMs,
      serverIdleRssMB: +idle.rssMB.toFixed(1),
      serverRssWithClientMB: +cpuAfter.rssMB.toFixed(1),
      serverCpuPctWithClient: +(((cpuAfter.cpuSeconds - cpuBefore.cpuSeconds) / windowSeconds) * 100).toFixed(2),
      overviewP50Ms: overview.p50,
      overviewP95Ms: overview.p95,
      overviewKB: +(overview.bytes / 1024).toFixed(1),
      overviewWireKBGzip: +(overviewGzip.wire / 1024).toFixed(1),
      overviewWireEncoding: overviewGzip.encoding,
      configP50Ms: configRes.p50,
      configKB: +(configRes.bytes / 1024).toFixed(1),
      sseSnapshotKB: +(sseBytes / 1024).toFixed(1),
      sseKBPerMin: +((sseBytes / 1024) * (60_000 / POLL_MS)).toFixed(1),
      sseWindowEvents: sseGzip.events,
      sseWireKBPerMinIdentity: perMin(ssePlain.wire),
      sseWireKBPerMinGzip: perMin(sseGzip.wire),
      browserReadyMs: readyMs,
      serversViewMs,
      serversDomNodes,
      overviewDomNodes: settled.Nodes,
      browserScriptMsPerMin: +((d('ScriptDuration') * 1000 * 60) / windowSeconds).toFixed(1),
      browserTaskMsPerMin: +((d('TaskDuration') * 1000 * 60) / windowSeconds).toFixed(1),
      browserHeapMB: +(settled.JSHeapUsedSize / 1048576).toFixed(1),
    };
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const browser = await chromium.launch();
const results = [];
try {
  for (const [h, c] of SCENARIOS) {
    const r = await runScenario(browser, h, c);
    results.push(r);
    console.error(`done ${r.scenario}`);
  }
} finally {
  await browser.close();
}
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: `${os.platform()} ${os.arch()}`,
      cpu: os.cpus()[0]?.model,
      cpus: os.cpus().length,
      memGB: Math.round(os.totalmem() / 2 ** 30),
      windowSeconds,
      pollIntervalMs: POLL_MS,
      results,
    },
    null,
    2,
  ),
);
