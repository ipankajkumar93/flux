// Captures the landing-page / README screenshots from the mock UI, in light and dark.
// Usage: start the mock dev server (`npm run dev`), then
//   node scripts/capture-screenshots.mjs [baseURL] [only,names]
// Writes site/screenshots/{light,dark}/<name>.png at 1232x726 CSS px, device scale 1.5,
// and the link preview site/og.png (1200x630, name "og") from the dark overview shot.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUDGET_KB } from './check-budget.mjs';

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

/** Scrolls a card to just under the top bar. */
const scrollToCard = async (page, heading) => {
  await page.getByRole('heading', { name: heading }).first().evaluate((el) => {
    const main = document.querySelector('.main');
    const top = el.getBoundingClientRect().top - 120;
    (main && main.scrollHeight > main.clientHeight ? main : window).scrollBy(0, top);
  });
};

/** Opens the sign-in window for access points and ticks every router in it. */
const openSignIn = async (page) => {
  await page.locator('.main').getByRole('button', { name: /^Sign in to all/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox').first().waitFor();
  for (const box of await dialog.getByRole('checkbox').all()) await box.check();
  return dialog;
};

/** Signs in to every access point the page lists (the demo accepts any password). */
const signInToAll = async (page) => {
  const dialog = await openSignIn(page);
  await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
  // garage-ap has no HTTPS in the demo and asks first.
  await dialog.getByRole('button', { name: 'Allow HTTP and sign in' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 15_000 });
};

const SHOTS = [
  { name: 'login', signIn: false },
  { name: 'wizard', hash: 'setup-wizard' },
  { name: 'network-map', hash: 'overview', prep: (page) => page.waitForTimeout(5000) }, // live speed chart fills
  {
    name: 'topology-devices',
    hash: 'overview',
    prep: (page) => scrollToCard(page, 'Topology')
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
    hash: 'parental-controls',
    prep: async (page) => {
      await page.locator('.main').getByText("Krish's iPhone 15", { exact: true }).first().click();
    }
  },
  { name: 'wireless', hash: 'main-wi-fi' },
  { name: 'wifi-schedule', hash: 'wi-fi-schedule' },
  { name: 'guest-wifi', hash: 'guest-wi-fi', prep: createThenKeep('Create guest network') },
  { name: 'iot-wifi', hash: 'iot-wi-fi', prep: createThenKeep('Create IoT Wi-Fi') },
  { name: 'channel-scanner', hash: 'channel-scanner' },
  { name: 'mesh', hash: 'mesh-wi-fi' },
  { name: 'beacons', hash: 'beacons' },
  { name: 'operation-mode', hash: 'operation-mode' },
  { name: 'wan', hash: 'connection-vlan' },
  { name: 'lan', hash: 'local-network' },
  {
    name: 'dns-local-names',
    hash: 'local-network',
    prep: async (page) => {
      await page.getByRole('tab', { name: 'DNS & Local Names' }).click();
    }
  },
  { name: 'segments', hash: 'network-segments' },
  { name: 'qos', hash: 'sqm' },
  { name: 'live-monitor', hash: 'live-monitor', prep: (page) => page.waitForTimeout(62_000) }, // the chart shows 60 s
  { name: 'speed-uptime', hash: 'speed-uptime' },
  { name: 'vpn', hash: 'wireguard-openvpn' },
  { name: 'access-map', hash: 'access-map' },
  { name: 'doctor', hash: 'network-doctor' },
  { name: 'change-history', hash: 'change-history' },
  { name: 'software', hash: 'software' },
  {
    name: 'leds',
    hash: 'led-config',
    prep: async (page) => {
      await page.getByRole('checkbox', { name: 'Internet status light' }).check({ force: true });
      await page.getByRole('button', { name: 'Use this light' }).click();
      await page.getByRole('button', { name: 'Test', exact: true }).waitFor();
      await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 15_000 });
    }
  },
  {
    name: 'search',
    hash: 'overview',
    prep: async (page) => {
      await page.keyboard.press('Control+k');
      await page.getByPlaceholder('Search pages, tabs and cards…').fill('roaming');
    }
  },
  {
    name: 'people',
    hash: 'parental-controls',
    prep: async (page) => {
      await page.getByRole('tab', { name: 'People' }).click();
      const people = { Krish: [/iPhone 15/, /iPad Pro/, /PlayStation/], Maya: [/MacBook Pro/] };
      for (const [name, devices] of Object.entries(people)) {
        await page.getByRole('button', { name: 'Add person' }).click();
        await page.getByPlaceholder('e.g. Maya').fill(name);
        for (const device of devices) await page.locator('.pp-check').filter({ hasText: device }).getByRole('checkbox').check();
        await page.getByRole('button', { name: 'Save', exact: true }).last().click();
        await page.getByPlaceholder('e.g. Maya').waitFor({ state: 'detached' });
      }
      await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 15_000 });
      await scrollToCard(page, 'People');
    }
  },
  {
    name: 'wireless-backhaul',
    hash: 'mesh-wi-fi',
    prep: async (page) => {
      await signInToAll(page);
      await scrollToCard(page, 'Wireless Backhaul');
    }
  },
  {
    name: 'join-code',
    hash: 'beacons',
    prep: async (page) => {
      await page.locator('.main').getByRole('button', { name: 'Add', exact: true }).click();
      await page.getByRole('radio', { name: /Without the password/ }).check({ force: true });
    }
  },
  {
    name: 'access-point-sign-in',
    hash: 'beacons',
    prep: async (page) => {
      await openSignIn(page);
    }
  },
  { name: 'packet-steering', hash: 'packet-steering' },
  { name: 'usage-history', hash: 'usage-history' },
  { name: 'config-health', hash: 'config-health', prep: signInToAll },
  { name: 'alerts', hash: 'alerts' },
  { name: 'snapshots', hash: 'firmware-backup', prep: (page) => scrollToCard(page, 'Snapshots') },
  {
    name: 'package-updates',
    hash: 'software',
    prep: async (page) => {
      await page.getByRole('button', { name: 'Check for updates' }).last().click();
      await page.waitForTimeout(2500);
      await scrollToCard(page, 'Package updates');
    }
  }
];

