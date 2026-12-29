// Phase 6 E2E: the demo build (mock router in the browser) at the four widths Flux is checked at.
// Locally it uses the installed Google Chrome; CI installs Playwright's Chromium instead.
import { defineConfig } from '@playwright/test';

const widths = [320, 375, 1024, 1440];

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  // E2E_SLOW (e2e/helpers.ts) slows the browser: a whole test gets more time, a single check does not.
  timeout: Number(process.env.E2E_SLOW ?? 1) > 1 ? 120_000 : 30_000,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4173',
    ...(process.env.CI ? {} : { channel: 'chrome' }),
    trace: 'retain-on-failure'
  },
  projects: widths.map((w) => ({
    name: `w${w}`,
    use: { viewport: { width: w, height: w < 600 ? 800 : 900 }, isMobile: w < 600, hasTouch: w < 600 }
  })),
  webServer: {
    command: 'npx vite preview --outDir dist-demo --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000
  }
});
