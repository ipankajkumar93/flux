// Wi-Fi & Mesh > Mesh Wi-Fi on the Gateway (R1) with R2 adopted:
//  Band Steering off → usteer assoc_steering 0 / band_steering_threshold 0 in UCI and in the running
//  usteer; Seamless roaming off → 802.11r gone from R1's hostapd (ieee80211r); Sync now pushes both to
//  R2 (uci + runtime). Both on again (R2 trusted → synced by itself) → usteer byte-exact and wireless with
//  the same options and values on R1 and R2 (ieee80211r comes back at the end of its section). flux.mesh.roaming_pref records the explicit choice (by design).
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, uciGet, uciChanges, uciParse, waitFor } from './lib/router';
import { proofBoth } from './lib/proof';
import { signIn, openRoute, clickIfShown, useGatewayPassword } from './lib/ui';

// usteer restarts on every steering save/sync: its ubus object is briefly "Not found", so read {} and retry.
const rt = (ip: string) =>
  JSON.parse(sh(ip, 'ubus call usteer get_config 2>/dev/null || echo {}')) as Record<string, unknown>;
// hostapd has no ieee80211r= line; FT shows as mobility_domain + FT-* key management.
const ft = (ip: string) => sh(ip, "grep -h '^wpa_key_mgmt=.*FT-' /var/run/hostapd-phy*.conf | wc -l").trim();
const snap = (ip: string) => ({ wireless: sh(ip, 'uci export wireless'), usteer: sh(ip, 'uci export usteer') });
const main = (page: Page) => page.locator('.main');
let r1 = { wireless: '', usteer: '' };
let r2 = { wireless: '', usteer: '' };
let pref0 = '';
let rev2 = '';
test.beforeAll(() => {
  expect(uciChanges(GW), 'R1 clean').toBe('');
  expect(uciChanges(AP), 'R2 clean').toBe('');
  r1 = snap(GW);
  r2 = snap(AP);
  pref0 = sh(GW, 'uci -q get flux.mesh.roaming_pref || true');
  rev2 = sh(AP, 'uci -q get flux.mesh.profile_rev || true');
  expect(Number(ft(GW)), 'R1 runs 802.11r at the start').toBeGreaterThan(0);
});
test.afterAll(() => {
  if (!r1.wireless || !r2.wireless) return; // beforeAll stopped before the copies: nothing was changed
  for (const [ip, s] of [
    [GW, r1],
    [AP, r2]
  ] as const) {
    for (const c of ['wireless', 'usteer'] as const) {
      if (sh(ip, `uci export ${c}`) !== s[c]) {
        console.log(`S2-R2 afterAll: restoring ${c} on ${ip}`);
        sh(
          ip,
          `uci import ${c} <<'EOF'\n${s[c]}\nEOF\nuci commit ${c}; ${c === 'wireless' ? 'wifi reload; ucode /usr/libexec/flux/ap-revive.uc watch' : '/etc/init.d/usteer restart'}; true`,
          120_000
        );
      }
    }
  }
  sh(
    GW,
    `${pref0 ? `uci set flux.mesh.roaming_pref=${pref0}` : 'uci -q delete flux.mesh.roaming_pref'}; uci commit flux; true`
  );
  // Which settings of the Gateway the access point has: it belongs to the Wi-Fi settings put back above.
  if (/^[0-9a-f]+$/.test(rev2)) sh(AP, `uci set flux.mesh.profile_rev=${rev2}; uci commit flux`);
});

async function toggle(page: Page, name: string, on: boolean, toast: RegExp) {
  await openRoute(page, 'mesh-wi-fi');
  const cb = main(page).getByRole('checkbox', { name, exact: true });
  await expect(cb).toBeEnabled({ timeout: 30_000 });
  if (on) await cb.check({ force: true });
  else await cb.uncheck({ force: true });
  await expect(page.locator('.toast').filter({ hasText: toast }).first()).toBeVisible({ timeout: 90_000 });
}

