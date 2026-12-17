import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Browser journeys in e2e/ run under Playwright (npm run test:e2e), not Vitest.
    include: ['tests/**/*.test.ts'],
  },
});
