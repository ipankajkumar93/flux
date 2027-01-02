// Phase 7 HIL: the real Flux UI on lab routers (tests/hil). Serial: both routers are shared state.
// Rows tagged @mutate change a router and run once (desktop); every other row also runs on a phone width.
//   HIL_GW=192.168.1.1 HIL_AP=192.168.1.2 npm run hil -- --grep @s0
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/hil',
  testMatch: /\.hil\.ts$/,
  // Before and after every run: no test renames this computer.
  globalSetup: './tests/hil/lib/laptopName.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  reporter: [['line'], ['json', { outputFile: 'tests/hil/.results/last.json' }]],
  outputDir: 'tests/hil/.results/artifacts',
  use: {
    channel: 'chrome',
    actionTimeout: 15_000,
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    {
      name: 'mobile',
      grepInvert: /@mutate/,
      use: { viewport: { width: 375, height: 800 }, isMobile: true, hasTouch: true }
    }
  ]
});