/** The link preview: headline on the left, the dark overview screenshot tilted on the right. */
const ogHtml = () => {
  const uri = (path, type) =>
    `data:${type};base64,${readFileSync(fileURLToPath(new URL(`../site/${path}`, import.meta.url))).toString('base64')}`;
  const tick = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="4"><path d="M20 6 9 17l-5-5"/></svg>';
  const facts = [`Under ${BUDGET_KB.total} KB gzipped`, 'Offline-first', 'Runs alongside LuCI'];
  return `<!DOCTYPE html><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0}
    body{width:1200px;height:630px;overflow:hidden;position:relative;color:#f5f7fa;font-family:Inter,system-ui,sans-serif;
      background:radial-gradient(700px 480px at 72% 18%,#13264f 0,transparent 70%),#07090e}
    .copy{position:absolute;left:62px;top:130px;width:530px}
    .brand{display:flex;align-items:center;gap:14px;font-size:27px;font-weight:700;line-height:1.15}
    .brand img{width:54px;height:54px}
    .brand small{display:block;margin-top:4px;font-size:11px;font-weight:600;letter-spacing:.17em;color:#8b93a3}
    h1{margin-top:32px;font-size:70px;line-height:1;font-weight:800;letter-spacing:-.045em}
    h1 em{font-style:normal;color:#3b82f6}
    p{margin-top:32px;font-size:21px;line-height:1.45;color:#c3c9d4;white-space:nowrap}
    ul{display:flex;gap:20px;margin-top:36px;padding:0;list-style:none;font-size:16px;white-space:nowrap}
    li{display:flex;align-items:center;gap:6px}
    .shot{position:absolute;left:606px;top:106px;width:750px;border-radius:12px;border:1px solid #333b4b;
      transform:perspective(1700px) rotateY(-9deg);transform-origin:0 50%;box-shadow:0 30px 80px #000}
    .tag{position:absolute;right:28px;top:38px;padding:10px 20px;border-radius:99px;background:#2563eb;font-size:16px;font-weight:600}
  </style>
  <img class="shot" src="${uri('screenshots/dark/network-map.png', 'image/png')}" alt="">
  <div class="tag">for OpenWrt 25.12+</div>
  <div class="copy">
    <div class="brand"><img src="${uri('logo-mark.svg', 'image/svg+xml')}" alt=""><div>Flux<small>OPENWRT UI</small></div></div>
    <h1>Your router,<br><em>flux.</em></h1>
    <p>A modern, offline-first web UI for OpenWrt 25.12+.<br>The power of LuCI, without the maze.</p>
    <ul>${facts.map((f) => `<li>${tick}${f}</li>`).join('')}</ul>
  </div>`;
};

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
        await page.evaluate((h) => (location.hash = h), shot.hash || 'overview');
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
if (!ONLY || ONLY.has('og')) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(ogHtml(), { waitUntil: 'load' });
  await page.screenshot({ path: fileURLToPath(new URL('../site/og.png', import.meta.url)) });
  console.log('ok   og');
}
await browser.close();
process.exit(failed ? 1 : 0);
