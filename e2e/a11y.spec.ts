import AxeBuilder from '@axe-core/playwright';
import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from './fixtures';

// WCAG 2.2 A/AA rule set. Critical and serious violations fail the build; moderate
// and minor findings are attached to the report for triage.
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

// Tailmesh graph edge labels live on a pan/zoom canvas, so their on-screen size
// depends on the zoom level. WCAG 2.5.8 "Equivalent" exception: every edge's
// policy detail is also reachable through ≥24px controls (Matrix cells and the
// peer inspector), which the "tailmesh matrix" scan below verifies. Only the
// target-size rule is waived for these labels; every other rule still applies.
const GRAPH_EDGE_LABELS = '.react-flow__edgelabel-renderer';

async function scan(page: Page, testInfo: TestInfo) {
  const main = await new AxeBuilder({ page }).withTags(WCAG_TAGS).exclude(GRAPH_EDGE_LABELS).analyze();
  const violations = [...main.violations];
  if ((await page.locator(GRAPH_EDGE_LABELS).count()) > 0) {
    const labels = await new AxeBuilder({ page })
      .withTags(WCAG_TAGS)
      .include(GRAPH_EDGE_LABELS)
      .disableRules(['target-size'])
      .analyze();
    violations.push(...labels.violations);
  }
  await testInfo.attach('axe-results.json', {
    body: JSON.stringify(violations, null, 2),
    contentType: 'application/json',
  });
  return violations
    .filter((v) => v.impact === 'critical' || v.impact === 'serious')
    .map((v) => `${v.impact} ${v.id}: ${v.help} (${v.nodes.length} nodes) e.g. ${v.nodes[0]?.target.join(' ')}`);
}

async function settle(page: Page) {
  await expect(page.getByText('Loading view…')).toHaveCount(0);
  await page.waitForTimeout(750);
}

for (const { name, hash } of [
  { name: 'overview', hash: '' },
  { name: 'apps', hash: '#/apps' },
  { name: 'tailmesh', hash: '#/tailmesh' },
  { name: 'audit', hash: '#/audit' },
  { name: 'servers', hash: '#/servers' },
  { name: 'files', hash: '#/files' },
]) {
  test(`no critical or serious axe violations: ${name}`, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/${hash}`);
    await settle(page);
    expect(await scan(page, testInfo)).toEqual([]);
  });
}

test('no critical or serious axe violations: sign-in', async ({ page, consoleGuard }, testInfo) => {
  consoleGuard.allow(/401/);
  await page.route('**/api/config*', (route) =>
    route.fulfill({ status: 401, json: { error: 'Authentication required', authMode: 'password' } }),
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByLabel('Admin password')).toBeVisible();
  expect(await scan(page, testInfo)).toEqual([]);
});

test('no critical or serious axe violations: tailmesh matrix', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/#/tailmesh');
  await page.getByRole('group', { name: 'Tailmesh view mode' }).getByRole('button', { name: 'Matrix' }).click();
  await settle(page);
  expect(await scan(page, testInfo)).toEqual([]);
});
