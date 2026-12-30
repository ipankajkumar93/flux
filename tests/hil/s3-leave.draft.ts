// S3 Gateway + Adopted AP, "after leaving": Remove from the Gateway with "reset to pre-Adopt backup".
// R2 must be back to exactly what it was before adoption (here: the Wired AP set up in S1c), standalone,
// and R1 must no longer list it as a Beacon.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { GW, AP, sh, uciGet } from './lib/router';
import { signIn, openRoute, useGatewayPassword } from './lib/ui';
import { uciFlat, diffFlat, printDiff } from './lib/diff';
import { PRE_ADOPT, packages, expectLeftAndRestored } from './lib/leave';
import { proofAs } from './lib/proofAs';

test('@mutate @s3 S3-AP Leave from the AP itself (Mesh Wi-Fi > Leave Mesh, reset to pre-Adopt): back to exactly before', async ({
  page
}) => {
  test.setTimeout(480_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('agent');
  const want = packages(readFileSync(PRE_ADOPT, 'utf8'));
  const ap0 = uciFlat(AP);
  await signIn(page, AP);
  await openRoute(page, 'mesh-wi-fi');
  await page.locator('.main').getByRole('button', { name: 'Leave Mesh' }).click();
  const dlg = page.getByRole('dialog', { name: 'Leave the network?' });
  await dlg.getByRole('checkbox', { name: /pre-Adopt backup/ }).check({ force: true });
  await dlg.getByRole('button', { name: 'Leave network' }).click();
  await expect(page.locator('.toast').first())
    .toBeVisible({ timeout: 60_000 })
    .catch(() => {});
  console.log(
    'S3-AP toasts:',
    (
      await page
        .locator('.toast')
        .allInnerTexts()
        .catch(() => [])
    ).join(' | ')
  );
  await expectLeftAndRestored(want);
  printDiff('R2 after leave (vs adopted)', diffFlat(ap0, uciFlat(AP)));
});

test('@mutate @s3 S3 Remove from the Gateway (pre-Adopt reset), not signed in to R2: asks for sign-in first, then R2 leaves and is restored', async ({
  page
}) => {
  test.setTimeout(600_000);
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 adopted (run S1d first)').toBe('agent');
  const want = packages(readFileSync(PRE_ADOPT, 'utf8'));
  const gw0 = uciFlat(GW);
  const ap0 = uciFlat(AP);
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  const removeWithReset = async () => {
    const dlg = page.getByRole('dialog', { name: /Remove/ });
    await dlg.getByRole('checkbox', { name: /pre-Adopt backup/ }).check({ force: true });
    await dlg.getByRole('button', { name: 'Remove Beacon' }).click();
  };

  // 1. Not signed in to R2 in this tab: the dialog says so, and Remove changes nothing (HW-6).
  await page.locator('.main tr').filter({ hasText: AP }).getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('dialog', { name: /Remove/ })).toContainText('Not signed in to');
  await removeWithReset();
  await expect(page.locator('.toast').filter({ hasText: 'Nothing was changed' })).toBeVisible({ timeout: 30_000 });
  expect(diffFlat(ap0, uciFlat(AP)), 'R2 untouched').toEqual({ added: [], removed: [], changed: [] });
  expect(uciGet(AP, 'flux.mesh.role')).toBe('agent');
  const nodes = JSON.parse(sh(GW, 'ubus call flux.mesh nodes')).nodes as { ip: string }[];
  expect(
    nodes.some((n) => n.ip === AP),
    'Gateway entry kept'
  ).toBe(true);
  proofAs('S3', 'Remove without a sign-in changes nothing and asks to sign in', 'Gateway', 'Adopted AP');

  // 2. The sign-in window opens on the page; after it the Remove dialog is back.
  expect(await useGatewayPassword(page), 'sign-in window shown').toBe(true);
  await expect(page.getByRole('dialog', { name: /Remove/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('dialog', { name: /Remove/ })).not.toContainText('Not signed in to');
  await removeWithReset();
  await expect(page.locator('.toast').filter({ hasText: /Removed .* restored pre-Adopt/ })).toBeVisible({
    timeout: 180_000
  });
  await expectLeftAndRestored(want);
  proofAs(
    'S3',
    'after signing in the access point is standalone and its settings are byte-exact as before it joined',
    'Gateway',
    'Adopted AP'
  );
  proofAs('S3', 'the Gateway no longer lists it', 'Gateway', 'Adopted AP');
  proofAs('S3', 'it still reaches the internet', 'Gateway', 'Adopted AP');
  printDiff('R1 after remove', diffFlat(gw0, uciFlat(GW)));
});
