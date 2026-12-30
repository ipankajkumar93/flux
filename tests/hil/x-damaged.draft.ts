// LIFE-05: the Gateway with an empty wireless file, a cut flux file, and no room left on its flash. Its running Wi-Fi and
// network are not reloaded meanwhile; lib/wayBack.ts puts the files back, on its own after 25 minutes.
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { emptyFlash, fillFlash, freeKb } from './lib/flashFull';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot, reachable, sh, shIn, uciChanges, uciGet, waitFor } from './lib/router';
import { sweepRoutes } from './lib/sweep';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { packRouter, unpackRouter } from './lib/wayBack';

test.beforeAll(expectColumn);
const main = (page: Page) => page.locator('.main');
const OTHERS = [
  'overview',
  'devices',
  'local-network',
  'connection-vlan',
  'port-forwarding',
  'administration',
  'firmware-backup'
];

test.beforeEach(async () => {
  test.skip(ON_AP, 'Gateway row');
  await packRouter(DUT, 25);
});
test.afterEach(async () => {
  test.setTimeout(900_000);
  if (ON_AP) return;
  emptyFlash(DUT);
  await unpackRouter(DUT);
});

test('@mutate @risky @damaged LIFE-05 an empty wireless file, a cut flux file, a full flash', async ({ page }) => {
  test.setTimeout(1_500_000);
  const before = configSnapshot(DUT);
  const usable = async (what: string) => {
    const { problems, text } = await sweepRoutes(page, OTHERS);
    expect(problems, `${what}: the other pages`).toEqual([]);
    for (const id of OTHERS) expect(text[id]!.length, `${what}: #${id} shows something`).toBeGreaterThan(80);
  };

  sh(DUT, ': > /etc/config/wireless');
  await signIn(page, DUT);
  await openRoute(page, 'main-wi-fi');
  // Not "this device has no radios": it has them, their settings are gone.
  await expect(main(page)).toContainText(/Wi-Fi settings|wireless (configuration|settings|file)/i, { timeout: 60_000 });
  await usable('empty wireless');
  expect(sh(DUT, 'wc -c < /etc/config/wireless'), 'looking repairs nothing in secret').toBe('0');
  proof('LIFE-05', 'an empty wireless file: Flux opens and says what is wrong; other pages work');
  shIn(DUT, 'cat > /etc/config/wireless', before['wireless']!);

  // Cut in the middle of a quoted value, as after a power cut while it was written.
  const flux = sh(DUT, 'cat /etc/config/flux');
  const at = flux.indexOf("'", Math.floor(flux.length / 2)) + 2;
  shIn(DUT, 'cat > /etc/config/flux', `${flux.slice(0, at)}`);
  expect(sh(DUT, 'uci -q show flux >/dev/null 2>&1 && echo fine || echo damaged'), 'the file cannot be read').toBe(
    'damaged'
  );
  await page.reload();
  await signIn(page, DUT);
  await expect(
    main(page)
      .or(page.locator('[role="alert"]'))
      .filter({ hasText: /\/etc\/config\/flux|settings of Flux|Flux settings/i })
      .first()
  ).toBeVisible({ timeout: 60_000 });
  await usable('cut flux file');
  proof('LIFE-05', 'a damaged flux file: Flux opens and names it');
  shIn(DUT, 'cat > /etc/config/flux', before['flux']!);
  expect(sh(DUT, 'uci -q show flux >/dev/null && echo fine')).toBe('fine');

  await page.reload();
  await signIn(page, DUT);
  await openRoute(page, 'administration');
  const name = main(page).getByRole('textbox', { name: 'Hostname' });
  const old = uciGet(DUT, 'system.@system[0].hostname');
  await expect(name).toHaveValue(old);
  const files = configSnapshot(DUT);
  expect(fillFlash(DUT, 10), 'KB left').toBeLessThan(64);
  await page.reload();
  await signIn(page, DUT);
  await usable('full flash');
  await openRoute(page, 'administration');
  await name.fill('FluxHIL-FULL');
  await main(page)
    .locator('.panel')
    .filter({ has: name })
    .getByRole('button', { name: /^(Save|Apply)/ })
    .first()
    .click();
  await expect(
    page
      .locator('.toast, [role="alert"], [role="dialog"]')
      .filter({ hasText: /space|full|storage/i })
      .first()
  ).toBeVisible({ timeout: 90_000 });
  await waitFor(() => false, 6000); // a late write would come now
  expect(changedConfigs(files, configSnapshot(DUT)), 'no file changed or cut').toEqual([]);
  for (const f of Object.keys(files)) expect(sh(DUT, `uci -q show ${f} >/dev/null && echo fine; true`), f).toBe('fine');
  expect(uciGet(DUT, 'system.@system[0].hostname')).toBe(old);
  proof('LIFE-05', 'a full overlay: Flux opens, a save is refused with the reason, no file is cut');

  emptyFlash(DUT);
  expect(freeKb(DUT)).toBeGreaterThan(2048);
  sh(DUT, 'rm -rf /var/run/rpcd/uci-*');
  expect(uciChanges(DUT)).toBe('');
  expect(changedConfigs(before, configSnapshot(DUT)), 'every file as before').toEqual([]);
  await page.reload();
  await signIn(page, DUT);
  await usable('repaired');
  await openRoute(page, 'main-wi-fi');
  await expect(main(page).getByRole('textbox', { name: 'Network name (SSID)' }).first()).toBeVisible({
    timeout: 60_000
  });
  await openRoute(page, 'administration');
  await name.fill('FluxHIL-OK');
  await main(page)
    .locator('.panel')
    .filter({ has: name })
    .getByRole('button', { name: /^(Save|Apply)/ })
    .first()
    .click();
  await keepChanges(page);
  expect(
    await waitFor(() => reachable(DUT) && uciGet(DUT, 'system.@system[0].hostname') === 'FluxHIL-OK', 60_000),
    'a save works again'
  ).toBe(true);
  proof('LIFE-05', 'repaired: everything works without a reinstall');
});
