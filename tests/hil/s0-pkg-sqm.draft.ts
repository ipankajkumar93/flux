// PK-SQM (on R2, where the package is not the owner's; uplink = Wi-Fi STA phy1-sta0): Traffic & SQM without sqm-scripts → not-installed
// card → Software Install sqm-scripts → SQM: on, 30/20 Mbps on phy1-sta0 → uci queue + cake qdiscs with
// those rates on the device and its ifb, and the router's own speed test really drops to ~30 Mbps
// (baseline first). Off → no cake left. Software Remove sqm-scripts → apk world back; /etc/config/sqm
// (what apk keeps of a changed config) reported.
import { test, expect, type Page } from '@playwright/test';
import { AP as BOX, uciGet, GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const SPEED = '/tmp/flux-speedtest.jsonl';
const DEV = 'br-lan'; // R2's way to the internet
const world = () => sh(BOX, 'cat /etc/apk/world');
const configs = () => sh(BOX, 'ls /etc/config');
const qdisc = (dev: string) => trySh(BOX, `tc qdisc show dev ${dev} 2>/dev/null; true`) ?? '';
let world0 = '';
const ownerHas = () => sh(GW, 'apk info -e sqm-scripts; cat /etc/config/sqm');
let owner0 = '';
/** Only what this test installed may be removed: the owner can have this package too. */
let ours = false;
let configs0 = '';
let speed0: string | null = null;

test.beforeAll(() => {
  expect(uciChanges(BOX)).toBe('');
  world0 = world();
  configs0 = configs();
  speed0 = trySh(BOX, `cat ${SPEED}`);
  expect(sh(BOX, 'apk info -e sqm-scripts; true').trim(), 'starts without sqm-scripts').toBe('');
  ours = true;
  expect(
    uciGet(BOX, 'flux.mesh.mode'),
    'an Adopted AP has no SQM page: run this with R2 as Monitored AP or on its own'
  ).not.toBe('adopt');
  owner0 = ownerHas();
  expect(owner0).toContain('sqm-scripts');
});
test.afterAll(() => {
  if (!ours) return;
  if (sh(BOX, 'apk info -e sqm-scripts; true').trim()) {
    console.log('PK-SQM afterAll: stopping + removing sqm-scripts');
    trySh(BOX, '/etc/init.d/sqm stop; apk del sqm-scripts', 120_000);
  }
  if (configs() !== configs0) trySh(BOX, 'rm -f /etc/config/sqm');
  if (speed0 === null) trySh(BOX, `rm -f ${SPEED}`);
  else sh(BOX, `cat > ${SPEED} <<'EOF'\n${speed0.replace(/\n$/, '')}\nEOF`);
});

async function speedDown(page: Page): Promise<number> {
  await openRoute(page, 'speed-uptime');
  await main(page).getByRole('button', { name: 'Run speed test' }).click();
  const res = page
    .locator('.toast')
    .filter({ hasText: /Speed test: ↓ [\d.]+ Mbps/ })
    .first();
  await expect(res).toBeVisible({ timeout: 240_000 });
  const v = Number(/↓ ([\d.]+)/.exec(await res.innerText())?.[1]);
  await page
    .locator('.toast')
    .first()
    .getByRole('button')
    .last()
    .click()
    .catch(() => {});
  return v;
}

const row = (page: Page, label: string) => main(page).locator('.form-row').filter({ hasText: label });

test('@mutate @pksqm PK-SQM SQM shapes the real uplink: cake at the set rates, speed test drops; off; uninstall', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await signIn(page, BOX);
  const base = await speedDown(page);
  console.log(`PK-SQM baseline ↓ ${base} Mbps`);
  expect(base, 'baseline well above the limit we set').toBeGreaterThan(50);

  await openRoute(page, 'sqm');
  const card = main(page).locator('.not-installed');
  await expect(card).toContainText("SQM isn't installed yet.");
  await card.getByRole('button', { name: 'Open Software ›' }).click();
  await main(page).getByRole('button', { name: 'Install sqm-scripts', exact: true }).click();
  proof('PK-SQM', 'not installed: the card leads to Software');
  await expect(page.locator('.toast').filter({ hasText: 'Installed sqm-scripts' }).first()).toBeVisible({
    timeout: 300_000
  });
  console.log(`PK-SQM installed; /etc/config/sqm:\n${sh(BOX, 'cat /etc/config/sqm')}`);

  await openRoute(page, 'sqm');
  await expect(main(page).getByRole('heading', { name: 'SQM (CAKE)' })).toBeVisible({ timeout: 30_000 });
  await row(page, 'Turn on SQM').locator('input[type=checkbox]').check({ force: true });
  await row(page, 'Measured download speed').locator('input').fill('30');
  await row(page, 'Measured upload speed').locator('input').fill('20');
  await row(page, 'Mode').getByRole('combobox').selectOption('piece_of_cake.qos');
  const adv = main(page).locator('details.adv').first();
  if (!(await adv.getAttribute('open'))) await adv.locator('summary').click();
  await row(page, 'WAN interface').getByRole('combobox').selectOption(DEV);
  await main(page).getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'SQM applied' }).first()).toBeVisible({ timeout: 180_000 });
  expect(uciChanges(BOX)).toBe('');
  const q = sh(BOX, 'uci show sqm | grep -E "\\.(enabled|interface|download|upload|script|qdisc)="');
  console.log(`PK-SQM uci:\n${q}`);
  expect(q).toMatch(/\.enabled='1'/);
  expect(q).toMatch(new RegExp(`\\.interface='${DEV}'`));
  expect(q).toMatch(/\.download='30000'/);
  expect(q).toMatch(/\.upload='20000'/);
  expect(
    await waitFor(() => /cake/.test(qdisc(DEV)) && /cake/.test(qdisc(`ifb4${DEV}`)), 60_000),
    'cake on the device and its ifb'
  ).toBe(true);
  console.log(
    `PK-SQM qdisc ${DEV}: ${qdisc(DEV).split('\n')[0]}\nPK-SQM qdisc ifb4${DEV}: ${qdisc(`ifb4${DEV}`).split('\n')[0]}`
  );
  expect(qdisc(DEV), 'egress shaped to the upload rate').toMatch(/bandwidth 20Mbit/);
  expect(qdisc(`ifb4${DEV}`), 'ingress shaped to the download rate').toMatch(/bandwidth 30Mbit/);
  await expect(main(page).locator('.panel-h .statechip')).toHaveText('Active', { timeout: 30_000 });

  const shaped = await speedDown(page);
  console.log(`PK-SQM shaped ↓ ${shaped} Mbps (limit 30)`);
  expect(shaped, "the router's own download is held near the limit").toBeLessThan(33);
  expect(shaped, 'still working').toBeGreaterThan(10);
  proof('PK-SQM', 'turned on: cake at the set rates in both directions, a download slows to it');

  await openRoute(page, 'sqm');
  await row(page, 'Turn on SQM').locator('input[type=checkbox]').uncheck({ force: true });
  await main(page).getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'SQM turned off' }).first()).toBeVisible({ timeout: 180_000 });
  expect(sh(BOX, 'uci show sqm | grep -c "\\.enabled=\'1\'"; true').trim()).toBe('0');
  expect(
    await waitFor(() => !/cake/.test(qdisc(DEV)) && !qdisc(`ifb4${DEV}`).includes('cake'), 60_000),
    'no cake left'
  ).toBe(true);
  proof('PK-SQM', 'turned off: no cake left');
  expect(/[1-9] packets received/.test(trySh(BOX, 'ping -c 2 -W 3 1.1.1.1', 20_000) ?? ''), 'internet up').toBe(true);

  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('sqm-scripts');
  const pkgRow = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^sqm-scripts$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await pkgRow.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed sqm-scripts' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  const left = configs() !== configs0 ? sh(BOX, 'ls -la /etc/config/sqm* 2>/dev/null; true') : '';
  console.log(`PK-SQM after uninstall, config left by apk: ${left || 'none'}`);
  // HW-36: apk keeps the changed /etc/config/sqm; the page must still say not installed.
  await openRoute(page, 'sqm');
  await expect(main(page).locator('.not-installed')).toContainText("SQM isn't installed yet.");
  proof('PK-SQM', 'removed: shown as not installed although the configuration file stays');
  expect(ownerHas(), 'package and settings of the owner on the Gateway').toBe(owner0);
  proof('PK-SQM', "the user's own SQM settings are byte for byte as before");
});
