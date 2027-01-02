// Main Wi-Fi at its limits: every security mode on 5 GHz (WIFI-01), passwords (WIFI-02), names (WIFI-03), other sets of
// radios (WIFI-09, 10), fast roaming and older clients (WIFI-14), power (WIFI-17), LuCI at the same time (WIFI-18) and
// the QR code (WIFI-21). On a test network; both routers get their settings back after every test.
// Radios the lab does not have are made up in the router's answers (changeReply): the page's code is the real one.
import { test, expect, type Page } from '@playwright/test';
import { putBoth, takeBoth, type Both } from './lib/both';
import { changeReplies } from './lib/changeReply';
import { COLUMN, DUT, PEER, expectColumn } from './lib/dut';
import { makeNet } from './lib/ownNet';
import { proof } from './lib/proof';
import { readShownQr, wifiFields } from './lib/qrRead';
import { backTo } from './lib/refused';
import { sh, trySh, ubus, uciChanges, uciGet, waitFor } from './lib/router';
import { netOnAir } from './lib/testNets';
import { openBand, openRoute, signIn, toasts } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';
import {
  KEY,
  NAME,
  addNetwork,
  advanced,
  apply,
  choose,
  keyField,
  main,
  meetOn5,
  nameField,
  refused,
  running
} from './lib/wifiForm';

test.skip(COLUMN === 'adopted', 'SSID settings are Managed by Gateway on an Adopted AP: W-LOCK-ADP');
test.beforeAll(() => expectColumn());
let both: Both | undefined;
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  both = takeBoth();
});
test.afterEach(async ({ page }) => {
  if (!both) return;
  cleanupProbe(PEER);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await backTo(page, both[DUT]!);
  putBoth(both);
  both = undefined;
});

const opt = (sec: string, o: string) => uciGet(DUT, `wireless.${sec}.${o}`);
const hex = (t: string) => Buffer.from(t, 'utf8').toString('hex');
/** The band tabs, without the page's own tabs above them. */
const strip = (page: Page) => main(page).getByRole('tab', { name: /^(Unified Wi-Fi|[\d.]+ GHz)/ });
const asLuci = (cmd: string) =>
  sh(
    DUT,
    `${cmd} && uci commit wireless && ubus call service event '{"type":"config.change","data":{"package":"wireless"}}'`
  );

test('@mutate @wlimits WIFI-01 every security mode on 5 GHz, also after a reload', async ({ page }) => {
  test.setTimeout(1_800_000);
  await signIn(page, DUT);
  const sec = await addNetwork(page, '5 GHz');
  const home = await meetOn5();
  try {
    for (const [mode, akm, pmf, as] of [
      ['psk2', /^(?=.*WPA-PSK)(?!.*SAE)/, /^[01]?$/, 'psk'],
      ['sae-mixed', /^(?=.*WPA-PSK)(?=.*SAE)/, /^1$/, 'psk'],
      ['sae', /^(?=.*SAE)(?!.*WPA-PSK)/, /^2$/, 'sae'],
      ['owe', /OWE/, /^2$/, 'owe'],
      ['none', /^$/, /^0?$/, 'open']
    ] as const) {
      await choose(page, '5 GHz', NAME);
      const sel = main(page).getByRole('combobox', { name: 'Security' }).first();
      if ((await sel.inputValue()) !== mode) {
        await sel.selectOption(mode);
        if (as === 'psk' || as === 'sae') await keyField(page).fill(KEY);
        await apply(page);
      }
      expect(opt(sec, 'encryption')).toBe(mode);
      const up = () => netOnAir(DUT, sec) !== null && akm.test(running(sec, 'wpa_key_mgmt'));
      expect(await waitFor(up, 120_000), `${mode}: hostapd runs "${running(sec, 'wpa_key_mgmt')}"`).toBe(true);
      expect(running(sec, 'ieee80211w'), `${mode}: protected frames`).toMatch(pmf);
      await page.waitForTimeout(4000);
      const key = as === 'open' || as === 'owe' ? null : KEY;
      const j = probeWifi(PEER, 'phy1', NAME, key, as === 'open' ? 'psk' : as, false, netOnAir(DUT, sec)!.mac);
      expect(j.joined, `${mode}: a client joins\n${j.detail}`).toBe(true);
      await page.reload();
      await signIn(page, DUT);
      await choose(page, '5 GHz', NAME);
      await expect(main(page).getByRole('combobox', { name: 'Security' }).first(), 'after a reload').toHaveValue(mode);
    }
  } finally {
    home();
  }
  proof('WIFI-01', '5 GHz: each security mode is what hostapd runs, protected frames required for WPA3 and OWE');
  proof('WIFI-01', '5 GHz: a client that knows the mode joins');
  proof('WIFI-01', 'after a reload the page shows the mode that runs');
});

