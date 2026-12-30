// 5 GHz channels with a radar check on the Gateway: WIFI-05 (the countdown waits for the check) and WIFI-06 (radar found:
// the page shows the channel that really runs). R1's Wi-Fi uplink is switched off for these rows, because it would decide
// the channel; both routers are put back. Germany has radar rules, India (the owner's setting) has none in the kernel.
import { test, expect, type Page } from '@playwright/test';
import { COLUMN, DUT, expectColumn, rowId } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { proof } from './lib/proof';
import { sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { clickIfShown, keepChanges, openBand, openRoute, pageText, signIn } from './lib/ui';

test.skip(COLUMN === 'adopted', 'on an Adopted AP: W-LOCK-ADP');
test.beforeAll(() => expectColumn());

const main = (page: Page) => page.locator('.main');
let before: Both;
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
});
test.afterEach(() => putBoth(before));

const state = () => /"status": "([A-Z_]+)"/.exec(trySh(DUT, 'ubus call hostapd.phy1-ap0 get_status') ?? '')?.[1] ?? '';
const channel = () => /channel (\d+)/.exec(trySh(DUT, 'iw dev phy1-ap0 info') ?? '')?.[1] ?? '';
const setUp = (country: string) =>
  sh(
    DUT,
    `for s in $(uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.mode='sta'$/\\1/p"); do uci set wireless.$s.disabled=1; done; uci set wireless.radio0.country=${country}; uci set wireless.radio1.country=${country}; uci set wireless.radio1.channel=36; uci commit wireless; wifi reload; sleep 20; true`,
    120_000
  );

async function pick(page: Page, ch: string): Promise<number> {
  await openRoute(page, 'overview');
  await openBand(page, '5 GHz');
  await main(page).getByRole('combobox', { name: 'Channel' }).selectOption(ch);
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  const t0 = Date.now();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  return t0;
}

test(`@mutate @wdfs ${rowId('WIFI-05')} Channel 100 with 80 MHz: the countdown waits for the radar check, nothing is rolled back`, async ({
  page
}) => {
  test.setTimeout(900_000);
  setUp('DE');
  expect(await waitFor(() => channel() === '36', 60_000), 'runs on 36 first').toBe(true);
  await signIn(page, DUT);
  const t0 = await pick(page, '100');
  const seen: string[] = [];
  await waitFor(
    () => {
      const s = state();
      if (s && seen.at(-1) !== s) seen.push(s);
      return s === 'ENABLED' && channel() === '100';
    },
    150_000,
    3000
  );
  console.log(
    `WIFI-05 hostapd: ${seen.join(' > ')}; channel ${channel()} after ${Math.round((Date.now() - t0) / 1000)} s`
  );
  await keepChanges(page, 150_000);
  await page.waitForTimeout(100_000); // past every rollback window
  expect(uciGet(DUT, 'wireless.radio1.channel'), 'no false rollback').toBe('100');
  expect(channel(), 'on air').toBe('100');
  expect(seen, 'the check really ran').toContain('DFS');
  proof('WIFI-05', 'channel 100: DFS check, then on air; kept, no false rollback');
});

test(`@mutate @wdfs ${rowId('WIFI-05')} The owner's country without radar rules: a DFS channel is never kept while 5 GHz is silent`, async ({
  page
}) => {
  test.setTimeout(900_000);
  setUp('IN');
  await signIn(page, DUT);
  await pick(page, '100');
  await waitFor(() => state() === 'ENABLED' && channel() === '100', 120_000, 3000);
  const runs = state() === 'ENABLED' && channel() === '100';
  const text = (await pageText(page)).replace(/\s+/g, ' ');
  const dialog = (await page.getByRole('dialog').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
  console.log(
    `WIFI-05 IN: hostapd "${state()}" channel "${channel()}"; dialog "${dialog}"; page "${text.slice(0, 300)}"`
  );
  if (runs) {
    await keepChanges(page, 120_000);
    expect(channel()).toBe('100');
  } else {
    const keep = page.getByRole('dialog').getByRole('button', { name: /^Keep changes/ });
    expect(await keep.isEnabled().catch(() => false), 'Keep is not offered while 5 GHz is silent').toBe(false);
    expect(await waitFor(() => uciGet(DUT, 'wireless.radio1.channel') === '36', 240_000, 5000), 'rolled back').toBe(
      true
    );
    expect(await waitFor(() => channel() === '36', 90_000), '5 GHz is back').toBe(true);
  }
  proof('WIFI-05', 'a country without radar rules: 5 GHz runs, or the change is rolled back');
});

test(`@mutate @wdfs ${rowId('WIFI-06')} Radar found: the channel moves and the page shows the one that runs`, async ({
  page
}) => {
  test.setTimeout(900_000);
  setUp('DE');
  sh(DUT, 'uci set wireless.radio1.channel=100; uci commit wireless; wifi reload');
  expect(await waitFor(() => state() === 'ENABLED' && channel() === '100', 150_000, 3000), 'runs on 100').toBe(true);
  sh(DUT, 'echo 1 > /sys/kernel/debug/ieee80211/phy1/mt76/radar_trigger'); // the driver's own test: "radar seen"
  expect(await waitFor(() => channel() !== '100' && channel() !== '', 60_000), 'the channel moves').toBe(true);
  expect(await waitFor(() => state() === 'ENABLED', 150_000, 3000), 'on air again').toBe(true);
  console.log(`WIFI-06 moved to ${channel()}: ${trySh(DUT, 'logread | grep -iE "radar|DFS" | tail -4')}`);
  proof('WIFI-06', 'the access point leaves the channel and is on air again');
  await signIn(page, DUT);
  await openBand(page, '5 GHz');
  const text = (await pageText(page)).replace(/\s+/g, ' ');
  expect(text, 'the page names the channel that runs').toMatch(new RegExp(`channel ${channel()}\\b`, 'i'));
  proof('WIFI-06', 'the page shows the running channel, not only the set one');
});
