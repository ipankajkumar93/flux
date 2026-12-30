// Main Wi-Fi: what the page must say BEFORE it is too late, and what really runs. Extra networks only, the owner's own
// ones are never changed (radio settings are put back). WIFI-04 one name, two passwords | WIFI-07 channel not allowed in
// the country | WIFI-08 160 MHz | WIFI-15 allow list without a connected device | WIFI-16 too many networks |
// WIFI-19 Unified Wi-Fi with a band off | WIFI-20 the uplink decides the channel. Wireless is as before at the end.
import { test, expect, type Page } from '@playwright/test';
import { COLUMN, DUT, ON_AP, PEER, apBssidOf, expectColumn, rowId } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { confirmPending, keepChanges, openBand, openRoute, pageText, signIn } from './lib/ui';
import { cleanupProbe, probeWifiHeld, releaseProbe } from './lib/wifiClient';

test.skip(COLUMN === 'adopted', 'SSID settings are Managed by Gateway on an Adopted AP: W-LOCK-ADP');
test.beforeAll(() => expectColumn());

const NAME = 'FluxHIL-RULE';
const KEY = 'qv7Rk2mW#z9pLx4';
const KEY2 = 'Zb5#tYw8Qn3!cVd6';
const main = (page: Page) => page.locator('.main');
let before: Both;

test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
});
test.afterEach(async ({ page }) => {
  releaseProbe(PEER);
  cleanupProbe(PEER);
  trySh(PEER, 'rm -f /tmp/hilsta.stop');
  if (await confirmPending(page).catch(() => false))
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Revert/ })
      .click()
      .catch(() => {});
  await waitFor(() => changedConfigs(before[DUT]!, configSnapshot(DUT)).length === 0, 20_000);
  putBoth(before);
});

/** Writes test set-up on the router, as LuCI would. */
const setUp = (cmds: string, wait = 12) =>
  sh(
    DUT,
    `${cmds}; uci commit wireless; wifi reload; sleep ${wait}; ucode /usr/libexec/flux/ap-revive.uc watch; true`,
    180_000
  );
const network = (sec: string, radio: string, ssid = NAME, key = KEY) =>
  `uci set wireless.${sec}=wifi-iface; uci set wireless.${sec}.device=${radio}; uci set wireless.${sec}.mode=ap; uci set wireless.${sec}.network=lan; uci set wireless.${sec}.ssid='${ssid}'; uci set wireless.${sec}.encryption=psk2; uci set wireless.${sec}.key='${key}'`;

async function band(page: Page, name: string, ssid = '') {
  await openRoute(page, 'overview');
  await openBand(page, name);
  if (ssid) await main(page).getByRole('tab', { name: ssid, exact: true }).click();
}
const advanced = async (page: Page) => {
  const adv = main(page).locator('details', { hasText: 'Advanced radio & access settings' }).first();
  if (!(await adv.evaluate((d) => (d as HTMLDetailsElement).open))) await adv.locator('summary').click();
};
/** Presses Apply and returns every word the page answers with: a review window, a toast, a notice. */
async function pressApply(page: Page): Promise<{ said: string; asks: boolean }> {
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 });
  const old = await pageText(page);
  const b = main(page).getByRole('button', { name: 'Apply', exact: true });
  if (!(await b.isEnabled())) return { said: old, asks: true };
  await b.click();
  await page.waitForTimeout(3000);
  const asks = await page.getByRole('button', { name: 'Apply with rollback timer' }).isVisible();
  const said = [...(await page.getByRole('dialog').allInnerTexts()), ...(await page.locator('.toast').allInnerTexts())]
    .join(' | ')
    .replace(/\s+/g, ' ');
  return { said, asks };
}
async function goOn(page: Page) {
  const risk = page.getByRole('button', { name: 'Apply with rollback timer' });
  if (await risk.isVisible()) await risk.click();
  await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
}
const cancel = async (page: Page) => {
  const b = page.getByRole('dialog').getByRole('button', { name: 'Cancel' });
  if (await b.isVisible()) await b.click();
};