test('@mutate @wlimits WIFI-02 passwords at the limits', async ({ page }) => {
  test.setTimeout(1_500_000);
  await signIn(page, DUT);
  const sec = await addNetwork(page, '2.4 GHz');
  await choose(page, '2.4 GHz', NAME);
  const bad = (key: string, why: RegExp) => refused(page, () => keyField(page).fill(key), why);
  await bad('Hil-Short-1', /at least 12 characters/);
  proof('WIFI-02', '11 characters are refused with the reason, nothing written');
  await bad(`Hil-1${'x'.repeat(59)}`, /at most 63 characters/);
  proof('WIFI-02', '64 characters that are no hex key are refused with the reason, nothing written');
  await bad('Hil-Space 1234', /spaces are not allowed/);
  await bad('Hil-Quote"1234', /" not allowed/);
  await bad("Hil-Quote'1234", /' not allowed/);
  await bad('Hil-Back\\1234', /\\ not allowed/);
  await bad('Hil-Umlaut-ä12', /non-ASCII characters are not allowed/);
  proof('WIFI-02', 'a space, a quote, a backslash and an umlaut are refused, the message names them');

  const joins = async (key: string) => {
    const shown = await nameField(page).inputValue().catch(() => '');
    if (shown !== NAME) await choose(page, '2.4 GHz', NAME);
    await keyField(page).fill(key);
    await apply(page);
    expect(opt(sec, 'key') === key, 'saved as typed').toBe(true);
    expect(await waitFor(() => running(sec, 'wpa_passphrase') === key, 90_000), 'hostapd runs with it').toBe(true);
    await page.waitForTimeout(4000);
    const at = netOnAir(DUT, sec)!.mac;
    expect(probeWifi(PEER, 'phy0', NAME, key, 'psk', false, at).joined, 'a client joins').toBe(true);
    expect(probeWifi(PEER, 'phy0', NAME, `${key.slice(0, -1)}~`, 'psk', false, at).joined, 'one off: refused').toBe(
      false
    );
  };
  await joins(`Hil-63-${'aB3'.repeat(18)}zz`);
  expect(opt(sec, 'key')).toHaveLength(63);
  proof('WIFI-02', 'a password of 63 characters is saved as typed and a client joins with it');
  await joins('Hil1@#$%&+-_:=!z');
  proof('WIFI-02', 'every special character that is allowed works: a client joins');

  const raw = Array.from({ length: 32 }, (_, i) => ((i * 37 + 11) % 256).toString(16).padStart(2, '0')).join('');
  await choose(page, '2.4 GHz', NAME);
  await main(page).getByRole('combobox', { name: 'Security' }).first().selectOption('psk2');
  await keyField(page).fill(raw);
  await apply(page);
  expect(opt(sec, 'key') === raw, 'saved').toBe(true);
  expect(await waitFor(() => running(sec, 'wpa_psk') === raw, 90_000), 'hostapd has it as a raw key').toBe(true);
  expect(netOnAir(DUT, sec), 'on the air with it').not.toBeNull();
  proof('WIFI-02', 'a raw key of 64 hex digits is saved and hostapd runs with it');
});

test('@mutate @wlimits WIFI-03 names at the limits: a client joins, others are refused', async ({ page }) => {
  test.setTimeout(1_200_000);
  await signIn(page, DUT);
  const sec = await addNetwork(page, '2.4 GHz');
  let now = NAME;
  for (const name of ['x', 'n'.repeat(32), '😀'.repeat(8), ' spaced ']) {
    await choose(page, '2.4 GHz', now);
    await nameField(page).fill(name);
    await apply(page);
    now = name;
    const air = () => {
      const dev = netOnAir(DUT, sec)?.dev;
      return dev
        ? (trySh(DUT, `ubus call hostapd.${dev} get_status | jsonfilter -e '@.ssid' | hexdump -ve '1/1 "%02x"'`) ?? '')
        : '';
    };
    expect(await waitFor(() => air().replace(/0a$/, '') === hex(name), 90_000), `"${name}" is on the air`).toBe(true);
    await page.waitForTimeout(4000);
    const j = probeWifi(PEER, 'phy0', name, KEY, 'psk', false, netOnAir(DUT, sec)!.mac);
    expect(j.joined, `a client joins "${name}"\n${j.detail}`).toBe(true);
  }
  proof('WIFI-03', 'a client joins a network with such a name');
  await choose(page, '2.4 GHz', now);
  for (const name of ['n'.repeat(33), `${'😀'.repeat(8)}a`, '😀'.repeat(9)])
    await refused(page, () => nameField(page).fill(name));
  proof('WIFI-03', '33 bytes and an emoji too many are refused, nothing written');
  await refused(page, () => nameField(page).fill(''));
  proof('WIFI-03', 'an empty name is refused, nothing written');
});

test('@mutate @wlimits WIFI-10 a radio without networks', async ({ page }) => {
  test.setTimeout(420_000);
  asLuci(
    `for s in $(uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.device='radio0'$/\\1/p"); do uci delete wireless.$s; done`
  );
  expect(sh(DUT, `uci show wireless | grep -c "device='radio0'" || true`)).toBe('0');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, DUT);
  await openBand(page, '2.4 GHz');
  await expect(main(page)).toContainText('No Wi-Fi networks (SSIDs) on this band.', { timeout: 30_000 });
  await expect(main(page).getByRole('checkbox', { name: 'Enable 2.4 GHz radio' })).toBeAttached();
  await expect(main(page).getByRole('button', { name: '+ Add SSID' })).toBeEnabled();
  expect([errors, await toasts(page)]).toEqual([[], []]);
  proof('WIFI-10', 'a radio section without its networks: the band opens, without an error');
});

type Sections = Record<string, Record<string, unknown>>;
/** The page sees other radios than there are: `change` gets the sections of the wireless settings. */
async function otherRadios(page: Page, change: (s: Sections) => Sections): Promise<() => number> {
  const real = ubus<{ values?: Sections }>(DUT, 'uci', 'get', { config: 'wireless' }).values ?? {};
  const all = Object.entries(real)
    .filter(([, v]) => v['.type'] === 'wifi-device')
    .map(([k]) => k);
  const next = change(structuredClone(real));
  const wirelessChange = (_args: Record<string, unknown>, data: unknown) => {
    const d = data as Record<string, { config?: Record<string, unknown> }>;
    return Object.fromEntries(
      Object.entries(d)
        .filter(([r]) => !all.includes(r) || !Object.keys(next).length || next[r])
        .map(([r, v]) => [
          r,
          { ...v, config: { ...v.config, ...(next[r]?.['band'] ? { band: next[r]['band'] } : {}) } }
        ])
    );
  };
  const [n] = await changeReplies(page, [
    [
      'uci',
      'get',
      (args, data) => {
        const d = data as { values?: Sections };
        if (args['config'] !== 'wireless' || args['section'] || !d.values) return data;
        return { ...d, values: change(structuredClone(d.values)) };
      }
    ],
    ['network.wireless', 'status', wirelessChange],
    // OpenWrt 25.12 netifd rejects network.wireless.status over /ubus; wirelessStatus() falls back here.
    ['luci-rpc', 'getWirelessDevices', wirelessChange]
  ]);
  return n!;
}
const without = (s: Sections, radio: string) =>
  Object.fromEntries(Object.entries(s).filter(([k, v]) => k !== radio && v['device'] !== radio));

test('@mutate @wlimits WIFI-10 WIFI-09 no radio, one radio, a 6 GHz radio', async ({ page }) => {
  test.setTimeout(420_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const see = async (change: (s: Sections) => Sections) => {
    await page.unrouteAll({ behavior: 'wait' });
    const n = await otherRadios(page, change);
    await page.reload();
    await signIn(page, DUT);
    await openRoute(page, 'main-wi-fi');
    await expect.poll(n, { timeout: 30_000, message: 'the page got the other radios' }).toBeGreaterThan(0);
  };
  await signIn(page, DUT);
  await openBand(page, '5 GHz');
  expect(sh(DUT, `uci show wireless | grep -c "band='6g'" || true`), 'no 6 GHz radio here').toBe('0');
  expect((await strip(page).allInnerTexts()).join('|')).toBe('Unified Wi-Fi|2.4 GHz|5 GHz');
  proof('WIFI-09', 'a router without 6 GHz shows no 6 GHz tab');

  await see(() => ({}));
  await expect(main(page)).toContainText('No Wi-Fi radios found on this device.', { timeout: 30_000 });
  await expect(strip(page)).toHaveCount(0);
  await expect(main(page).getByRole('button', { name: 'Apply', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
  proof('WIFI-10', 'no Wi-Fi at all: the page says so, without empty tabs or an error');

  await see((s) => without(s, 'radio1'));
  await expect(main(page).getByRole('checkbox', { name: 'Enable 2.4 GHz radio' })).toBeAttached({ timeout: 30_000 });
  await expect(strip(page).filter({ hasText: /^(Unified|5 GHz|6 GHz)/ })).toHaveCount(0);
  expect(errors).toEqual([]);
  proof('WIFI-10', 'one radio: only its band is offered, no unified network for one band');

  await see((s) => {
    for (const [k, v] of Object.entries(s)) {
      if (k === 'radio1') v['band'] = '6g';
      if (v['device'] === 'radio1') v['encryption'] = 'sae';
    }
    return s;
  });
  await openBand(page, '6 GHz');
  const offered = (where: ReturnType<Page['locator']>) =>
    where
      .getByRole('combobox', { name: 'Security' })
      .first()
      .locator('option')
      .evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
  await expect(main(page).getByRole('combobox', { name: 'Security' }).first()).toBeVisible({ timeout: 30_000 });
  expect(await offered(main(page))).toEqual(['sae', 'owe']);
  await main(page).getByRole('button', { name: '+ Add SSID' }).click();
  expect(await offered(page.getByRole('dialog'))).toEqual(['sae', 'owe']);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect(errors).toEqual([]);
  proof('WIFI-09', '6 GHz: WPA2 and open cannot be chosen, only WPA3 and OWE');
});

test('@mutate @wlimits WIFI-10 two 5 GHz radios: each saves its own', async ({ page }) => {
  test.setTimeout(600_000);
  // The 2.4 GHz radio calls itself 5 GHz in the router's answers; what the page saves reaches the real radios.
  const n = await otherRadios(page, (s) => {
    s['radio0']!['band'] = '5g';
    return s;
  });
  await signIn(page, DUT);
  await openRoute(page, 'main-wi-fi');
  const tabs = strip(page).filter({ hasText: /^5 GHz/ });
  await expect(tabs).toHaveCount(2, { timeout: 30_000 });
  expect(n()).toBeGreaterThan(0);
  const power = () => ['radio0', 'radio1'].map((r) => uciGet(DUT, `wireless.${r}.txpower`));
  const saved: number[] = [];
  for (const i of [0, 1]) {
    await tabs.nth(i).click();
    await expect(tabs.nth(i)).toHaveClass(/active/);
    await advanced(page);
    const before = power();
    const sel = main(page)
      .getByRole('combobox', { name: /^Transmit power/ })
      .first();
    const label = (await sel.locator('option').allTextContents()).find((t) => /^1[0-7] dBm/.test(t.trim()));
    expect(label, 'a low power is offered').toBeTruthy();
    await sel.selectOption({ label: label! });
    await apply(page);
    const changed = power().flatMap((p, r) => (p === before[r] ? [] : [r]));
    expect(changed, `tab ${i + 1} changed one radio`).toHaveLength(1);
    saved.push(changed[0]!);
  }
  expect(new Set(saved).size, 'each tab its own radio').toBe(2);
  proof('WIFI-10', 'two 5 GHz radios have their own tabs and each saves its own radio');
});

test('@mutate @wlimits WIFI-14 fast roaming and clients that do not know it', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  const sec = await addNetwork(page, '2.4 GHz');
  await choose(page, '2.4 GHz', NAME);
  await advanced(page);
  const ft = main(page).getByRole('checkbox', { name: 'Fast roaming (802.11r)' }).first();
  if (!(await ft.isChecked())) {
    await ft.check({ force: true });
    await apply(page);
  }
  expect(opt(sec, 'ieee80211r')).toBe('1');
  const akm = (s: string) => running(s, 'wpa_key_mgmt').split(/\s+/);
  expect(await waitFor(() => akm(sec).includes('FT-PSK'), 90_000), `runs ${akm(sec).join(' ')}`).toBe(true);
  expect(akm(sec)).toContain('WPA-PSK');
  proof('WIFI-14', 'fast roaming on: hostapd offers FT-PSK next to WPA-PSK');
  await page.waitForTimeout(4000);
  const j = probeWifi(PEER, 'phy0', NAME, KEY, 'psk', true, netOnAir(DUT, sec)!.mac);
  expect([j.joined, j.lease !== ''], j.detail).toEqual([true, true]);
  proof('WIFI-14', 'a WPA2 client without fast roaming joins and gets an address');
  await makeNet(page, 'iot', DUT);
  const iot = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='iot'$/\\1/p"`)
    .split('\n')
    .find((s) => opt(s, 'device') === 'radio0')!;
  expect(await waitFor(() => akm(iot).includes('WPA-PSK'), 90_000), 'the IoT network runs').toBe(true);
  expect(
    akm(iot).filter((a) => a.startsWith('FT')),
    'without fast roaming'
  ).toEqual([]);
  expect(running(iot, 'mobility_domain')).toBe('');
  proof('WIFI-14', 'a separate IoT network runs without fast roaming');
});

test('@mutate @wlimits WIFI-17 power beyond what the driver or the country allows', async ({ page }) => {
  test.setTimeout(900_000);
  const real = () => Number(/txpower ([\d.]+) dBm/.exec(sh(DUT, 'iw dev phy0-ap0 info'))?.[1] ?? NaN);
  const limit = () => {
    const ch = /channel (\d+)/.exec(sh(DUT, 'iw dev phy0-ap0 info'))?.[1];
    return Number(new RegExp(`\\[${ch}\\] \\(([\\d.]+) dBm\\)`).exec(sh(DUT, 'iw phy phy0 info'))?.[1] ?? NaN);
  };
  const look = async () => {
    await page.reload();
    await signIn(page, DUT);
    await openBand(page, '2.4 GHz');
    await advanced(page);
  };
  await signIn(page, DUT);
  asLuci('uci set wireless.radio0.txpower=40');
  await page.waitForTimeout(15_000);
  expect(await waitFor(() => real() > 0, 60_000), 'the radio runs').toBe(true);
  expect(real(), 'the driver does not go to 40 dBm').toBeLessThan(40);
  await look();
  await expect(main(page)).toContainText(`active: ${Math.round(real())} dBm`, { timeout: 30_000 });
  proof('WIFI-17', 'the driver caps a power set too high: the page shows the real one');

  const seen: number[] = [];
  for (const country of ['US', 'DE']) {
    asLuci(
      `uci -q delete wireless.radio0.txpower; uci set wireless.radio0.country=${country} && uci set wireless.radio1.country=${country}`
    );
    await page.waitForTimeout(15_000);
    expect(
      await waitFor(() => sh(DUT, 'iw reg get').includes(`country ${country}`) && real() > 0, 60_000),
      country
    ).toBe(true);
    await look();
    const sel = main(page)
      .getByRole('combobox', { name: /^Transmit power/ })
      .first();
    const all = (await sel.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value)))
      .filter((v) => /^\d+$/.test(v))
      .map(Number);
    console.log(`WIFI-17 ${country}: limit ${limit()} dBm, offered up to ${Math.max(...all)}`);
    expect(all.length).toBeGreaterThan(1);
    expect(Math.max(...all), `highest power offered in ${country}`).toBeLessThanOrEqual(limit());
    seen.push(limit());
  }
  expect(seen[1], 'the second country allows less').toBeLessThan(seen[0]!);
  proof('WIFI-17', 'no value above the limit of the country is offered');
});

test('@mutate @wlimits WIFI-18 changes staged in LuCI stop the Apply', async ({ page }) => {
  test.setTimeout(420_000);
  await signIn(page, DUT);
  const sec = await addNetwork(page, '2.4 GHz');
  await choose(page, '2.4 GHz', NAME);
  const md5 = sh(DUT, 'md5sum /etc/config/wireless');
  try {
    sh(DUT, `uci set wireless.${sec}.maxassoc=9`);
    await nameField(page).fill(`${NAME}-2`);
    await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
    // wirelessPreflight warns in Confirm wireless change first; confirming hits runWirelessTx's hard refusal.
    const confirmDlg = page.getByRole('dialog', { name: 'Confirm wireless change' });
    await expect(confirmDlg).toBeVisible({ timeout: 30_000 });
    await confirmDlg.getByRole('button', { name: 'Apply with rollback timer' }).click();
    await expect(
      page.locator('.toast-msg').filter({ hasText: 'Pending uncommitted Wi-Fi changes exist outside Flux' }).first()
    ).toBeVisible({ timeout: 30_000 });
    expect(sh(DUT, 'md5sum /etc/config/wireless'), 'nothing written').toBe(md5);
    expect(sh(DUT, 'uci changes wireless'), 'the change of LuCI is still there, alone').toBe(
      `wireless.${sec}.maxassoc='9'`
    );
  } finally {
    sh(DUT, `uci revert wireless.${sec}.maxassoc`);
  }
  proof('WIFI-18', 'changes staged but not applied in LuCI stop the Apply with the reason');
});

test('@mutate @wlimits WIFI-18 the same field changed on both sides', async ({ page }) => {
  test.setTimeout(420_000);
  await signIn(page, DUT);
  const sec = await addNetwork(page, '2.4 GHz');
  await choose(page, '2.4 GHz', NAME);
  await nameField(page).fill(`${NAME}-flux`);
  asLuci(`uci set wireless.${sec}.ssid=${NAME}-luci`);
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  let said = '';
  const told = () =>
    said.includes(`${NAME}-luci`) || /changed (meanwhile|in the meantime|elsewhere|outside|in LuCI)/i.test(said);
  for (const end = Date.now() + 20_000; Date.now() < end && !told(); await page.waitForTimeout(300))
    said += ` ${[...(await toasts(page)), ...(await page.locator('[role="dialog"], .main .notice').allInnerTexts())].join(' ')}`;
  expect(told(), 'Flux says that the name was changed outside, before it writes its own').toBe(true);
  proof('WIFI-18', 'the same field changed on both sides: Flux shows or says it before it overwrites it');
});

test('@mutate @wlimits WIFI-21 the QR code with special characters, read back', async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page, DUT);
  const name = 'Hil;a,b:"c"\\d é';
  const key = 'Hil1:@#$%&+-_=!z';
  const sec = await addNetwork(page, '2.4 GHz', name, key);
  const code = async () => {
    await choose(page, '2.4 GHz', name);
    await main(page).getByRole('button', { name: 'Share QR' }).first().click();
    const text = await readShownQr(page.getByRole('dialog'));
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
    return text;
  };
  const text = await code();
  // The standard: a backslash before each of \ ; , : "
  const esc = (t: string) => [...t].map((c) => ('\\;,:"'.includes(c) ? `\\${c}` : c)).join('');
  expect(text).toBe(`WIFI:T:WPA;S:${esc(name)};P:${esc(key)};H:false;;`);
  proof('WIFI-21', 'the code holds the exact name and password, special characters escaped');
  const f = wifiFields(text);
  expect(await waitFor(() => running(sec, 'wpa_passphrase') !== '', 90_000), 'the network runs').toBe(true);
  expect(f['P'] === running(sec, 'wpa_passphrase'), 'the password hostapd runs').toBe(true);
  const dev = netOnAir(DUT, sec)!.dev;
  expect(f['S']).toBe(sh(DUT, `ubus call hostapd.${dev} get_status | jsonfilter -e '@.ssid'`));
  await page.waitForTimeout(4000);
  proof('WIFI-21', 'a program that reads the code gets the name and password that the router runs');
  await choose(page, '2.4 GHz', name);
  await main(page).getByRole('checkbox', { name: 'Hide SSID' }).check({ force: true });
  await apply(page);
  expect(await waitFor(() => running(sec, 'ignore_broadcast_ssid') === '1', 60_000), 'hidden on the air').toBe(true);
  expect(wifiFields(await code())['H']).toBe('true');
  proof('WIFI-21', 'a hidden network is marked as hidden in the code');
});
