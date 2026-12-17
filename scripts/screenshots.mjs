#!/usr/bin/env node
// Recaptures the README screenshots in docs/screenshots/ from demo mode, so every
// host, address and service in them is synthetic.
//
//   npm run build && npm run screenshots
//
// Starts its own demo server from config/config.example.yaml on SCREENSHOT_PORT
// (default 3940) with a throwaway data directory, captures each view at 1440×900
// in Chromium, then stops the server.
/* global fetch, setTimeout -- Node 20+ globals */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

const PORT = Number(process.env.SCREENSHOT_PORT || 3940);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const OUT_DIR = 'docs/screenshots';
const VIEWS = ['overview', 'apps', 'flows', 'tailmesh', 'audit', 'servers'];
const SETTLE_MS = 3000;

if (!fs.existsSync('dist/server/server/index.js')) {
  console.error('dist/ is missing; run `npm run build` first.');
  process.exit(1);
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'house-tour-screenshots-'));
fs.copyFileSync('config/config.example.yaml', path.join(dataDir, 'config.yaml'));

const server = spawn(process.execPath, ['dist/server/server/index.js'], {
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(PORT),
    CONFIG_PATH: path.join(dataDir, 'config.yaml'),
    DEMO_MODE: 'true',
    ALLOW_INSECURE_NO_AUTH: 'true',
    AUDIT_DATA_DIR: path.join(dataDir, 'audit'),
    HOMELAB_SECRETS: path.join(dataDir, 'secrets.json'),
    HOMELAB_SECRETS_OVERRIDE: path.join(dataDir, 'secrets.override.json'),
  },
});

async function waitForHealth() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`demo server exited with code ${server.exitCode}`);
    try {
      if ((await fetch(`${BASE_URL}/api/health`)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`demo server did not become healthy on ${BASE_URL}`);
}

let browser;
try {
  await waitForHealth();
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));

  for (const view of VIEWS) {
    await page.goto(`${BASE_URL}/#${view}`);
    await page.locator('[data-stream-state="live"]').first().waitFor();
    await page.waitForTimeout(SETTLE_MS);
    const file = path.join(OUT_DIR, `${view}.png`);
    await page.screenshot({ path: file });
    console.log(`captured ${file}`);
  }
  if (errors.length > 0) {
    throw new Error(`console errors while capturing:\n${errors.join('\n')}`);
  }
} finally {
  await browser?.close();
  server.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
