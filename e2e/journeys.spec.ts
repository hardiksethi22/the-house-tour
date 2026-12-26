import type { Page } from '@playwright/test';
import { expect, SENSITIVE_E2E_VALUES, test, VISIBLE_HOST } from './fixtures';

const DESKTOP_PAGES = [
  { label: 'Overview', hash: '' },
  { label: 'Apps', hash: '#/apps' },
  { label: 'Flows', hash: '#/flows' },
  { label: 'Tailmesh', hash: '#/tailmesh' },
  { label: 'Security Audit', hash: '#/audit' },
  { label: 'Nodes & Disks', hash: '#/servers' },
  { label: 'Jobs', hash: '#/jobs' },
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
    // WebKit on CI needs >30s to click and settle across all 9 workspace views in sequence.
    test.setTimeout(60_000);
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

  test('Tailmesh graph traces a selection while the inspector stays non-modal', async ({ page }) => {
    await page.goto('/#/tailmesh');
    const graph = page.locator('.tailmesh-flow');
    const card = (name: string) => graph.getByRole('button', { name: new RegExp(`^${escapeRegExp(name)}\\b`) });

    // Selecting one link lights only its two ends; everything else fades.
    await graph.getByRole('button', { name: /^:22000\b.*conditional/ }).click();
    const linkPanel = page.getByRole('dialog', { name: ':22000' });
    await expect(linkPanel).toHaveAttribute('aria-modal', 'false');
    await expect(card(VISIBLE_HOST)).not.toHaveClass(/opacity-35/);
    await expect(card('workstation')).toHaveClass(/opacity-35/);

    // The graph stays interactive behind the panel, including from the keyboard.
    await card('workstation').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'workstation' })).toBeVisible();
    await expect(card('workstation')).toHaveAttribute('aria-pressed', 'true');

    // Clicking empty canvas clears the trace.
    await graph.locator('.react-flow__pane').click({ position: { x: 8, y: 8 } });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(graph.locator('.opacity-35')).toHaveCount(0);
    await expectViewSettled(page);
  });

  test('Tailmesh matrix distinguishes conditional (posture-gated) access', async ({ page }) => {
    await page.goto('/#/tailmesh');
    const modes = page.getByRole('group', { name: 'Tailmesh view mode' });
    await modes.getByRole('button', { name: 'Matrix' }).click();
    await expect(page.getByRole('button', { name: /, conditional/ }).first()).toBeVisible();
    await expectViewSettled(page);
  });

  test('Tailmesh peer filters show only on views they affect', async ({ page }) => {
    await page.goto('/#/tailmesh');
    const filters = page.getByRole('group', { name: 'Filter Tailmesh peers' });
    await filters.getByRole('button', { name: 'DERP', exact: true }).click();
    await expect(filters.getByRole('button', { name: 'DERP', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const modes = page.getByRole('group', { name: 'Tailmesh view mode' });
    for (const mode of ['Policies', 'Matrix']) {
      await modes.getByRole('button', { name: mode }).click();
      await expect(filters).toHaveCount(0);
      await expect(page.getByText(/No peers match/)).toHaveCount(0);
    }
    await modes.getByRole('button', { name: 'Table' }).click();
    await expect(filters).toBeVisible();
    await expectViewSettled(page);
  });

  test('Security Audit renders read-only findings', async ({ page }) => {
    await page.goto('/#/audit');
    await expect(page.getByRole('heading', { name: 'Read-Only Security Posture & Drift Audit' })).toBeVisible();
    // Node scorecards filter the findings from the keyboard as well as by click.
    const node = page.getByRole('button', { name: new RegExp(`^${escapeRegExp(VISIBLE_HOST)}\\b`), pressed: false });
    await node.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: new RegExp(`^${escapeRegExp(VISIBLE_HOST)}\\b`), pressed: true })).toBeVisible();
    await expectViewSettled(page);
  });

  test('host details open that host’s security findings', async ({ page }) => {
    await page.goto('/');
    const card = page.locator('article').filter({ hasText: VISIBLE_HOST }).first();
    await card.getByRole('button', { name: 'Inspect', exact: true }).click();
    await page
      .getByRole('dialog', { name: VISIBLE_HOST })
      .getByRole('button', { name: 'Security Findings' })
      .click();
    await expect(page).toHaveURL(/#audit$/);
    await expect(page.getByLabel('Filter by node')).toHaveAttribute('data-value', 'home-node');
    await expectViewSettled(page);
  });

  test('host details open that host in Tailmesh, and audit deep links do not stick', async ({ page }) => {
    await page.goto('/');
    const card = page.locator('article').filter({ hasText: VISIBLE_HOST }).first();
    await card.getByRole('button', { name: 'Inspect', exact: true }).click();
    await page
      .getByRole('dialog', { name: VISIBLE_HOST })
      .getByRole('button', { name: 'Show in Tailmesh' })
      .click();
    await expect(page).toHaveURL(/#tailmesh$/);
    await expect(page.getByRole('dialog', { name: VISIBLE_HOST })).toContainText('Policy Reachability');

    // The node filter from a host deep link applies once; plain navigation shows every node.
    await page.goto('/');
    await page.locator('article').filter({ hasText: VISIBLE_HOST }).first()
      .getByRole('button', { name: 'Inspect', exact: true }).click();
    await page.getByRole('dialog', { name: VISIBLE_HOST }).getByRole('button', { name: 'Security Findings' }).click();
    await expect(page.getByLabel('Filter by node')).toHaveAttribute('data-value', 'home-node');
    const nav = page.getByRole('navigation', { name: 'Primary navigation' });
    await nav.getByRole('button', { name: /^Overview/ }).click();
    await nav.getByRole('button', { name: /^Security Audit/ }).click();
    await expect(page.getByLabel('Filter by node')).toHaveAttribute('data-value', 'all');
    await expectViewSettled(page);
  });

  test('Privacy Mode masks hostnames, IPs and tailnet names across views', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('main')).toContainText(VISIBLE_HOST);
    const toggle = page.getByRole('button', { name: /privacy/i });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');

    for (const hash of ['#/', '#/apps', '#/flows', '#/tailmesh', '#/servers', '#/audit', '#/files', '#/terminals']) {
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

  test('password sign-in reports a wrong password, then opens the dashboard', async ({ page, consoleGuard }) => {
    consoleGuard.allow(/401/);
    let signedIn = false;
    await page.route('**/api/config*', (route) =>
      signedIn
        ? route.fallback()
        : route.fulfill({ status: 401, json: { error: 'Authentication required', authMode: 'password' } }),
    );
    await page.route('**/api/auth/login', (route) => {
      const { password } = route.request().postDataJSON() as { password: string };
      if (password !== 'correct horse') return route.fulfill({ status: 401, json: { error: 'Invalid password' } });
      signedIn = true;
      return route.fulfill({ json: { ok: true } });
    });

    await page.goto('/');
    const field = page.getByLabel('Admin password');
    const submit = page.getByRole('button', { name: 'Sign In' });
    await expect(field).toBeFocused();
    await expect(submit).toBeDisabled();

    await field.fill('wrong');
    await submit.click();
    await expect(page.getByRole('alert')).toHaveText('Invalid password');
    await expect(field).toBeVisible();

    await field.fill('correct horse');
    await submit.click();
    await expect(page.getByRole('heading', { level: 1, name: /Overview$/ })).toBeVisible();
    await expect(field).toHaveCount(0);
  });

  test('uploading over an existing file asks before replacing it', async ({ page, consoleGuard }) => {
    consoleGuard.allow(/409/);
    // Uploads are disabled in Demo Mode, so present a writable config and stub the upload endpoint.
    await page.route('**/api/config*', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), demoMode: false } });
    });
    const uploads: string[] = [];
    await page.route('**/api/files/upload*', (route) => {
      const params = new URL(route.request().url()).searchParams;
      const name = params.get('filename') ?? '';
      uploads.push(`${name}:${params.get('overwrite') ?? '0'}`);
      if (name === 'notes.txt' && params.get('overwrite') !== '1') {
        return route.fulfill({
          status: 409,
          json: { error: 'A file named notes.txt already exists', code: 'ERR_FILE_EXISTS' },
        });
      }
      return route.fulfill({ status: 201, json: { ok: true, path: `/home/ops/${name}`, name, size: 1, source: 'sftp' } });
    });

    await page.goto('/#/files');
    await page.locator('input[type="file"]').setInputFiles([
      { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('new notes') },
      { name: 'fresh.txt', mimeType: 'text/plain', buffer: Buffer.from('fresh') },
    ]);

    const prompt = page.getByRole('group', { name: /already exists/ });
    await expect(prompt).toContainText('notes.txt already exists in');
    await expect(page.getByText(/^Uploaded fresh\.txt to /)).toBeVisible();
    await expect(prompt.getByRole('button', { name: 'Keep existing' })).toBeFocused();
    expect(uploads).toEqual(['notes.txt:0', 'fresh.txt:0']);

    await prompt.getByRole('button', { name: 'Replace' }).click();
    await expect(prompt).toHaveCount(0);
    await expect(page.getByText(/^Uploaded notes\.txt to /)).toBeVisible();
    expect(uploads).toEqual(['notes.txt:0', 'fresh.txt:0', 'notes.txt:1']);
  });

  test('live stream recovers after the server rejects the event stream', async ({ page, consoleGuard }) => {
    // Chromium reports the dropped stream as a 502 / EventSource error; Firefox as a failed connection.
    consoleGuard.allow(/502|EventSource|can.t establish a connection/i);
    await page.route('**/api/stream*', (route) => route.fulfill({ status: 502, body: 'bad gateway' }));
    await page.goto('/');
    const status = page.locator('[data-stream-state]');
    await expect(status).toHaveAttribute('data-stream-state', 'reconnecting');
    await page.unroute('**/api/stream*');
    await expect(status).toHaveAttribute('data-stream-state', 'live', { timeout: 15_000 });
  });

  test('an unreachable host is isolated and shown as unavailable, not 0%', async ({ page }) => {
    // Serve real demo data with every host but one replaced by the collector's
    // unreachable placeholder (zeroed metrics + error), over both REST and SSE.
    const live = await (await page.request.get('/api/overview')).json();
    const ids = Object.keys(live.hosts);
    const [healthyId, ...downIds] = ids;
    for (const id of downIds) {
      live.hosts[id] = {
        ...live.hosts[id],
        online: false,
        source: 'fallback',
        error: 'connect ETIMEDOUT 100.77.20.42:22',
        uptime: 'unreachable',
        loadAvg: undefined,
        cpuPercent: 0,
        memoryUsedGb: 0,
        memoryPercent: 0,
      };
    }
    const body = JSON.stringify(live);
    await page.route('**/api/overview*', (route) => route.fulfill({ contentType: 'application/json', body }));
    await page.route('**/api/stream*', (route) =>
      route.fulfill({ contentType: 'text/event-stream', body: `retry: 60000\ndata: ${body}\n\n` }),
    );

    await page.goto('/#/servers');
    await expectViewSettled(page);
    // The failure reason is surfaced per host instead of breaking the page.
    await expect(page.locator('main').getByText(/ETIMEDOUT/).first()).toBeVisible();
    const healthyCpu = live.hosts[healthyId].cpuPercent as number;
    const summary = page.getByRole('region', { name: 'Cluster summary metrics' });
    await page.evaluate(() => {
      window.location.hash = '#/';
    });
    await expectViewSettled(page);
    // Only the reporting host contributes: average equals its own CPU, not a 0%-diluted mean.
    await expect(summary).toContainText(`${Math.round(healthyCpu)}%`);
    await expect(summary).toContainText(`1/${ids.length} up`);
    // Memory % uses only reporting hosts (offline spec RAM used to inflate the denominator).
    const { memoryUsedGb, memoryTotalGb } = live.hosts[healthyId] as { memoryUsedGb: number; memoryTotalGb: number };
    const memoryCell = summary.locator(':scope > *').nth(1);
    await expect(memoryCell).toContainText(`${Math.round((memoryUsedGb / memoryTotalGb) * 100)}%`);
    await expect(memoryCell).toContainText(`/${memoryTotalGb.toFixed(0)}G`);
    // Unrelated views keep working during the partial outage.
    for (const hash of ['#/apps', '#/tailmesh', '#/audit']) {
      await page.evaluate((h) => {
        window.location.hash = h;
      }, hash);
      await expectViewSettled(page);
    }
  });

  test('unknown API routes return JSON 404, not the SPA shell', async ({ request }) => {
    const res = await request.get('/api/does-not-exist');
    expect(res.status()).toBe(404);
    expect(res.headers()['content-type']).toContain('application/json');
  });

  test('the Star on GitHub link opens the repository in a new tab without an opener', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('main')).toContainText(VISIBLE_HOST);
    const star = page.getByRole('complementary').getByRole('link', { name: /Star on GitHub/ });
    await expect(star).toHaveAttribute('href', 'https://github.com/hardiksethi22/the-house-tour');
    await expect(star).toHaveAttribute('target', '_blank');
    await expect(star).toHaveAttribute('rel', /noopener/);
    await expect(star).toHaveAttribute('rel', /noreferrer/);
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
    await expect(sheet.getByRole('link', { name: /Star on GitHub/ })).toHaveAttribute('rel', /noopener/);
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
