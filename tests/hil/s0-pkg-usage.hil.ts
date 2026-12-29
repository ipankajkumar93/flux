// PK-USAGE (Gateway R1): Usage History without vnstat2/nlbwmon → Open Software → Install vnstat2 and
// nlbwmon → Start monitoring the uplink (phy1-sta0) → uci vnstat + vnstatd tracking it → R1 downloads
// ~40 MB → vnstat's own database and Flux's tiles agree; R2 (a LAN host behind R1) downloads ~20 MB →
// nlbwmon counts it for 192.168.1.2 and Flux's By-device table shows the same → Remove both → world back,
// leftover configs read as not installed.
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const world = () => sh(GW, 'cat /etc/apk/world');
const DEV = 'phy1-sta0';
const MB = 1024 * 1024;
const DL = (bytes: number) => `uclient-fetch -q -O /dev/null 'https://speed.cloudflare.com/__down?bytes=${bytes}'`;
let world0 = '';

function vnRx(): number {
  const j = trySh(GW, '/usr/bin/vnstat --json 2>/dev/null', 20_000) ?? '';
  try {
    const p = JSON.parse(j) as { interfaces?: { name: string; traffic?: { day?: { rx: number; tx: number }[] } }[] };
    const d = p.interfaces?.find((i) => i.name === DEV)?.traffic?.day ?? [];
    return d.length ? d[d.length - 1]!.rx : 0;
  } catch {
    return 0;
  }
}
function nlbwRx(ip: string): number {
  const j = trySh(GW, '/usr/sbin/nlbw -c json -g ip,mac -o rx_bytes 2>/dev/null', 20_000) ?? '';
  try {
    const p = JSON.parse(j) as { columns: string[]; data: unknown[][] };
    const ii = p.columns.indexOf('ip'), ir = p.columns.indexOf('rx_bytes');
    return Number(p.data.find((r) => r[ii] === ip)?.[ir] ?? 0);
  } catch {
    return 0;
  }
}

test.beforeAll(() => {
  expect(uciChanges(GW)).toBe('');
  world0 = world();
  expect(sh(GW, 'apk info -e vnstat2 nlbwmon; true').trim(), 'starts without vnstat2 / nlbwmon').toBe('');
});
test.afterAll(() => {
  for (const p of ['nlbwmon', 'vnstat2']) {
    if (sh(GW, `apk info -e ${p}; true`).trim()) {
      console.log(`PK-USAGE afterAll: removing ${p}`);
      trySh(GW, `apk del ${p}`, 180_000);
    }
  }
  trySh(GW, 'rm -f /etc/config/vnstat /etc/config/nlbwmon; rm -rf /var/lib/vnstat /var/lib/nlbwmon; true');
});

async function install(page: Page, pkg: string): Promise<void> {
  await main(page).getByRole('button', { name: `Install ${pkg}`, exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: `Installed ${pkg}` }).first()).toBeVisible({ timeout: 300_000 });
}
async function remove(page: Page, pkg: string): Promise<void> {
  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill(pkg);
  const row = main(page).locator('tr').filter({ has: page.locator('b', { hasText: new RegExp(`^${pkg}$`) }) }).filter({ has: page.getByRole('button', { name: 'Remove' }) }).first();
  await row.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: `Removed ${pkg}` }).first()).toBeVisible({ timeout: 240_000 });
}

