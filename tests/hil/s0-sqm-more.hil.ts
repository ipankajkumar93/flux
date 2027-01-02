// SQM on the Gateway with its own sqm-scripts: SQM-01 bufferbloat | SQM-02 flow offloading | SQM-03 limits | SQM-04 the
// internet moves to another line | SQM-05 with a device's own limit. /etc/config/sqm is written back as it was.
import { expect, test, type Page } from '@playwright/test';
import { ON_AP, expectColumn, uplinkOf } from './lib/dut';
import { LINE, PUBLIC_NET, closeLine, ispDhcp, ispPppoe, openLine, pppoeSecretsBack, wanOnline } from './lib/ispLine';
import { joinLan } from './lib/lanDevice';
import { addPackage, dropPackages, packageState } from './lib/packages';
import { proof } from './lib/proof';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  dropLease,
  restoreConfigs,
  sh,
  trySh,
  uciChanges,
  waitFor
} from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const row = (page: Page, label: string) => main(page).locator('.form-row').filter({ hasText: label });
const chip = (page: Page) => main(page).locator('.panel-h .statechip').first();
const said = (page: Page, text: string | RegExp) => page.locator('.toast').filter({ hasText: text }).first();
const URL = (bytes: number) => `https://speed.cloudflare.com/__down?bytes=${bytes}`;
const qdisc = (dev: string) => trySh(GW, `tc qdisc show dev ${dev} 2>/dev/null; true`) ?? '';

let before: Record<string, string> = {};
let uplink = '';
test.beforeAll(() => {
  test.skip(!sh(GW, 'apk info -e sqm-scripts; true'), 'needs sqm-scripts on this router (PK-SQM installs it)');
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  uplink = sh(GW, `ubus call network.interface.${uplinkOf(GW).iface} status | jsonfilter -e '@.l3_device'`).trim();
  expect(qdisc(uplink), 'nothing is shaped at the start').not.toContain('cake');
});
test.afterEach(() => {
  if (!uplink) return;
  trySh(AP, 'killall -q curl; rm -f /tmp/hil.zero; true');
  restoreConfigs(GW, before);
  sh(GW, '/etc/init.d/sqm restart >/dev/null 2>&1; true', 60_000);
  expect(changedConfigs(before, configSnapshot(GW)), 'configuration as before').toEqual([]);
  expect(qdisc(uplink)).not.toContain('cake');
});

async function fill(page: Page, down: string, up: string, dev = uplink) {
  await openRoute(page, 'sqm');
  await row(page, 'Turn on SQM').locator('input[type=checkbox]').check({ force: true });
  await row(page, 'Measured download speed').locator('input').fill(down);
  await row(page, 'Measured upload speed').locator('input').fill(up);
  const adv = main(page).locator('details.adv').first();
  if ((await adv.getAttribute('open')) === null) await adv.locator('summary').click();
  await row(page, 'WAN interface').getByRole('combobox').selectOption(dev);
}
const apply = (page: Page) => main(page).getByRole('button', { name: 'Apply', exact: true }).click();
async function turnOn(page: Page, down: number, up: number, dev = uplink) {
  await fill(page, String(down), String(up), dev);
  await apply(page);
  await expect(said(page, 'SQM applied')).toBeVisible({ timeout: 180_000 });
  expect(await waitFor(() => qdisc(`ifb4${dev}`).includes(`bandwidth ${down}Mbit`), 60_000), qdisc(`ifb4${dev}`)).toBe(
    true
  );
  expect(qdisc(dev)).toContain(`bandwidth ${up}Mbit`);
}
/** Mbit/s of a download on R2, from its own address or the test device's. */
const pull = (bytes: number, from = ''): number =>
  (Number(
    sh(
      AP,
      `curl -s -m 60 ${from ? `--interface ${from} ` : ''}-o /dev/null -w '%{speed_download}' '${URL(bytes)}'; true`,
      90_000
    )
  ) *
    8) /
  1e6;
