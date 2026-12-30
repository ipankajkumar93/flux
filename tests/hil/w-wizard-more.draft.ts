// The Setup Wizard on a router of its own (R2, standalone): the summary and its Edit buttons (WIZ-02), left half-way
// (WIZ-04), bands that differ (WIZ-05), and used from a phone on the Wi-Fi it renames (WIZ-03). R2 gets two test
// networks first; lib/wayBack.ts puts everything back, alone after 40 minutes.
import { expect, test, type Page } from '@playwright/test';
import { ON_AP } from './lib/dut';
import { diffFlat, uciFlat } from './lib/diff';
import { answers, bssid, goHome, leaveHome, macOf } from './lib/laptopWifi';
import { endPhoneProxy, phoneProxy } from './lib/phonePage';
import { proof as prove } from './lib/proof';
import { AP, changedConfigs, configSnapshot, runningAps, sh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';
import { packRouter, unpackRouter } from './lib/wayBack';

const NET = { low: 'FluxHIL-w24', high: 'FluxHIL-w50', key: 'hil-Wizard-7741' };
const proof = (row: string, what: string) => prove(row, what, 'Standalone');
const main = (page: Page) => page.locator('.main');
const button = (page: Page, name: string | RegExp) => main(page).getByRole('button', { name });
const countdown = (page: Page) => page.locator('[role="dialog"][aria-labelledby="ca-title"]');
const ssid = (page: Page) => main(page).getByRole('textbox', { name: 'Wi-Fi name (SSID)' });
const key = (page: Page) => main(page).getByLabel('Wi-Fi password');
let before: Record<string, string>;

test.skip(ON_AP, 'R2 as a router of its own');
test.skip(() => !['', 'standalone'].includes(uciGet(AP, 'flux.mesh.role')), 'R2 must be out of the mesh (standalone)');
test.beforeEach(async () => {
  await packRouter(AP, 40);
  sh(
    AP,
    `for s in $(uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p'); do uci set wireless.$s.disabled=1; done
i=0; for n in ${NET.low} ${NET.high}; do
  uci set wireless.radio$i.disabled=0; s=default_radio$i; uci set wireless.$s=wifi-iface; uci set wireless.$s.device=radio$i; uci set wireless.$s.mode=ap; uci set wireless.$s.network=lan
  uci set wireless.$s.ssid=$n; uci set wireless.$s.encryption=psk2; uci set wireless.$s.key='${NET.key}'; uci set wireless.$s.disabled=0; i=1
done; uci commit wireless; wifi reload`
  );
  const up = () => [NET.low, NET.high].every((n) => runningAps(AP).includes(n));
  expect(await waitFor(up, 120_000, 3000), 'both test networks are on air').toBe(true);
  before = configSnapshot(AP);
});
test.afterEach(async () => {
  test.setTimeout(test.info().timeout + 900_000);
  endPhoneProxy();
  await goHome();
  await unpackRouter(AP);
});

async function wizard(page: Page): Promise<void> {
  await openRoute(page, 'overview');
  await openRoute(page, 'setup-wizard');
  await expect(button(page, /Next: Internet/)).toBeVisible({ timeout: 30_000 });
}
const untouched = () => {
  expect(uciChanges(AP), 'nothing staged').toBe('');
  expect(changedConfigs(before, configSnapshot(AP)), 'nothing written').toEqual([]);
};

test('@mutate @wizmore WIZ-02 the summary and its Edit buttons', async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page, AP);
  await wizard(page);
  const admin = 'Hil-Admin#5521';
  const wifi = 'hil-Summary-9034';
  await main(page).getByRole('textbox', { name: 'Hostname' }).fill('FluxHIL-sum');
  await main(page).getByRole('combobox', { name: 'Time zone' }).selectOption('Europe/Berlin');
  const country = main(page).getByRole('combobox', { name: 'Country / region' });
  await country.selectOption('DE');
  const land = (await country.locator('option:checked').innerText()).replace(/\s*\(?DE\)?\s*/, '').trim();
  await main(page).getByLabel('New admin password').fill(admin);
  await main(page).getByLabel('Confirm password').fill(admin);
  await button(page, /Next: Internet/).click();
  const kind = main(page).getByRole('combobox', { name: /Internet connection type/ });
  const ownWan = (await kind.count()) > 0;
  if (ownWan) {
    await kind.selectOption({ label: 'PPPoE (ISP login)' });
    await main(page).getByLabel('PPPoE Username').fill('hil-sum@example.invalid');
    await main(page).getByLabel('PPPoE Password').fill('hil-ppp-3307');
  }
  await button(page, /Next: Wi-Fi/).click();
  await button(page, 'Unified Wi-Fi').click();
  await ssid(page).fill('FluxHIL-sum1');
  await key(page).fill(wifi);
  await button(page, /Next: Review/).click();
  const sum = main(page).locator('.wiz-sum');
  for (const v of [
    'FluxHIL-sum',
    'Europe/Berlin',
    land,
    'Will be changed',
    'FluxHIL-sum1',
    ownWan ? 'hil-sum@example.invalid' : 'Through the LAN'
  ])
    await expect(sum).toContainText(v);
  proof('WIZ-02', 'the summary shows every value that was entered');
  for (const v of [admin, wifi, 'hil-ppp-3307']) {
    expect(await page.content(), 'a password stands in the page').not.toContain(v);
    expect(
      await sum
        .locator('input')
        .evaluateAll(
          (l, x) => l.some((i) => (i as HTMLInputElement).type !== 'password' && (i as HTMLInputElement).value === x),
          v
        )
    ).toBe(false);
  }
  proof('WIZ-02', 'passwords are not readable in the summary');

  const edit = async (what: string, change: () => Promise<void>) => {
    await sum.getByRole('button', { name: `Edit ${what}`, exact: true }).click();
    await change();
    await button(page, '4. Summary').click();
  };
  await edit('Router', async () => {
    await expect(page).toHaveURL(/setup-wizard$/);
    await main(page).getByRole('textbox', { name: 'Hostname' }).fill('FluxHIL-sum9');
  });
  await expect(sum).toContainText('FluxHIL-sum9');
  if (ownWan) {
    await edit('Internet', async () => {
      await expect(page).toHaveURL(/setup-wizard\/internet$/);
      await kind.selectOption({ label: 'Automatic (DHCP)' });
    });
    await expect(sum).toContainText('Automatic (DHCP)');
    await expect(sum).not.toContainText('hil-sum@example.invalid');
  } else await expect(sum.getByRole('button', { name: 'Edit Internet' })).toHaveCount(0);
  await edit('Wi-Fi', async () => {
    await expect(page).toHaveURL(/setup-wizard\/wi-fi$/);
    await ssid(page).fill('FluxHIL-sum2');
  });
  await expect(sum).toContainText('FluxHIL-sum2');
  proof('WIZ-02', 'each Edit opens its own step and the summary shows the change');
  untouched();
  proof('WIZ-02', 'nothing is written or staged before Save & Apply');
});

