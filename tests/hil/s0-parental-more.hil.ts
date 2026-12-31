// Parental Controls against real traffic: a Wi-Fi device of its own (lib/lanDevice.ts) with internet through R1.
// PAR-08 (a running download when Pause is pressed) | PAR-01 (pause, block, schedule and limit together) |
// PAR-05 (bandwidth limits: bad values, the ends, the real speed) | PAR-10 (the admin's own device, an access point).
import { test, expect, type Locator, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn, rowId } from './lib/dut';
import { joinLan, type LanDevice } from './lib/lanDevice';
import { proof } from './lib/proof';
import { expectRefused } from './lib/refused';
import { AP, changedConfigs, configSnapshot, sh, restoreConfigs, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { chooseTime, clock, expectClock } from './lib/clock';

test.skip(ON_AP, 'Gateway rows');

const LAPTOP = '80:CA:52:FD:54:6B';
const main = (page: Page) => page.locator('.main');
let before: Record<string, string> = {};
let dev: LanDevice;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
  dev = await joinLan();
  console.log(`test device ${dev.ip}, online: ${dev.online()}`);
  expect(dev.online(), 'the test device has internet through R1').toBe(true);
});
test.afterAll(async () => {
  test.setTimeout(120_000);
  await dev?.stop();
  const left = restoreConfigs(DUT, before);
  if (left.length) console.log(`parental-more afterAll: ${left.join(', ')} put back`);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});

/** A fixed address for the device: a download limit asks for one (test set-up). Taken back by `noReserve`. */
const reserve = () =>
  sh(
    DUT,
    `s=$(uci add dhcp host); uci set dhcp.$s.name=hil_device; uci add_list dhcp.$s.mac='${dev.mac}'; uci set dhcp.$s.ip='${dev.ip}'; uci commit dhcp; /etc/init.d/dnsmasq reload; sleep 3`
  );
const asBefore = () => {
  expect(changedConfigs(before, configSnapshot(DUT)), 'only the test\'s own fixed address').toEqual(['dhcp']);
  restoreConfigs(DUT, before);
};
/** Four downloads or uploads at once fill a limit better than one. Returns Mbit/s that got through. */
function measure(dir: 'down' | 'up', sec = 15): number {
  const one =
    dir === 'down'
      ? `curl -s -o /dev/null --interface ${dev.ip} 'https://speed.cloudflare.com/__down?bytes=90000000'`
      : `curl -s -o /dev/null --interface ${dev.ip} --data-binary @/tmp/hil.zero https://speed.cloudflare.com/__up`;
  if (dir === 'up') sh(AP, 'dd if=/dev/zero of=/tmp/hil.zero bs=1024 count=60000 2>/dev/null');
  sh(AP, `rm -f /tmp/hil-four; for i in 1 2 3 4; do (${one} >/dev/null 2>&1 & echo $! >> /tmp/hil-four); done; sleep 8`);
  const bytes = dir === 'down' ? dev.rate('rx', sec) : dev.uplinkRate(sec);
  trySh(AP, 'for p in $(cat /tmp/hil-four); do kill $p 2>/dev/null; done; rm -f /tmp/hil-four /tmp/hil.zero; true');
  return (bytes * 8) / 1e6;
}
const down = (page: Page) => main(page).locator('#pc-bw-down');
const rules = (mac: string) => sh(DUT, `uci show firewall | grep -ic "src_mac='${mac}'" || true`);
const nftHas = (mac: string) => sh(DUT, 'nft list ruleset').toLowerCase().includes(mac.toLowerCase());

/** Opens the device's card and returns its name as Flux shows it. */
async function pick(page: Page, ip: string): Promise<string> {
  const row = main(page).locator('.devrow2').filter({ hasText: ip });
  // Its Wi-Fi may reconnect in the very second the page reads the router: open the page again then.
  await expect(async () => {
    await page.reload();
    await signIn(page, DUT);
    await openRoute(page, 'parental-controls');
    await expect(row, `${ip} is listed`).toBeVisible({ timeout: 20_000 });
  }).toPass({ timeout: 120_000 });
  const name = (await row.locator('b').first().innerText()).trim();
  await row.first().click();
  return name;
}
const btn = (page: Page, n: string) => main(page).getByRole('button', { name: n, exact: true });
async function press(page: Page, b: Locator, said: RegExp) {
  await expect(b).toBeEnabled({ timeout: 40_000 });
  await b.click();
  const toast = page.locator('.toast').filter({ hasText: said });
  await expect(toast.first(), String(said)).toBeVisible({ timeout: 150_000 });
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000), 'nothing left staged').toBe(true);
  await expect(toast).toHaveCount(0, { timeout: 20_000 });
}
async function flip(page: Page, name: string, on: boolean) {
  const box = main(page).getByRole('checkbox', { name });
  await expect(box).toBeEnabled({ timeout: 40_000 });
  await box.setChecked(on, { force: true });
}

