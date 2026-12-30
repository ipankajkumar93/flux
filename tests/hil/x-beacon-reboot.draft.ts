// Beacons > Manage > Reboot (BCN-22). R2 restarts once; nothing is written. If it does not come back, only a power cycle
// helps: that is the whole risk of the row.
import { expect, test } from '@playwright/test';
import { apMode, apName, main, manageTab, onAir, openManage } from './lib/manage';
import { proofBoth } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, reachable, sh, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute } from './lib/ui';

const bootId = (ip: string) => trySh(ip, 'cat /proc/sys/kernel/random/boot_id', 8000) ?? '';

test('@mutate @risky @bcnboot BCN-22 Reboot of the access point from the Gateway', async ({ page }) => {
  test.setTimeout(900_000);
  for (const ip of [GW, AP]) expect(uciChanges(ip)).toBe('');
  const before = configSnapshot(AP);
  const ids = { gw: bootId(GW), ap: bootId(AP) };
  const air = [onAir(AP, 'phy0'), onAir(AP, 'phy1')].map(Boolean);
  const [name, mode] = [apName(), apMode()];
  await openManage(page, 'overview');
  const button = main(page).getByRole('button', { name: 'Reboot', exact: true });
  const ask = page.getByRole('dialog', { name: `Reboot ${name}?` });

  await button.click();
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await page.waitForTimeout(10_000); // a restart would have begun by now
  expect(bootId(AP), 'Cancel does nothing').toBe(ids.ap);
  proofBoth('BCN-22', 'Reboot asks first; Cancel does nothing');

  await button.click();
  await ask.getByRole('button', { name: 'Reboot', exact: true }).click();
  await expect(page.locator('.toast-msg').filter({ hasText: `${name} is rebooting` })).toBeVisible({ timeout: 30_000 });
  await openRoute(page, 'beacons');
  const row = main(page).locator('tr').filter({ hasText: AP });
  const refresh = main(page).getByRole('button', { name: 'Refresh', exact: true }).first();
  await expect(async () => {
    if (await refresh.isEnabled()) await refresh.click();
    await expect(row).toContainText(/Offline|Restarting/, { timeout: 8000 });
  }).toPass({ timeout: 120_000 });
  proofBoth('BCN-22', 'the page shows it as restarting or offline meanwhile');

  expect(await waitFor(() => reachable(AP) && bootId(AP) !== ids.ap, 360_000, 5000), 'R2 started again').toBe(true);
  const after = bootId(AP);
  // Not refreshed by hand any more.
  await expect(row).toContainText('Online', { timeout: 240_000 });
  await page.waitForTimeout(90_000); // a second restart would show in the boot id
  expect(bootId(AP), 'one restart').toBe(after);
  expect(Number(sh(AP, 'cut -d. -f1 /proc/uptime'))).toBeGreaterThan(90);
  proofBoth('BCN-22', 'the access point starts again exactly once');

  const mark = `hil-boot-${Date.now()}`;
  sh(AP, `logger -t hil ${mark}`);
  await manageTab(page, 'logs-clock');
  await expect(main(page).locator('.logbox')).toContainText(mark, { timeout: 60_000 });
  await expect(page.locator('form.asi'), 'no password asked').toHaveCount(0);
  proofBoth('BCN-22', 'it is back in the list by itself and Manage works without a typed password');

  expect(changedConfigs(before, configSnapshot(AP)), 'its settings').toEqual([]);
  expect(uciChanges(AP)).toBe('');
  expect(apMode()).toBe(mode);
  const airNow = () => [onAir(AP, 'phy0'), onAir(AP, 'phy1')].map(Boolean);
  expect(await waitFor(() => JSON.stringify(airNow()) === JSON.stringify(air), 150_000, 5000), 'its Wi-Fi').toBe(true);
  proofBoth('BCN-22', 'its settings are as before and its Wi-Fi is on air');
  expect(bootId(GW), 'the Gateway kept running').toBe(ids.gw);
  proofBoth('BCN-22', 'the Gateway is not restarted');
});
