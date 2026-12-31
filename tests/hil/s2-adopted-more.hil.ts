// What the Gateway decides for its access point's Main Wi-Fi: isolation, fast roaming, MAC filter (W11-ADP), country
// (W3b-ADP), and a changed network in each mode (MESH-07: an Adopted AP follows, a Monitored AP keeps its own).
// Driven from the Gateway (HIL_COLUMN unset), checked on R2's own page, on its radios and by a client.
import { test, expect, type Page } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { ON_AP, apBssidOf } from './lib/dut';
import { needMode, putLab, takeLab, type Lab } from './lib/manage';
import { proof, proofBoth } from './lib/proof';
import { AP, GW, sh, trySh, uciGet, waitFor } from './lib/router';
import { openBand, signIn } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';
import { advanced, apply, main, nameField } from './lib/wifiForm';

test.skip(ON_AP, 'driven from the Gateway');
let lab: Lab | undefined;
test.beforeEach(() => {
  lab = takeLab();
});
test.afterEach(() => {
  for (const ip of [GW, AP]) cleanupProbe(ip);
  if (lab) putLab(lab);
  lab = undefined;
});

const CLIENT = '02:48:49:4c:00:0b';
const net = (o: string, ip = AP) => uciGet(ip, `wireless.default_radio0.${o}`);
const box = (page: Page, name: string) => main(page).getByRole('checkbox', { name, exact: true }).first();
const combo = (page: Page, name: RegExp) => main(page).getByRole('combobox', { name }).first();
const chip = (page: Page, name: RegExp) =>
  main(page)
    .locator('.form-row')
    .filter({ has: page.getByRole('combobox', { name }) });
const gateway = async (page: Page) => {
  await signIn(page, GW);
  await signInToAp(page);
  await openBand(page, '2.4 GHz');
  await advanced(page);
};
const accessPoint = async (page: Page) => {
  await signIn(page, AP);
  await openBand(page, '2.4 GHz');
  await advanced(page);
};
/** A client at one router's 2.4 GHz access point; the other router's radio is the client. */
const joins = (at: string, mac = '') =>
  probeWifi(
    at === AP ? GW : AP,
    'phy0',
    net('ssid', at),
    net('key', at),
    'psk',
    false,
    apBssidOf(at, net('ssid', at)),
    mac
  );

test('@mutate @adpmore W11-ADP isolation, fast roaming and the MAC filter come from the Gateway', async ({ page }) => {
  test.setTimeout(900_000);
  needMode('adopt');
  await gateway(page);
  const roaming = await box(page, 'Fast roaming (802.11r)').isChecked();
  await box(page, 'Client isolation').check({ force: true });
  await box(page, 'Fast roaming (802.11r)').setChecked(!roaming, { force: true });
  await apply(page);
  const same = () => net('isolate') === '1' && (net('ieee80211r') === '1') === !roaming;
  expect(await waitFor(same, 120_000, 3000), 'the access point got both').toBe(true);
  await accessPoint(page);
  await expect(box(page, 'Client isolation')).toBeChecked({ timeout: 30_000 });
  await expect(box(page, 'Fast roaming (802.11r)')).toBeChecked({ checked: !roaming });
  for (const name of ['Client isolation', 'Fast roaming (802.11r)']) await expect(box(page, name)).toBeDisabled();
  await expect(combo(page, /^MAC filter/)).toBeVisible();
  await expect(combo(page, /^MAC filter/)).toBeDisabled();
  proof('W11-ADP', 'isolation, fast roaming and the MAC filter are shown and locked', 'Adopted AP');
});

test('@mutate @adpmore W11-ADP a device blocked on the Gateway is refused at the access point', async ({ page }) => {
  test.setTimeout(900_000);
  needMode('adopt');
  const first = joins(AP, CLIENT);
  expect(first.joined, `not blocked yet: it joins at the access point\n${first.detail}`).toBe(true);
  await gateway(page);
  await combo(page, /^MAC filter/).selectOption({ label: 'Block listed MACs' });
  await main(page).getByPlaceholder('AA:BB:CC:DD:EE:FF').fill(CLIENT.toUpperCase());
  await main(page).getByRole('button', { name: 'Add', exact: true }).first().click();
  await apply(page);
  expect(net('macfilter', GW)).toBe('deny');
  await page.waitForTimeout(60_000); // the copy to the access point, and its radio
  expect(joins(GW, CLIENT).joined, 'refused at the Gateway').toBe(false);
  const other = joins(AP);
  expect(other.joined, `another device joins at the access point\n${other.detail}`).toBe(true);
  expect(joins(AP, CLIENT).joined, 'refused at the access point').toBe(false);
  await accessPoint(page);
  await expect(combo(page, /^MAC filter/), 'its page shows the filter of the Gateway').toHaveValue('deny');
  proof('W11-ADP', 'a blocked device of the Gateway is refused at this access point too', 'Adopted AP');
});

