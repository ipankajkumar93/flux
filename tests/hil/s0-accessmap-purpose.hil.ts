// Security & Firewall > Access Map on the Gateway (R1): "What is this network for?" for zone lan.
//  - Guests → flux `zone_purpose` zp_lan (zone lan, purpose guests) committed; the panel lists what lan
//    does not match (its Wi-Fi without client isolation, as uci says: isolate 0).
//  - Trusted → purpose trusted; the mismatch list is gone.
//  - Not set → the section is removed; /etc/config/flux byte-exact. Firewall and wireless never touched
//    (no Fix button is pressed).
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sh, uciGet, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');
const snap = () => ({
  flux: sh(DUT, 'uci export flux'),
  firewall: sh(DUT, 'uci export firewall'),
  wireless: sh(DUT, 'uci export wireless')
});
let s0 = { flux: '', firewall: '', wireless: '' };
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  s0 = snap();
  expect(uciGet(DUT, 'flux.zp_lan.purpose'), 'no lan purpose at the start').toBe('');
});
test.afterAll(() => {
  if (sh(DUT, 'uci export flux') !== s0.flux) {
    console.log('AM2 afterAll: restoring flux');
    sh(DUT, `uci import flux <<'EOF'\n${s0.flux}\nEOF\nuci commit flux; true`);
  }
});

test(`@mutate @am2 ${rowId('AM2')} Access Map purpose for lan: Guests → mismatches; Trusted → none; Not set → removed`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openRoute(page, 'access-map');
  const sel = main(page).getByLabel('What is this network for?');
  await expect(sel).toBeVisible({ timeout: 30_000 });
  const panelTitle = await main(page)
    .locator('.panel-h h2')
    .filter({ hasText: /^Zone “/ })
    .first()
    .innerText();
  expect(panelTitle, 'the lan zone is the one selected').toContain('lan');

  await sel.selectOption('guests');
  expect(await waitFor(() => uciGet(DUT, 'flux.zp_lan.purpose') === 'guests', 30_000), 'saved on the router').toBe(
    true
  );
  expect(uciGet(DUT, 'flux.zp_lan.zone')).toBe('lan');
  expect(uciChanges(DUT), 'committed').toBe('');
  proof(rowId('AM2'), 'the purpose is stored on the router');
  const list = main(page).getByRole('list', { name: 'Does not match its purpose' });
  await expect(list).toBeVisible();
  const items = await list.getByRole('listitem').allInnerTexts();
  console.log(`AM2 guests mismatches: ${items.map((t) => t.replace(/\s+/g, ' ').trim()).join(' | ')}`);
  const openSsids = sh(DUT, 'uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network=\'lan\'$/\\1/p"')
    .trim()
    .split('\n')
    .filter(Boolean)
    // A disabled SSID exposes nothing, so Flux does not list it (stock OpenWrt ships them disabled).
    .filter(
      (s) =>
        uciGet(DUT, `wireless.${s}.isolate`) !== '1' &&
        uciGet(DUT, `wireless.${s}.mode`) !== 'sta' &&
        uciGet(DUT, `wireless.${s}.disabled`) !== '1'
    )
    .map((s) => uciGet(DUT, `wireless.${s}.ssid`));
  for (const ssid of openSsids) expect(items.join('\n'), `"${ssid}" (isolate off in uci) is listed`).toContain(ssid);
  proof(rowId('AM2'), 'Guests lists the gaps the settings really have');

  await sel.selectOption('trusted');
  expect(await waitFor(() => uciGet(DUT, 'flux.zp_lan.purpose') === 'trusted', 30_000)).toBe(true);
  await expect(list).toHaveCount(0);
  proof(rowId('AM2'), 'Trusted lists none');

  await sel.selectOption('');
  expect(await waitFor(() => uciGet(DUT, 'flux.zp_lan.purpose') === '', 30_000), 'section removed').toBe(true);
  proof(rowId('AM2'), 'Not set removes it');
  expect(uciChanges(DUT)).toBe('');
  expect(snap(), 'flux byte-exact; firewall + wireless untouched').toEqual(s0);
  proof(rowId('AM2'), 'firewall and Wi-Fi are not touched');
});
