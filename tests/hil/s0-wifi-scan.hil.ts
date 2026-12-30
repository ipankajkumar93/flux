// Wi-Fi & Mesh on the Gateway (R1):
//  W9b Channel Scanner > 5 GHz > "Use clearest (Ch N)" → kept → radio1 channel N in UCI (the AP keeps
//      following the Wi-Fi uplink's channel), uplink stays online; back to 149 on Main Wi-Fi → byte-exact.
//  W16 Extend Wi-Fi > Scan → the networks the router itself hears (iwinfo scan on both radios): the
//      uplink network and the strongest ones are listed; nothing written.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sameBlock } from '../../src/lib/channelPick';
import { GATEWAY_ONLY_PAGES } from '../../src/lib/nav';
import { GW, sh, trySh, uciGet, uciChanges, waitFor, configSnapshot, changedConfigs } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openRoute, openBand, keepChanges, clickIfShown } from './lib/ui';
import { DUT, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';

test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');
const online = () => trySh(DUT, 'ping -c1 -W2 1.1.1.1 >/dev/null && echo ok') === 'ok';
let wl0 = '';
let ch0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  wl0 = sh(DUT, 'uci export wireless');
  ch0 = uciGet(DUT, 'wireless.radio1.channel');
});
test.afterAll(() => {
  if (sh(DUT, 'uci export wireless') !== wl0) {
    console.log('W9b afterAll: restoring wireless');
    sh(DUT, `uci import wireless <<'EOF'\n${wl0}\nEOF\nuci commit wireless; wifi reload; true`);
  }
});

test(`@mutate @w9b ${rowId('W9b')} Channel Scanner Use clearest on 5 GHz → radio1 channel; uplink online; back byte-exact`, async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  await openRoute(page, 'channel-scanner');
  await main(page)
    .getByRole('tab', { name: /^5 GHz/ })
    .or(main(page).getByRole('button', { name: /^5 GHz/ }))
    .first()
    .click();
  const btn = main(page).getByRole('button', { name: /^Use clearest \(Ch \d+\)$/ });
  // A radio that also receives the internet over Wi-Fi follows its uplink: Flux says so and offers no change.
  if (sh(DUT, 'iw dev | grep -c "phy1-sta" || true') !== '0') {
    await expect(main(page).getByText('Stays: this radio also receives your internet over Wi-Fi').first()).toBeVisible({
      timeout: 90_000
    });
    await expect(btn).toHaveCount(0);
    proof('W9b', 'the radio with the Wi-Fi uplink offers no change and gives the reason');
    expect(sh(DUT, 'uci export wireless'), 'nothing changed').toBe(wl0);
    proof('W9b', 'nothing is written');
    return;
  }
  await expect(btn).toBeVisible({ timeout: 90_000 });
  const ch = (await btn.innerText()).match(/Ch (\d+)/)![1]!;
  await btn.click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }));
  await keepChanges(page, 150_000);
  expect(uciChanges(DUT)).toBe('');
  expect(uciGet(DUT, 'wireless.radio1.channel'), 'clearest channel saved').toBe(ch);
  expect(await waitFor(online, 120_000), 'uplink online').toBe(true);
  console.log(`W9b clearest ${ch}; AP runs: ${sh(DUT, 'iw dev phy1-ap0 info | grep channel')}`);
  if (ON_AP) {
    expect(
      await waitFor(
        () => sameBlock('5', Number(/channel (\d+)/.exec(sh(DUT, 'iw dev phy1-ap0 info'))?.[1] ?? 0), Number(ch), 80),
        90_000
      ),
      `on the air on ${ch}`
    ).toBe(true);
    proof(rowId('W9b'), 'the clearest channel is saved and on the air');
    proof(rowId('W9b'), 'the internet works after the change');
  }

  await openRoute(page, 'main-wi-fi');
  const t0 = Date.now();
  await expect(
    main(page)
      .getByRole('tab', { name: '5 GHz', exact: true })
      .or(main(page).getByRole('button', { name: '5 GHz', exact: true }))
      .first()
  ).toBeVisible({ timeout: 120_000 });
  console.log(`W9b Main Wi-Fi loaded ${Math.round((Date.now() - t0) / 1000)} s after the channel change`);
  await openBand(page, '5 GHz');
  const ch5 = main(page)
    .getByRole('combobox')
    .filter({ has: page.getByRole('option', { name: /^36 \(5180 MHz\)/ }) });
  // R1 goes back to 149 (its uplink's channel); R2 back to whatever it had (auto or a number).
  const back = ON_AP
    ? await ch5
        .locator('option')
        .evaluateAll(
          (os, c) => os.map((o) => (o.textContent || '').trim()).find((t) => t === c || t.startsWith(`${c} (`)),
          ch0
        )
    : '149 (5745 MHz)';
  expect(back, `option for channel ${ch0}`).toBeTruthy();
  await ch5.selectOption({ label: back as string });
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }));
  await keepChanges(page, 150_000);
  expect(await waitFor(online, 120_000), 'uplink online at the end').toBe(true);
  expect(sh(DUT, 'uci export wireless'), 'wireless byte-exact').toBe(wl0);
  if (ON_AP) proof(rowId('W9b'), 'back to the old channel: settings as before');
});

