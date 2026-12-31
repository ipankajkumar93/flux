// S2-R: the roaming level set on the Gateway's Mesh page reaches its Adopted AP, and only through a signed-in page.
// R1 = Gateway, R2 = Adopted AP. The steering settings of both routers end byte-exact.
import { test, expect } from '@playwright/test';
import { GW, AP, sh, shIn, uciGet, uciChanges, waitFor, mainWifi } from './lib/router';
import { proofBoth } from './lib/proof';
import { signIn, openRoute, useGatewayPassword } from './lib/ui';

test.beforeAll(() => {
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is adopted').toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
});

const usteerRuntime = (ip: string) => JSON.parse(sh(ip, 'ubus call usteer get_config')) as Record<string, unknown>;
const usteerPeers = (ip: string) =>
  JSON.parse(sh(ip, 'ubus call usteer remote_info 2>/dev/null || echo {}')) as Record<
    string,
    { ssid: string; bssid: string }
  >;

test('@mutate @s2roam S2-R Roaming: usteer peers see each other; a Gateway steering change reaches the Adopted AP (HW-5)', async ({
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
    const want = ['radio0', 'radio1'].map((r) => uciGet(other, `${mainWifi(other, r)}.ssid`)).sort();
    // A network that a test removed moments ago stays in this list for a while.
    await waitFor(() => seen().join() === want.join(), 120_000, 3000);
    const names = seen();
    console.log(`${me} sees ${other}:`, names);
    expect(names, `${me} usteer sees ${other}'s SSIDs`).toEqual(want);
  }
  proofBoth('S2-R', 'each roaming service knows the networks of the other router');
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
  const level0 = uciGet(AP, 'usteer.@usteer[0].roam_trigger_snr');
  expect(level0, 'the start level').not.toBe('-65');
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
    expect(uciGet(AP, 'usteer.@usteer[0].roam_trigger_snr'), 'untrusted AP untouched').toBe(level0);
    await openRoute(page, 'beacons');
    const row = page.locator('.main tr').filter({ hasText: AP });
    await expect(row).toContainText('Out of sync', { timeout: 60_000 });
    proofBoth('S2-R', 'a new level runs on the Gateway, an access point that is not signed in is shown as out of sync');
    await row.getByRole('button', { name: 'Sync now' }).click();
    expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
    // One click is enough: after the sign-in the sync goes on by itself (one sign-in window, 2026-12-27).
    await expect(row).toContainText('In sync', { timeout: 120_000 });
    await apFollows(-70);
    proofBoth('S2-R', 'Sync now brings it to the access point');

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
    proofBoth('S2-R', 'signed in: the next change follows by itself');
    for (const ip of [GW, AP])
      expect([uciGet(ip, 'usteer.@usteer[0].min_snr'), usteerRuntime(ip).min_snr], ip).toEqual(['0', 0]);
    proofBoth('S2-R', 'no level makes a router disconnect or refuse a device for its weak signal');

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
    proofBoth('S2-R', 'the access point shows the settings locked');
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