test('@mutate @s2r2 S2-R2 Band Steering + Seamless roaming off/on on the Gateway → usteer/hostapd on R1 and R2; byte-exact', async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await toggle(page, 'Band Steering', false, /Band steering turned off/);
  expect([
    uciGet(GW, 'usteer.@usteer[0].assoc_steering'),
    uciGet(GW, 'usteer.@usteer[0].band_steering_threshold')
  ]).toEqual(['0', '0']);
  expect(
    await waitFor(() => Number(rt(GW).band_steering_threshold) === 0, 30_000),
    'R1 usteer runs without band steering'
  ).toBe(true);
  await toggle(page, 'Seamless roaming', false, /Seamless roaming turned off/);
  expect(await waitFor(() => ft(GW) === '0', 90_000), 'R1 hostapd without 802.11r').toBe(true);
  proofBoth('S2-R2', 'off: neither band steering nor fast roaming runs on the Gateway');
  expect(uciChanges(GW)).toBe('');

  // Sync now → R2.
  await openRoute(page, 'beacons');
  const row = page.locator('.main tr').filter({ hasText: AP });
  await expect(row).toContainText('Out of sync', { timeout: 60_000 });
  await row.getByRole('button', { name: 'Sync now' }).click();
  expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
  // Signed in, Flux may already bring it up to date by itself: then there is nothing left to press.
  await clickIfShown(main(page).getByRole('button', { name: 'Sync Wi-Fi' }), 15_000);
  await clickIfShown(
    page
      .getByRole('dialog')
      .getByRole('button', { name: /Sync|Continue|Confirm/ })
      .last(),
    5000
  );
  expect(
    await waitFor(() => uciGet(AP, 'usteer.@usteer[0].band_steering_threshold') === '0', 120_000, 3000),
    'R2 uci follows'
  ).toBe(true);
  expect(await waitFor(() => Number(rt(AP).band_steering_threshold) === 0, 60_000), 'R2 usteer runs it').toBe(true);
  expect(await waitFor(() => ft(AP) === '0', 120_000, 3000), 'R2 hostapd without 802.11r').toBe(true);
  expect(uciChanges(AP), 'nothing staged on R2').toBe('');
  proofBoth('S2-R2', 'Sync now turns both off on the access point');

  // Both on again; R2 is trusted in this tab now, so it follows by itself.
  await toggle(page, 'Seamless roaming', true, /Seamless roaming turned on/);
  await toggle(page, 'Band Steering', true, /Band steering turned on/);
  expect(
    await waitFor(() => Number(ft(GW)) > 0 && Number(ft(AP)) > 0, 180_000, 3000),
    '802.11r back on R1 and R2'
  ).toBe(true);
  expect(
    await waitFor(
      () => Number(rt(GW).band_steering_threshold) === 5 && Number(rt(AP).band_steering_threshold) === 5,
      120_000,
      3000
    ),
    'band steering back on both'
  ).toBe(true);
  proofBoth('S2-R2', 'on again: the access point follows by itself');
  for (const ip of [GW, AP]) {
    expect(uciGet(ip, 'usteer.@usteer[0].assoc_steering'), ip).toBe('0');
    expect(rt(ip).assoc_steering, ip).toBe(false);
  }
  proofBoth('S2-R2', 'on again: neither running service refuses devices at the door (assoc_steering off)');
  for (const [ip, s] of [
    [GW, r1],
    [AP, r2]
  ] as const) {
    // An AP adopted by an older Flux has no 802.11v yet: the first sync turns it on. Nothing else may differ.
    const lines = (exp: string) => uciParse(exp).map((sec) => sec.split(' ; '));
    const flat = (exp: string) => lines(exp).flatMap(([head, ...o]) => o.map((l) => `${head} ; ${l}`));
    const was = flat(s.wireless);
    const extra = () => flat(sh(ip, 'uci export wireless')).filter((l) => !was.includes(l));
    const lost = () => {
      const now = flat(sh(ip, 'uci export wireless'));
      return was.filter((l) => !now.includes(l));
    };
    const allowed = (l: string) => ip === AP && / ; option (bss_transition|ieee80211v)='1'$/.test(l);
    // The roaming code all networks shared once is taken out by the first save (U-ROAMDOMAIN, row MESH-10).
    const oldCode = (l: string) => / ; option mobility_domain='4f57'$/.test(l);
    const same = await waitFor(() => lost().every(oldCode) && extra().every(allowed), 120_000, 3000);
    // Names of the options only: values can be passwords.
    const names = (l: string[]) => l.map((x) => x.replace(/=.*$/, '')).join(', ');
    if (!same || extra().length)
      console.log(`S2-R2 ${ip} wireless added: ${names(extra()) || '-'}; missing: ${names(lost()) || '-'}`);
    expect(same, `${ip} wireless: same options and values`).toBe(true);
    if (sh(ip, 'uci export wireless') !== s.wireless) console.log(`S2-R2 ${ip} wireless: only option order differs`);
    // U-MESH-ROAM: a Flux save writes the firmness explicitly (usteer's default 3 is not Flux's 1), so the first
    // save on an older setup adds `aggressiveness` at the value usteer was already running; nothing else differs.
    const now = sh(ip, 'uci export usteer');
    const added = !/aggressiveness/.test(s.usteer) && /^\toption aggressiveness '3'$/m.test(now);
    if (added) console.log(`S2-R2 ${ip} usteer: aggressiveness '3' (the running value) now written explicitly`);
    expect(
      added
        ? now
            .split('\n')
            .filter((l) => l !== "\toption aggressiveness '3'")
            .join('\n')
        : now,
      `${ip} usteer byte-exact (besides the explicit firmness)`
    ).toBe(s.usteer);
  }
  console.log(
    `S2-R2 flux.mesh.roaming_pref before '${pref0}', after '${sh(GW, 'uci -q get flux.mesh.roaming_pref || true')}'`
  );
  proofBoth('S2-R2', 'settings as before at the end');
});
