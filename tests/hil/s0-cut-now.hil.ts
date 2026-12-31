// HW-75: Pause, Block and Schedule end what is already running, at once and in both directions, on the real router.
// The device is R2's 2.4 GHz radio as a client of R1 (lib/lanDevice.ts) with a download that started before.
// PAR-11 (Block from the device panel) | PAR-12 (Pause with flow offloading on) | PAR-13 (a schedule begins during a
// download, without and with offloading) | PAR-14 (a person's pause) | DEV-13 (typing while the panel saves).
import { test, expect, type Locator, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn, rowId } from './lib/dut';
import { joinLan, type LanDevice } from './lib/lanDevice';
import { proof } from './lib/proof';
import { AP, changedConfigs, configSnapshot, restoreConfigs, sh, shIn, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, pickTab, signIn } from './lib/ui';
import { chooseTime, clock } from './lib/clock';

test.skip(ON_AP, 'Gateway rows');

const main = (page: Page) => page.locator('.main');
let before: Record<string, string> = {};
let cron0 = '';
let dev: LanDevice;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
  cron0 = sh(DUT, 'cat /etc/crontabs/root');
  dev = await joinLan();
  expect(dev.online(), 'the test device has internet through R1').toBe(true);
});
test.afterEach(async () => {
  dev?.stopTraffic();
  trySh(AP, '[ -e /tmp/hil-sample.pid ] && kill $(cat /tmp/hil-sample.pid); rm -f /tmp/hil-sample*; true');
  const left = restoreConfigs(DUT, before);
  if (left.length) console.log(`cut-now: ${left.join(', ')} put back`);
  if (sh(DUT, 'cat /etc/crontabs/root') !== cron0) {
    console.log('cut-now: crontab put back');
    shIn(
      DUT,
      'cat > /tmp/hil.cron && [ -s /tmp/hil.cron ] && cat /tmp/hil.cron > /etc/crontabs/root; rm -f /tmp/hil.cron; /etc/init.d/cron restart',
      `${cron0}\n`
    );
  }
});
test.afterAll(async () => {
  test.setTimeout(120_000);
  await dev?.stop();
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});

/** Bytes received by the device, once a second with the router clock, until read. */
function startSamples() {
  sh(
    AP,
    `rm -f /tmp/hil-sample.txt; ( while :; do echo "$(date +%s) $(cat /sys/class/net/hilsta/statistics/rx_bytes)"; sleep 1; done > /tmp/hil-sample.txt 2>/dev/null & echo $! > /tmp/hil-sample.pid ) >/dev/null 2>&1`
  );
}
/** KB received in each second, as [router time, KB]. */
const perSecond = () => {
  const rows = sh(AP, 'cat /tmp/hil-sample.txt')
    .split('\n')
    .map((l) => l.split(' ').map(Number) as [number, number]);
  return rows.slice(1).map((r, i) => [r[0], Math.round((r[1] - rows[i]![1]) / 1024)] as [number, number]);
};
/** The second in which the last real traffic arrived (more than 20 KB in that second); 0 = none seen. */
const lastTraffic = () => perSecond().reduce((last, [t, kb]) => (kb > 20 ? t : last), 0);
const now = (host = AP) => Number(sh(host, 'date +%s'));

async function download() {
  dev.startDownload();
  await new Promise((r) => setTimeout(r, 4000));
  const rate = dev.rate('rx', 3);
  expect(rate, 'the download runs').toBeGreaterThan(50_000);
  return rate;
}
async function press(page: Page, b: Locator, said: RegExp) {
  await expect(b).toBeEnabled({ timeout: 40_000 });
  await b.click();
  await expect(page.locator('.toast').filter({ hasText: said }).first()).toBeVisible({ timeout: 150_000 });
}
/** Offloading on R1 (test set-up, not a Flux change); afterEach puts the file back. */
function offload(on: boolean) {
  sh(
    DUT,
    `uci set firewall.@defaults[0].flow_offloading='${on ? 1 : 0}'; uci commit firewall; /etc/init.d/firewall reload 2>/dev/null; sleep 2`,
    30_000
  );
  expect(sh(DUT, 'nft list flowtables | grep -c "flowtable ft" || true')).toBe(on ? '1' : '0');
}
const offloaded = () => Number(sh(DUT, `grep -F 'src=${dev.ip} ' /proc/net/nf_conntrack | grep -c OFFLOAD || true`));

/** Opens a page until it lists the device (its Wi-Fi may reconnect in the very second the page reads the router). */
async function listed(page: Page, route: string, rows: string): Promise<Locator> {
  const row = main(page).locator(rows).filter({ hasText: dev.ip }).first();
  await expect(async () => {
    await page.reload();
    await signIn(page, DUT);
    await openRoute(page, route);
    await expect(row, `${dev.ip} is listed`).toBeVisible({ timeout: 20_000 });
  }).toPass({ timeout: 120_000 });
  return row;
}

