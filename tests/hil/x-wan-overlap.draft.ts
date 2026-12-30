// @risky: WAN-09 (the provider hands out the LAN's own range) and WAN-14 (a port that was in the LAN becomes the WAN
// device). R2 plays the provider (lib/ispLine.ts). Way back without a person: R1 takes `wan` down by itself after four
// minutes, so that the LAN route is alone again; the last port of the bridge (nothing plugged in) is the one that moves.
import { expect, test } from '@playwright/test';
import { ON_AP } from './lib/dut';
import {
  LINE,
  PUBLIC_NET,
  closeLine,
  ispDhcp,
  ispStop,
  openLine,
  resetLine,
  wanOnline,
  wanState,
  type IspNet
} from './lib/ispLine';
import { run } from './lib/laptop';
import { proof } from './lib/proof';
import { GW, reachable, restoreConfigs, configSnapshot, sh, trySh, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute } from './lib/ui';
import { applyButton, main, openWan, review, unfold, wanDevice } from './lib/wanForm';

test.skip(ON_AP, 'Gateway rows');
const FLAG = '/tmp/hil-overlap';
test.beforeAll(async () => {
  test.setTimeout(400_000);
  await openLine();
});
test.beforeEach(async () => {
  test.setTimeout(900_000);
  await resetLine();
});
test.afterAll(async () => {
  test.setTimeout(400_000);
  await waitFor(() => reachable(GW), 300_000, 5000);
  trySh(GW, `rm -f ${FLAG}`);
  await closeLine();
});

const lan = GW.replace(/\d+$/, '');
const CLASH: IspNet = { ip: `${lan}254`, prefix: 24, from: `${lan}230`, to: `${lan}231`, leaseSec: 120 };

test('@risky @mutate @wanclash WAN-09 The provider hands out the range of the LAN', async ({ page }) => {
  for (const n of ['230', '231', '254'])
    expect(trySh(GW, `ping -c 1 -W 1 ${lan}${n} >/dev/null 2>&1 && echo taken`), `${lan}${n} is free`).toBeNull();
  sh(
    GW,
    `touch ${FLAG}; (sleep 240; [ -e ${FLAG} ] && { rm -f ${FLAG}; ifdown wan; }) >/dev/null 2>&1 </dev/null &
uci set network.wan.device='${LINE}'; uci commit network; ubus call network reload`
  );
  ispDhcp(CLASH);
  expect(
    await waitFor(() => (reachable(GW) ? wanState().address : '').startsWith(lan), 90_000),
    'the uplink has an address of the LAN range'
  ).toBe(true);
  let answered = 0;
  for (let i = 0; i < 10; i++) {
    if (run('ping', ['-c', '1', '-W', '2', GW])) answered++;
    await page.waitForTimeout(1000);
  }
  expect(answered, 'answers of the router on the LAN, of 10').toBeGreaterThanOrEqual(9);
  proof('WAN-09', 'the router stays reachable on the LAN');

  await openWan(page);
  const note = main(page).locator('.notice').filter({ hasText: 'Subnet conflict' });
  await expect(note).toBeVisible({ timeout: 30_000 });
  await expect(note).toContainText(wanState().address);
  await expect(note).toContainText(GW);
  proof('WAN-09', "a provider (R2) that hands out the LAN's own range: the page shows a conflict with both networks");
  await expect(note).toContainText(/Move the affected local subnet|change the (LAN|router) address/i);
  proof('WAN-09', 'the fix is named: change the LAN address');
  await openRoute(page, 'config-health');
  const rescan = main(page)
    .getByRole('button', { name: /Rescan|Scan/ })
    .first();
  if (await rescan.isVisible()) await rescan.click();
  await expect(main(page)).toContainText(
    new RegExp(`WAN \\(${wanState().address.replace(/\./g, '\\.')}\\) overlaps LAN`),
    {
      timeout: 90_000
    }
  );
  proof('WAN-09', 'Config Health lists it');

  ispStop();
  ispDhcp(PUBLIC_NET);
  sh(GW, 'ifdown wan; sleep 1; ifup wan');
  await wanOnline(PUBLIC_NET, 90_000);
  sh(GW, `rm -f ${FLAG}`);
  await openWan(page);
  await expect(note).toHaveCount(0);
  proof('WAN-09', 'the notice goes once the provider gives another range');
});

/** The first bridge and its last port with nothing plugged in. */
function emptyPort(): string {
  expect(uciGet(GW, 'network.@device[0].name')).toBe('br-lan');
  const ports = uciGet(GW, 'network.@device[0].ports').split(/\s+/).reverse();
  const free = ports.find((p) => trySh(GW, `cat /sys/class/net/${p}/carrier`)?.trim() !== '1');
  expect(free, 'a LAN port with nothing plugged in').toBeTruthy();
  return free!;
}

test('@risky @mutate @wanclash WAN-14 A saved WAN device that is a LAN port is shown with a warning', async ({
  page
}) => {
  const free = emptyPort();
  const start = configSnapshot(GW);
  try {
    // Only saved, never applied: LuCI allows it. The bridge keeps the port.
    sh(GW, `uci set network.wan.device='${free}'; uci commit network`);
    await openWan(page);
    await expect(wanDevice(page)).toHaveValue(free);
    await expect(main(page), 'warned that the port is in the LAN').toContainText(
      new RegExp(`${free}[^.]*(part of|belongs to|in|port of) (the|your) (LAN|local network|br-lan)`, 'i')
    );
    proof('WAN-14', 'a saved WAN device that is a LAN port is still shown, with a warning');
  } finally {
    restoreConfigs(GW, start);
  }
});

test('@risky @mutate @wanclash WAN-14 A port taken out of the LAN becomes the WAN device', async ({ page }) => {
  const bridge = 'network.@device[0].ports';
  const free = emptyPort();
  const start = configSnapshot(GW);
  try {
    sh(GW, `uci del_list ${bridge}='${free}'; uci commit network; ubus call network reload; sleep 4`, 30_000);
    expect(reachable(GW), 'the LAN goes on without this port').toBe(true);
    await page.reload();
    await openWan(page);
    await unfold(page);
    expect(await wanDevice(page).locator('option').allTextContents()).toContain(free);
    await wanDevice(page).selectOption(free);
    await applyButton(page).click();
    await expect(review(page)).toContainText(free);
    await review(page).getByRole('button', { name: 'Apply with rollback timer' }).click();
    await keepChanges(page, 150_000);
    expect(uciGet(GW, 'network.wan.device')).toBe(free);
    expect(uciGet(GW, bridge).split(/\s+/)).not.toContain(free);
    expect(sh(GW, 'ls /sys/class/net/br-lan/brif').split('\n')).not.toContain(free);
    expect(trySh(GW, `test -e /sys/class/net/${free}/master && echo y`), 'in no bridge').toBeNull();
    proof('WAN-14', 'a port taken out of the LAN bridge is offered and is only in one place after Apply');
  } finally {
    restoreConfigs(GW, start);
  }
});