test('@mutate @wizmore WIZ-04 left in the middle', async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page, AP);
  await wizard(page);
  const own = uciGet(AP, 'system.@system[0].hostname');
  const host = main(page).getByRole('textbox', { name: 'Hostname' });
  await expect(host).toHaveValue(own);
  const fill = async () => {
    await host.fill('FluxHIL-half');
    await button(page, /Next: Internet/).click();
    await button(page, /Next: Wi-Fi/).click();
    await button(page, 'Unified Wi-Fi').click();
    await ssid(page).fill('FluxHIL-half1');
    await key(page).fill('hil-Half-2208');
  };
  await fill();
  await button(page, 'Back').click();
  await button(page, 'Back').click();
  await expect(host).toHaveValue('FluxHIL-half');
  await button(page, /Next: Internet/).click();
  await button(page, /Next: Wi-Fi/).click();
  await expect(ssid(page)).toHaveValue('FluxHIL-half1');
  await expect(key(page)).toHaveValue('hil-Half-2208');
  proof('WIZ-04', 'Back keeps what was typed');
  await page.reload();
  await expect(button(page, /Next: |Save & Apply/).first()).toBeVisible({ timeout: 60_000 });
  untouched();
  await button(page, '1. Router & Password').click();
  await expect(host, 'after a reload the router speaks').toHaveValue(own);
  await fill();
  await openRoute(page, 'overview');
  await page.waitForTimeout(3000);
  untouched();
  proof('WIZ-04', 'a reload or another page in the middle has written and staged nothing');
});