async function openPanel(page: Page) {
  const row = await listed(page, 'devices', 'tr');
  await row
    .locator('td')
    .first()
    .click({ position: { x: 12, y: 12 } }); // the name cell; the middle holds "Reserve <ip>"
  const panel = page.getByRole('dialog', { name: 'Device details' });
  await expect(panel.locator('#dr-name')).toBeVisible({ timeout: 30_000 });
  return panel;
}

/** Presses `stop` during a download and checks that everything ends; then `go` lets the device out again. */
async function cutsAtOnce(page: Page, what: string, stop: [Locator, RegExp], go: [Locator, RegExp]) {
  startSamples();
  await page.waitForTimeout(3500);
  const t0 = now();
  await press(page, ...stop);
  const said = now();
  const after = dev.rate('rx', 5);
  const last = lastTraffic();
  const log = perSecond().map(([t, kb]) => `${t - t0}s:${kb}`);
  console.log(`${what}: KB per second around the click: ${log.join(' ')}`);
  expect(last, 'the download was still running at the click').toBeGreaterThanOrEqual(t0 - 1);
  console.log(
    `${what}: Flux said it ${said - t0} s after the click; last traffic ${last - t0} s after it; ${after} bytes/s left`
  );
  expect(after, 'the running download').toBeLessThan(10_000); // broadcasts and beacons remain (2 to 4 KB/s); the download is 300 KB/s
  expect(last, 'stopped by the time Flux says so').toBeLessThanOrEqual(said + 1);
  expect(last - t0, 'and soon after the click').toBeLessThanOrEqual(5);
  expect(dev.online(), 'new connections').toBe(false);
  expect(trySh(AP, `ping -c 2 -W 2 -I ${dev.ip} ${DUT} >/dev/null && echo ok`), 'the LAN still works').toBe('ok');
  dev.stopTraffic();
  await press(page, ...go);
  expect(await waitFor(() => dev.online(), 20_000), 'online again').toBe(true);
}

test(`@mutate @cutnow ${rowId('PAR-11')} Block and Pause in the device panel during a download: everything stops at once; Unblock and Resume let it out`, async ({
  page
}) => {
  test.setTimeout(600_000);
  await signIn(page, DUT);
  const panel = await openPanel(page);
  const b = (n: string) => panel.getByRole('button', { name: n, exact: true });
  await download();
  await cutsAtOnce(page, 'PAR-11 Block', [b('Block Internet'), / blocked/], [b('Unblock Internet'), /unblocked/]);
  proof(rowId('PAR-11'), 'Block Internet stops a running download when Flux says so');
  await download();
  await cutsAtOnce(page, 'PAR-11 Pause', [b('Pause Internet'), /Paused /], [b('Resume Internet'), /Resumed/]);
  proof(rowId('PAR-11'), 'Pause Internet does the same');
  proof(rowId('PAR-11'), 'new connections are refused');
  proof(rowId('PAR-11'), 'the device still reaches the LAN');
  proof(rowId('PAR-11'), 'Unblock and Resume let it out');
  expect(await waitFor(() => changedConfigs(before, configSnapshot(DUT)).length === 0, 20_000), 'files as before').toBe(
    true
  );
});

test(`@mutate @cutnow ${rowId('PAR-12')} Pause with flow offloading on: the offloaded download stops too`, async ({
  page
}) => {
  test.setTimeout(600_000);
  offload(true);
  await signIn(page, DUT);
  const panel = await openPanel(page);
  const b = (n: string) => panel.getByRole('button', { name: n, exact: true });
  await download();
  console.log(`PAR-12 offloaded connections of the device: ${offloaded()}`);
  expect(offloaded(), 'the download really is offloaded').toBeGreaterThan(0);
  await cutsAtOnce(page, 'PAR-12 Pause', [b('Pause Internet'), /Paused /], [b('Resume Internet'), /Resumed/]);
  proof(rowId('PAR-12'), 'an offloaded download stops at Pause Internet');
  proof(rowId('PAR-12'), 'new connections are refused');
  expect(sh(DUT, 'nft list flowtables | grep -c "flowtable ft" || true'), 'offloading is still on').toBe('1');
  proof(rowId('PAR-12'), 'offloading is still on');
  proof(rowId('PAR-12'), 'Resume lets it out');
});

