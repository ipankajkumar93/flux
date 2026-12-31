// S2 Gateway + Adopted AP, "joined" stage: what the Gateway changes reaches the AP for real, the fleet
// views tell the truth, and the AP's own Flux shows it is managed. R1 = Gateway, R2 = Adopted AP.
import { test, expect, type Page } from '@playwright/test';
import {
  GW,
  AP,
  sh,
  shIn,
  uciGet,
  uciChanges,
  waitFor,
  runningAps,
  configSnapshot,
  changedConfigs,
  mainWifi
} from './lib/router';
import { sweepRoutes } from './lib/sweep';
import { GATEWAY_ONLY_PAGES } from '../../src/lib/nav';
import { signIn, openRoute, openBand, keepChanges, clickIfShown, useGatewayPassword } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { proofAs } from './lib/proofAs';

test.describe.configure({ mode: 'serial' });
// The owner's Wi-Fi, whatever it is called: renamed for the test and ALWAYS put back, byte for byte.
const wifiRaw = (ip: string) => sh(ip, 'cat /etc/config/wireless; echo .').slice(0, -1);
const wifi0: Record<string, string> = {};
// The AP's sync marker belongs to its Wi-Fi: put back alone, the Wi-Fi would show as out of sync.
let rev0 = '';
test.afterAll(() => {
  cleanupProbe(GW);
  for (const ip of [GW, AP]) {
    if (!wifi0[ip] || wifiRaw(ip) === wifi0[ip]) continue;
    console.log(`S2 restoring wireless on ${ip}`);
    shIn(ip, 'cat > /etc/config/wireless; wifi reload; ucode /usr/libexec/flux/ap-revive.uc watch', wifi0[ip]);
  }
  if (rev0 && uciGet(AP, 'flux.mesh.profile_rev') !== rev0)
    sh(AP, `uci set flux.mesh.profile_rev='${rev0}'; uci commit flux`);
});
test.beforeAll(() => {
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is adopted (run s1 first)').toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  for (const ip of [GW, AP]) wifi0[ip] = wifiRaw(ip);
  rev0 = uciGet(AP, 'flux.mesh.profile_rev');
});

const gw24 = () => mainWifi(GW);
const ap24 = () => mainWifi(AP);
const apBssid = (phy: string) => sh(AP, `cat /sys/class/net/${phy}-ap0/address`).trim();

/** Main Wi-Fi 2.4 GHz rename on the Gateway, in this tab (no reload: beacon trust lives in the tab). */
async function renameMain24(page: Page, name: string) {
  await openBand(page, '2.4 GHz');
  const main = page.locator('.main');
  await main.getByRole('textbox', { name: 'Network name (SSID)' }).fill(name);
  await main.getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }));
  await keepChanges(page, 120_000);
}

/** R2 really runs `ssid` on 2.4 GHz: UCI, nothing staged, hostapd, and a client joins R2's own radio. */
async function expectApRuns(ssid: string) {
  expect(await waitFor(() => uciGet(AP, `${ap24()}.ssid`) === ssid, 120_000, 3000), `R2 UCI ssid = ${ssid}`).toBe(true);
  expect(uciChanges(AP), 'nothing left staged on R2').toBe('');
  expect(await waitFor(() => runningAps(AP).includes(ssid), 90_000), `R2 hostapd runs ${ssid}`).toBe(true);
  const KEY = uciGet(GW, `${gw24()}.key`);
  expect(uciGet(AP, `${ap24()}.key`) === KEY, 'R2 has the Gateway key').toBe(true);
  expect(uciGet(AP, 'flux.mesh.profile_rev'), 'R2 stores the Gateway profile revision').toBe(
    String(JSON.parse(sh(GW, 'ubus call flux.mesh status')).profile_rev)
  );
  const j = probeWifi(GW, 'phy0', ssid, KEY, 'psk', true, apBssid('phy0'));
  expect(j.joined, j.detail).toBe(true);
  expect(j.leaseServer).toBe(GW);
}