test(`@mutate @wrules ${rowId('WIFI-04')} One name with two passwords on two bands: warned`, async ({ page }) => {
  test.setTimeout(600_000);
  setUp(`${network('hil_a', 'radio0')}; ${network('hil_b', 'radio1')}`);
  await signIn(page, DUT);
  await band(page, '5 GHz', NAME);
  await main(page).getByLabel('Password', { exact: true }).first().fill(KEY2);
  const { said, asks } = await pressApply(page);
  console.log(`WIFI-04 change on one band: asks ${asks}; "${said}"`);
  expect(uciGet(DUT, 'wireless.hil_b.key'), 'nothing written before the answer').toBe(KEY);
  expect(said, 'says that the other band has another password').toMatch(/2\.4 GHz/);
  expect(said).toMatch(/password/i);
  proof('WIFI-04', 'changing the password on one band only: warned before Apply');
  await cancel(page);
  await main(page).getByRole('button', { name: 'Revert', exact: true }).click();

  setUp('uci delete wireless.hil_b');
  await band(page, '5 GHz');
  await main(page).getByRole('button', { name: '+ Add SSID' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Network name (SSID)').fill(NAME);
  await dlg.getByLabel('Password', { exact: true }).fill(KEY2);
  const text = (await dlg.innerText()).replace(/\s+/g, ' ');
  console.log(`WIFI-04 adding the same name: "${text}"`);
  expect(text).toMatch(/2\.4 GHz/);
  proof('WIFI-04', 'adding the name on the other band with another password: warned');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
});

test(`@mutate @wrules ${rowId('WIFI-15')} Allow list without a device that is connected: warned before it is locked out`, async ({
  page
}) => {
  test.setTimeout(700_000);
  setUp(network('hil_a', 'radio0'));
  const mac = '02:48:15:00:00:01';
  const held = probeWifiHeld(PEER, 'phy0', NAME, KEY, 400, mac, apBssidOf(DUT, NAME)).catch((e: Error) => e);
  const joined = () =>
    sh(
      DUT,
      `for i in $(iw dev | sed -n 's/.*Interface \\(phy0-ap[0-9]*\\)$/\\1/p'); do iw dev $i station get ${mac} 2>/dev/null; done; true`
    ).includes(mac);
  try {
    expect(await waitFor(joined, 90_000, 3000), 'a client is connected').toBe(true);
    await signIn(page, DUT);
    await band(page, '2.4 GHz', NAME);
    await advanced(page);
    const list = main(page)
      .getByRole('combobox')
      .filter({ has: page.getByRole('option', { name: 'Allow only listed MACs' }) });
    const add = async (m: string) => {
      await main(page).getByPlaceholder('AA:BB:CC:DD:EE:FF').fill(m);
      await main(page).getByRole('button', { name: 'Add', exact: true }).click();
    };
    await list.selectOption({ label: 'Allow only listed MACs' });
    await add('02:48:15:00:00:99');
    const { said, asks } = await pressApply(page);
    console.log(`WIFI-15 without the connected device: asks ${asks}; "${said}"`);
    expect(uciGet(DUT, 'wireless.hil_a.macfilter'), 'nothing written before the answer').toBe('');
    expect(asks, 'asks first').toBe(true);
    expect(said, 'says that a connected device is not on the list').toMatch(/not on (the|this) (allow )?list/i);
    proof('WIFI-15', 'a connected device is not on the allow list: warned before Apply');
    await cancel(page);
    await add(mac);
    const again = await pressApply(page);
    expect(again.said, 'everybody connected is on the list').not.toMatch(/not on (the|this) (allow )?list/i);
    await goOn(page);
    expect(uciGet(DUT, 'wireless.hil_a.macfilter')).toBe('allow');
    expect(await waitFor(joined, 60_000), 'the listed device stays on or comes back').toBe(true);
    proof('WIFI-15', 'a listed device keeps working');
  } finally {
    releaseProbe(PEER);
    await held;
  }
});

test(`@mutate @wrules ${rowId('WIFI-16')} More networks than the radio can run: refused with a reason, the others stay on air`, async ({
  page
}) => {
  test.setTimeout(900_000);
  const limit = Number(/#\{[^}]*\bAP\b[^}]*\} <= (\d+)/.exec(sh(DUT, 'iw phy phy0 info'))?.[1]);
  expect(limit, 'the driver names a limit').toBeGreaterThan(1);
  const running = () => Number(sh(DUT, "ls /sys/class/net | grep -c '^phy0-ap'"));
  const more = limit - running();
  setUp(Array.from({ length: more }, (_, i) => network(`hil_${i}`, 'radio0', `FluxHIL-${i}`)).join('; '), 25);
  const full = running();
  console.log(`WIFI-16 the driver allows ${limit}; running ${full}`);
  expect(full, 'the radio is full').toBe(limit);
  await signIn(page, DUT);
  await band(page, '2.4 GHz');
  const button = main(page).getByRole('button', { name: '+ Add SSID' });
  let said: string;
  if (await button.isEnabled()) {
    await button.click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Network name (SSID)').fill(NAME);
    await dlg.getByLabel('Password', { exact: true }).fill(KEY);
    const create = dlg.getByRole('button', { name: 'Create SSID' });
    if (await create.isEnabled()) await create.click();
    await page.waitForTimeout(5000);
    said = [...(await dlg.allInnerTexts()), ...(await page.locator('.toast').allInnerTexts())].join(' | ');
  } else said = await pageText(page);
  console.log(`WIFI-16 page: "${said.replace(/\s+/g, ' ').slice(0, 400)}"; ${running()} networks run`);
  expect(sh(DUT, `uci show wireless | grep -c "ssid='${NAME}'" || true`), 'not written').toBe('0');
  expect(said, 'the reason with the number').toMatch(new RegExp(`\\b${limit}\\b`));
  expect(running(), 'the others stay on air').toBe(full);
  proof('WIFI-16', 'one more than the driver allows: refused with the number, the others stay on air');
});

test(`@mutate @wrules ${rowId('WIFI-07')} A channel the new country does not allow is named, and not offered any more`, async ({
  page
}) => {
  test.setTimeout(700_000);
  await signIn(page, DUT);
  await band(page, '2.4 GHz');
  const chan = main(page).getByRole('combobox', { name: 'Channel' });
  const offered = async () =>
    (await chan.locator('option').evaluateAll((l) => l.map((o) => (o as HTMLOptionElement).value))).filter(
      (v) => v !== 'auto'
    );
  const legal = () =>
    [...sh(DUT, 'iw phy phy0 info').matchAll(/\* 2\d{3}\.?\d* MHz \[(\d+)\](?! \(disabled\))/g)].map((m) => m[1]!);
  expect(await offered(), 'offered = what the kernel allows in this country').toEqual(legal());
  proof('WIFI-07', 'only the channels of the country are offered');
  expect(await offered()).toContain('13');
  await chan.selectOption('13');
  await advanced(page);
  await main(page).getByRole('combobox', { name: 'Country / region' }).selectOption('US');
  const { said, asks } = await pressApply(page);
  const stopped = !(await confirmPending(page));
  console.log(`WIFI-07 channel 13 with US: asks ${asks}, stopped ${stopped}, "${said}"`);
  expect(stopped, 'not applied without a word').toBe(true);
  expect(said, 'names the channel').toMatch(/\b13\b/);
  proof('WIFI-07', 'a set channel that the new country forbids is named before Apply');
  await cancel(page);
  await chan.selectOption('6');
  await pressApply(page);
  await goOn(page);
  expect(await waitFor(() => /channel 6 /.test(sh(DUT, 'iw dev phy0-ap0 info')), 60_000), 'on air on channel 6').toBe(
    true
  );
  await band(page, '2.4 GHz');
  expect(await waitFor(() => !legal().includes('13'), 30_000), 'the kernel runs the US rules').toBe(true);
  await expect(async () => {
    await page.reload();
    await band(page, '2.4 GHz');
    expect(await offered()).not.toContain('13');
  }).toPass({ timeout: 60_000 });
  proof('WIFI-07', 'after the change of country the forbidden channel is not offered');
});

test(`@mutate @wrules ${rowId('WIFI-19')} Unified Wi-Fi while 2.4 GHz is off: the page says so; the band stays off`, async ({
  page
}) => {
  test.setTimeout(700_000);
  setUp("uci set wireless.radio0.disabled='1'");
  await signIn(page, DUT, 'main-wi-fi');
  await openRoute(page, 'main-wi-fi');
  await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).first().fill(NAME);
  await main(page).getByLabel('Password', { exact: true }).first().fill(KEY);
  const text = await pageText(page);
  console.log(`WIFI-19 the page: "${text.replace(/\s+/g, ' ').slice(0, 900)}"`);
  await main(page).getByRole('button', { name: 'Create on all bands' }).click();
  await goOn(page);
  const secs = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.ssid='${NAME}'$/\\1/p"`).split('\n');
  expect(secs.map((s) => uciGet(DUT, `wireless.${s}.device`)).sort(), 'one per radio').toEqual(['radio0', 'radio1']);
  expect(uciGet(DUT, 'wireless.radio0.disabled'), 'the band stays off as chosen').toBe('1');
  expect(
    await waitFor(
      () =>
        sh(DUT, "for i in $(ls /sys/class/net | grep '^phy1-ap'); do ubus call hostapd.$i get_status; done").includes(
          NAME
        ),
      60_000
    ),
    'on air at 5 GHz'
  ).toBe(true);
  proof('WIFI-19', 'one network per radio, the band stays off as chosen');
  expect(text, 'said before pressing Create').toMatch(/2\.4 GHz[^.]*\boff\b|\boff\b[^.]*2\.4 GHz/i);
  proof('WIFI-19', 'the page says which band is off');
});

test(`@mutate @wrules ${rowId('WIFI-20')} 5 GHz shares its radio with the uplink: the page says which channel really runs`, async ({
  page
}) => {
  test.skip(ON_AP, 'needs a Wi-Fi uplink on the 5 GHz radio');
  test.setTimeout(700_000);
  const freq = (dev: string) => /channel (\d+)/.exec(trySh(DUT, `iw dev ${dev} info`) ?? '')?.[1] ?? '';
  const up = freq('phy1-sta0');
  expect(up, 'the uplink runs').not.toBe('');
  const other = up === '36' ? '44' : '36';
  await signIn(page, DUT);
  await band(page, '5 GHz');
  await main(page).getByRole('combobox', { name: 'Channel' }).selectOption(other);
  await pressApply(page);
  await goOn(page);
  expect(uciGet(DUT, 'wireless.radio1.channel')).toBe(other);
  expect(
    await waitFor(() => freq('phy1-ap0') === up && freq('phy1-sta0') === up, 90_000),
    'both run on the uplink channel'
  ).toBe(true);
  expect(
    await waitFor(() => trySh(DUT, 'ping -c1 -W2 1.1.1.1 >/dev/null && echo ok') === 'ok', 60_000),
    'internet back'
  ).toBe(true);
  proof('WIFI-20', 'the uplink keeps its channel, the access point follows, internet comes back');
  await page.reload();
  await band(page, '5 GHz');
  // The page fills in what the radio does after its settings.
  let text = '';
  const names = new RegExp(`Running on channel ${up}\\b[^.]*uplink`, 'i');
  await expect
    .poll(async () => names.test((text = (await pageText(page)).replace(/\s+/g, ' '))), {
      message: 'names the channel that runs, and why',
      timeout: 30_000
    })
    .toBe(true);
  console.log(`WIFI-20 set ${other}, running ${up}; the page: "${names.exec(text)?.[0]}"`);
  proof('WIFI-20', 'the page names the running channel and the reason');
});

test(`@mutate @wrules ${rowId('WIFI-08')} 160 MHz: offered only where the radio can, and the page shows the width that runs`, async ({
  page
}) => {
  test.setTimeout(700_000);
  await signIn(page, DUT);
  const widths = async () =>
    (await main(page).getByRole('combobox', { name: 'Width' }).locator('option').allInnerTexts()).map((t) =>
      Number(/\d+/.exec(t)?.[0])
    );
  await band(page, '2.4 GHz');
  expect(Math.max(...(await widths())), 'never at 2.4 GHz').toBeLessThanOrEqual(40);
  proof('WIFI-08', '2.4 GHz: 160 MHz is not offered');
  await band(page, '5 GHz');
  const can = /160 MHz/.test(sh(DUT, "iw phy phy1 info | grep -iE 'Channel Width|HE40/HE80|160'"));
  expect((await widths()).includes(160), `the radio ${can ? 'can' : 'cannot'} do 160 MHz`).toBe(can);
  if (can) {
    await main(page).getByRole('combobox', { name: 'Width' }).selectOption({ label: '160 MHz' });
    const { said } = await pressApply(page);
    console.log(`WIFI-08 page: "${said}"`);
    await goOn(page);
    const real = () =>
      Number(/width: (\d+) MHz/.exec(trySh(DUT, 'iw dev phy1-ap0 info; iw dev phy1-sta0 info') ?? '')?.[1] ?? 0);
    expect(await waitFor(() => real() > 0, 90_000), '5 GHz runs').toBe(true);
    // The radio may start once more when the uplink comes back: the same width twice, 10 s apart.
    let runs = 0;
    const steady = async () => {
      runs = real();
      await page.waitForTimeout(10_000);
      return runs > 0 && real() === runs;
    };
    await expect.poll(steady, { message: 'the radio settled', timeout: 120_000 }).toBe(true);
    await page.reload();
    await band(page, '5 GHz');
    console.log(`WIFI-08 set 160 MHz, running ${runs} MHz`);
    const says = async () => /Running at (\d+) MHz/.exec((await pageText(page)).replace(/\s+/g, ' '))?.[1] ?? '';
    if (runs < 160)
      await expect.poll(says, { message: 'the width that really runs', timeout: 30_000 }).toBe(String(runs));
    else expect(await says(), 'nothing to explain').toBe('');
  }
  proof('WIFI-08', '5 GHz: offered when the radio can, the page shows the width that runs');
});