test('@mutate @wizmore WIZ-05 bands with different names', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, AP);
  const toWifi = async () => {
    await page.reload();
    await wizard(page);
    await button(page, /Next: Internet/).click();
    await button(page, /Next: Wi-Fi/).click();
  };
  const finish = async () => {
    await button(page, /Next: Review/).click();
    await button(page, 'Save & Apply').click();
    await keepChanges(page, 180_000);
    expect(await waitFor(() => uciChanges(AP) === '', 60_000)).toBe(true);
  };
  await toWifi();
  await button(page, 'Unified Wi-Fi').click();
  const warn = main(page).locator('.notice').filter({ hasText: 'All bands will share the name below.' });
  await expect(warn).toContainText(NET.low);
  await expect(warn).toContainText(NET.high);
  proof('WIZ-05', 'bands with different names or passwords: Unified Wi-Fi says so and names them');

  const old = uciFlat(AP, ['wireless']);
  const radio1 = () => sh(AP, "uci show wireless | grep -E '^wireless\\.(radio1|default_radio1)[.=]'");
  const high = radio1();
  await button(page, '2.4 GHz only').click();
  await ssid(page).fill('FluxHIL-one');
  await finish();
  expect(uciGet(AP, 'wireless.default_radio0.ssid')).toBe('FluxHIL-one');
  const d = diffFlat(old, uciFlat(AP, ['wireless']));
  for (const l of [...d.added, ...d.removed, ...d.changed]) expect(l).toMatch(/^wireless\.(radio0|default_radio0)\b/);
  expect(radio1() === high, '5 GHz').toBe(true);
  expect(
    await waitFor(() => runningAps(AP).includes('FluxHIL-one') && runningAps(AP).includes(NET.high), 90_000, 3000)
  ).toBe(true);
  proof('WIZ-05', 'one band chosen: only that band changes, the other stays byte-identical');

  await toWifi();
  await button(page, 'Unified Wi-Fi').click();
  await ssid(page).fill('FluxHIL-all');
  await key(page).fill('hil-Unified-6650');
  await finish();
  for (const s of ['default_radio0', 'default_radio1'])
    expect([uciGet(AP, `wireless.${s}.ssid`), uciGet(AP, `wireless.${s}.key`)]).toEqual([
      'FluxHIL-all',
      'hil-Unified-6650'
    ]);
  expect(await waitFor(() => runningAps(AP).split('FluxHIL-all').length === 3, 90_000, 3000), 'on both bands').toBe(
    true
  );
  proof('WIZ-05', 'unified and kept: both bands have the one name and password');
});

test('@mutate @wizphone WIZ-03 the wizard from a phone on the Wi-Fi it renames', async ({ browser }) => {
  test.setTimeout(1_200_000);
  const join = (name: string) => leaveHome('2.4 GHz', 18, { ssid: name, key: NET.key, bssid: macOf(AP, '2.4 GHz') });
  await join(NET.low);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, proxy: { server: await phoneProxy() } });
  const page = await ctx.newPage();
  const rename = async (name: string) => {
    await wizard(page);
    await button(page, /Next: Internet/).click();
    await button(page, /Next: Wi-Fi/).click();
    await button(page, '2.4 GHz only').click();
    await ssid(page).fill(name);
    await button(page, /Next: Review/).click();
    await button(page, 'Save & Apply').click();
    await expect(countdown(page)).toBeVisible({ timeout: 90_000 });
    expect(await waitFor(() => runningAps(AP).includes(name), 60_000, 1000), 'the new name is live, not kept yet').toBe(
      true
    );
    expect(await waitFor(() => bssid() === '' || !answers(AP), 40_000, 1000), 'the phone lost its Wi-Fi').toBe(true);
    return (await countdown(page).innerText()).replace(/\s+/g, ' ');
  };
  await signIn(page, AP);
  const text = await rename('FluxHIL-phone');
  proof('WIZ-03', 'the change is applied under rollback while the browser is on the old Wi-Fi');
  await join('FluxHIL-phone');
  await keepChanges(page, 60_000);
  expect(await waitFor(() => uciChanges(AP) === '', 30_000)).toBe(true);
  await new Promise((r) => setTimeout(r, 100_000)); // past the end of the countdown
  expect(uciGet(AP, 'wireless.default_radio0.ssid')).toBe('FluxHIL-phone');
  expect(runningAps(AP)).toContain('FluxHIL-phone');
  proof('WIZ-03', 'back within the time over the new network it can be kept');

  await rename('FluxHIL-lost');
  const back = () => runningAps(AP).includes('FluxHIL-phone') && !runningAps(AP).includes('FluxHIL-lost');
  expect(await waitFor(back, 240_000, 4000), 'the old name is back').toBe(true);
  expect(uciGet(AP, 'wireless.default_radio0.ssid')).toBe('FluxHIL-phone');
  proof('WIZ-03', 'nobody comes back: the old name is on air again');
  await ctx.close();
  // Last: the words, so that a missing hint does not hide the rest.
  console.log(`WIZ-03 the page said: ${text}`);
  expect(text, 'names the network to join').toContain('FluxHIL-phone');
  proof('WIZ-03', 'the page says to join the new network');
});
