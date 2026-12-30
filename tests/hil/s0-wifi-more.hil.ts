// Main Wi-Fi rows on an extra 2.4 GHz network, so the owner's own networks are never changed: every security mode with
// a client that knows it and one that does not, names at the limits, transmit power, and an edit made in LuCI while
// the Flux form is open. The other router is the client, pinned to this BSS. Wireless is byte-exact at the end.
import { test, expect, type Page } from '@playwright/test';
import { COLUMN, DUT, PEER, expectColumn, rowId } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { backTo } from './lib/refused';
import { sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { proof } from './lib/proof';
import { clickIfShown, keepChanges, openBand, signIn } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';

test.skip(COLUMN === 'adopted', 'SSID settings are Managed by Gateway on an Adopted AP: W-LOCK-ADP');
test.beforeAll(() => expectColumn());

const NAME = 'FluxHIL-SEC';
const KEY = 'qv7Rk2mW#z9pLx4';
const main = (page: Page) => page.locator('.main');
let before: Record<string, string> = {};
let both: Both;
/** Sections that were not there at the start: the test network, whatever it is called now. */
const added = () => {
  const list = (t: string) => new Set([...t.matchAll(/^config wifi-iface '([^']+)'/gm)].map((m) => m[1]!));
  const old = list(before['wireless']!);
  return [...list(sh(DUT, 'cat /etc/config/wireless'))].filter((s) => !old.has(s));
};
const opt = (o: string) => uciGet(DUT, `wireless.${added()[0]}.${o}`);
/** hostapd's own block of the test BSS, as lines. */
const bss = () => {
  const conf = sh(DUT, 'cat /var/run/hostapd-phy0.conf').split(/^(?=bss=)/m);
  return conf.slice(1).at(-1) ?? '';
};
const mac = () => (/^bssid=(.*)$/m.exec(bss())?.[1] ?? '').toLowerCase();

test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  both = takeBoth();
  before = both[DUT]!;
});
test.afterEach(async ({ page }) => {
  cleanupProbe(PEER);
  await backTo(page, before);
  putBoth(both);
});

async function apply(page: Page) {
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
}
async function addNetwork(page: Page, ssid = NAME) {
  await openBand(page, '2.4 GHz');
  await main(page).getByRole('button', { name: '+ Add SSID' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Network name (SSID)').fill(ssid);
  await dlg.getByLabel('Password', { exact: true }).fill(KEY);
  await dlg.getByRole('button', { name: 'Create SSID' }).click();
  await keepChanges(page, 180_000);
  expect(await waitFor(() => added().length === 1 && uciChanges(DUT) === '', 60_000), 'one new network').toBe(true);
}
const choose = async (page: Page, ssid: string) => {
  await openBand(page, '2.4 GHz');
  await main(page).getByRole('tab', { name: ssid, exact: true }).click();
};

test(`@mutate @wmore ${rowId('WIFI-01')} Every security mode on 2.4 GHz: hostapd runs it, the right client joins, the wrong one does not`, async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await signIn(page, DUT);
  await addNetwork(page);
  const bad: string[] = [];
  for (const [mode, akm, pmf, yes, no] of [
    ['psk2', /WPA-PSK/, /./, 'psk', 'sae'],
    ['sae-mixed', /WPA-PSK.*SAE|SAE.*WPA-PSK/, /^1$/, 'psk', ''],
    ['sae', /^(?!.*WPA-PSK).*SAE/, /^2$/, 'sae', 'psk'],
    ['owe', /OWE/, /^2$/, 'owe', 'open'],
    ['none', /^$/, /./, 'open', 'psk']
  ] as const) {
    await choose(page, NAME);
    const sel = main(page).getByRole('combobox', { name: 'Security' }).first();
    if ((await sel.inputValue()) !== mode) {
      await sel.selectOption(mode);
      const pw = main(page).getByLabel('Password', { exact: true }).first();
      if (/psk|sae/.test(mode) && (await pw.isVisible().catch(() => false))) await pw.fill(KEY);
      await apply(page);
    }
    expect(opt('encryption')).toBe(mode);
    const conf = () => bss();
    const run = () => /^wpa_key_mgmt=(.*)$/m.exec(conf())?.[1] ?? '';
    if (!(await waitFor(() => akm.test(run()), 60_000))) bad.push(`${mode}: hostapd runs "${run()}"`);
    const w = /^ieee80211w=(.*)$/m.exec(conf())?.[1] ?? '0';
    if (!pmf.test(w)) bad.push(`${mode}: ieee80211w=${w}`);
    await page.waitForTimeout(4000);
    const join = (as: string) =>
      probeWifi(
        PEER,
        'phy0',
        NAME,
        as === 'open' || as === 'owe' ? null : KEY,
        as === 'open' ? 'psk' : (as as 'psk'),
        true,
        mac()
      );
    const good = join(yes);
    if (!good.joined || !good.lease)
      bad.push(`${mode}: a ${yes} client: joined ${good.joined}, lease "${good.lease}" (${good.detail.slice(0, 160)})`);
    if (no && join(no).joined) bad.push(`${mode}: a ${no} client got in`);
    console.log(`WIFI-01 ${mode}: akm=${run()} pmf=${w} ${yes} client joined=${good.joined} lease=${good.lease}`);
  }
  expect(bad).toEqual([]);
  proof('WIFI-01', '2.4 GHz: each security mode is what hostapd runs, protected frames required for WPA3 and OWE');
  proof('WIFI-01', '2.4 GHz: a client that knows the mode joins and gets an address');
  proof('WIFI-01', '2.4 GHz: WPA3 only refuses a WPA2 client, OWE an open one');
});

test(`@mutate @wmore ${rowId('WIFI-03')} Names at the limits reach the air byte for byte`, async ({ page }) => {
  test.setTimeout(1_200_000);
  await signIn(page, DUT);
  await addNetwork(page);
  let now = NAME;
  const bad: string[] = [];
  // 1 byte, 32 bytes, 8 emoji (32 bytes), quotes and backslash, a space at each end.
  for (const name of ['x', 'n'.repeat(32), '😀'.repeat(8), `it's "a" \\b`, ' spaced ']) {
    await choose(page, now);
    await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).fill(name);
    await apply(page);
    const hex = (t: string) => Buffer.from(t, 'utf8').toString('hex');
    const uci = sh(DUT, `uci -q get wireless.${added()[0]}.ssid | hexdump -ve '1/1 "%02x"'`).trim().replace(/0a$/, '');
    if (uci !== hex(name)) bad.push(`"${name}": uci has ${Buffer.from(uci, 'hex').toString()}`);
    const air = () => {
      const i = /^interface=(.*)$|^bss=(.*)$/m.exec(bss());
      const dev = i?.[2] ?? i?.[1] ?? '';
      return (
        trySh(DUT, `ubus call hostapd.${dev} get_status | jsonfilter -e '@.ssid' | hexdump -ve '1/1 "%02x"'`)
          ?.trim()
          .replace(/0a$/, '') ?? ''
      );
    };
    if (!(await waitFor(() => air() === hex(name), 45_000)))
      bad.push(`"${name}": hostapd runs ${Buffer.from(air(), 'hex').toString()}`);
    now = name;
  }
  expect(bad).toEqual([]);
  proof('WIFI-03', 'names of 1 byte, 32 bytes, emoji, quotes and spaces at the ends are equal in uci and hostapd');
});

