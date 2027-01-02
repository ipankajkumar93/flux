// Measures how large the cards of every page, tab and window of Manage access point are, for the first visit
// (Loading.svelte, src/lib/loadingShape.ts). Run it after a page got another layout:
//   npm run shapes            builds the demo, visits everything at three widths, writes src/lib/loadingShapes.json
// The app measures; this only visits with an empty memory and collects what it remembered.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { chromium } from '@playwright/test';

const PORT = 4187;
const BASE = `http://127.0.0.1:${PORT}/`;
const WIDTHS = [375, 1024, 1440];
const OUT = 'src/lib/loadingShapes.json';
const KEY = 'flux-loading-shapes';
const AT_ONCE = 6;
/** Slow answers, so that everything that can show "Loading…" does. */
const DELAY_MS = 150;
/** The app measures for the last time 2.5 s after the page is there. */
const MEASURED_MS = 2800;

const dir = mkdtempSync(join(tmpdir(), 'flux-shapes-'));
const built = spawnSync('npx', ['vite', 'build', '--outDir', dir, '--emptyOutDir'], {
  env: { ...process.env, VITE_MOCK: 'true' },
  stdio: ['ignore', 'ignore', 'inherit']
});
if (built.status) process.exit(1);
// An own server: `vite preview` refuses a second one while the browser tests run.
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2'
};
const server = createServer((req, res) => {
  const file = join(dir, normalize(new URL(req.url ?? '/', BASE).pathname).replace(/\/$/, '/index.html'));
  if (!file.startsWith(dir) || !existsSync(file)) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((ready) => server.listen(PORT, '127.0.0.1', ready));
const browser = await chromium.launch(process.env.CI ? {} : { channel: 'chrome' });

/** @type {Record<string, { w: number }[]>} */
const all = {};
const add = (found) => {
  for (const [place, list] of Object.entries(found))
    for (const s of list) {
      const known = (all[place] ??= []);
      if (!known.some((k) => Math.max(k.w, s.w) / Math.min(k.w, s.w) <= 1.1)) known.push(s);
    }
};
async function open(width, hash) {
  const ctx = await browser.newContext({
    viewport: { width, height: 900 },
    hasTouch: width < 700,
    isMobile: width < 700
  });
  const page = await ctx.newPage();
  await page.addInitScript((delayMs) => (globalThis.__fluxMockFault = { delayMs }), DELAY_MS);
  await page.goto(BASE + hash);
  await page.getByRole('button', { name: /^Sign in/ }).click();
  await page.locator('.main h1').first().waitFor();
  return { ctx, page };
}
const loaded = async (page) => {
  await page.waitForTimeout(300);
  await page
    .waitForFunction(() => !document.querySelector('.loading-box'), undefined, { timeout: 30_000 })
    .catch(() => console.log('  still loading:', page.url()));
};
const take = async (page) => {
  await page.waitForTimeout(MEASURED_MS);
  add(await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), KEY));
};

/** Every page and tab that has an address. */
async function places() {
  const { ctx, page } = await open(1440, '');
  await page.evaluate(() => (globalThis.__fluxMockFault = null));
  const seen = new Set(
    await page.locator('.sidebar .nav-item').evaluateAll(async (items) => {
      const out = [];
      for (const i of items) {
        i.click();
        await new Promise((r) => setTimeout(r, 60));
        out.push(location.hash);
      }
      return out;
    })
  );
  for (const hash of seen) {
    if (hash.split('/').length > 4) continue;
    await page.evaluate((h) => (location.hash = h), hash);
    await loaded(page);
    const strips = '.main .seg[role=tablist] button:not(:disabled)';
    for (let i = 0; i < (await page.locator(strips).count()); i++) {
      await page.evaluate((h) => (location.hash = h), hash);
      await page.waitForTimeout(80);
      await page
        .locator(strips)
        .nth(i)
        .click({ timeout: 3000 })
        .catch(() => {});
      await page.waitForTimeout(60);
      seen.add(await page.evaluate(() => location.hash));
    }
  }
  await ctx.close();
  return [...seen];
}

const jobs = [];
const list = await places();
console.log(`${list.length} pages and tabs`);
for (const width of WIDTHS) {
  for (const hash of list)
    jobs.push(async () => {
      const { ctx, page } = await open(width, hash);
      await loaded(page);
      await take(page);
      await ctx.close();
    });
  jobs.push(async () => {
    const { ctx, page } = await open(width, '#beacons');
    await loaded(page);
    await page
      .getByRole('button', { name: /^Manage/ })
      .first()
      .click();
    const tabs = page.locator('.ap-tabs button');
    const signIn = page.locator('form.asi').getByRole('button', { name: 'Sign in', exact: true });
    await tabs.first().or(signIn).waitFor();
    if (await signIn.isVisible()) await signIn.click();
    await tabs.first().waitFor();
    for (let i = 0; i < (await tabs.count()); i++) {
      await tabs.nth(i).click();
      await loaded(page);
      await take(page);
    }
    await ctx.close();
  });
  jobs.push(async () => {
    const { ctx, page } = await open(width, '#devices');
    await loaded(page);
    await page.locator('.devrow2, .mcard, table.clients tbody tr').filter({ visible: true }).first().click();
    await loaded(page);
    await take(page);
    await ctx.close();
  });
}
let failed = 0;
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift())
      await job().catch((e) => {
        failed++;
        console.log('  ', String(e).split('\n')[0]);
      });
  })
);
await browser.close();
server.closeAllConnections();
server.close();
rmSync(dir, { recursive: true });
// A page whose code is still coming has the same cards as the page that reads: one copy is enough (shapeFor falls back).
for (const p of Object.keys(all)) {
  all[p].sort((a, b) => a.w - b.w);
  const plain = p.replace(/:page$/, '');
  if (plain !== p && JSON.stringify(all[p]) === JSON.stringify(all[plain]?.slice().sort((a, b) => a.w - b.w)))
    delete all[p];
}
const sorted = Object.keys(all)
  .sort()
  .map((p) => `${JSON.stringify(p)}:${JSON.stringify(all[p])}`);
writeFileSync(OUT, `{\n${sorted.join(',\n')}\n}\n`);
console.log(`${sorted.length} places in ${OUT}${failed ? `, ${failed} visits failed` : ''}`);
process.exit(failed ? 1 : 0);
