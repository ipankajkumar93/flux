// U-ROAM-HEALTH HIL (RH1): Roaming health on the Gateway, from real router data.
//  1. Healthy R1 + Adopted R2: the Mesh Wi-Fi card says "All good" (usteer on R1 hears R2 in remote_hosts).
//  2. Broken over SSH on R1: 802.11k off on the 5 GHz main network, usteer on the WAN instead of the LAN.
//     The Mesh card and Config Health both list them.
//  3. "Fix all" on the Mesh card → R1 UCI + hostapd (rrm_neighbor_report) + usteer back on the LAN and hearing R2.
//  4. Card "All good" again; R1 + R2 wireless / usteer / flux byte-exact.
// Needs R1 = Gateway, R2 = Adopted AP. Run: npm run hil -- --project=desktop --grep @rhealth
import { test, expect, type Page } from '@playwright/test';
import { AP, GW, sh, shIn, uciChanges, uciGet, waitFor, mainWifi } from './lib/router';
import { proofBoth } from './lib/proof';
import { clickIfShown, keepChanges, openRoute, signIn, toasts } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const FILES = ['usteer', 'wireless', 'flux'];
const raw = (ip: string, f: string) => sh(ip, `cat /etc/config/${f}; echo .`).slice(0, -1);
const snap = (ip: string) => Object.fromEntries(FILES.map((f) => [f, raw(ip, f)]));
const peers = (ip: string) =>
  Object.keys(JSON.parse(sh(ip, 'ubus call usteer remote_hosts 2>/dev/null || echo {}')) as object);
const rrm5 = () => sh(GW, "grep -h '^rrm_neighbor_report=' /var/run/hostapd-phy1.conf 2>/dev/null || true");
const card = (page: Page) => main(page).locator('.mx-health');

async function healthRefresh(page: Page) {
  const btn = card(page).getByRole('button', { name: 'Refresh' });
  await expect(btn).toBeEnabled({ timeout: 60_000 });
  await btn.click();
  await expect(card(page)).not.toContainText('Checking', { timeout: 60_000 });
}