test(`@mutate @wmore ${rowId('WIFI-18')} An option changed in LuCI while the Flux form is open is not lost`, async ({
  page
}) => {
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await addNetwork(page);
  await choose(page, NAME);
  const sec = added()[0]!;
  // LuCI saves and applies another option of the same network and the name of the main one's radio mode stays.
  sh(DUT, `uci set wireless.${sec}.maxassoc='7'; uci set wireless.${sec}.isolate='1'; uci commit wireless`);
  await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).fill(`${NAME}-2`);
  await apply(page);
  expect(uciGet(DUT, `wireless.${sec}.ssid`), 'the Flux change').toBe(`${NAME}-2`);
  proof('WIFI-18', 'the change made in Flux is saved');
  expect([uciGet(DUT, `wireless.${sec}.maxassoc`), uciGet(DUT, `wireless.${sec}.isolate`)], 'the LuCI changes').toEqual(
    ['7', '1']
  );
  proof('WIFI-18', 'options changed in LuCI on the same network while the form is open are kept');
});

test(`@mutate @wmore ${rowId('WIFI-17')} Transmit power: lowest, highest, back to automatic, as the driver runs it`, async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  const dbm = () => Number(/txpower ([\d.]+) dBm/.exec(sh(DUT, 'iw dev phy0-ap0 info'))?.[1] ?? NaN);
  const orig = uciGet(DUT, 'wireless.radio0.txpower');
  const open = async () => {
    await openBand(page, '2.4 GHz');
    const adv = main(page).locator('details', { hasText: 'Advanced radio & access settings' }).first();
    if (!(await adv.evaluate((d) => (d as HTMLDetailsElement).open))) await adv.locator('summary').click();
    return main(page)
      .getByRole('combobox', { name: /^Transmit power/ })
      .first();
  };
  let sel = await open();
  const values = (await sel.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value)))
    .filter((v) => /^\d+$/.test(v))
    .map(Number);
  expect(values.length, 'powers offered').toBeGreaterThan(1);
  for (const want of [Math.min(...values), Math.max(...values)]) {
    sel = await open();
    await sel.selectOption(String(want));
    await apply(page);
    expect(uciGet(DUT, 'wireless.radio0.txpower')).toBe(String(want));
    expect(await waitFor(() => Math.abs(dbm() - want) <= 1, 45_000), `driver runs ${dbm()} dBm for ${want}`).toBe(true);
  }
  sel = await open();
  proof('WIFI-17', 'the lowest and the highest power offered are what the driver runs');
  await sel.selectOption({ index: 0 });
  await apply(page);
  expect(sh(DUT, 'uci -q get wireless.radio0.txpower || echo none'), 'no value of its own').toBe('none');
  proof('WIFI-17', 'back to automatic removes the option');
  if (orig) {
    sel = await open();
    await sel.selectOption(orig);
    await apply(page);
  }
  expect(uciGet(DUT, 'wireless.radio0.txpower')).toBe(orig);
});
