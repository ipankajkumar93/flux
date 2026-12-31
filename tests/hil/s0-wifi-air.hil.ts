// HW-30: R1's 5 GHz AP shares its radio with the Wi-Fi uplink (phy1-sta0). An SSID-level change makes
// OpenWrt 25.12.7 reload the BSS in place and leave the AP NO-CARRIER (VERIFIED without Flux). Flux must
// bring it back. Checked ON THE AIR, not only in hostapd: netifd carrier up AND the laptop's own Wi-Fi
// scan sees R1's 5 GHz BSSID.
//  A. Main Wi-Fi 5 GHz Fast roaming off → Apply → Keep; then on again (frontend path).
//  B. Mesh Wi-Fi Seamless roaming off, then on (flux.mesh backend path, logread "HW-30").
// Uplink online after each; wireless equivalent to the start (option order aside).
import { execFileSync } from 'node:child_process';
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, shIn, trySh, uciChanges, uciEquivalent, waitFor } from './lib/router';
import { rowId } from './lib/dut';
import { proof } from './lib/proof';
import { signIn, openBand, openRoute, keepChanges, clickIfShown } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const bssid = () =>
  String((JSON.parse(sh(GW, 'ubus call hostapd.phy1-ap0 get_status')) as { bssid: string }).bssid).toUpperCase();
const carrier = () => /"carrier": true/.test(trySh(GW, `ubus call network.device status '{"name":"phy1-ap0"}'`) ?? '');
const online = () => /[1-9] packets received/.test(trySh(GW, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');
const laptopSees = (b: string) => {
  try {
    return execFileSync('nmcli', ['-f', 'BSSID', 'dev', 'wifi', 'list', '--rescan', 'yes'], {
      encoding: 'utf8',
      timeout: 30_000
    }).includes(b);
  } catch {
    return false;
  }
};
let wl0 = '';
let pref0 = '';
let B = '';
let usteer0 = '';
test.beforeAll(() => {
  expect(uciChanges(GW), 'start clean').toBe('');
  wl0 = sh(GW, 'uci export wireless');
  pref0 = sh(GW, 'uci -q get flux.mesh.roaming_pref || true').trim();
  usteer0 = sh(GW, 'cat /etc/config/usteer; echo .').slice(0, -1); // exact, final newlines kept
  B = bssid();
  expect(carrier() && laptopSees(B), `R1 5 GHz (${B}) on the air at the start`).toBe(true);
});
test.afterAll(() => {
  if (!uciEquivalent(sh(GW, 'uci export wireless'), wl0)) {
    console.log('W14-AIR afterAll: restoring wireless');
    sh(GW, `uci import wireless <<'EOF'\n${wl0}\nEOF\nuci commit wireless; wifi reload; ucode /usr/libexec/flux/ap-revive.uc watch; true`);
  }
  if (!pref0) sh(GW, 'uci -q delete flux.mesh.roaming_pref; uci commit flux; true');
  // Seamless roaming saves its "move when stronger by" margin (U-MESH-ROAM), which also records the running
  // firmness explicitly: put usteer back byte-exact.
  if (usteer0 && sh(GW, 'cat /etc/config/usteer; echo .').slice(0, -1) !== usteer0) {
    console.log('W14-AIR afterAll: restoring usteer');
    shIn(GW, 'cat > /etc/config/usteer; /etc/init.d/usteer restart; true', usteer0);
  }
  if (!carrier()) sh(GW, 'sleep 20; ucode /usr/libexec/flux/ap-revive.uc revive; true', 90_000);
});

async function onAir(what: string) {
  const t0 = Date.now();
  expect(await waitFor(() => carrier(), 120_000, 3000), `${what}: phy1-ap0 has carrier`).toBe(true);
  expect(await waitFor(() => laptopSees(B), 90_000, 5000), `${what}: the laptop sees R1 5 GHz ${B}`).toBe(true);
  expect(await waitFor(() => online(), 90_000, 5000), `${what}: uplink online`).toBe(true);
  console.log(
    `W14-AIR ${what}: on the air after ${Math.round((Date.now() - t0) / 1000)} s; ${(trySh(GW, 'logread | grep -c "HW-30"') ?? '').trim()} backend HW-30 log lines so far`
  );
}

async function fastRoaming(page: Page, on: boolean) {
  await openBand(page, '5 GHz');
  await page.evaluate(() =>
    document.querySelectorAll('.main details').forEach((d) => ((d as HTMLDetailsElement).open = true))
  );
  const cb = main(page).getByRole('checkbox', { name: 'Fast roaming (802.11r)' }).first();
  if ((await cb.isChecked()) !== on) await cb.click({ force: true });
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }));
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(GW) === '', 30_000), 'nothing staged').toBe(true);
}