test('@mutate @rhealth RH1 Roaming health: healthy, broken k/v + usteer network found on Mesh page and Config Health, Fix all; byte-exact', async ({
  page
}, info) => {
  test.setTimeout(900_000);
  const r1 = snap(GW);
  const r2 = snap(AP);
  expect(uciChanges(GW), 'R1 clean').toBe('');
  expect(uciChanges(AP), 'R2 clean').toBe('');
  const gw5 = mainWifi(GW, 'radio1');
  const ssid5 = uciGet(GW, `${gw5}.ssid`);
  try {
    // 1. Healthy.
    expect(await waitFor(() => peers(GW).includes(AP), 60_000), 'R1 usteer hears R2').toBe(true);
    await signIn(page, GW);
    await openRoute(page, 'mesh-wi-fi');
    await expect(card(page)).toContainText('All good', { timeout: 90_000 });
    proofBoth('RH1', 'healthy routers: All good');
    console.log(`RH1 healthy: ${(await card(page).innerText()).replace(/\s+/g, ' ')}`);

    // 2. Break on R1 (as a hand edit or another tool would).
    sh(
      GW,
      `uci set ${gw5}.ieee80211k='0'; uci set usteer.@usteer[0].network='wan'; uci commit wireless; uci commit usteer; wifi reload; /etc/init.d/usteer restart; true`,
      90_000
    );
    expect(await waitFor(() => !/=1/.test(rrm5()), 90_000), 'hostapd 5 GHz runs without 802.11k').toBe(true);
    await healthRefresh(page);
    await expect(card(page)).toContainText(`Roaming help (802.11k/v) off on "${ssid5}"`);
    await expect(card(page)).toContainText('Roaming service listens on the wrong network');
    await card(page).screenshot({ path: info.outputPath('rh1-broken.png') });
    console.log(`RH1 broken, Mesh card: ${(await card(page).innerText()).replace(/\s+/g, ' ')}`);

    await openRoute(page, 'config-health');
    await clickIfShown(main(page).getByRole('button', { name: 'Rescan Fleet' }), 30_000);
    await expect(main(page)).toContainText(`Roaming help (802.11k/v) off on "${ssid5}"`, { timeout: 120_000 });
    await expect(main(page)).toContainText('Roaming service listens on the wrong network');
    console.log('RH1 Config Health lists both');
    proofBoth('RH1', 'two faults are named on the Mesh page and in Config Health');

    // 3. Fix all from the Mesh card.
    await openRoute(page, 'mesh-wi-fi');
    await expect(card(page)).toContainText('Roaming service listens on the wrong network', { timeout: 90_000 });
    await card(page).getByRole('button', { name: 'Fix all' }).click();
    const ask = page.getByRole('dialog').filter({ hasText: /Fix \d+ roaming settings\?/ });
    console.log(`RH1 confirm: ${(await ask.innerText()).replace(/\s+/g, ' ')}`);
    await ask.getByRole('button', { name: 'Fix', exact: true }).click();
    const seen = new Set<string>();
    for (const end = Date.now() + 180_000; Date.now() < end; await page.waitForTimeout(500)) {
      if (
        await page
          .locator('[role="dialog"][aria-labelledby="ca-title"]')
          .isVisible()
          .catch(() => false)
      ) {
        seen.add('[Keep dialog]');
        await keepChanges(page, 120_000);
      }
      for (const t of await toasts(page)) seen.add(t.replace(/\s+/g, ' '));
      if ([...seen].some((t) => /Roaming fix(ed| failed)/.test(t))) break;
    }
    console.log(`RH1 fix: ${[...seen].join(' | ')}`);
    expect(
      [...seen].some((t) => /^Roaming fixed/.test(t)),
      'fix reported done'
    ).toBe(true);

    expect(uciGet(GW, `${gw5}.ieee80211k`), 'R1 uci 802.11k on').toBe('1');
    expect(uciGet(GW, 'usteer.@usteer[0].network'), 'R1 usteer on the LAN').toBe('lan');
    expect(await waitFor(() => /=1/.test(rrm5()), 120_000, 3000), 'R1 hostapd 5 GHz runs 802.11k again').toBe(true);
    expect(await waitFor(() => peers(GW).includes(AP), 120_000, 3000), 'R1 usteer hears R2 again').toBe(true);
    expect(await waitFor(() => uciChanges(GW) === '', 60_000), 'R1: nothing staged').toBe(true);
    proofBoth('RH1', 'Fix all repairs both and the roaming services hear each other again');

    // 4. Healthy again (usteer needs a moment to hear R2 after its restart).
    let good = false;
    for (const end = Date.now() + 120_000; !good && Date.now() < end; await page.waitForTimeout(5000)) {
      await healthRefresh(page);
      good = /All good/.test(await card(page).innerText());
    }
    expect(good, 'Mesh card: All good after the fix').toBe(true);
    proofBoth('RH1', 'All good after the repair');
    for (const f of FILES) {
      if (raw(GW, f) !== r1[f]) console.log(`RH1 R1 ${f} differs from the start after the fix (restored below)`);
    }
  } finally {
    for (const [ip, s] of [
      [GW, r1],
      [AP, r2]
    ] as const) {
      for (const f of FILES) {
        if (raw(ip, f) === s[f]) continue;
        console.log(`RH1 restoring ${f} on ${ip}`);
        shIn(ip, `cat > /etc/config/${f}`, s[f]);
        if (f === 'wireless') sh(ip, 'wifi reload; ucode /usr/libexec/flux/ap-revive.uc watch; true', 120_000);
        if (f === 'usteer') sh(ip, '/etc/init.d/usteer restart; true');
      }
    }
  }
  for (const [ip, s] of [
    [GW, r1],
    [AP, r2]
  ] as const) {
    for (const f of FILES) expect(raw(ip, f), `${ip} ${f} byte-exact`).toBe(s[f]);
  }
  expect(await waitFor(() => peers(GW).includes(AP), 120_000, 3000), 'R1 usteer hears R2 at the end').toBe(true);
});

test('@mutate @rname RN1 A radio restart on the Gateway: usteer has the name of every network again without a browser', async () => {
  test.setTimeout(240_000);
  const names = (ip: string, method: 'local_info' | 'remote_info') =>
    Object.values(
      JSON.parse(sh(ip, `ubus call usteer ${method} 2>/dev/null || echo {}`)) as Record<string, { ssid: string }>
    ).map((n) => n.ssid);
  const before = raw(GW, 'wireless');
  // R1's 5 GHz radio also carries its Wi-Fi uplink, so its access point starts after hostapd registered it.
  expect(
    await waitFor(() => names(GW, 'local_info').length === 2 && !names(GW, 'local_info').includes(''), 60_000),
    'healthy at the start'
  ).toBe(true);
  sh(
    GW,
    `ubus call network.wireless down '{"device":"radio1"}'; sleep 1; ubus call network.wireless up '{"device":"radio1"}'`
  );
  const lost = await waitFor(() => names(GW, 'local_info').includes(''), 15_000, 500);
  console.log(`RN1 the name was ${lost ? 'missing after the restart, as expected' : 'never missing this time'}`);
  expect(
    await waitFor(() => names(GW, 'local_info').length === 2 && !names(GW, 'local_info').includes(''), 60_000, 1000),
    'R1 knows both names'
  ).toBe(true);
  proofBoth('RN1', 'the roaming service has the name of every network again within a minute');
  expect(
    await waitFor(() => names(AP, 'remote_info').length === 2 && !names(AP, 'remote_info').includes(''), 60_000, 1000),
    'R2 hears both names'
  ).toBe(true);
  proofBoth('RN1', 'the access point hears both names');
  expect(raw(GW, 'wireless'), 'no setting changed').toBe(before);
  expect(
    await waitFor(() => sh(GW, 'ping -c1 -W2 1.0.0.1 >/dev/null && echo ok || echo no') === 'ok', 60_000),
    'internet back'
  ).toBe(true);
  proofBoth('RN1', 'no setting changed and the internet is back');
});