test('@mutate @adpmore W3b-ADP the country of the Gateway runs on every radio of the access point', async ({
  page
}) => {
  test.setTimeout(900_000);
  needMode('adopt');
  const other = uciGet(GW, 'wireless.radio0.country') === 'US' ? 'IN' : 'US';
  await gateway(page);
  await combo(page, /^Country/).selectOption(other);
  await apply(page);
  const radios = sh(AP, "uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-device$/\\1/p'").split('\n');
  expect(radios.length).toBeGreaterThan(1);
  const saved = () => radios.every((r) => uciGet(AP, `wireless.${r}.country`) === other);
  expect(await waitFor(saved, 120_000, 3000), `every radio is set to ${other}`).toBe(true);
  // What hostapd of each radio was started with, and the kernel.
  const runs = () =>
    [0, 1].every((n) => trySh(AP, `sed -n 's/^country_code=//p' /var/run/hostapd-phy${n}.conf`) === other) &&
    (trySh(AP, 'iw reg get') ?? '').includes(`country ${other}`);
  expect(await waitFor(runs, 120_000, 3000), `every radio runs ${other}`).toBe(true);
  proof('W3b-ADP', 'every radio runs the country of the Gateway', 'Adopted AP');
  await accessPoint(page);
  for (const band of ['2.4 GHz', '5 GHz'] as const) {
    await openBand(page, band);
    await advanced(page);
    await expect(combo(page, /^Country/)).toHaveValue(other, { timeout: 30_000 });
    await expect(combo(page, /^Country/)).toBeDisabled();
    await expect(chip(page, /^Country/)).toContainText('Managed by Gateway');
  }
  proof('W3b-ADP', 'the country is shown and locked: it comes from the Gateway', 'Adopted AP');
});

/** Renames the Gateway's 2.4 GHz network and waits until the Gateway broadcasts the new name. */
async function rename(page: Page): Promise<string> {
  const name = `FluxHIL-M7-${Date.now().toString(36)}`;
  await openBand(page, '2.4 GHz');
  await nameField(page).fill(name);
  await apply(page);
  expect(await waitFor(() => apBssidOf(GW, name) !== '', 90_000), 'the Gateway broadcasts it').toBe(true);
  return name;
}

test('@mutate @adpmore MESH-07 a changed Main Wi-Fi reaches the Adopted AP', async ({ page }) => {
  test.setTimeout(600_000);
  needMode('adopt');
  await signIn(page, GW);
  await signInToAp(page);
  const name = await rename(page);
  expect(await waitFor(() => apBssidOf(AP, name) !== '', 180_000, 3000), 'the access point broadcasts it').toBe(true);
  expect(net('key') === net('key', GW), 'with the same password').toBe(true);
  proofBoth('MESH-07', 'a change of the Main Wi-Fi reaches the Adopted AP');
});

test('@mutate @adpmore MESH-07 a Monitored AP keeps its own names', async ({ page }) => {
  test.setTimeout(600_000);
  needMode('monitor');
  await signIn(page, GW);
  await signInToAp(page); // signed in: the Gateway could copy, and must not
  const own = net('ssid');
  const wifi = sh(AP, 'md5sum /etc/config/wireless');
  expect(apBssidOf(AP, own), 'on the air before').not.toBe('');
  const name = await rename(page);
  expect(name).not.toBe(own);
  await page.waitForTimeout(90_000);
  expect(sh(AP, 'md5sum /etc/config/wireless'), 'its settings are not touched').toBe(wifi);
  expect(apBssidOf(AP, own), 'its own name is still on the air').not.toBe('');
  expect(apBssidOf(AP, name), 'the name of the Gateway is not').toBe('');
  proofBoth('MESH-07', 'the Monitored AP keeps its own names');
});