async function seamless(page: Page, on: boolean) {
  await openRoute(page, 'mesh-wi-fi');
  const cb = main(page).getByRole('checkbox', { name: 'Seamless roaming', exact: true });
  await expect(cb).toBeEnabled({ timeout: 30_000 });
  if (on) await cb.check({ force: true });
  else await cb.uncheck({ force: true });
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: on ? /Seamless roaming turned on/ : /Seamless roaming turned off/ })
      .first()
  ).toBeVisible({ timeout: 90_000 });
}

test('@mutate @w14air W14-AIR 5 GHz AP stays on the air after SSID-level changes next to the Wi-Fi uplink (HW-30)', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await signIn(page, GW);
  const toasts: string[] = [];
  page.on('console', () => undefined);
  const grabToasts = async () => toasts.push(...(await page.locator('.toast').allInnerTexts()));

  await fastRoaming(page, false);
  await grabToasts();
  expect(sh(GW, 'uci -q get wireless.default_radio1.ieee80211r || echo none').trim()).not.toBe('1');
  await onAir('A. Fast roaming off');
  await grabToasts();
  await fastRoaming(page, true);
  await onAir('A. Fast roaming on');
  proof('W14-AIR', 'fast roaming off and on: 5 GHz on the air again, uplink online');
  await grabToasts();

  await seamless(page, false);
  await onAir('B. Seamless roaming off');
  await seamless(page, true);
  await onAir('B. Seamless roaming on');
  proof('W14-AIR', 'seamless roaming off and on: 5 GHz on the air again, uplink online');

  const restarted = toasts.filter((t) => /Wi-Fi was restarted/.test(t));
  console.log(
    `W14-AIR restart notices in the UI: ${restarted.length}; backend: ${(trySh(GW, 'logread | grep "HW-30"') ?? '').trim().split('\n').slice(-3).join(' | ')}`
  );
  expect(uciEquivalent(sh(GW, 'uci export wireless'), wl0), 'wireless: same options and values as at the start').toBe(
    true
  );
  proof('W14-AIR', 'wireless settings as before at the end');
  expect(uciChanges(GW)).toBe('');
});

// HW-91: the same fault after a change that does not come from Flux: written as LuCI does it (commit, then rpcd's
// config.change event), with no Flux page open. The router has to repair it by itself.
test(`@mutate @w14air ${rowId('WIFI-22')} 5 GHz comes back on the air after a Wi-Fi change made in LuCI`, async () => {
  test.setTimeout(900_000);
  const sec = sh(
    GW,
    `for s in $(uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p'); do [ "$(uci -q get wireless.$s.device)$(uci -q get wireless.$s.mode)" = radio1ap ] && echo $s && break; done; true`
  );
  expect(sec, 'the 5 GHz network').not.toBe('');
  const had = sh(GW, `uci -q get wireless.${sec}.ieee80211r || true`);
  const repairs = () => Number(sh(GW, 'logread | grep -c "HW-30: radio1" || true'));
  const old = repairs();
  const save = (cmd: string) =>
    sh(
      GW,
      `${cmd}; uci commit wireless; ubus call service event '{"type":"config.change","data":{"package":"wireless"}}'`
    );
  try {
    save(`uci set wireless.${sec}.ieee80211r='${had === '1' ? 0 : 1}'`);
    await new Promise((r) => setTimeout(r, 5000));
    console.log(`WIFI-22 5 s after the change: carrier ${carrier()}`);
    await onAir('LuCI changes fast roaming');
    save(had ? `uci set wireless.${sec}.ieee80211r='${had}'` : `uci delete wireless.${sec}.ieee80211r`);
    await new Promise((r) => setTimeout(r, 5000));
    await onAir('LuCI puts it back');
    console.log(`WIFI-22 the router restarted the radio ${repairs() - old} times`);
    expect(repairs() - old, 'at most once per change').toBeLessThanOrEqual(2);
    proof('WIFI-22', '5 GHz with a Wi-Fi uplink on the radio: on the air again, uplink online');
  } finally {
    sh(GW, 'sleep 20; ucode /usr/libexec/flux/ap-revive.uc revive; true', 90_000);
  }
});
