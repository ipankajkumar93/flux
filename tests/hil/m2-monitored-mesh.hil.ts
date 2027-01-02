// Gateway + Monitored AP, "joined" stage, on R2's own Flux: Wi-Fi & Mesh > Mesh Wi-Fi.
// A Monitored AP keeps its own Wi-Fi: it is not part of the mesh, but its own roaming & steering are
// editable (nothing is "Set on the Gateway").
//  MESH-MON-RO  "This router" = Monitored AP; the "Not part of Mesh Wi-Fi" panel, no router list, no Leave
//               Mesh; the switches are enabled and show R2's own state (usteer uci, flux.mesh status
//               roaming); Open Beacons › goes to Beacons. Nothing written.
//  MESH-MON     Band Steering off/on → R2's usteer uci + the running usteer (ubus usteer get_config);
//               Roaming assistant on/off and each dBm level → roam_trigger_snr etc. in uci and in usteer; Seamless
//               roaming off/on → 802.11r (FT key management) leaves / comes back in R2's hostapd. R1 is
//               never touched. R2's usteer + wireless + flux.mesh.roaming_pref end byte-exact.
// Needs R2 monitored (m-monitored M1).
import { test, expect, type Page } from '@playwright/test';
import {
  GW,
  AP,
  sh,
  trySh,
  uciGet,
  uciChanges,
  waitFor,
  configSnapshot,
  changedConfigs,
  runningAps
} from './lib/router';
import { proof } from './lib/proof';
import { signIn, openRoute } from './lib/ui';
import { uciFlat, diffFlat, printDiff } from './lib/diff';

const main = (page: Page) => page.locator('.main');
const rt = () => JSON.parse(sh(AP, 'ubus call usteer get_config')) as Record<string, unknown>;
const ft = () => sh(AP, "grep -h '^wpa_key_mgmt=.*FT-' /var/run/hostapd-phy*.conf 2>/dev/null | wc -l").trim();
const usteerSec = () => sh(AP, "uci show usteer | sed -n 's/^usteer\\.\\([^.=]*\\)=usteer$/\\1/p' | head -1").trim();
const ust = (o: string) => uciGet(AP, `usteer.${usteerSec()}.${o}`);
const roamingOn = () => (JSON.parse(sh(AP, 'ubus call flux.mesh status')) as { roaming?: boolean }).roaming === true;
const bandSteerOn = () =>
  Number(ust('load_balancing_threshold') || 0) > 0 && Number(ust('band_steering_threshold') || 0) > 0;

let r2 = { wireless: '', usteer: '' };
let pref0 = '';
let r1cfg: Record<string, string> = {};
test.beforeAll(() => {
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is in the mesh (run M1 first)').toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode'), 'R2 is a Monitored AP').toBe('monitor');
  expect(uciGet(AP, 'flux.mesh.gateway_ip')).toBe(GW);
  expect(uciChanges(AP), 'R2 starts clean').toBe('');
  expect(trySh(AP, 'ubus list usteer'), 'usteer runs on R2 (the engine the page edits)').toBe('usteer');
  r2 = { wireless: sh(AP, 'uci export wireless'), usteer: sh(AP, 'uci export usteer') };
  pref0 = uciGet(AP, 'flux.mesh.roaming_pref');
  r1cfg = configSnapshot(GW);
});
function putBack(): void {
  for (const c of ['wireless', 'usteer'] as const) {
    if (sh(AP, `uci export ${c}`) !== r2[c]) {
      console.log(`MESH-MON afterAll: restoring R2 ${c}`);
      sh(
        AP,
        `uci import ${c} <<'EOF'\n${r2[c]}\nEOF\nuci commit ${c}; ${c === 'wireless' ? 'wifi reload' : '/etc/init.d/usteer restart'}; true`,
        120_000
      );
    }
  }
  if (uciGet(AP, 'flux.mesh.roaming_pref') !== pref0) {
    console.log(`MESH-MON afterAll: flux.mesh.roaming_pref back to '${pref0}'`);
    sh(
      AP,
      pref0
        ? `uci set flux.mesh.roaming_pref='${pref0}'; uci commit flux`
        : 'uci -q delete flux.mesh.roaming_pref; uci commit flux; true'
    );
  }
  for (const c of ['wireless', 'usteer'] as const) expect(sh(AP, `uci export ${c}`), `R2 ${c} byte-exact`).toBe(r2[c]);
  expect(uciGet(AP, 'flux.mesh.roaming_pref'), 'R2 roaming_pref as before').toBe(pref0);
  expect(uciChanges(AP), 'nothing staged on R2').toBe('');
  expect(changedConfigs(r1cfg, configSnapshot(GW)), 'R1 untouched').toEqual([]);
  expect(uciGet(AP, 'flux.mesh.mode'), 'still Monitored').toBe('monitor');
}
test.afterAll(putBack);

