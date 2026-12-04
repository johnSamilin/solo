import { defineConfig } from '@playwright/test';

/**
 * Solo E2E suite — drives the REAL Electron app (main process, IPC, filesystem).
 * See plans/Testing.html for the full design (cases WS-*, NOTE-*, TAG-*, ...).
 *
 * Run:  npm run test:e2e          (builds electron main first)
 *       npm run test:e2e:ui
 */
export default defineConfig({
  testDir: './specs',
  // Electron instances share the machine's display/GPU; keep them serialized.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'electron',
      testMatch: /.*\.spec\.ts/,
    },
  ],
  webServer: {
    command: 'npm run dev',
    cwd: '..',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
