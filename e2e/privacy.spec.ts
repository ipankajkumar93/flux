// The eye in the top bar: private values (src/lib/privacyList.ts) are blurred on every page, in dialogs and messages.
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn } from './helpers';

const shot = (page: Page, name: string) =>
  process.env.SHOT_DIR ? page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }) : undefined;

/** Visible text and field values with one of these in it that is not blurred. */
const readable = (page: Page) =>
  page.evaluate(() => {
    const secret =
      /Home-(2\.4|5|6)G|Neighbor-5G|CafeWiFi|flux-demo|office-beacon|garage-ap|loft-ap|upstairs-router|study-router|Krish|Maya|iPad Pro|Nest Therm|DE:AD:BE|11:22:33:44|\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|fd00:/;
    const out: string[] = [];
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('[data-private], .luci-map, option, script, style')) continue;
      const own = [...el.childNodes].map((n) => (n.nodeType === 3 ? n.nodeValue : '')).join('');
      const text = `${own} ${(el as HTMLInputElement).value ?? ''} ${el.getAttribute('title') ?? ''}`;
      if (secret.test(text) && (el as HTMLElement).getClientRects().length) out.push(`${el.tagName}: ${text.trim()}`);
    }
    return out;
  });

const eye = (page: Page) => page.getByRole('button', { name: 'Hide private details' });

test('closing the eye blurs names and addresses at once, opening shows them again; remembered', async ({ page }) => {
  await signIn(page, '#devices');
  const name = page.getByText("Krish's iPhone 15").first();
  await expect(name).toHaveCSS('filter', 'none');
  await expect(eye(page)).toHaveAttribute('aria-pressed', 'false');
  await expect(eye(page), 'green while readable').toHaveCSS('color', 'rgb(23, 120, 65)');
  await eye(page).click();
  await expect(eye(page)).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(0, 0);
  await page.locator('h1').first().click();
  await expect(eye(page), 'red while hidden').toHaveCSS('color', 'rgb(186, 59, 59)');
  await expect(name).toHaveCSS('filter', 'blur(6px)');
  await expect(page.getByRole('heading', { level: 1 })).toHaveCSS('filter', 'none');
  expect(await readable(page)).toEqual([]);
  await shot(page, `devices-${page.viewportSize()!.width}`);
  await page.reload();
  const login = page.getByRole('button', { name: 'Sign in', exact: true });
  if (await login.isVisible().catch(() => false)) await login.click();
  await expect(name).toHaveCSS('filter', 'blur(6px)');
  await eye(page).click();
  await expect(name).toHaveCSS('filter', 'none');
  await expect(page.locator('[data-private], [data-private-title]')).toHaveCount(0);
});

test('no page shows a private value while the eye is closed', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => localStorage.setItem('flux-privacy', 'hidden'));
  await signIn(page, '#overview');
  for (const id of [
    'overview',
    'devices',
    'main-wi-fi',
    'wi-fi-schedule',
    'guest-wi-fi',
    'iot-wi-fi',
    'channel-scanner',
    'mesh-wi-fi',
    'operation-mode',
    'extend-wi-fi',
    'beacons',
    'connection-vlan',
    'dynamic-dns',
    'local-network',
    'local-network/active-leases',
    'network-segments',
    'live-monitor',
    'usage-history',
    'parental-controls',
    'port-forwarding',
    'access-map',
    'wireguard-openvpn',
    'software',
    'administration',
    'change-history',
    'config-health',
    'diagnostics',
    'system-log',
    'led-config',
    'setup-wizard'
  ]) {
    await page.evaluate((h) => (location.hash = h), id);
    await expect(page.locator('.main h1').first(), id).toBeVisible();
    await page.waitForTimeout(500);
    expect(await readable(page), id).toEqual([]);
  }
});

test('topology, public address, device details and a QR code', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('flux-privacy', 'hidden'));
  await signIn(page, '#connection-vlan');
  await page.getByRole('button', { name: 'Look up' }).first().click();
  await expect(page.getByText('203.0.113.47').first()).toHaveCSS('filter', 'blur(6px)');

  await page.evaluate(() => (location.hash = 'overview'));
  await page.locator('.topo').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  expect(await readable(page)).toEqual([]);
  await page
    .locator('.topo')
    .getByRole('button', { name: /^5 GHz/ })
    .press('Enter');
  await expect(page.locator('.topo').getByText('•••••').nth(1), 'device names are dots').toBeVisible();
  expect(await readable(page), 'device names shortened on the map').toEqual([]);
  await shot(page, `topology-${page.viewportSize()!.width}`);

  await page.evaluate(() => (location.hash = 'devices'));
  await page.getByText('Home Server (NAS)').first().click();
  await page.waitForTimeout(600);
  expect(await readable(page)).toEqual([]);
  await shot(page, `drawer-${page.viewportSize()!.width}`);

  await page.evaluate(() => (location.hash = 'main-wi-fi/2.4ghz'));
  await page.locator('button:has(use[href="#i-qr"])').first().click();
  await expect(page.locator('.qr-frame')).toHaveCSS('filter', 'blur(16px)');
  expect(await readable(page)).toEqual([]);
  await shot(page, `qr-${page.viewportSize()!.width}`);
});