test('@mutate @s2 S2 Gateway SSID rename: untrusted AP goes Out of sync, Sync now fixes it; once trusted it syncs by itself', async ({
  page
}) => {
  test.setTimeout(600_000);
  expect(uciChanges(GW)).toBe('');
  await signIn(page, GW);

  // 1. Fresh tab: R2 not confirmed here, so the Gateway must NOT send its password; R2 is flagged instead.
  const A = 'FluxHIL-24s';
  const before = uciGet(AP, `${ap24()}.ssid`);
  const own = uciGet(GW, `${gw24()}.ssid`);
  expect(own).not.toBe(A);
  await renameMain24(page, A);
  const first = uciGet(GW, `${gw24()}.ssid`);
  expect(first).toBe(A);
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /Out of sync/ })
      .first()
  ).toBeVisible({ timeout: 60_000 });
  expect(uciGet(AP, `${ap24()}.ssid`), 'untrusted AP untouched').toBe(before);

  await openRoute(page, 'beacons');
  const row = page.locator('.main tr').filter({ hasText: AP });
  await expect(row).toContainText('Out of sync', { timeout: 30_000 });
  proofAs(
    'S2',
    'a new name on the Gateway marks an access point that is not signed in as Out of sync',
    'Gateway',
    'Adopted AP'
  );
  await row.getByRole('button', { name: 'Sync now' }).click();
  expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
  // One click is enough: after the sign-in the sync goes on by itself (one sign-in window, 2026-12-27).
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /synced/i })
      .first()
  ).toBeVisible({ timeout: 120_000 });
  await expect(row).toContainText('In sync', { timeout: 60_000 });
  console.log('S2 manual sync toasts:', (await page.locator('.toast').allInnerTexts()).join(' | '));
  await expectApRuns(first);
  proofAs('S2', 'Sync now brings name and revision over; nothing is staged', 'Gateway', 'Adopted AP');
  proofAs(
    'S2',
    'a client joins the access point under the new name with an address from the Gateway',
    'Gateway',
    'Adopted AP'
  );

  // 2. Same tab, R2 now trusted: the next Gateway change syncs on its own after Keep.
  await renameMain24(page, own);
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /synced to 1 Adopted AP/ })
      .first()
  ).toBeVisible({ timeout: 120_000 });
  await expectApRuns(own);
  proofAs('S2', 'a signed-in access point is synced by Keep alone', 'Gateway', 'Adopted AP');

  // The Beacons list no longer flags R2.
  await openRoute(page, 'beacons');
  await page
    .locator('.main')
    .getByRole('button', { name: /Beacons/ })
    .first()
    .click()
    .catch(() => {});
  await expect(page.locator('.main')).not.toContainText('Out of sync', { timeout: 30_000 });
});

for (const ip of [AP, GW]) {
  test(`@s2 S2-P ${ip === AP ? 'Adopted AP' : 'Gateway'} ${ip}: every route opens clean, browsing writes nothing${ip === AP ? ', Gateway-only pages say so' : ''}`, async ({
    page
  }) => {
    test.skip(test.info().project.name === 'mobile', 'one run opens every page in both sizes');
    test.setTimeout(1_800_000);
    const before = { [GW]: configSnapshot(GW), [AP]: configSnapshot(AP) };
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, ip);
    const { problems, text } = await sweepRoutes(page);
    await page.setViewportSize({ width: 375, height: 812 });
    problems.push(...(await sweepRoutes(page)).problems.map((p) => `375 px ${p}`));
    expect(uciChanges(ip), 'browsing left staged UCI changes').toBe('');
    for (const r of [GW, AP])
      expect(changedConfigs(before[r]!, configSnapshot(r)), `browsing changed ${r}`).toEqual([]);
    for (const [id, reason] of Object.entries(GATEWAY_ONLY_PAGES)) {
      if (!(id in text)) continue;
      if (ip === AP) {
        if (!text[id].includes('Managed by Gateway')) problems.push(`#${id}: no "Managed by Gateway" panel on the AP`);
        if (!text[id].includes(reason)) problems.push(`#${id}: reason missing`);
        if (!text[id].includes(`Open the Gateway (${GW})`)) problems.push(`#${id}: no link to the Gateway`);
      } else if (text[id].includes('Managed by Gateway')) {
        problems.push(`#${id}: the Gateway itself says "Managed by Gateway"`);
      }
    }
    expect(problems).toEqual([]);
    if (ip === AP) {
      proofAs(
        'S2-P',
        'access point: every page opens without errors and without sideways scrolling, 1440 and 375 px',
        'Gateway',
        'Adopted AP'
      );
      proofAs(
        'S2-P',
        'access point: every page the Gateway manages says so, gives the reason and links to the Gateway',
        'Gateway',
        'Adopted AP'
      );
    } else {
      proofAs(
        'S2-P',
        'Gateway: every page opens without errors and without sideways scrolling, 1440 and 375 px',
        'Gateway',
        'Adopted AP'
      );
      proofAs('S2-P', 'Gateway: no page says that it is managed by a Gateway', 'Gateway', 'Adopted AP');
      proofAs('S2-P', 'looking at every page writes nothing on either router', 'Gateway', 'Adopted AP');
    }
  });
}

const usteerRuntime = (ip: string) => JSON.parse(sh(ip, 'ubus call usteer get_config')) as Record<string, unknown>;
const usteerPeers = (ip: string) =>
  JSON.parse(sh(ip, 'ubus call usteer remote_info 2>/dev/null || echo {}')) as Record<
    string,
    { ssid: string; bssid: string }
  >;

