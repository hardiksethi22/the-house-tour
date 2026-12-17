import { test as base, expect } from '@playwright/test';

interface ConsoleGuard {
  /** Permit console errors matching this pattern for the current test (e.g. an intentionally failed request). */
  allow: (pattern: RegExp) => void;
}

/**
 * Every journey fails on unexpected browser console errors or uncaught page
 * exceptions, so regressions surface even when the visible assertions pass.
 */
export const test = base.extend<{ consoleGuard: ConsoleGuard }>({
  consoleGuard: [
    async ({ page, browserName }, use) => {
      const errors: string[] = [];
      const allowed: RegExp[] = [];
      if (browserName === 'webkit') {
        // WebKit ignores the Chromium/Android `interactive-widget` viewport hint and logs it as a console error.
        allowed.push(/^Viewport argument key "interactive-widget" not recognized and ignored\.$/);
      }
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
      await use({ allow: (pattern) => allowed.push(pattern) });
      const unexpected = errors.filter((text) => !allowed.some((re) => re.test(text)));
      expect(unexpected, 'unexpected browser console errors').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/** Identifiers injected by e2e/prepare-config.mjs that Privacy Mode must mask everywhere. */
export const SENSITIVE_E2E_VALUES = [
  'zz-alpha-cloud',
  'zz-alpha-ctl',
  'zz-bravo-home',
  'zz-bravo-vault',
  'zz-charlie-edge',
  'zz-charlie-mobile',
  '100.77.10.41',
  '100.77.20.42',
  '100.77.30.43',
  'zz-private-tailnet',
];

/** A configured host name that is visible when Privacy Mode is off. */
export const VISIBLE_HOST = 'zz-bravo-home';