test('a private field is readable while it is edited', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('flux-privacy', 'hidden'));
  await signIn(page, '#administration');
  const field = page.locator('input[data-private]').first();
  await expect(field).toHaveCSS('filter', 'blur(6px)');
  await field.focus();
  await expect(field).toHaveCSS('filter', 'none');
});

test('the fixed part and the last number of the DHCP pool are hidden too', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('flux-privacy', 'hidden'));
  await signIn(page, '#local-network');
  await expect(page.locator('.ip-prefix')).toHaveCount(2);
  for (const el of await page.locator('.ip-prefix, #lan-dhcp-from, #lan-dhcp-to').all())
    await expect(el).toHaveCSS('filter', 'blur(6px)');
  await shot(page, `dhcp-${page.viewportSize()!.width}`);
});

test('when hiding cannot start, the eye stays open and says so', async ({ page }) => {
  await signIn(page, '#overview');
  await page.route(/privacyScreen.*\.js/, (r) => r.abort());
  await eye(page).click();
  await expect(page.getByText('Could not hide private details.')).toBeVisible();
  await expect(eye(page)).toHaveAttribute('aria-pressed', 'false');
});

test('device counts and uptimes: only the numbers are blurred', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('flux-privacy', 'hidden'));
  await signIn(page, '#overview');
  const card = page.locator('.hcard').filter({ hasText: 'connected now' });
  await expect(card.locator('.hero-main [data-private-always]')).toHaveCSS('filter', 'blur(6px)');
  const online = card.locator('.statechip').filter({ hasText: 'online' });
  await expect(online.locator('[data-private-always]')).toHaveCSS('filter', 'blur(6px)');
  await expect(online).toHaveCSS('filter', 'none');
  await expect(online.locator('> span')).not.toHaveAttribute('data-private');
  await expect(card.getByText('connected now')).not.toHaveAttribute('data-private');
  await expect(
    page.locator('.sys-stat').filter({ hasText: 'Uptime' }).locator('[data-private-always]').first()
  ).toHaveCSS('filter', 'blur(6px)');
  await expect(page.locator('.model-name')).toHaveCSS('filter', 'blur(6px)');
  // Topology: the count in every band circle and on every access point.
  const counts = page.locator('.hub-cnt, .beacon-cnt');
  await expect(counts.first()).toBeVisible();
  const readable = () => counts.filter({ hasText: /\d/ }).count();
  await expect.poll(readable).toBe(0);
  for (const hub of await page.locator('g.node:has(.hub-cnt)').all()) {
    await hub.press('Enter');
    await expect.poll(readable).toBe(0);
  }
  // Its names are dots too: a blur or a bar looks bad in a drawing.
  await expect(page.locator('g.node text[data-private]')).toHaveCount(0);
  await expect(page.locator('g.node').getByText('•••••').first()).toBeVisible();
  await page.locator('.hub-cnt').first().scrollIntoViewIfNeeded();
  await shot(page, `topo-${page.viewportSize()!.width}`);
  await shot(page, `counts-${page.viewportSize()!.width}`);
});

test('the theme key of the app Flux started from is removed from the browser', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('untangled-theme', 'dark'));
  await signIn(page, '#overview');
  expect(await page.evaluate(() => localStorage.getItem('untangled-theme'))).toBeNull();
});

test('the top bar fits with the eye next to the bell', async ({ page }) => {
  await signIn(page, '#overview');
  await expect(page.locator('.role-chip')).toBeVisible();
  const bell = (await page.locator('.notif-btn').boundingBox())!;
  const e = (await eye(page).boundingBox())!;
  expect(bell.x, 'the eye is left of the bell').toBeGreaterThanOrEqual(e.x + e.width);
  expect(bell.x - (e.x + e.width)).toBeLessThanOrEqual(24);
  const width = page.viewportSize()!.width;
  for (const b of await page.locator('.topbar button').all()) {
    const box = await b.boundingBox();
    if (box) expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
  }
  expect(await cardOverflow(page)).toEqual([]);
  await shot(page, `bar-${width}`);
});