test('@mutate @pkusage PK-USAGE vnstat2 + nlbwmon: install, monitor the uplink, real traffic counted, per-device, uninstall', async ({ page }) => {
  test.setTimeout(2_400_000);
  await signIn(page, GW);
  await openRoute(page, 'usage-history');
  const inet = main(page).locator('.panel').filter({ hasText: 'Internet usage' });
  const bydev = main(page).locator('.panel').filter({ hasText: 'By device' });
  await expect(inet).toContainText('to keep a history of internet data use');
  await expect(bydev).toContainText('package to see how much each device has used');
  await inet.getByRole('button', { name: 'Open Software ›' }).click();
  await install(page, 'vnstat2');
  await install(page, 'nlbwmon');
  console.log(`PK-USAGE installed: vnstat uci ${sh(GW, 'uci -q show vnstat; true').replace(/\n/g, ' ')}; nlbwmon running: ${(trySh(GW, 'pidof nlbwmon') ?? '').trim() !== ''}`);

  await openRoute(page, 'usage-history');
  await expect(inet.getByRole('button', { name: DEV, exact: true })).toBeVisible({ timeout: 30_000 });
  const pick = inet.getByRole('button', { name: DEV, exact: true });
  console.log(`PK-USAGE ${DEV} preselected: ${/\bprimary\b/.test((await pick.getAttribute('class')) ?? '')}`);
  if (!/\bprimary\b/.test((await pick.getAttribute('class')) ?? '')) await pick.click();
  await inet.getByRole('button', { name: /Start monitoring|Save & restart vnstat/ }).click();
  await expect(inet).toContainText(`Tracking ${DEV}`, { timeout: 60_000 });
  expect(uciChanges(GW)).toBe('');
  console.log(`PK-USAGE vnstat uci: ${sh(GW, 'uci show vnstat').replace(/\n/g, ' ')}`);
  expect(sh(GW, 'uci show vnstat')).toContain(`interface='${DEV}'`);
  expect(await waitFor(() => (trySh(GW, 'pidof vnstatd') ?? '').trim() !== '', 30_000), 'vnstatd running').toBe(true);

  // vnstatd re-syncs its counters on the reloads right after Start monitoring and drops that window
  // (seen on R1: SIGHUP at +0 s and +19 s); let it settle so the download is counted.
  await page.waitForTimeout(45_000);
  const rx0 = vnRx();
  sh(GW, DL(40_000_000), 180_000);
  const counted = await waitFor(() => vnRx() - rx0 >= 35 * MB, 480_000, 15_000);
  console.log(`PK-USAGE vnstat ${DEV} today rx: ${(vnRx() / MB).toFixed(1)} MB (was ${(rx0 / MB).toFixed(1)})`);
  expect(counted, 'vnstat recorded the ~40 MB download').toBe(true);
  await page.reload();
  const today = main(page).locator('.uh-tiles .tile').first();
  await expect(today).toBeVisible({ timeout: 60_000 });
  console.log(`PK-USAGE Flux tiles: ${(await main(page).locator('.uh-tiles').innerText()).replace(/\s+/g, ' ')}`);
  const shown = /↓ ([\d.]+) (MB|GB|KB)/.exec(await today.innerText());
  const shownMb = shown ? Number(shown[1]) * (shown[2] === 'GB' ? 1024 : shown[2] === 'KB' ? 1 / 1024 : 1) : 0;
  expect(Math.abs(shownMb - vnRx() / MB), 'Flux today ↓ matches vnstat (±3 MB)').toBeLessThan(3);

  const ip2 = AP;
  const n0 = nlbwRx(ip2);
  sh(AP, DL(20_000_000), 180_000);
  const perDev = await waitFor(() => nlbwRx(ip2) - n0 >= 18 * MB, 120_000, 10_000);
  console.log(`PK-USAGE nlbwmon ${ip2} rx: ${(nlbwRx(ip2) / MB).toFixed(1)} MB`);
  expect(perDev, 'nlbwmon counted R2\'s download').toBe(true);
  await page.reload();
  const row = bydev.locator('tr').filter({ hasText: ip2 }).first();
  await expect(row, 'Flux By device lists R2').toBeVisible({ timeout: 60_000 });
  console.log(`PK-USAGE Flux row: ${(await row.innerText()).replace(/\s+/g, ' ')}`);
  const cell = /([\d.]+) (MB|GB|KB)/.exec(await row.locator('td').nth(1).innerText());
  const cellMb = cell ? Number(cell[1]) * (cell[2] === 'GB' ? 1024 : cell[2] === 'KB' ? 1 / 1024 : 1) : 0;
  expect(Math.abs(cellMb - nlbwRx(ip2) / MB), 'Flux per-device ↓ matches nlbwmon (±3 MB)').toBeLessThan(3);

  await remove(page, 'nlbwmon');
  await remove(page, 'vnstat2');
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  // `ls a b` exits 1 when either is missing, so list each one (the old line hid a kept vnstat config: HW-44).
  console.log(`PK-USAGE left by apk: ${sh(GW, 'for f in /etc/config/vnstat /etc/config/nlbwmon; do [ -e $f ] && echo "$f kept: $(uci -q show ${f##*/} | tr "\\n" " ")"; done; true').trim() || 'no configs'}`);
  await openRoute(page, 'usage-history');
  // HW-44: apk keeps the changed /etc/config/vnstat; Flux must still read vnstat as not installed.
  const t0 = Date.now();
  await expect(async () => {
    await page.reload();
    await expect(inet).toContainText('to keep a history of internet data use', { timeout: 5_000 });
  }, 'vnstat not installed after removal').toPass({ timeout: 60_000 });
  console.log(`PK-USAGE not-installed shown ${Math.round((Date.now() - t0) / 1000)} s after the Usage page opened`);
  await expect(bydev, 'nlbwmon not installed after removal').toContainText('package to see how much each device has used');
});