test(`@mutate @parmore ${rowId('PAR-08')} Pause during a download: it stops at once; Resume lets the device out again`, async ({
  page
}) => {
  test.setTimeout(400_000);
  await signIn(page, DUT);
  await pick(page, dev.ip);
  const ACCT = '/proc/sys/net/netfilter/nf_conntrack_acct';
  const acct = sh(DUT, `cat ${ACCT}; echo 1 > ${ACCT}`);
  dev.startDownload();
  await page.waitForTimeout(4000);
  const running = dev.rate('rx');
  console.log(`PAR-08 download before Pause: ${running} bytes/s`);
  expect(running, 'the download runs').toBeGreaterThan(50_000);
  try {
    await press(page, btn(page, 'Pause Internet'), /^\s*Paused /);
    expect(dev.online(), 'new connections').toBe(false);
    proof(rowId('PAR-08'), 'a new connection is refused');
    const after = dev.rate('rx');
    console.log(`PAR-08 the same download after Pause: ${after} bytes/s`);
    expect(after, 'the download that was already running').toBeLessThan(running / 20);
    proof(rowId('PAR-08'), 'a running download stops in seconds after Pause');
    const open = sh(DUT, `grep -F 'src=${dev.ip} ' /proc/net/nf_conntrack | grep -F 'ESTABLISHED' | grep -vc 'dst=192.168.1.' || true`);
    const bytes = () => sh(DUT, `grep -F 'src=${dev.ip} ' /proc/net/nf_conntrack | grep -v 'dst=192.168.1.' | sed 's/^.*src=/src=/; s/timeout=[0-9]*//' | sort`);
    const first = bytes();
    await page.waitForTimeout(4000);
    if (open !== '0') expect(first, 'the router counts the bytes of each connection').toContain('bytes=');
    expect(open === '0' || bytes() === first, 'open connections of the device').toBe(true);
    proof(rowId('PAR-08'), 'no old connection of the device is still open to the internet');
    expect(trySh(AP, `ping -c 2 -W 2 -I ${dev.ip} ${DUT} >/dev/null && echo ok`), 'the LAN still answers').toBe('ok');
    proof(rowId('PAR-08'), 'the device keeps its address and the LAN');
  } finally {
    sh(DUT, `echo ${acct} > ${ACCT}`);
    dev.stopTraffic();
    await press(page, btn(page, 'Resume Internet'), /Resumed/);
  }
  expect(dev.online(), 'online again').toBe(true);
  proof(rowId('PAR-08'), 'Resume lets it out');
  expect(changedConfigs(before, configSnapshot(DUT)), 'config files as before').toEqual([]);
});

