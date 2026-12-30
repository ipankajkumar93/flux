// PK-ADBLOCK (Gateway R1): Protection & Adblock without adblock → "Install adblock ›" → Software Install
// → the card's state vs the real service → turn on → adblock builds its blocklist into dnsmasq and a real
// DNS query from the laptop to R1 for an ad domain is blocked → custom block list blocks a normal domain,
// custom allow list unblocks the ad domain (files on the router + real DNS) → off → DNS answers again →
// Software Remove → world back; leftover /etc/config/adblock must read as not installed.
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const world = () => sh(GW, 'cat /etc/apk/world');
const configs = () => sh(GW, 'ls /etc/config');
const AD = 'doubleclick.net';
const NORMAL = 'neverssl.com';
/** A/AAAA-free or 0.0.0.0 answer from R1's dnsmasq = blocked. */
const dig = (name: string): string => {
  try {
    return execFileSync('dig', ['+short', '+time=3', '+tries=1', `@${GW}`, name, 'A'], {
      encoding: 'utf8',
      timeout: 10_000
    }).trim();
  } catch {
    return 'ERR';
  }
};
const blocked = (name: string) => {
  const a = dig(name);
  return a !== 'ERR' && (a === '' || /^0\.0\.0\.0$/m.test(a));
};
const resolves = (name: string) => /^\d+\.\d+\.\d+\.\d+$/m.test(dig(name)) && !blocked(name);
const status = () => trySh(GW, '/etc/init.d/adblock status 2>&1; true', 30_000) ?? '';
let world0 = '';
let configs0 = '';

test.beforeAll(() => {
  expect(uciChanges(GW)).toBe('');
  world0 = world();
  configs0 = configs();
  expect(sh(GW, 'apk info -e adblock; true').trim(), 'starts without adblock').toBe('');
  expect(resolves(AD), `${AD} resolves before adblock`).toBe(true);
});
test.afterAll(() => {
  if (sh(GW, 'apk info -e adblock; true').trim()) {
    console.log('PK-ADBLOCK afterAll: stopping + removing adblock');
    trySh(GW, '/etc/init.d/adblock stop; apk del adblock', 120_000);
  }
  trySh(
    GW,
    'rm -f /etc/config/adblock; rm -rf /etc/adblock; /etc/init.d/dnsmasq restart >/dev/null 2>&1; true',
    60_000
  );
});

