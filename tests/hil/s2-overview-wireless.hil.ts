// Overview while the access point is connected over Wi-Fi only (OV-05, "wireless access point").
import { expect, test } from '@playwright/test';
import { ON_AP } from './lib/dut';
import { main, needMode, takeLab, type Lab } from './lib/manage';
import { proof } from './lib/proof';
import { openRoute } from './lib/ui';
import { endLink, pullCable, withLink } from './lib/wirelessLink';

test.skip(ON_AP, 'Gateway row');
let lab: Lab | undefined;
test.beforeAll(() => {
  needMode('adopt');
  lab = takeLab();
});
test.afterAll(async () => {
  test.setTimeout(600_000);
  if (lab) await endLink(lab);
});

test('@mutate @ovwless OV-05 The access point without its cable is drawn as a wireless one', async ({ page }) => {
  test.setTimeout(1_200_000);
  await withLink(page, lab!);
  await openRoute(page, 'overview');
  const topo = main(page).locator('svg.topo');
  await topo.locator('[role="button"][aria-pressed][aria-label^="Beacons — "]').click();
  const ap = topo.locator('[role="button"][aria-label*=" (Adopted AP) — "]');
  await expect(ap).toHaveCount(1, { timeout: 40_000 });
  await expect(ap, 'with the cable').not.toContainText('Wireless');
  await pullCable(300);
  await expect(ap, 'over Wi-Fi').toContainText(/Wireless \(-\d+ dBm\)/, { timeout: 90_000 });
  await expect(ap, 'drawn once').toHaveCount(1);
  await ap.click();
  await expect(main(page).locator('.panel.detail')).toContainText(/Backhaul\s*Wireless \(-\d+ dBm\)/);
  proof('OV-05', 'wireless access point');
});