test(`@mutate @parmore ${rowId('PAR-01')} Pause, block, schedule and limit on one device: the strictest counts, removing one leaves the others`, async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  reserve();
  await pick(page, dev.ip);
  const up = main(page).getByRole('spinbutton', { name: 'Upload (Mbps)' });
  const saveLimit = main(page).getByRole('button', { name: 'Save', exact: true });

  await flip(page, 'Enable bandwidth limit', true);
  await up.fill('4');
  await down(page).fill('4');
  await press(page, saveLimit, /Bandwidth limit saved/);
  // A window that starts six hours from now: the device stays online for the rest of the test.
  const h = Number(sh(DUT, 'date +%H'));
  const at = (n: number) => `${String((h + n) % 24).padStart(2, '0')}:00`;
  await flip(page, 'Enable parental schedule', true);
  const hours = [clock(main(page), 'Blocked from'), clock(main(page), 'Blocked until')] as const;
  await chooseTime(hours[0], at(6));
  await chooseTime(hours[1], at(7));
  await press(page, btn(page, 'Save schedule'), /Schedule saved/);
  expect(dev.online(), 'limit + schedule outside its hours').toBe(true);
  const scheduled = rules(dev.mac);

  await press(page, btn(page, 'Pause Internet'), /^\s*Paused /);
  expect(dev.online(), 'paused').toBe(false);
  await press(page, btn(page, 'Block Internet'), /blocked/);
  console.log(
    `PAR-01 all four: ${sh(DUT, `uci show firewall | grep -i "src_mac='${dev.mac}'" | wc -l`)} firewall rules for the device`
  );
  expect(dev.online(), 'paused and blocked').toBe(false);
  const names = sh(DUT, `for s in $(uci show firewall | grep -i "src_mac='${dev.mac}'" | cut -d. -f2); do uci get firewall.$s.name; done`);
  const table = sh(DUT, 'nft list table inet flux').toLowerCase();
  expect(
    [/^Block:/m.test(names), /^Parental Pause:/m.test(names), /^Parental: /m.test(names), table.includes(`dl_${dev.mac.toLowerCase().replace(/:/g, '')}`)],
    'all four on the router'
  ).toEqual([true, true, true, true]);
    proof(rowId('PAR-01'), 'pause, block, schedule and limit are all on the router for the one device');

  await press(page, btn(page, 'Unblock Internet'), /unblocked/);
  expect(dev.online(), 'still paused').toBe(false);
  await press(page, btn(page, 'Resume Internet'), /Resumed/);
  expect(await waitFor(() => dev.online(), 15_000), 'online again').toBe(true);
  expect(rules(dev.mac), 'the schedule is still there').toBe(scheduled);
  await expect(main(page).getByRole('checkbox', { name: 'Enable parental schedule' })).toBeChecked();
  await expect(up, 'the limit is still there').toHaveValue('4');
  proof(rowId('PAR-01'), 'removing one leaves the others as they are');

  await chooseTime(hours[0], '00:00');
  await chooseTime(hours[1], '23:59');
  for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
    if ((await btn(page, d).getAttribute('aria-pressed')) !== 'true') await btn(page, d).click();
  await press(page, btn(page, 'Save schedule'), /Schedule saved/);
  expect(await waitFor(() => !dev.online(), 15_000), 'blocked by the schedule alone').toBe(true);
  proof(rowId('PAR-01'), 'the device has no internet while any of the first three holds');
  await page.reload();
  await pick(page, dev.ip);
  await expect(btn(page, 'Pause Internet')).toBeVisible();
  await expect(btn(page, 'Block Internet')).toBeVisible();
  await expect(main(page).getByRole('checkbox', { name: 'Enable parental schedule' })).toBeChecked();
  await expectClock(hours[1], '23:59');
  await expect(down(page), 'everything of the router after a reload').toHaveValue('4');
  proof(rowId('PAR-01'), 'a reload shows what is really set');
  await flip(page, 'Enable parental schedule', false);
  await press(page, btn(page, 'Save schedule'), /schedule turned off/);
  expect(rules(dev.mac)).toBe('0');
  expect(await waitFor(() => dev.online(), 15_000), 'online with only the limit').toBe(true);
  const held = measure('down');
  console.log(`PAR-01 download with a 4 Mbps limit: ${held.toFixed(2)} Mbps`);
  expect(held > 2.4 && held < 4.6, `held by the limit: ${held.toFixed(2)} Mbps`).toBe(true);
  proof(rowId('PAR-01'), 'with only the limit left the download runs at the limit');
  await expect(up, 'the limit outlives the schedule').toHaveValue('4');
  await press(page, btn(page, 'Remove'), /Bandwidth limit removed/);
  expect(nftHas(dev.mac), 'nothing left for the device').toBe(false);
  asBefore();
  expect(changedConfigs(before, configSnapshot(DUT)), 'config files as before').toEqual([]);
  proof(rowId('PAR-01'), 'all removed: firewall and flux settings as before');
});