test('@monmesh MESH-MON-RO Monitored AP Mesh Wi-Fi: not part of the mesh, own roaming & steering shown as R2 has them; read-only', async ({
  page
}) => {
  test.setTimeout(240_000);
  const cfg0 = configSnapshot(AP);
  await signIn(page, AP);
  await openRoute(page, 'mesh-wi-fi');
  const tile = main(page)
    .locator('.tile')
    .filter({ has: page.locator('.k', { hasText: /^This router$/ }) });
  await expect(tile.locator('.v')).toHaveText('Monitored AP', { timeout: 30_000 });
  await expect(main(page).getByRole('heading', { name: 'Not part of Mesh Wi-Fi' })).toBeVisible();
  await expect(main(page)).toContainText('This router is a Monitored AP.');
  await expect(main(page).getByRole('button', { name: 'Leave Mesh' }), 'no Leave Mesh on a Monitored AP').toHaveCount(
    0
  );
  await expect(main(page).getByRole('heading', { name: /^Routers in this mesh/ })).toHaveCount(0);
  await expect(main(page)).not.toContainText('Set on the Gateway');
  proof('MESH-MON', 'the page says that it is not part of Mesh Wi-Fi', 'Monitored AP');
  const roam = main(page).getByRole('checkbox', { name: 'Seamless roaming', exact: true });
  const steer = main(page).getByRole('checkbox', { name: 'Band Steering', exact: true });
  const assist = main(page).getByRole('checkbox', { name: 'Roaming assistant', exact: true });
  for (const cb of [roam, steer, assist]) await expect(cb, 'editable on a Monitored AP').toBeEnabled();
  await expect(roam).toBeChecked({ checked: roamingOn() });
  await expect(steer).toBeChecked({ checked: bandSteerOn() });
  const asksFrom = Number(ust('roam_trigger_snr') || 0);
  await expect(assist).toBeChecked({ checked: asksFrom < 0 });
  proof('MESH-MON', 'roaming and steering show what the router runs', 'Monitored AP');
  console.log(
    `MESH-MON-RO R2: roaming=${roamingOn()} bandSteer=${bandSteerOn()} asks from ${ust('roam_trigger_snr') || '-'}; usteer section ${usteerSec()}`
  );
  await main(page).getByRole('button', { name: 'Open Beacons ›' }).click();
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 15_000 }).toMatch(/beacons/);
  expect(uciChanges(AP), 'nothing staged').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(AP)), 'R2 /etc/config unchanged').toEqual([]);
});

async function toggle(page: Page, name: string, on: boolean, toast: RegExp) {
  await openRoute(page, 'mesh-wi-fi');
  const cb = main(page).getByRole('checkbox', { name, exact: true });
  await expect(cb).toBeEnabled({ timeout: 30_000 });
  if (on) await cb.check({ force: true });
  else await cb.uncheck({ force: true });
  await expect(page.locator('.toast').filter({ hasText: toast }).first()).toBeVisible({ timeout: 90_000 });
  expect(await waitFor(() => uciChanges(AP) === '', 60_000), 'nothing left staged on R2').toBe(true);
}