for (const off of [false, true]) {
  test(`@mutate @cutnow ${rowId('PAR-13')} A schedule begins during a download, offloading ${off ? 'on' : 'off'}: it stops in that minute and is out again after it`, async ({
    page
  }) => {
    test.setTimeout(900_000);
    if (off) offload(true);
    await signIn(page, DUT);
    await (await listed(page, 'parental-controls', '.devrow2')).click();
    const box = main(page).getByRole('checkbox', { name: 'Enable parental schedule' });
    await expect(box).toBeEnabled({ timeout: 40_000 });
    await box.setChecked(true, { force: true });
    const start = Math.ceil((now(DUT) + 75) / 60) * 60;
    const hhmm = (t: number) => sh(DUT, `date -d @${t} +%H:%M`);
    const hours = [clock(main(page), 'Blocked from'), clock(main(page), 'Blocked until')] as const;
    await chooseTime(hours[0], hhmm(start));
    await chooseTime(hours[1], hhmm(start + 120));
    // Every day, so the test does not depend on the weekday it runs on.
    for (const d of await main(page)
      .locator('button[aria-pressed]')
      .filter({ hasText: /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/ })
      .all())
      if ((await d.getAttribute('aria-pressed')) === 'false') await d.click();
    await press(page, main(page).getByRole('button', { name: 'Save schedule', exact: true }), /Schedule saved/);
    expect(sh(DUT, 'cat /etc/crontabs/root'), 'the watcher runs').toContain('* * * * * /usr/libexec/flux/tz-watch');
    await download();
    if (off) expect(offloaded(), 'the download really is offloaded').toBeGreaterThan(0);
    startSamples();
    const skew = now(AP) - now(DUT);
    expect(now(DUT), 'the download runs before the schedule starts').toBeLessThan(start);
    while (now(DUT) < start + 20) await page.waitForTimeout(2000);
    const last = lastTraffic() - skew;
    console.log(
      `PAR-13 offloading ${off ? 'on' : 'off'}: start ${hhmm(start)}, last traffic ${last - start} s after it`
    );
    expect(last - start, 'ran until the schedule began').toBeGreaterThanOrEqual(-3);
    expect(last - start, 'stopped as it began').toBeLessThanOrEqual(6);
    proof(rowId('PAR-13'), off ? 'the same with offloading on' : 'the running download stops in the minute the schedule begins');
    expect(dev.online(), 'blocked in its hours').toBe(false);
    proof(rowId('PAR-13'), 'a new connection inside the hours is refused');
    dev.stopTraffic();
    while (now(DUT) < start + 125) await page.waitForTimeout(4000);
    expect(await waitFor(() => dev.online(), 70_000), 'online after its hours').toBe(true);
    proof(rowId('PAR-13'), 'the device is out again after its hours');
    await expect(box).toBeEnabled({ timeout: 40_000 });
    await box.setChecked(false, { force: true });
    await press(page, main(page).getByRole('button', { name: 'Save schedule', exact: true }), /schedule turned off/);
    expect(sh(DUT, 'cat /etc/crontabs/root'), 'crontab as before').toBe(cron0);
  });
}

async function addPerson(page: Page) {
  await signIn(page, DUT);
  await openRoute(page, 'parental-controls');
  await pickTab(main(page), 'People').click();
  await main(page)
    .getByRole('button', { name: /Add person/ })
    .first()
    .click();
  await main(page).getByPlaceholder('e.g. Maya').fill('Hil Person');
  await main(page)
    .locator('label')
    .filter({ hasText: new RegExp(dev.mac, 'i') })
    .first()
    .click();
  await main(page).getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(main(page).getByText('Hil Person').first()).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 });
  return (n: RegExp) => main(page).getByRole('button', { name: n }).first();
}

test(`@mutate @cutnow ${rowId('PAR-14')} A person's pause during a download stops their device at once; Resume lets it out`, async ({
  page
}) => {
  test.setTimeout(600_000);
  const p = await addPerson(page);
  await download();
  await cutsAtOnce(page, 'PAR-14 person', [p(/^Pause 1h$/), /paused/i], [p(/^Resume/), /resumed/i]);
  proof(rowId('PAR-14'), 'Pause 1h of a person stops the running download');
  const t0 = now(DUT);
  await press(page, p(/^Pause 1h$/), /paused/i);
  await expect(main(page).getByText(/Paused until \d/), 'on the card').toBeVisible();
  proof(rowId('PAR-14'), 'the card says until when');
  const rule = sh(DUT, 'nft list table inet flux').toLowerCase();
  const until = Number(sh(DUT, "uci show flux | sed -n \"s/^flux\\.pause_.*\\.until='\\([0-9]*\\)'$/\\1/p\""));
  expect(Math.abs(until - t0 - 3600), 'an hour from now').toBeLessThan(90);
  expect(rule.includes('meta time') && rule.includes(dev.mac.toLowerCase()), 'all addresses, with the end').toBe(true);
  proof(rowId('PAR-14'), 'the rule has the end time and all addresses of the person');
  await press(page, p(/^Resume/), /resumed/i);
  expect(await waitFor(() => dev.online(), 20_000), 'out after Resume').toBe(true);
  proof(rowId('PAR-14'), 'Resume lets the device out');
});

