// Install with no space left on the Gateway (SW-010). The storage is full for about a minute (lib/flashFull.ts); the
// only package is `tree`.
import { expect, test, type Page } from '@playwright/test';
import { ON_AP } from './lib/dut';
import { emptyFlash, fillFlash, freeKb } from './lib/flashFull';
import { proof } from './lib/proof';
import { GW, changedConfigs, configSnapshot, sh } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { dropPackages, hasPackage, packageState, type PackageState } from './lib/packages';

const PKG = 'tree';
const MIN_KB = 256; // MIN_INSTALL_FREE_KB in src/lib/softwareView.ts
const main = (page: Page) => page.locator('.main');
let before: PackageState;
let configs: Record<string, string>;

test.skip(ON_AP, 'Gateway row');
test.beforeAll(() => {
  expect(hasPackage(GW, PKG), `${PKG} is not one of the owner's packages`).toBe(false);
  before = packageState(GW);
  configs = configSnapshot(GW);
});
test.afterEach(() => {
  emptyFlash(GW);
  dropPackages(before, [PKG]);
  expect(changedConfigs(configs, configSnapshot(GW)), 'no settings file was cut').toEqual([]);
});

test('@mutate @risky @swspace SW-010 Install with no space left is refused with the free space', async ({ page }) => {
  test.setTimeout(900_000);
  sh(GW, 'apk update >/dev/null 2>&1; true', 90_000);
  await signIn(page, GW);
  const asked: string[] = [];
  page.on('request', (r) => {
    const b = r.postData() ?? '';
    if (/apk/.test(b) && /"add"/.test(b)) asked.push(b.slice(0, 200));
  });
  const offer = async () => {
    await openRoute(page, 'software');
    await main(page).getByRole('searchbox', { name: 'Search packages' }).fill(PKG);
    await main(page).getByRole('button', { name: 'Search feed' }).click();
    const row = main(page)
      .locator('.kv')
      .filter({ has: page.locator('b', { hasText: new RegExp(`^${PKG}$`) }) });
    await expect(row.first()).toBeVisible({ timeout: 60_000 });
    return row.first().getByRole('button', { name: 'Install' });
  };
  const left = fillFlash(GW);
  expect(left, 'less than 256 KB').toBeLessThan(MIN_KB);
  await page.reload(); // the page reads the free space when it opens
  await (await offer()).click();
  const said = page.locator('.toast-msg').filter({ hasText: 'Very low storage space' });
  await expect(said).toBeVisible({ timeout: 20_000 });
  const named = Number(/\((\d+) KB free\)/.exec(await said.innerText())?.[1] ?? NaN);
  expect(Math.abs(named - freeKb(GW)), 'the number is the real one').toBeLessThanOrEqual(64);
  proof('SW-010', 'with less than 256 KB free Install is refused and names the free space');

  await page.waitForTimeout(5000);
  expect(asked, 'apk add was not asked for').toEqual([]);
  expect(sh(GW, 'cat /etc/apk/world')).toBe(before.world);
  expect(packageState(GW).all).toBe(before.all);
  proof('SW-010', 'apk was not started: world and the installed list are unchanged');

  emptyFlash(GW);
  await page.reload();
  await (await offer()).click();
  await expect(page.locator('.toast-msg').filter({ hasText: `Installed ${PKG}` })).toBeVisible({ timeout: 180_000 });
  expect(hasPackage(GW, PKG)).toBe(true);
  proof('SW-010', 'with space back the same package installs');
});
