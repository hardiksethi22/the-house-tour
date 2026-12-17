import { defineConfig, devices } from '@playwright/test';

// End-to-end journeys run against the production build in demo mode: synthetic
// data only, no credentials, and no reachable infrastructure. Run `npm run build` first.
const PORT = Number(process.env.E2E_PORT || 3920);
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
    // Cross-engine coverage: the same desktop journeys in Gecko and WebKit (Safari).
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1440, height: 900 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: 'node e2e/prepare-config.mjs && node dist/server/server/index.js',
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(PORT),
      CONFIG_PATH: 'test-results/e2e-data/config.yaml',
      DEMO_MODE: 'true',
      ALLOW_INSECURE_NO_AUTH: 'true',
      AUDIT_DATA_DIR: 'test-results/e2e-data/audit',
      HOMELAB_SECRETS: 'test-results/e2e-data/secrets.json',
      HOMELAB_SECRETS_OVERRIDE: 'test-results/e2e-data/secrets.override.json',
    },
  },
});
