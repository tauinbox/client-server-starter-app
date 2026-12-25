import { defineConfig, devices } from '@playwright/test';
import { writeServeConfig } from './e2e/production-csp';

// Not the port of `ng serve`: the suite runs beside a local client.
const port = process.env['E2E_PORT'] || '14200';
const baseURL = `http://localhost:${port}`;
// A page route makes Playwright intercept every request, and the hundreds of
// unbundled `ng serve` modules then stall for seconds under a parallel run.
const useDevServer = process.env['E2E_DEV_SERVER'] === '1';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  // A test that passes only on its retry is flaky: CI keeps its trace and fails.
  failOnFlakyTests: !!process.env['CI'],
  workers: process.env['CI'] ? 4 : undefined,
  // The report has inline scripts with global names such as `vi`. Inside
  // `client/` the IDE resolves the Vitest globals to them, even when the folder
  // is excluded, so a local report goes outside the workspace.
  reporter: process.env['CI']
    ? [['dot'], ['html', { open: 'never' }]]
    : [['html', { outputFolder: '../.playwright-report' }]],
  // A full parallel run keeps the CPU near 100%, and a starved renderer can
  // paint the first view after a navigation more than 5 s late.
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    // Local runs have no retry, so keep the trace of every failure.
    trace: process.env['CI'] ? 'on-first-retry' : 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'on-first-retry',
    actionTimeout: 10_000
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] }
    }
  ],
  webServer: [
    {
      command: useDevServer
        ? `npx ng serve --host 127.0.0.1 --port ${port}`
        : `npx serve -s dist/e2e/browser -l ${port} --config "${writeServeConfig(port)}"`,
      url: baseURL,
      // A cold `ng serve` (empty .angular/cache) can exceed Playwright's 60s default.
      timeout: 180_000,
      // Reusing a server on the port could silently pick up a stale build or a
      // dev server, so only the explicit dev-server mode reuses one.
      reuseExistingServer: useDevServer && !process.env['CI']
    }
  ]
});
