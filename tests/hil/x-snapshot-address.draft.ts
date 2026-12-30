// A snapshot with another LAN address (FIRM-03): not kept the Gateway comes back alone, kept the page goes on at the
// restored address. The Gateway is packed on itself first (lib/wayBack.ts) and unpacks alone after 20 minutes.
import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { freeAddress } from './lib/apClient';
import { ON_AP } from './lib/dut';
import { proof } from './lib/proof';
import { GW, changedConfigs, configSnapshot, reachable, sh, trySh, ubus, uciGet, waitFor } from './lib/router';
import { keepSnapshots, pickFile, putSnapshots, readSnapshot } from './lib/snapshots';
import { clickIfShown, keepChanges, openRoute, signIn } from './lib/ui';
import { packRouter, unpackRouter } from './lib/wayBack';

test.skip(ON_AP, 'Gateway row');
const countdown = (page: Page) => page.locator('[role="dialog"][aria-labelledby="ca-title"]');
const lan = (ip: string) => uciGet(ip, 'network.lan.ipaddr').split('/')[0];
let there = '';

test.beforeEach(async () => {
  there = freeAddress();
  execFileSync('ssh-keygen', ['-R', there, '-f', 'tests/hil/.results/known_hosts'], { stdio: 'ignore' });
  await packRouter(GW, 20);
  keepSnapshots(GW);
});
test.afterEach(async () => {
  test.setTimeout(test.info().timeout + 1_500_000);
  // Still at the restored address: it unpacks from there, and is back at its own one.
  if (!reachable(GW) && reachable(there)) trySh(there, '(sh /root/.hil-back/run) >/dev/null 2>&1 &');
  await unpackRouter(GW);
  putSnapshots(GW);
});

/** Restores a snapshot of this router in which only the LAN address is another one. */
async function restoreElsewhere(page: Page): Promise<void> {
  const made = ubus<{ ok: boolean; id: string }>(GW, 'flux.snapshot', 'create', {});
  const snap = readSnapshot(GW, made.id);
  const net = snap.files['/etc/config/network']!;
  expect(net.split(GW).length - 1, 'the address stands there once').toBe(1);
  snap.files['/etc/config/network'] = net.replace(GW, there);
  await signIn(page, GW);
  await openRoute(page, 'firmware-backup');
  await pickFile(page, JSON.stringify(snap));
  const ask = page.getByRole('dialog', { name: 'Restore this snapshot?' });
  await expect(ask).toContainText('changes: network.', { timeout: 30_000 });
  await ask.getByRole('button', { name: 'Stage changes' }).click();
  await page
    .getByRole('region', { name: 'Unsaved router changes' })
    .getByRole('button', { name: /^Apply/ })
    .click({ timeout: 30_000 });
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^Apply/ }), 8000);
  await expect(countdown(page)).toBeVisible({ timeout: 60_000 });
  expect(await waitFor(() => reachable(there), 60_000, 3000), 'live at the restored address').toBe(true);
}

test('@mutate @risky @snapaddr FIRM-03 not kept: the Gateway is back at its old address', async ({ page }) => {
  test.setTimeout(600_000);
  const before = configSnapshot(GW);
  await restoreElsewhere(page);
  await expect(countdown(page)).toContainText(there);
  expect(await waitFor(() => reachable(GW) && lan(GW) === GW, 240_000, 5000), 'back by itself').toBe(true);
  expect(reachable(there)).toBe(false);
  await page.waitForTimeout(5000);
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
  proof('FIRM-03', 'restoring a snapshot with another LAN address is applied under rollback');
  proof('FIRM-03', 'not kept in time: the router is back at its old address');
});

test('@mutate @risky @snapaddr FIRM-03 kept: the page goes on at the restored address', async ({ page }) => {
  test.setTimeout(600_000);
  await restoreElsewhere(page);
  await countdown(page)
    .getByRole('link', { name: new RegExp(there) })
    .click();
  await page.waitForURL((u) => u.hostname === there, { timeout: 60_000 });
  await keepChanges(page, 120_000);
  await page.waitForTimeout(100_000); // past the end of the countdown
  expect(lan(there)).toBe(there);
  expect(sh(there, 'ip -4 addr show br-lan')).toContain(`inet ${there}/`);
  await expect(page.locator('button.auth-submit'), 'still signed in').toHaveCount(0);
  await openRoute(page, 'local-network');
  await expect(page.locator('.main').getByRole('textbox', { name: 'Router address' })).toHaveValue(there, {
    timeout: 30_000
  });
  proof('FIRM-03', 'the page goes on at the restored address after Keep');
});