test(`@mutate @cutnow ${rowId('PAR-15')} Browser gone right after a person's pause: the router restores the setting and the internet`, async ({
  page,
  browser
}) => {
  test.setTimeout(400_000);
  const p = await addPerson(page);
  const saved = sh(DUT, 'uci export flux');
  // The confirmation never reaches the router, as when the browser dies in that moment. Only these two methods: the
  // apply call itself carries an option named "rollback".
  await page.route('**/ubus*', (r) =>
    /"uci",\s*"(confirm|rollback)"/.test(r.request().postData() ?? '') ? r.abort() : r.continue()
  );
  await p(/^Pause/).click();
  // An ssh check blocks this process, and with it the page's requests: let them go first.
  await page.waitForTimeout(6000);
  expect(dev.online(), 'paused at once').toBe(false);
  const sid = await page.evaluate(() => Object.values(sessionStorage).find((v) => /^[0-9a-f]{32}$/.test(v)) ?? '');
  expect(sid).toMatch(/^[0-9a-f]{32}$/);
  await page.close();
  const t0 = now(DUT);
  expect(await waitFor(() => sh(DUT, 'uci export flux') === saved, 130_000, 2000), 'setting restored').toBe(true);
  proof(rowId('PAR-15'), 'the unconfirmed pause is taken back by the router itself');
  expect(await waitFor(() => dev.online(), 20_000, 1000), 'online again with the setting').toBe(true);
  proof(rowId('PAR-15'), 'the device is online again');
  console.log(`PAR-15 restored ${now(DUT) - t0} s after the page closed`);
  expect(sh(DUT, 'nft list ruleset'), 'no rule left for the person').not.toContain('hil_person');
  proof(rowId('PAR-15'), 'the live rules follow the settings');
  // The router keeps an undone change staged in the session that made it. That tab is gone and with it the session, so
  // nobody can apply it: nothing else may be staged there, and the test takes its own rest away.
  const rest = sh(DUT, `cat /var/run/rpcd/uci-${sid}/* 2>/dev/null; true`);
  expect(rest.split('\n').filter((l) => l && !l.includes('p_hil_person'))).toEqual([]);
  sh(DUT, `ubus call session destroy '{"ubus_rpc_session":"${sid}"}' 2>/dev/null; rm -rf /var/run/rpcd/uci-${sid}`);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const fresh = await ctx.newPage();
  await signIn(fresh, DUT);
  await openRoute(fresh, 'parental-controls');
  await pickTab(main(fresh), 'People').click();
  await expect(main(fresh).getByText('Hil Person').first()).toBeVisible({ timeout: 60_000 });
  await expect(main(fresh).getByText(/Paused until/), 'a new browser shows the person').toHaveCount(0);
  proof(rowId('PAR-15'), 'a new browser shows nothing as paused');
  await ctx.close();
});

test(`@mutate @cutnow ${rowId('DEV-13')} Device panel: text typed while it saves stays; Save is off for an unchanged name; no "Delete static IP" without one`, async ({
  page
}) => {
  test.setTimeout(400_000);
  await signIn(page, DUT);
  const panel = await openPanel(page);
  const name = panel.locator('#dr-name');
  const save = name.locator('xpath=..').getByRole('button', { name: 'Save' });
  await name.fill('hil-one');
  await press(page, save, /Device renamed/);
  await name.fill('hil-two');
  await expect(save).toBeEnabled({ timeout: 40_000 });
  await page.waitForTimeout(6000);
  await expect(name, 'typed while the panel read the router again').toHaveValue('hil-two');
  proof('DEV-13', 'typed text stays while the panel saves');
  await expect(panel.getByRole('button', { name: /^Delete static IP/ }), 'only a name, no static IP').toHaveCount(0);
  proof('DEV-13', 'no Delete static IP without one');
  await name.fill('hil-one');
  await expect(save, 'nothing to save').toBeDisabled();
  proof('DEV-13', 'Save is off for an unchanged name');
  await name.fill('');
  await press(page, save, /Device renamed/);
  expect(await waitFor(() => changedConfigs(before, configSnapshot(DUT)).length === 0, 20_000), 'files as before').toBe(
    true
  );
});