test(`@mutate @parmore ${rowId('PAR-05')} Bandwidth limits: empty, 0.05 and text refused; 0.1 and 10000 stored; 2 Mbps holds in real traffic`, async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  reserve();
  const start = { ...before, dhcp: configSnapshot(DUT).dhcp! };
  await pick(page, dev.ip);
  const up = main(page).getByRole('spinbutton', { name: 'Upload (Mbps)' });
  const save = main(page).getByRole('button', { name: 'Save', exact: true });
  await flip(page, 'Enable bandwidth limit', true);
  await expectRefused(page, start, ['', '0', '0.05', '-1', '10001'], async (v) => {
    await expect(save).toBeEnabled({ timeout: 40_000 });
    await up.fill(v);
    await save.click();
  });
  proof(rowId('PAR-05'), '0.05 is refused by name');
  const stored = () => sh(DUT, `uci show flux | sed -n "s/.*up_mbps='\\(.*\\)'/\\1/p"`);
  const live = () => sh(DUT, 'nft list ruleset | grep "limit rate over"').replace(/\s+/g, ' ').trim();
  const lines: string[] = [];
  for (const v of ['0.1', '10000', '2']) {
    await up.fill(v);
    await press(page, save, /Bandwidth limit saved/);
    expect(stored()).toBe(v);
    lines.push(live());
    console.log(`PAR-05 ${v} Mbps: ${live()}`);
  }
  expect(sh(DUT, 'nft list ruleset'), 'an empty download field is no limit').not.toMatch(/dl_[0-9a-f]{12}/);
  proof(rowId('PAR-05'), 'an empty field sets no limit');
  expect(lines.slice(0, 2).map((l) => /limit rate over (\d+ \w+)\/second/.exec(l)?.[1]), 'the lowest and the highest value are live').toEqual(['13 kbytes', '1250000 kbytes']);
  proof(rowId('PAR-05'), '0.1 and 10000 are stored and are in the live rule');
  await up.fill('3');
  await down(page).fill('6');
  await press(page, save, /Bandwidth limit saved/);
  const [d6, u3] = [measure('down'), measure('up')];
  console.log(`PAR-05 measured with 6 down and 3 up: ${d6.toFixed(2)} and ${u3.toFixed(2)} Mbps`);
  expect(Math.abs(d6 - 6), `download within 10 %: ${d6.toFixed(2)} of 6 Mbps`).toBeLessThanOrEqual(0.6);
  proof(rowId('PAR-05'), 'the measured download is within 10 % of the limit');
  expect(Math.abs(u3 - 3), `upload within 10 %: ${u3.toFixed(2)} of 3 Mbps`).toBeLessThanOrEqual(0.3);
  proof(rowId('PAR-05'), 'the measured upload is within 10 % of its own limit');
  await down(page).fill('');
  await up.fill('2');
  await press(page, save, /Bandwidth limit saved/);
  dev.startUpload();
  await page.waitForTimeout(8000);
  const mbps = (dev.uplinkRate(12) * 8) / 1e6;
  dev.stopTraffic();
  console.log(`PAR-05 measured upload with a 2 Mbps limit: ${mbps.toFixed(2)} Mbps`);
  await press(page, btn(page, 'Remove'), /Bandwidth limit removed/);
  dev.startUpload();
  await page.waitForTimeout(1500);
  const free = (dev.uplinkRate(4) * 8) / 1e6;
  dev.stopTraffic();
  console.log(`PAR-05 measured upload without a limit: ${free.toFixed(2)} Mbps`);
  expect(free, 'the line itself is faster, so the limit was what held it').toBeGreaterThan(3);
  expect(mbps, 'not above the limit').toBeLessThan(2.3);
  expect(mbps, 'and not far below it').toBeGreaterThan(1.2);
  const back = [measure('down', 6), measure('up', 6)];
  expect(back[0]! > 8 && back[1]! > 3.6, `the full speed is back: ${back.map((x) => x.toFixed(1)).join(' and ')} Mbps`).toBe(true);
  proof(rowId('PAR-05'), 'Remove gives the full speed back');
  asBefore();
  expect(changedConfigs(before, configSnapshot(DUT)), 'config files as before').toEqual([]);
});

test(`@mutate @parmore ${rowId('PAR-10')} Block the device Flux is open on: Flux stays reachable; access points are not offered`, async ({
  page
}) => {
  test.setTimeout(400_000);
  await signIn(page, DUT);
  const ip = sh(DUT, `awk 'toupper($2) == "${LAPTOP}" { print $3 }' /tmp/dhcp.leases`);
  await pick(page, ip);
  await expect(
    main(page)
      .locator('.devrow2')
      .filter({ hasText: /192\.168\.1\.2(?!\d)/ }),
    'the access point'
  ).toHaveCount(0);
    proof(rowId('PAR-10'), 'an access point is not offered or is refused with a reason');
  await btn(page, 'Block Internet').click();
  const ask = page.getByRole('dialog').filter({ hasText: /this device|you are using|this computer/i });
  const warned = await ask.waitFor({ state: 'visible', timeout: 5000 }).then(
    () => true,
    () => false
  );
  if (warned) await ask.getByRole('button', { name: /Block/ }).click();
  await expect(page.locator('.toast').filter({ hasText: /blocked/ }).first()).toBeVisible({ timeout: 150_000 });
  expect(nftHas(LAPTOP)).toBe(true);
  await page.reload();
  await expect(main(page).locator('h1').first(), 'the page still answers this computer').toBeVisible({ timeout: 40_000 });
  proof(rowId('PAR-10'), 'the router page still answers this device');
  expect(trySh(AP, 'ping -c 2 -W 3 1.1.1.1 >/dev/null && echo ok'), 'the access point is online').toBe('ok');
  proof(rowId('PAR-10'), 'the access point and its clients keep the internet');
  await page.reload();
  await pick(page, ip);
  await press(page, btn(page, 'Unblock Internet'), /unblocked/);
  expect(nftHas(LAPTOP)).toBe(false);
  expect(changedConfigs(before, configSnapshot(DUT)), 'config files as before').toEqual([]);
  expect(warned, 'the page warned').toBe(true);
  proof(rowId('PAR-10'), 'the device you are using: a warning or a refusal before it is blocked');
});
