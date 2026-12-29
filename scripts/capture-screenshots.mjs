// Captures the landing-page / README screenshots from the mock UI, in light and dark.
// Usage: start the mock dev server (`npm run dev`), then
//   node scripts/capture-screenshots.mjs [baseURL] [only,names]
// Writes site/screenshots/{light,dark}/<name>.png at 1440x848 CSS px, device scale 1.5
// (wide enough that every tab strip stays on one line; a strip that wraps counts as a failure),
// and the link preview site/og.png (1200x630, name "og") with the overview in a browser window.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.argv[2] || 'http://127.0.0.1:5173/';
const ONLY = process.argv[3] ? new Set(process.argv[3].split(',')) : null;
const OUT = fileURLToPath(new URL('../site/screenshots/', import.meta.url));
const THEMES = ['light', 'dark'];
const SIZE = { width: 1440, height: 848 };

/** Tab strips whose buttons do not fit on one line. */
const wrappedTabs = (page) =>
  page.locator('.main .seg').evaluateAll(
    (strips) =>
      strips.filter((s) => {
        const tops = [...s.querySelectorAll('button')].filter((b) => b.offsetParent).map((b) => Math.round(b.getBoundingClientRect().top));
        return new Set(tops).size > 1;
      }).length
  );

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

/** The overview for the link preview, narrow enough to stay readable when it is scaled down; as a data URI. */
const ogShot = async () => {
  const ctx = await browser.newContext({
    viewport: { width: 1024, height: 800 },
    deviceScaleFactor: 2,
    colorScheme: 'light',
    reducedMotion: 'reduce'
  });
  await ctx.addInitScript(() => localStorage.setItem('flux-theme', 'light'));
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.getByRole('button', { name: /^Sign in/ }).click();
  await page.locator('.main h1').first().waitFor();
  await page.mouse.move(0, 0); // no hover state
  await page.waitForTimeout(12_000); // live speed chart fills
  const png = await page.screenshot();
  await ctx.close();
  return `data:image/png;base64,${png.toString('base64')}`;
};

/** The link preview: the site's headline, and Flux in a browser window so it reads as a web page, not a phone app. */
const ogHtml = (shot) => {
  const logo = readFileSync(fileURLToPath(new URL('../site/logo-mark.svg', import.meta.url))).toString('base64');
  return `<!DOCTYPE html><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0}
    body{width:1200px;height:630px;overflow:hidden;position:relative;color:#121316;background:#f6f4ef;font-family:Inter,system-ui,sans-serif}
    .band{position:absolute;inset:0 0 0 760px;background:#2563eb}
    .brand{position:absolute;left:56px;top:56px;display:flex;align-items:center;gap:16px;font-size:34px;font-weight:700;letter-spacing:-.02em}
    .brand img{width:60px;height:60px}
    h1{position:absolute;left:56px;top:172px;font-size:70px;line-height:1.06;font-weight:800;letter-spacing:-.045em}
    h1 em{font-style:normal;color:#2563eb}
    p{position:absolute;left:56px;bottom:56px;font-size:24px;line-height:1.4;color:#43464f}
    .win{position:absolute;left:556px;top:84px;width:800px;height:600px;border-radius:16px;overflow:hidden;background:#fff;
      border:1px solid #c9c4b8;box-shadow:0 34px 70px -20px rgba(8,16,48,.5)}
    .bar{display:flex;align-items:center;gap:9px;height:54px;padding:0 20px;background:#e4e4e7;border-bottom:1px solid #d4d4d8}
    .bar i{width:13px;height:13px;border-radius:50%;background:#b4b4bb}
    .url{margin-left:14px;width:400px;height:34px;padding:0 16px;border-radius:10px;background:#fff;font-size:18px;line-height:34px;color:#43464f}
    .url b{color:#121316;font-weight:600}
    .win img{display:block;width:800px}
  </style>
  <div class="band"></div>
  <div class="win"><div class="bar"><i></i><i></i><i></i><div class="url"><b>192.168.1.1</b>/flux</div></div><img src="${shot}" alt=""></div>
  <div class="brand"><img src="data:image/svg+xml;base64,${logo}" alt="">Flux</div>
  <h1>The OpenWrt<br>interface you<br>can <em>hand to<br>anyone.</em></h1>
  <p>The web interface for OpenWrt 25.12+,<br>right next to LuCI</p>`;
};

const browser = await chromium.launch(process.env.CI ? {} : { channel: 'chrome' });
let failed = 0;
for (const theme of THEMES) {
  mkdirSync(OUT + theme, { recursive: true });
  for (const shot of SHOTS) {
    if (ONLY && !ONLY.has(shot.name)) continue;
    // A fresh context per shot keeps the mock state and scroll position clean.
    const ctx = await browser.newContext({
      viewport: SIZE,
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
      await page.mouse.move(0, SIZE.height - 1); // no hover state on the subject
      if (await wrappedTabs(page)) throw new Error('a tab strip wraps to a second line');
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
  await page.setContent(ogHtml(await ogShot()), { waitUntil: 'load' });
  await page.screenshot({ path: fileURLToPath(new URL('../site/og.png', import.meta.url)) });
  console.log('ok   og');
}
await browser.close();
process.exit(failed ? 1 : 0);
