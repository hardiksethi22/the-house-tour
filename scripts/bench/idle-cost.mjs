#!/usr/bin/env node
// Measures steady-state browser cost of an idle dashboard tab.
// Usage: BASE_URL=http://127.0.0.1:3000 [CPU_THROTTLE=4] node scripts/bench/idle-cost.mjs [seconds] [path]
// Requires a running server (DEMO_MODE=true is enough) and `npx playwright install chromium`.
// CPU_THROTTLE uses Chromium's CPU throttling to approximate low-power hardware (e.g. 4 = 4x slower).
/* global window, document, performance, MutationObserver, requestAnimationFrame -- referenced only inside page.evaluate callbacks */
import { chromium } from '@playwright/test';

const base = process.env.BASE_URL || 'http://127.0.0.1:3000';
const seconds = Number(process.argv[2] || 30);
const path = process.argv[3] || '/';
const cpuThrottle = Number(process.env.CPU_THROTTLE || 1);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Performance.enable');
if (cpuThrottle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuThrottle });

const metrics = async () =>
  Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

const t0 = Date.now();
// "Ready" = first telemetry snapshot fetched and painted (two animation frames after /api/overview).
const overviewResponse = page.waitForResponse((r) => r.url().includes('/api/overview'), { timeout: 30_000 });
await page.goto(base + path, { waitUntil: 'load' });
await overviewResponse.catch(() => undefined);
await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const readyMs = Date.now() - t0;
const atReady = await metrics();
const nav = await page.evaluate(() => {
  const [n] = performance.getEntriesByType('navigation');
  const js = performance
    .getEntriesByType('resource')
    .filter((r) => r.name.endsWith('.js'))
    .reduce((sum, r) => sum + r.transferSize, 0);
  return { domContentLoadedMs: Math.round(n.domContentLoadedEventEnd), loadEventMs: Math.round(n.loadEventEnd), js };
});
await page.waitForTimeout(5000);

await page.evaluate(() => {
  window.__mutations = 0;
  new MutationObserver((list) => {
    window.__mutations += list.length;
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
});

const before = await metrics();
await page.waitForTimeout(seconds * 1000);
const after = await metrics();
const mutations = await page.evaluate(() => window.__mutations);

const d = (k) => after[k] - before[k];
const result = {
  path,
  windowSeconds: seconds,
  cpuThrottle,
  domContentLoadedMs: nav.domContentLoadedMs,
  loadEventMs: nav.loadEventMs,
  readyMs,
  loadScriptMs: Math.round(atReady.ScriptDuration * 1000),
  initialJsTransferKB: +(nav.js / 1024).toFixed(1),
  scriptMsPerMin: +((d('ScriptDuration') * 1000 * 60) / seconds).toFixed(1),
  taskMsPerMin: +((d('TaskDuration') * 1000 * 60) / seconds).toFixed(1),
  styleRecalcsPerMin: Math.round((d('RecalcStyleCount') * 60) / seconds),
  layoutsPerMin: Math.round((d('LayoutCount') * 60) / seconds),
  domMutationRecordsPerMin: Math.round((mutations * 60) / seconds),
  jsHeapUsedMB: +(after.JSHeapUsedSize / 1048576).toFixed(1),
  domNodes: after.Nodes,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
