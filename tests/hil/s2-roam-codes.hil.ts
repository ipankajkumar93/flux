// Every network name has a roaming code of its own (802.11r mobility domain), the same on both routers; the roaming
// service looks after the main and guest networks, never after IoT (MESH-10, IOT-07).
import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { ON_AP } from './lib/dut';
import { needMode, putLab, takeLab, type Lab } from './lib/manage';
import { makeNet, onAirAt } from './lib/ownNet';
import { proofBoth } from './lib/proof';
import { OLD_SHARED_CODE } from '../../src/lib/roamCode';
import { AP, GW, sh, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let lab: Lab | undefined;
test.beforeEach(() => {
  needMode('adopt');
  lab = takeLab();
});
test.afterEach(() => {
  if (lab) putLab(lab);
  lab = undefined;
});

/** OpenWrt's code for a name. */
const codeOf = (ssid: string) => createHash('md5').update(`${ssid}\n`).digest('hex').slice(0, 4);
/** Name → codes that hostapd really runs with, of every network with 802.11r. */
const codes = (ip: string): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  let ssid = '';
  for (const l of sh(ip, "cat /var/run/hostapd-phy*.conf | grep -E '^(ssid2?|mobility_domain)='").split('\n')) {
    const [k, ...v] = l.split('=');
    if (k?.startsWith('ssid')) ssid = v.join('=').replace(/^"|"$/g, '');
    else if (v[0]) (out[ssid] ??= []).push(v[0].toLowerCase());
  }
  return out;
};
const looksAfter = (ip: string) =>
  (JSON.parse(sh(ip, 'ubus call usteer get_config')) as { ssid_list?: string[] }).ssid_list ?? [];

test('@mutate @roamcode MESH-10 IOT-07 One code per name on both routers; IoT is left alone', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await signInToAp(page);
  const guest = await makeNet(page, 'guest');
  const iot = await makeNet(page, 'iot');
  for (const n of [guest, iot]) expect(await onAirAt(AP, n)).not.toBe('');
  const main = uciGet(GW, 'wireless.default_radio0.ssid');
  const right = (ip: string) => {
    const c = codes(ip);
    // A main network from before keeps the old code until somebody repairs it (next test); no other name may have it.
    const mainOk = c[main]?.length && c[main].every((x) => x === codes(GW)[main]?.[0] && [codeOf(main), OLD_SHARED_CODE].includes(x));
    return mainOk && c[guest.ssid]?.length && c[guest.ssid]!.every((x) => x === codeOf(guest.ssid)) && !c[iot.ssid];
  };
  for (const ip of [GW, AP])
    expect(await waitFor(() => Boolean(right(ip)), 60_000), `${ip}: ${JSON.stringify(codes(ip))}`).toBe(true);
  proofBoth('MESH-10', 'every name has a roaming code of its own, the same on both routers');

  for (const ip of [GW, AP]) {
    const good = () => looksAfter(ip).includes(main) && looksAfter(ip).includes(guest.ssid);
    expect(await waitFor(good, 90_000), `${ip} looks after ${looksAfter(ip).join(', ')}`).toBe(true);
    expect(looksAfter(ip)).not.toContain(iot.ssid);
  }
  proofBoth('IOT-07', 'the roaming service moves main and guest devices, never those of IoT, on both routers');
});

test('@mutate @roamcode MESH-10 The old code that all names shared is named and repaired', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await signInToAp(page);
  const guest = await makeNet(page, 'guest');
  expect(await onAirAt(AP, guest)).not.toBe('');
  const all = `for s in $(uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.ieee80211r='1'$/\\1/p"); do`;
  sh(GW, `${all} uci set wireless.$s.mobility_domain=4f57; done; uci commit wireless; wifi reload; sleep 8`, 60_000);
  await openRoute(page, 'overview');
  await openRoute(page, 'mesh-wi-fi');
  const main = page.locator('.main');
  await expect(main).toContainText('Wrong roaming code on', { timeout: 60_000 });
  await main.getByRole('button', { name: /^Fix all/ }).click();
  const dlg = page.getByRole('dialog');
  if (await dlg.isVisible()) await dlg.getByRole('button', { name: /^Fix/ }).click();
  const clean = (ip: string) => !sh(ip, 'uci show wireless | grep mobility_domain; true').includes('4f57');
  expect(await waitFor(() => clean(GW) && clean(AP), 180_000), 'the old code is gone on both').toBe(true);
  const names = [uciGet(GW, 'wireless.default_radio0.ssid'), guest.ssid];
  const right = (ip: string) => names.every((s) => codes(ip)[s]?.every((x) => x === codeOf(s)));
  for (const ip of [GW, AP]) expect(await waitFor(() => right(ip), 120_000), `${ip}`).toBe(true);
  proofBoth('MESH-10', 'names that share the old code are reported, and the fix gives each its own on both routers');
});