/** Median ping of a cable device to the internet in ms, over 25 pings. */
function ping(): number {
  const ms = [...sh(AP, 'ping -c 25 -W 2 1.1.1.1; true', 60_000).matchAll(/time=([\d.]+)/g)].map((m) => Number(m[1]));
  expect(ms.length, 'answers').toBeGreaterThan(20);
  return ms.sort((a, b) => a - b)[Math.floor(ms.length / 2)]!;
}
/** Four connections at once, for longer than the pings take. */
const load = (dir: 'down' | 'up') =>
  void sh(
    AP,
    dir === 'down'
      ? `for i in 1 2 3 4; do (curl -s -m 45 -o /dev/null '${URL(99_000_000)}' >/dev/null 2>&1 &); done; sleep 5`
      : `dd if=/dev/zero of=/tmp/hil.zero bs=1M count=40 2>/dev/null; for i in 1 2 3 4; do (curl -s -m 45 -o /dev/null --data-binary @/tmp/hil.zero https://speed.cloudflare.com/__up >/dev/null 2>&1 &); done; sleep 5`,
    40_000
  );
const quiet = () => void trySh(AP, 'killall -q curl; sleep 3; true');

test('@mutate @sqmmore SQM-01 Ping under full load, without and with SQM', async ({ page }) => {
  test.setTimeout(900_000);
  const idle = ping();
  const line = Math.max(pull(30_000_000), pull(30_000_000));
  load('down');
  const bloat = ping();
  quiet();
  console.log(`SQM-01 line ${line.toFixed(0)} Mbps; ping ${idle} ms, under load ${bloat} ms`);
  expect(bloat, 'without SQM a full line makes the ping rise').toBeGreaterThan(idle + 5);
  proof('SQM-01', 'without SQM the ping rises under full load (measured first)');

  const down = Math.max(5, Math.round(line * 0.5));
  const up = Math.max(5, Math.round(line * 0.3));
  await signIn(page, GW);
  await turnOn(page, down, up);
  expect(qdisc(uplink)).toContain('cake');
  proof('SQM-01', 'cake is on the uplink at the set rates in both directions');
  await expect(chip(page)).toHaveText('Active', { timeout: 30_000 });
  const shaped = pull(30_000_000);
  expect(shaped, `set to ${down}`).toBeLessThan(down);
  expect(shaped, 'and not far below it').toBeGreaterThan(down * 0.6);
  proof('SQM-01', 'the download stays below the set rate');
  load('down');
  const pd = ping();
  quiet();
  expect(pd - idle, `under full download ${pd} ms`).toBeLessThan(20);
  proof('SQM-01', 'with SQM ping rises less than 20 ms under full download');
  load('up');
  const pu = ping();
  quiet();
  expect(pu - idle, `under full upload ${pu} ms`).toBeLessThan(20);
  proof('SQM-01', 'with SQM ping rises less than 20 ms under full upload');
});

