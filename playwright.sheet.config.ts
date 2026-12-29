// Reads the UI of the demo build for the hardware test sheet (tests/hil/tools/ui-inventory.demo.ts). Not a test run.
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  testDir: 'tests/hil/tools',
  testMatch: /ui-inventory\.demo\.ts$/,
  workers: 8,
  outputDir: 'tests/hil/.results/ui-artifacts',
  projects: [{ name: 'desktop', use: { viewport: { width: 1440, height: 900 } } }],
  use: { ...base.use, trace: 'off', actionTimeout: 4000 }
});
