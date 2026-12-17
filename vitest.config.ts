import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Browser journeys in e2e/ run under Playwright (npm run test:e2e), not Vitest.
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // Unit/integration coverage targets server logic, shared contracts and client
      // utilities. React components are exercised by the Playwright journeys instead.
      include: ['server/**/*.ts', 'shared/**/*.ts', 'client/src/utils/**/*.{ts,tsx}'],
      exclude: ['**/*.d.ts', 'server/index.ts'],
      reporter: ['text-summary', 'text', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
    },
  },
});
