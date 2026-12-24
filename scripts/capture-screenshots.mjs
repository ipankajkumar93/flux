// Captures the landing-page / README screenshots from the mock UI, in light and dark.
// Usage: start the mock dev server (`npm run dev`), then
//   node scripts/capture-screenshots.mjs [baseURL] [only,names]
// Writes site/screenshots/{light,dark}/<name>.png at 1232x726 CSS px, device scale 1.5.
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.argv[2] || 'http://127.0.0.1:5173/';
const ONLY = process.argv[3] ? new Set(process.argv[3].split(',')) : null;
const OUT = fileURLToPath(new URL('../site/screenshots/', import.meta.url));
const THEMES = ['light', 'dark'];

/** @type {{ name: string, hash?: string, signIn?: boolean, prep?: (page: import('@playwright/test').Page) => Promise<void> }[]} */
/** Creates a network from its empty state in the mock, then keeps the change. */
const createThenKeep = (label) => async (page) => {
  await page.getByRole('button', { name: label }).click();
  await page.getByRole('button', { name: 'Keep changes' }).click({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Keep changes' }).waitFor({ state: 'detached' });
  await page.waitForTimeout(1500);
};

const SHOTS = [
  { name: 'login', signIn: false },
  { name: 'wizard', hash: 'wizard' },
  { name: 'network-map', hash: 'map', prep: (page) => page.waitForTimeout(5000) }, // live speed chart fills
  {
    name: 'topology-devices',
    hash: 'map',
    prep: async (page) => {
      await page.getByRole('heading', { name: 'Topology' }).first().evaluate((el) => {
        const main = document.querySelector('.main');
        const top = el.getBoundingClientRect().top - 120;
        (main && main.scrollHeight > main.clientHeight ? main : window).scrollBy(0, top);
      });
    }
  },
  { name: 'devices', hash: 'devices' },
  {
    name: 'device-drawer',
    hash: 'devices',
    prep: async (page) => {
      await page.locator('.main').getByText("Krish's iPhone 15", { exact: true }).first().click();
      await page.getByRole('dialog').first().waitFor();
    }
  },
  {
    name: 'parental',
    hash: 'parental',
    prep: async (page) => {
      await page.locator('.main').getByText("Krish's iPhone 15", { exact: true }).first().click();
    }
  },
  { name: 'wireless', hash: 'wireless' },
  { name: 'wifi-schedule', hash: 'wifischedule' },
  { name: 'guest-wifi', hash: 'guest', prep: createThenKeep('Create guest network') },
  { name: 'iot-wifi', hash: 'iot', prep: createThenKeep('Create IoT Wi-Fi') },
  { name: 'channel-scanner', hash: 'channels' },
  { name: 'mesh', hash: 'mesh' },
  { name: 'beacons', hash: 'beacons' },
  { name: 'operation-mode', hash: 'apmode' },
  { name: 'wan', hash: 'wan' },
  { name: 'lan', hash: 'lan' },
  {
    name: 'dns-local-names',
    hash: 'lan',
    prep: async (page) => {
      await page.getByRole('tab', { name: 'DNS & Local Names' }).click();
    }
  },
  { name: 'segments', hash: 'segments' },
  { name: 'qos', hash: 'qos' },
  { name: 'speed-uptime', hash: 'speedlog' },
  { name: 'vpn', hash: 'vpn' },
  { name: 'access-map', hash: 'accessmap' },
  { name: 'doctor', hash: 'doctor' },
  { name: 'change-history', hash: 'history' },
  { name: 'software', hash: 'software' },
  { name: 'leds', hash: 'leds' }
];

const browser = await chromium.launch(process.env.CI ? {} : { channel: 'chrome' });
let failed = 0;
for (const theme of THEMES) {
  mkdirSync(OUT + theme, { recursive: true });
  for (const shot of SHOTS) {
    if (ONLY && !ONLY.has(shot.name)) continue;
    // A fresh context per shot keeps the mock state and scroll position clean.
    const ctx = await browser.newContext({
      viewport: { width: 1232, height: 726 },
      deviceScaleFactor: 1.5,
      colorScheme: theme,
      reducedMotion: 'reduce'
    });
    await ctx.addInitScript((t) => localStorage.setItem('flux-theme', t), theme);
    const page = await ctx.newPage();
    try {
      await page.goto(BASE);
      if (shot.signIn !== false) {
        await page.getByRole('button', { name: /^Sign in/ }).click();
        await page.locator('.main h1').first().waitFor();
        await page.evaluate((h) => (location.hash = h), shot.hash || 'map');
        await page.locator('.main h1').first().waitFor();
      } else {
        await page.getByRole('button', { name: /^Sign in/ }).waitFor();
      }
      await page.waitForTimeout(1200); // let first ubus calls and charts settle
      if (shot.prep) {
        await shot.prep(page);
        await page.waitForTimeout(700);
      }
      await page.mouse.move(0, 725); // no hover state on the subject
      await page.screenshot({ path: `${OUT}${theme}/${shot.name}.png` });
      console.log(`ok   ${theme}/${shot.name}`);
    } catch (e) {
      failed++;
      console.error(`FAIL ${theme}/${shot.name}: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
    } finally {
      await ctx.close();
    }
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
