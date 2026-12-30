// Local Network > Ports & Routes: the port map is the router's (PR-LINK) and its button opens Network Segments.
// HIL_COLUMN=adopted|monitored: the same on R2.
import { expect, test, type Page } from '@playwright/test';
import { COLUMN, DUT, expectColumn, rowId } from './lib/dut';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot, sh, uciChanges } from './lib/router';
import { openRoute, pickTab, signIn } from './lib/ui';

const main = (page: Page) => page.locator('.main');
test.beforeAll(expectColumn);

test(`@prlink ${rowId('PR-LINK')} The ports with their link; Manage in Network Segments opens Network Segments`, async ({
  page
}) => {
  test.setTimeout(120_000);
  const before = configSnapshot(DUT);
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await pickTab(page, 'Ports & Routes').click();
  const heads = main(page).locator('.pm-table thead .pm-th');
  await expect(heads.first()).toBeVisible({ timeout: 30_000 });
  const shown: string[] = [];
  for (const h of await heads.all())
    shown.push(`${(await h.innerText()).trim().toLowerCase()}=${(await h.locator('.pm-dot.up').count()) ? 1 : 0}`);
  const real = sh(
    DUT,
    'for p in /sys/class/net/br-lan/brif/*; do n=$(basename $p); [ -e /sys/class/net/$n/phy80211 ] || echo "$n=$(cat /sys/class/net/$n/carrier)"; done'
  )
    .split('\n')
    .filter((l) => /^(lan|eth|wan)/.test(l));
  expect(real.length, 'the bridge has wired ports').toBeGreaterThan(0);
  expect(shown.filter((s) => real.some((r) => r.split('=')[0] === s.split('=')[0])).sort()).toEqual(real.sort());
  proof(rowId('PR-LINK'), 'Ports & Routes shows the ports with their link as the router sees it');

  await main(page).getByRole('button', { name: 'Manage in Network Segments ›' }).click();
  await expect(page).toHaveURL(/#network-segments/);
  await expect(main(page).getByRole('heading', { level: 1 })).toContainText('Network Segments');
  if (COLUMN === 'adopted') await expect(main(page)).toContainText('Managed by Gateway', { timeout: 20_000 });
  proof(rowId('PR-LINK'), 'the button opens Network Segments');
  expect(uciChanges(DUT)).toBe('');
  expect(changedConfigs(before, configSnapshot(DUT))).toEqual([]);
  proof(rowId('PR-LINK'), 'nothing is written or staged');
});