test('@mutate @s2 S2-R Roaming: usteer peers see each other; a Gateway steering change reaches the Adopted AP (HW-5)', async ({
  page
}) => {
  test.setTimeout(600_000);
  // Infrastructure: each usteer knows every AP of the other router, with the real SSID.
  for (const [me, other] of [
    [GW, AP],
    [AP, GW]
  ] as const) {
    // usteer restarts on deploys and steering saves; peers reappear within its update interval: wait, then read.
    const seen = () =>
      Object.entries(usteerPeers(me))
        .filter(([k]) => k.startsWith(`${other}#`))
        .map(([, v]) => v.ssid)
        .sort();
    await waitFor(() => seen().length >= 2, 60_000, 3000);
    const names = seen();
    console.log(`${me} sees ${other}:`, names);
    expect(names, `${me} usteer sees ${other}'s SSIDs`).toEqual(
      ['radio0', 'radio1'].map((r) => uciGet(other, `${mainWifi(other, r)}.ssid`)).sort()
    );
  }
  const level = async (v: '-70' | '-75') => {
    await openRoute(page, 'mesh-wi-fi');
    await page
      .getByRole('group', { name: 'Ask devices to move when their signal drops below' })
      .getByRole('button', { name: `${v} dBm` })
      .click();
    await expect(
      page
        .locator('.toast')
        .filter({ hasText: /Roaming assistant/ })
        .first()
    ).toBeVisible({ timeout: 60_000 });
  };
  const apFollows = async (v: number) => {
    expect(
      await waitFor(() => uciGet(AP, 'usteer.@usteer[0].roam_trigger_snr') === String(v + 5), 120_000, 3000),
      `R2 uci: level ${v}`
    ).toBe(true);
    expect(await waitFor(() => usteerRuntime(AP).roam_trigger_snr === v + 5, 60_000), `R2 usteer runs ${v}`).toBe(true);
    expect(usteerRuntime(AP).min_snr, 'R2 throws nobody out for a weak signal').toBe(0);
    expect(uciChanges(AP), 'nothing staged on R2').toBe('');
    expect(uciGet(AP, 'flux.mesh.profile_rev'), 'R2 stores the new profile revision').toBe(
      String(JSON.parse(sh(GW, 'ubus call flux.mesh status')).profile_rev)
    );
  };
  // usteer files as at the start (exact bytes): a Flux steering save also writes the running firmness explicitly
  // (U-MESH-ROAM), so they are put back at the end.
  const usteerRaw = (ip: string) => sh(ip, 'cat /etc/config/usteer; echo .').slice(0, -1);
  const usteer0 = { [GW]: usteerRaw(GW), [AP]: usteerRaw(AP) };
  try {
    await signIn(page, GW);
    const revBefore = String(JSON.parse(sh(GW, 'ubus call flux.mesh status')).profile_rev);

    // 1. Fresh tab (R2 not trusted here): R1 changes, R2 is flagged Out of sync and left untouched.
    await level('-70');
    expect(uciGet(GW, 'usteer.@usteer[0].roam_trigger_snr')).toBe('-65');
    expect(usteerRuntime(GW).roam_trigger_snr, 'R1 usteer runs the new threshold').toBe(-65);
    expect(usteerRuntime(GW).min_snr, 'R1 throws nobody out for a weak signal').toBe(0);
    expect(uciChanges(GW)).toBe('');
    expect(
      String(JSON.parse(sh(GW, 'ubus call flux.mesh status')).profile_rev),
      'steering is part of the profile revision'
    ).not.toBe(revBefore);
    expect(uciGet(AP, 'usteer.@usteer[0].roam_trigger_snr'), 'untrusted AP untouched').toBe('-70');
    await openRoute(page, 'beacons');
    const row = page.locator('.main tr').filter({ hasText: AP });
    await expect(row).toContainText('Out of sync', { timeout: 60_000 });
    await row.getByRole('button', { name: 'Sync now' }).click();
    expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
    // One click is enough: after the sign-in the sync goes on by itself (one sign-in window, 2026-12-27).
    await expect(row).toContainText('In sync', { timeout: 120_000 });
    await apFollows(-70);

    // 2. Same tab, R2 trusted: the next change on the Mesh page syncs by itself.
    await level('-75');
    await expect(
      page
        .locator('.toast')
        .filter({ hasText: /synced to 1 Adopted AP/ })
        .first()
    ).toBeVisible({ timeout: 120_000 });
    await apFollows(-75);
    expect(usteerRuntime(GW).roam_trigger_snr).toBe(-70);

    // 3. On the Adopted AP the controls are read-only and say where they are set.
    const ap = await page.context().newPage();
    await signIn(ap, AP);
    await openRoute(ap, 'mesh-wi-fi');
    await expect(ap.locator('.main')).toContainText('Set on the Gateway', { timeout: 30_000 });
    await expect(ap.getByRole('checkbox', { name: 'Band Steering' })).toBeDisabled();
    await expect(
      ap
        .getByRole('group', { name: 'Ask devices to move when their signal drops below' })
        .getByRole('button', { name: '-70 dBm' })
    ).toBeDisabled();
    await ap.close();
  } finally {
    for (const ip of [GW, AP]) {
      if (usteerRaw(ip) === usteer0[ip]) continue;
      console.log(`S2-R restoring usteer on ${ip}`);
      shIn(ip, 'cat > /etc/config/usteer; /etc/init.d/usteer restart', usteer0[ip]!);
    }
  }
  for (const ip of [GW, AP]) expect(usteerRaw(ip), `${ip} usteer byte-exact`).toBe(usteer0[ip]);
});