test('@mutate @sqmmore SQM-02 Flow offloading and SQM: named by Config Health, fixed there', async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page, GW);
  await turnOn(page, 20, 10);
  sh(
    GW,
    "uci set firewall.@defaults[0].flow_offloading='1'; uci commit firewall; /etc/init.d/firewall reload >/dev/null 2>&1"
  );
  expect(sh(GW, 'nft list ruleset | grep -c flowtable')).not.toBe('0');
  await openRoute(page, 'config-health');
  const rescan = main(page).getByRole('button', { name: /^Rescan/ });
  // Wait for the initial auto-scan (button reads "Scanning…") to settle before clicking Rescan (matches s2-config-rules).
  await expect(rescan).toBeEnabled({ timeout: 120_000 });
  await rescan.click();
  const title = 'Flow Offloading is bypassing Smart Queues';
  await expect(main(page)).toContainText(title, { timeout: 90_000 });
  await expect(main(page)).toContainText('silently disabling SQM');
  proof('SQM-02', 'flow offloading on: Config Health names it together with SQM');
  await main(page).getByRole('button', { name: 'Disable Flow Offloading', exact: true }).click();
  expect(await waitFor(() => trySh(GW, 'uci -q get firewall.@defaults[0].flow_offloading') !== '1', 90_000)).toBe(true);
  expect(
    await waitFor(() => sh(GW, 'nft list ruleset | grep -c flowtable; true') === '0', 60_000),
    'off in the kernel'
  ).toBe(true);
  expect(sh(GW, 'uci show sqm'), 'SQM stays on').toMatch(/\.enabled='1'/);
  proof('SQM-02', 'the fix turns one of them off');
  await expect(main(page)).not.toContainText(title, { timeout: 90_000 });
  await rescan.click();
  await expect(rescan).toBeEnabled({ timeout: 90_000 });
  await expect(main(page)).not.toContainText(title);
  proof('SQM-02', 'the finding goes');
  const mbps = pull(25_000_000);
  expect(mbps).toBeLessThan(20);
  expect(mbps).toBeGreaterThan(12);
  proof('SQM-02', 'after the fix a download is shaped to the set rate');
});

test('@mutate @sqmmore SQM-03 Speeds and overhead that make no sense are refused', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, GW);
  const nothing = async (what: string) => {
    expect(uciChanges(GW), what).toBe('');
    expect(changedConfigs(before, configSnapshot(GW)), what).toEqual([]);
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  };
  for (const [down, up] of [
    ['0', '10'],
    ['10', '0'],
    ['', '10'],
    ['10', '']
  ] as const) {
    await fill(page, down, up);
    await apply(page);
    await expect(said(page, 'Enter your download and upload speeds first')).toBeVisible();
    await nothing(`"${down}" / "${up}"`);
  }
  proof('SQM-03', '0 and empty: refused with a message while SQM is on, nothing written');
  await fill(page, '-5', '10');
  await apply(page);
  await expect(said(page, 'Enter your download and upload speeds first')).toBeVisible();
  await nothing('-5');
  await fill(page, '', '10');
  await row(page, 'Measured download speed').locator('input').pressSequentially('fast');
  await expect(row(page, 'Measured download speed').locator('input'), 'letters do not get in').toHaveValue('');
  await apply(page);
  await expect(said(page, 'Enter your download and upload speeds first')).toBeVisible();
  await nothing('text');
  proof('SQM-03', 'a negative number and text are refused, nothing written');

  await fill(page, '20', '10');
  await row(page, 'Link layer adaptation').getByRole('combobox').selectOption('ethernet');
  await row(page, 'Per-packet overhead').locator('input').fill('4x');
  await apply(page);
  await expect(said(page, 'Per-packet overhead must be a whole number')).toBeVisible();
  await nothing('4x');
  proof('SQM-03', 'overhead that is not a number is refused, not dropped');

  await fill(page, '0.5', '0.5');
  await row(page, 'Link layer adaptation').getByRole('combobox').selectOption('none');
  await apply(page);
  await expect(said(page, 'SQM applied')).toBeVisible({ timeout: 180_000 });
  expect(sh(GW, 'uci show sqm')).toMatch(/\.download='500'/);
  expect(sh(GW, 'uci show sqm')).toMatch(/\.upload='500'/);
  expect(await waitFor(() => qdisc(uplink).includes('bandwidth 500Kbit'), 30_000), qdisc(uplink)).toBe(true);
  await page.reload();
  await openRoute(page, 'sqm');
  await expect(row(page, 'Measured download speed').locator('input')).toHaveValue('0.5');
  proof('SQM-03', '0.5 Mbps is stored as 500 kbit');
});