test(`@w16 ${rowId('W16')} Extend Wi-Fi Scan lists what the router hears; writes nothing`, async ({ page }) => {
  test.setTimeout(300_000);
  const before = configSnapshot(DUT);
  await signIn(page, DUT);
  await openRoute(page, 'extend-wi-fi');
  if (COLUMN === 'adopted') {
    await expect(main(page)).toContainText(GATEWAY_ONLY_PAGES['extend-wi-fi']!, { timeout: 30_000 });
    await expect(main(page)).toContainText(`Open the Gateway (${GW})`);
    proof('W16-ADP', 'the page says that the Gateway does this, with a link to it');
    await expect(main(page).getByRole('button', { name: /^(Scan|Rescan|Connect)$/ })).toHaveCount(0);
    proof('W16-ADP', 'no scan and no Connect are offered');
    expect(changedConfigs(before, configSnapshot(DUT)), 'nothing written').toEqual([]);
    expect(uciChanges(DUT)).toBe('');
    proof('W16-ADP', 'opening the page writes nothing');
    return;
  }
  await main(page).getByRole('button', { name: 'Scan', exact: true }).click();
  await expect(main(page).getByRole('button', { name: 'Rescan' })).toBeVisible({ timeout: 90_000 });
  const ui = await main(page).locator('.dn b').allInnerTexts();
  const router = sh(
    DUT,
    `for d in phy0-ap0 phy1-ap0; do ubus call iwinfo scan "{\\"device\\":\\"$d\\"}" | jsonfilter -e '@.results[*]' ; done; true`,
    90_000
  )
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { ssid?: string; signal: number });
  const strongest = [
    ...new Set(
      router
        .filter((r) => r.ssid)
        .sort((a, b) => b.signal - a.signal)
        .map((r) => r.ssid!)
    )
  ].slice(0, 3);
  expect(strongest.length, 'the router hears networks').toBeGreaterThan(0);
  console.log(`W16 page lists ${ui.length}, router hears ${strongest.length} strong ones`);
  if (COLUMN === 'gw') {
    const sta = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='wwan'$/\\1/p" | head -1`);
    expect(ui, 'the uplink network is listed').toContain(uciGet(DUT, `wireless.${sta}.ssid`));
    proof('W16', 'the network of the uplink is listed');
  }
  for (const s of strongest) expect(ui, `router hears ${s}`).toContain(s);
  proof(rowId('W16'), 'the strongest networks that the router hears are listed');
  expect(changedConfigs(before, configSnapshot(DUT)), 'scan wrote nothing').toEqual([]);
  expect(uciChanges(DUT)).toBe('');
  proof(rowId('W16'), 'nothing is written');
});
