import type { Page } from '@playwright/test';
import { expect, SENSITIVE_E2E_VALUES, test, VISIBLE_HOST } from './fixtures';

const DESKTOP_PAGES = [
  { label: 'Overview', hash: '' },
  { label: 'Apps', hash: '#/apps' },
  { label: 'Flows', hash: '#/flows' },
  { label: 'Tailmesh', hash: '#/tailmesh' },
  { label: 'Security Audit', hash: '#/audit' },
  { label: 'Servers & Disks', hash: '#/servers' },
  { label: 'Files', hash: '#/files' },
  { label: 'Terminals', hash: '#/terminals' },
];

async function expectViewSettled(page: Page) {
  await expect(page.getByText('Loading view…')).toHaveCount(0);
  await expect(page.getByRole('alert').filter({ hasText: /failed to render|unexpected error/i })).toHaveCount(0);
}

test.describe('desktop journeys', () => {
  test.skip(({ isMobile }) => isMobile, 'desktop layout only');

  test('dashboard renders synthetic telemetry and reports freshness', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('main')).toContainText(VISIBLE_HOST);
    await expect(page.getByTestId('freshness-indicator')).not.toHaveText('—');
    await expect(page.locator('[data-stream-state]')).toHaveAttribute('data-stream-state', 'live');
    await expectViewSettled(page);
  });

  test('every workspace page is reachable from the primary navigation', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Primary navigation' });
    for (const { label, hash } of DESKTOP_PAGES) {
      // Badge counts are appended to the accessible name ("Servers & Disks, 1 image update available").
      await nav.getByRole('button', { name: new RegExp(`^${escapeRegExp(label)}(\\s*,|$)`) }).click();
      // Navigation writes #page; #/page deep links are also accepted.
      if (hash) await expect(page).toHaveURL(new RegExp(`#/?${hash.slice(2)}$`));
      await expectViewSettled(page);
    }
  });

  test('Tailmesh matrix distinguishes conditional (posture-gated) access', async ({ page }) => {
    await page.goto('/#/tailmesh');
    const modes = page.getByRole('group', { name: 'Tailmesh view mode' });
    await modes.getByRole('button', { name: 'Matrix' }).click();
    await expect(page.getByRole('button', { name: /, conditional/ }).first()).toBeVisible();
    await expectViewSettled(page);
  });

  test('Security Audit renders read-only findings', async ({ page }) => {
    await page.goto('/#/audit');
    await expect(page.getByRole('heading', { name: 'Read-Only Security Posture & Drift Audit' })).toBeVisible();
    await expectViewSettled(page);
  });

  test('Privacy Mode masks hostnames, IPs and tailnet names across views', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('main')).toContainText(VISIBLE_HOST);
    const toggle = page.getByRole('button', { name: /privacy/i });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');

    for (const hash of ['#/', '#/apps', '#/flows', '#/tailmesh', '#/servers', '#/audit']) {
      await page.evaluate((h) => {
        window.location.hash = h;
      }, hash);
      await expectViewSettled(page);
      // Let async panels (Tailmesh snapshot, audit results) render before inspecting.
      await page.waitForTimeout(750);
      const exposed = await page.evaluate((values) => {
        const text = document.body.innerText;
        const attrs = Array.from(document.querySelectorAll('[title],[aria-label]'))
          .map((el) => `${el.getAttribute('title') ?? ''} ${el.getAttribute('aria-label') ?? ''}`)
          .join('\n');
        return values.filter((v) => text.includes(v) || attrs.includes(v) || document.title.includes(v));
      }, SENSITIVE_E2E_VALUES);
      expect(exposed, `identifiers visible on ${hash} with Privacy Mode enabled`).toEqual([]);
    }
  });

  test('live stream recovers after the server rejects the event stream', async ({ page, consoleGuard }) => {
    consoleGuard.allow(/502|EventSource/i);
    await page.route('**/api/stream*', (route) => route.fulfill({ status: 502, body: 'bad gateway' }));
    await page.goto('/');
    const status = page.locator('[data-stream-state]');
    await expect(status).toHaveAttribute('data-stream-state', 'reconnecting');
    await page.unroute('**/api/stream*');
    await expect(status).toHaveAttribute('data-stream-state', 'live', { timeout: 15_000 });
  });

  test('unknown API routes return JSON 404, not the SPA shell', async ({ request }) => {
    const res = await request.get('/api/does-not-exist');
    expect(res.status()).toBe(404);
    expect(res.headers()['content-type']).toContain('application/json');
  });
});

test.describe('mobile journeys', () => {
  test.skip(({ isMobile }) => !isMobile, 'mobile layout only');

  test('bottom navigation and More sheet reach every page', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('main')).toContainText(VISIBLE_HOST);
    const bottomNav = page.getByRole('navigation', { name: 'Mobile quick navigation' });
    for (const label of ['Apps', 'Nodes', 'Mesh', 'Home']) {
      await bottomNav.getByRole('button', { name: label, exact: true }).click();
      await expect(bottomNav.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
      await expectViewSettled(page);
    }
    await bottomNav.getByRole('button', { name: 'More', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'More views and controls' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: /Security Audit/ }).first().click();
    await expect(page).toHaveURL(/#\/?audit$/);
    await expectViewSettled(page);
  });

  test('pages do not overflow the viewport horizontally', async ({ page }) => {
    for (const hash of ['', '#/apps', '#/servers', '#/tailmesh', '#/audit']) {
      await page.goto(`/${hash}`);
      await expectViewSettled(page);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `horizontal overflow on ${hash || '#/'}`).toBeLessThanOrEqual(1);
    }
  });
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