test('@mutate @sqmmore SQM-03 A rate no router of this kind can shape: the page says so', async ({ page }) => {
  test.setTimeout(200_000);
  await signIn(page, GW);
  await fill(page, '9000', '9000');
  await apply(page);
  await expect(page.locator('.toast').first()).toBeVisible({ timeout: 180_000 });
  await expect(
    page
      .locator('.toast, .main .notice')
      .filter({ hasText: /too (fast|high)|processor|CPU|faster than/i })
      .first()
  ).toBeVisible({
    timeout: 10_000
  });
  proof('SQM-03', 'a rate above what the router can shape: the page says so');
});

test('@mutate @sqmmore SQM-04 Not shaping: the page does not say Active', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, GW);
  await turnOn(page, 20, 10);
  await expect(chip(page)).toHaveText('Active', { timeout: 30_000 });
  sh(GW, '/etc/init.d/sqm stop >/dev/null 2>&1', 60_000);
  expect(qdisc(uplink)).not.toContain('cake');
  await page.reload();
  await openRoute(page, 'sqm');
  await expect(chip(page)).toHaveText('Enabled (stopped)', { timeout: 30_000 });
  // A device that does not carry the internet, and one that is not there.
  for (const dev of ['lan4', 'hilnone0']) {
    sh(
      GW,
      `uci set sqm.@queue[0].enabled=1; uci set sqm.@queue[0].interface=${dev}; uci commit sqm; /etc/init.d/sqm restart >/dev/null 2>&1`,
      60_000
    );
    const shaping = qdisc(uplink).includes('cake');
    expect(shaping, 'the internet line is not shaped').toBe(false);
    await page.reload();
    await openRoute(page, 'sqm');
    await expect(row(page, 'Turn on SQM').locator('input[type=checkbox]')).toBeChecked({ timeout: 30_000 });
    await expect(chip(page), `on ${dev}`).not.toHaveText('Active');
  }
  proof('SQM-04', 'never shown as Active while nothing is shaped');
});

test('@mutate @sqmmore SQM-04 The internet moves to another device: SQM follows, or the page warns', async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await turnOn(page, 20, 10);
  try {
    await openLine();
    ispDhcp();
    sh(
      GW,
      `uci set network.wan.device='${LINE}'; uci set network.wan.proto='dhcp'; uci commit network; ubus call network reload; ifup wan`
    );
    await wanOnline(PUBLIC_NET);
    const follows = await waitFor(() => qdisc(LINE).includes('cake'), 30_000);
    if (!follows) {
      await page.reload();
      await openRoute(page, 'sqm');
      await expect(chip(page)).not.toHaveText('Active', { timeout: 30_000 });
      await expect(main(page).locator('.notice'), 'the shaped device no longer carries the internet').toContainText(
        LINE
      );
    }
    proof('SQM-04', 'the internet moves to another device (R2 as the provider): SQM follows or the page warns');
  } finally {
    await closeLine();
  }
});

test('@mutate @sqmmore SQM-04 A PPPoE line is shaped on pppoe-wan', async ({ page }) => {
  test.setTimeout(900_000);
  const packages = packageState(AP);
  try {
    addPackage(AP, 'rp-pppoe-server');
    sh(AP, '/etc/init.d/pppoe-server stop; /etc/init.d/pppoe-server disable; true');
    await openLine();
    ispPppoe('hil-user', 'hil-pass-4471');
    sh(
      GW,
      `uci batch <<'EOF'
set network.wan.device='${LINE}'
set network.wan.proto='pppoe'
set network.wan.username='hil-user'
set network.wan.password='hil-pass-4471'
commit network
EOF
ubus call network reload; ifup wan`
    );
    await wanOnline(PUBLIC_NET, 120_000);
    await signIn(page, GW);
    await openRoute(page, 'sqm');
    await row(page, 'Turn on SQM').locator('input[type=checkbox]').check({ force: true });
    const pick = row(page, 'WAN interface').getByRole('combobox');
    await main(page).locator('details.adv summary').first().click();
    await expect(pick.locator('option', { hasText: 'pppoe-wan (WAN)' }), 'named as the internet line').toHaveCount(1);
    await turnOn(page, 20, 10, 'pppoe-wan');
    expect(pull(15_000_000), 'a device behind it is held').toBeLessThan(20);
    proof('SQM-04', 'PPPoE line: cake is on pppoe-wan');
  } finally {
    trySh(GW, '/etc/init.d/sqm stop >/dev/null 2>&1; true', 60_000);
    await closeLine();
    pppoeSecretsBack();
    dropPackages(packages, ['rp-pppoe-server']);
  }
});