test('@mutate @pkadblock PK-ADBLOCK adblock: install, real DNS blocking, custom block/allow lists, off, uninstall', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await signIn(page, GW);
  await openRoute(page, 'protection-adblock');
  const card = main(page).locator('.gcard').filter({ hasText: 'Block ads & trackers' });
  await expect(card).toContainText('Not installed');
  await expect(card.getByRole('checkbox'), 'no switch without the package').toHaveCount(0);
  await expect(card.getByRole('button')).toHaveCount(1);
  await expect(main(page).getByText('Custom Domain Allowlist & Blocklist')).toHaveCount(0);
  proof('PK-ADBLOCK', 'not installed: a card with Install, nothing else');
  await card.getByRole('button', { name: 'Install adblock ›' }).click();
  await main(page).getByRole('button', { name: 'Install adblock', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Installed adblock' }).first()).toBeVisible({
    timeout: 300_000
  });

  await openRoute(page, 'protection-adblock');
  const chip = card.locator('.statechip');
  await expect(chip).toBeVisible({ timeout: 30_000 });
  expect(sh(GW, 'apk info -e adblock; ls /etc/init.d/adblock').split('\n'), 'package and service').toEqual([
    'adblock',
    '/etc/init.d/adblock'
  ]);
  proof('PK-ADBLOCK', 'Install brings the package and its service');
  console.log(
    `PK-ADBLOCK right after install: Flux says "${await chip.innerText()}", uci adb_enabled=${sh(GW, 'uci -q get adblock.global.adb_enabled; true').trim()}, service:\n${status()}`
  );

  const sw = card.getByRole('checkbox', { name: 'Block ads & trackers' });
  if (await sw.isChecked()) {
    await sw.uncheck({ force: true });
    await expect(page.locator('.toast').filter({ hasText: 'Turned off: Block ads & trackers' }).first()).toBeVisible({
      timeout: 120_000
    });
  }
  await sw.check({ force: true });
  await expect(page.locator('.toast').filter({ hasText: 'Turned on: Block ads & trackers' }).first()).toBeVisible({
    timeout: 120_000
  });
  expect(uciChanges(GW)).toBe('');
  expect(sh(GW, 'uci -q get adblock.global.adb_enabled').trim()).toBe('1');
  expect(
    await waitFor(() => /enabled/i.test(status()) && blocked(AD), 300_000, 5000),
    `adblock running and ${AD} blocked`
  ).toBe(true);
  console.log(`PK-ADBLOCK on:\n${status()}\n${AD} → "${dig(AD)}"`);
  await expect(chip).toHaveText('Active');
  expect(resolves(NORMAL), `${NORMAL} still resolves`).toBe(true);
  proof('PK-ADBLOCK', 'on: a listed domain does not resolve for the laptop, others do');

  const lists = main(page).locator('.panel').filter({ hasText: 'Custom Domain Allowlist & Blocklist' });
  await expect(lists).toBeVisible();
  await lists.locator('.form-row').filter({ hasText: 'Always allow domains' }).locator('textarea').fill(`${AD}\n`);
  await lists.locator('.form-row').filter({ hasText: 'Always block domains' }).locator('textarea').fill(`${NORMAL}\n`);
  await lists.getByRole('button', { name: 'Save domain lists' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Custom adblock domains saved' }).first()).toBeVisible({
    timeout: 120_000
  });
  expect(sh(GW, 'cat /etc/adblock/adblock.allowlist')).toContain(AD);
  expect(sh(GW, 'cat /etc/adblock/adblock.blocklist')).toContain(NORMAL);
  expect(trySh(GW, 'ls /etc/adblock/adblock.blacklist 2>/dev/null') ?? '', 'no legacy file created').toBe('');
  expect(
    await waitFor(() => blocked(NORMAL) && resolves(AD), 300_000, 5000),
    `custom lists live: ${NORMAL} blocked, ${AD} allowed`
  ).toBe(true);
  proof('PK-ADBLOCK', 'an own blocked domain does not resolve');
  proof('PK-ADBLOCK', 'an own allowed domain resolves again');
  console.log(`PK-ADBLOCK custom lists: ${NORMAL} → "${dig(NORMAL)}", ${AD} → "${dig(AD).split('\n')[0]}"`);

  await lists.locator('.form-row').filter({ hasText: 'Always allow domains' }).locator('textarea').fill('');
  await lists.locator('.form-row').filter({ hasText: 'Always block domains' }).locator('textarea').fill('');
  await lists.getByRole('button', { name: 'Save domain lists' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Custom adblock domains saved' }).first()).toBeVisible({
    timeout: 120_000
  });
  expect(
    await waitFor(() => resolves(NORMAL) && blocked(AD), 300_000, 5000),
    'lists cleared: back to feed blocking'
  ).toBe(true);

  await sw.uncheck({ force: true });
  await expect(page.locator('.toast').filter({ hasText: 'Turned off: Block ads & trackers' }).first()).toBeVisible({
    timeout: 120_000
  });
  expect(await waitFor(() => resolves(AD), 120_000, 5000), `${AD} resolves after off`).toBe(true);
  await expect(chip).toHaveText('Off');
  expect([resolves(AD), resolves(NORMAL)], 'off: both resolve').toEqual([true, true]);
  proof('PK-ADBLOCK', 'off: everything resolves');

  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('adblock');
  const pkgRow = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^adblock$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await pkgRow.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed adblock' }).first()).toBeVisible({ timeout: 180_000 });
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  console.log(
    `PK-ADBLOCK left by apk: ${configs() !== configs0 ? sh(GW, 'ls -la /etc/config/adblock') : 'no config'}; ${trySh(GW, 'ls /etc/adblock 2>/dev/null') || 'no /etc/adblock'}`
  );
  expect(resolves(AD), 'DNS normal after removal').toBe(true);
  await openRoute(page, 'protection-adblock');
  await expect(card, 'not installed after removal').toContainText('Not installed');
  proof('PK-ADBLOCK', 'Remove puts the package list back and the card says Not installed');
});
