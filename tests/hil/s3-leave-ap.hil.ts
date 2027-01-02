// S3-AP: an Adopted AP leaves from its own Mesh page with "reset to pre-Adopt" and is exactly what it was before.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { AP, uciGet } from './lib/router';
import { proofAs } from './lib/proofAs';
import { signIn, openRoute } from './lib/ui';
import { uciFlat, diffFlat, printDiff } from './lib/diff';
import { PRE_ADOPT, packages, expectLeftAndRestored } from './lib/leave';

test('@mutate @s3ap S3-AP Leave from the AP itself (Mesh Wi-Fi > Leave Mesh, reset to pre-Adopt): back to exactly before', async ({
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
  proofAs('S3-AP', 'the router leaves and is standalone', 'Gateway', 'Adopted AP');
  proofAs('S3-AP', 'its settings are exactly those from before it joined', 'Gateway', 'Adopted AP');
  printDiff('R2 after leave (vs adopted)', diffFlat(ap0, uciFlat(AP)));
});