test('@mutate @monmesh MESH-MON Monitored AP Mesh Wi-Fi: steering, roaming assistant levels, seamless roaming → R2 usteer/hostapd; R1 untouched; byte-exact', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  const flat0 = uciFlat(AP, ['usteer', 'wireless']);
  const steer0 = bandSteerOn();
  const roam0 = roamingOn();
  const assist0 = Number(ust('roam_trigger_snr') || 0) < 0;
  await signIn(page, AP);

  // Band Steering: flip, check uci + the running usteer, flip back.
  await toggle(page, 'Band Steering', !steer0, steer0 ? /Band steering turned off/ : /Band steering turned on/);
  const want = steer0 ? 0 : 5;
  expect([ust('band_steering_threshold'), ust('assoc_steering')]).toEqual(steer0 ? ['0', '0'] : ['5', '0']);
  expect(
    await waitFor(() => Number(rt().band_steering_threshold) === want, 60_000, 3000),
    `R2 usteer band_steering_threshold ${want}`
  ).toBe(true);
  await toggle(page, 'Band Steering', steer0, steer0 ? /Band steering turned on/ : /Band steering turned off/);
  expect(bandSteerOn(), 'band steering back').toBe(steer0);

  // Roaming assistant: on (if off), every dBm level, then back to how it was.
  if (!assist0) await toggle(page, 'Roaming assistant', true, /Roaming assistant turned on \(-\d+ dBm\)/);
  for (const lvl of [-80, -70, -75]) {
    await openRoute(page, 'mesh-wi-fi');
    const btn = main(page).getByRole('button', { name: `${lvl} dBm`, exact: true });
    await expect(btn).toBeEnabled({ timeout: 30_000 });
    if ((await btn.getAttribute('aria-pressed')) !== 'true') {
      await btn.click();
      await expect(
        page
          .locator('.toast')
          .filter({ hasText: `Roaming assistant set to ${lvl} dBm` })
          .first()
      ).toBeVisible({ timeout: 90_000 });
    }
    expect(await waitFor(() => uciChanges(AP) === '', 60_000)).toBe(true);
    expect([ust('min_snr'), ust('roam_trigger_snr'), ust('roam_scan_snr')], `uci thresholds at ${lvl} dBm`).toEqual([
      '0',
      String(lvl + 5),
      String(lvl + 10)
    ]);
    expect(
      await waitFor(() => Number(rt().roam_trigger_snr) === lvl + 5, 60_000, 3000),
      `R2 usteer runs level ${lvl}`
    ).toBe(true);
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
  }
  if (!assist0) {
    await toggle(page, 'Roaming assistant', false, /Roaming assistant turned off/);
    expect(ust('roam_trigger_snr'), 'assistant off').toBe('0');
    expect(
      await waitFor(() => Number(rt().roam_trigger_snr ?? 0) === 0, 60_000, 3000),
      'R2 usteer without the assistant'
    ).toBe(true);
  }

  // Seamless roaming: flip, 802.11r in R2's hostapd follows (when R2 broadcasts any SSID), flip back.
  const onAir = runningAps(AP).trim() !== '';
  expect(onAir, 'R2 broadcasts a network').toBe(true);
  await toggle(page, 'Seamless roaming', !roam0, roam0 ? /Seamless roaming turned off/ : /Seamless roaming turned on/);
  expect(roamingOn(), 'flux.mesh status roaming follows').toBe(!roam0);
  if (onAir)
    expect(
      await waitFor(() => (ft() === '0') === roam0, 120_000, 3000),
      `R2 hostapd 802.11r ${roam0 ? 'gone' : 'on'}`
    ).toBe(true);
  await toggle(page, 'Seamless roaming', roam0, roam0 ? /Seamless roaming turned on/ : /Seamless roaming turned off/);
  expect(roamingOn(), 'roaming back').toBe(roam0);
  if (onAir)
    expect(await waitFor(() => (ft() === '0') === !roam0, 120_000, 3000), 'R2 hostapd 802.11r back as before').toBe(
      true
    );
  else console.log('MESH-MON: R2 broadcasts no SSID: hostapd 802.11r not checked (uci + status only)');
  proof('MESH-MON', 'band steering, assistant levels and seamless roaming reach its own services', 'Monitored AP');

  // What the UI round trip left in uci (the afterAll restores byte-exact and asserts it).
  printDiff(
    'MESH-MON R2 usteer+wireless after the UI round trip',
    diffFlat(flat0, uciFlat(AP, ['usteer', 'wireless']))
  );
  expect(changedConfigs(r1cfg, configSnapshot(GW)), 'R1 untouched').toEqual([]);
  proof('MESH-MON', 'the Gateway is not changed', 'Monitored AP');
  expect(uciGet(AP, 'flux.mesh.mode'), 'still Monitored').toBe('monitor');
  putBack();
  proof('MESH-MON', 'settings as before at the end', 'Monitored AP');
});