test("@mutate @sqmmore SQM-05 A device's own limit next to SQM", async ({ page }) => {
  test.setTimeout(900_000);
  const MAC = '02:48:17:00:00:05';
  const dev = await joinLan(MAC);
  try {
    // bwSaveCheck() requires a static DHCP reservation for any download limit (C-66, SQM-05).
    sh(
      GW,
      `s=$(uci add dhcp host); uci set dhcp.$s.name=hil_sqm05; uci add_list dhcp.$s.mac='${MAC}'; uci set dhcp.$s.ip='${dev.ip}'; uci commit dhcp; /etc/init.d/dnsmasq reload; sleep 3`
    );
    await signIn(page, GW);
    await turnOn(page, 20, 10);
    const limit = async (down: string) => {
      const line = main(page).locator('tr').filter({ hasText: dev.ip });
      await expect(async () => {
        await openRoute(page, 'devices');
        await page.reload();
        await expect(line).toHaveCount(1, { timeout: 20_000 });
      }).toPass({ timeout: 120_000 });
      await line
        .locator('td')
        .first()
        .click({ position: { x: 12, y: 12 } });
      const panel = page.getByRole('dialog', { name: 'Device details' });
      const on = panel.getByLabel('Enable bandwidth limit');
      await expect(on).toBeAttached({ timeout: 30_000 });
      if (!(await on.isChecked())) await on.locator('xpath=..').click();
      await panel.locator('#dr-bw-down').fill(down);
      await panel.locator('#dr-bw-up').fill(down);
      const save = panel
        .locator('#dr-bw-up')
        .locator('xpath=ancestor::div[contains(@class,"panel-b")]')
        .getByRole('button', { name: 'Save' });
      await save.click();
      await expect(save).toBeDisabled({ timeout: 90_000 });
      expect(
        await waitFor(() => new RegExp(`${MAC}.*limit rate`, 'i').test(sh(GW, 'nft list table inet flux')), 30_000)
      ).toBe(true);
      await page.keyboard.press('Escape');
    };
    await limit('6');
    const low = pull(12_000_000, dev.ip);
    expect(low, 'limited to 6').toBeLessThan(6.6);
    expect(low, 'it does not stall').toBeGreaterThan(3);
    proof('SQM-05', 'a device limited below the SQM rate gets its own limit');
    expect(qdisc(`ifb4${uplink}`), 'SQM stays').toContain('bandwidth 20Mbit');
    await limit('60');
    const high = pull(25_000_000, dev.ip);
    expect(high, 'SQM holds it at 20').toBeLessThan(20.5);
    expect(high).toBeGreaterThan(8);
    proof('SQM-05', 'a device limited above the SQM rate gets the SQM rate');
    await turnOn(page, 15, 10);
    expect(sh(GW, 'nft list table inet flux'), 'the limit of the device stays').toMatch(
      new RegExp(`${MAC}.*limit rate`, 'i')
    );
    expect(pull(15_000_000, dev.ip)).toBeLessThan(15.5);
    proof('SQM-05', 'both stay in place when one of them is changed');
    const done = sh(
      AP,
      `curl -s -m 90 --interface ${dev.ip} -o /dev/null -w '%{size_download} %{http_code}' '${URL(40_000_000)}'; true`,
      100_000
    );
    expect(done).toBe('40000000 200');
    proof('SQM-05', 'no stall: a download ends');
  } finally {
    await dev.stop();
    dropLease(GW, MAC);
  }
});
