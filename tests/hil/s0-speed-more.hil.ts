// Speed & Uptime on the Gateway beyond the normal case: SPD-01 engines | SPD-02 failures and leftovers | SPD-03 which
// line was tested | SPD-04 long, broken and full logs | SPD-05 three jobs in one minute. The logs of the router, the
// schedule and flux are put back byte for byte.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { LINE, PUBLIC_NET, closeLine, ispDhcp, openLine, wanOnline } from './lib/ispLine';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { AP, GW, configSnapshot, restoreConfigs, sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { chooseTime, clock } from './lib/clock';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const SPEED = '/tmp/flux-speedtest.jsonl';
const EVENTS = '/tmp/flux-wan-events.jsonl';
const STATE = '/tmp/flux-wan-probe.state';
const JOB = '/tmp/flux-speedtest.job';
const LOCK = '/var/lock/flux-speedtest.lock';
const URL = 'https://speed.cloudflare.com/__down?bytes=10000000';
const UPLINK = "$(ip -4 route get 1.1.1.1 | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p')";

interface Run {
  ts: number;
  backend: string;
  server: string;
  downMbps: number;
  upMbps: number;
}
const runs = (): Run[] =>
  (trySh(GW, `cat ${SPEED} 2>/dev/null; true`) ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Run);
const lineCount = (f: string) => Number(sh(GW, `[ -f ${f} ] && wc -l < ${f} || echo 0`));
const online = () => trySh(GW, 'ping -c2 -W3 1.1.1.1 >/dev/null 2>&1 && echo ok', 20_000) === 'ok';
const notice = (page: Page) => main(page).locator('.notice');

let before: Record<string, string> = {};
let cron0 = '';
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  cron0 = sh(GW, 'cat /etc/crontabs/root');
  sh(
    GW,
    `mkdir -p /tmp/hil-speed; for f in ${SPEED} ${EVENTS} ${STATE} ${JOB}; do [ ! -e $f ] || cp -p $f /tmp/hil-speed/; done`
  );
});
test.afterEach(async () => {
  trySh(GW, 'nft delete table inet hil_speed 2>/dev/null; killall -q hilload; rm -f /tmp/hilload; true');
  await waitFor(() => trySh(GW, `test -e ${LOCK} && echo busy; true`) === '', 100_000);
  restoreConfigs(GW, before);
  if (sh(GW, 'cat /etc/crontabs/root') !== cron0) {
    shIn(GW, 'cat > /etc/crontabs/root; echo root > /etc/crontabs/cron.update', `${cron0}\n`);
  }
  sh(
    GW,
    `for f in ${SPEED} ${EVENTS} ${STATE} ${JOB}; do b=/tmp/hil-speed/\${f##*/}; if [ -e $b ]; then cat $b > $f; else rm -f $f; fi; done`
  );
  expect(uciChanges(GW), 'nothing staged').toBe('');
});
test.afterAll(() => void trySh(GW, 'rm -rf /tmp/hil-speed'));

async function openSpeed(page: Page, engine?: string, server = '') {
  await openRoute(page, 'speed-uptime');
  const pick = main(page).getByLabel('Engine', { exact: true });
  await expect(pick).toBeVisible({ timeout: 30_000 });
  if (engine) await pick.selectOption(engine);
  if (server)
    await main(page)
      .getByLabel(/^Test server \(/)
      .fill(server);
}
const start = (page: Page) => main(page).getByRole('button', { name: 'Run speed test' }).click();
/** Runs a test on the page and returns what the router logged; the page must show the same number. */
async function measure(page: Page): Promise<Run> {
  const before = runs();
  const n = before.length;
  const prevTs = before.at(-1)?.ts ?? 0;
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await start(page);
  const said = page
    .locator('.toast')
    .filter({ hasText: /Speed test: ↓ [\d.]+ Mbps/ })
    .first();
  await expect(said).toBeVisible({ timeout: 120_000 });
  const after = runs();
  // RAM_SPEED is capped at 50 entries: when starting full, the new run replaces the oldest.
  expect(after, 'one new result').toHaveLength(Math.min(50, n + 1));
  const run = after.at(-1)!;
  expect(run.ts, 'newer result appended').toBeGreaterThanOrEqual(prevTs);
  expect(await said.innerText()).toContain(`↓ ${run.downMbps.toFixed(1)} Mbps`);
  return run;
}
/** No process and no lock is left by a test. */
async function nothingLeft(what: string) {
  const left = () =>
    trySh(
      GW,
      `test -e ${LOCK} && echo lock; ps w | grep -E 'speed.cloudflare|iperf3 |speedtest-netperf|netperf -|flux.monitor call run_speed' | grep -v grep; ls /tmp | grep '^flux-sp-'; true`
    );
  expect(await waitFor(() => left() === '', 15_000), `${what}: left over ${left()}`).toBe(true);
}
/** A failed test: what the page says, and no result in the log. */
async function fails(page: Page): Promise<string> {
  const n = runs().length;
  await start(page);
  const box = notice(page).filter({ hasText: 'Speed test failed:' });
  await expect(box).toBeVisible({ timeout: 110_000 });
  expect(runs(), 'no result is stored').toHaveLength(n);
  return box.innerText();
}

// ---- SPD-01
test('@mutate @speedmore SPD-01 Auto and the built-in test: close to a download by hand', async ({ page }) => {
  test.setTimeout(500_000);
  await signIn(page, GW);
  await openSpeed(page, 'auto');
  const page3: number[] = [];
  const hand3: number[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await measure(page);
    expect(r.backend, 'Auto').toBe('http');
    page3.push(r.downMbps);
    hand3.push((Number(sh(GW, `curl -s -m 20 -o /dev/null -w '%{speed_download}' '${URL}'`, 30_000)) * 8) / 1e6);
  }
  await nothingLeft('built-in');
  proof('SPD-01', 'Auto uses the built-in HTTPS test when it can');
  const mid = (v: number[]) => [...v].sort((a, b) => a - b)[1]!;
  console.log(`SPD-01 page ${page3.join(', ')}; by hand ${hand3.map((v) => v.toFixed(1)).join(', ')} Mbps`);
  expect(mid(hand3)).toBeGreaterThan(1);
  expect(mid(page3) / mid(hand3), 'page / by hand').toBeGreaterThan(0.65);
  expect(mid(page3) / mid(hand3)).toBeLessThan(1.5);
  proof('SPD-01', 'the built-in test is close to a download of the same router by hand');
});

test('@mutate @speedmore SPD-01 iperf3 and netperf against R2 in the LAN', async ({ page }) => {
  test.setTimeout(1_200_000);
  const PORT = 18521;
  const states: PackageState[] = [];
  try {
    for (const ip of [GW, AP]) states.push(packageState(ip));
    addPackage(GW, 'iperf3');
    addPackage(GW, 'speedtest-netperf');
    addPackage(AP, 'iperf3');
    addPackage(AP, 'netperf');
    sh(
      AP,
      `rm -f /tmp/hil-iperf.json; (iperf3 -s -J -p ${PORT} > /tmp/hil-iperf.json 2>&1 & echo $! > /tmp/hil-iperf.pid); netserver -p 12865 >/dev/null 2>&1; sleep 1; kill -0 $(cat /tmp/hil-iperf.pid) && pidof netserver`
    );
    await signIn(page, GW);
    await openSpeed(page, 'iperf3', `${AP}:${PORT}`);
    const r = await measure(page);
    expect(r.backend).toBe('iperf3');
    expect(r.server).toBe(`${AP}:${PORT}`);
    // The server prints one report for each of the two directions.
    sh(AP, 'kill $(cat /tmp/hil-iperf.pid); sleep 1; true');
    const rates = [
      ...sh(AP, 'cat /tmp/hil-iperf.json').matchAll(/"sum_(sent|received)":\s*\{[^}]*?"bits_per_second":\s*([\d.e+]+)/g)
    ]
      .map((m) => Number(m[2]) / 1e6)
      .filter((v) => v > 0);
    console.log(`SPD-01 iperf3 page ↓${r.downMbps} ↑${r.upMbps}; server ${rates.map((v) => v.toFixed(1)).join(', ')}`);
    expect(rates.length, 'reports of the server').toBeGreaterThanOrEqual(2);
    for (const v of [r.downMbps, r.upMbps]) {
      expect(Math.min(...rates.map((s) => Math.abs(s - v) / v)), `${v} Mbps is a number of the server`).toBeLessThan(
        0.05
      );
    }
    await nothingLeft('iperf3');
    proof('SPD-01', "iperf3 against a server in the LAN: the result is the server's own number");

    await openSpeed(page, 'netperf', AP);
    const p = await measure(page);
    expect([p.backend, p.server]).toEqual(['netperf', AP]);
    expect(p.downMbps, 'a wired LAN').toBeGreaterThan(100);
    expect(p.upMbps).toBeGreaterThan(100);
    await nothingLeft('netperf');
    proof('SPD-01', 'netperf: the result is in the log with this engine');
    proof('SPD-01', 'every engine ends: no process and no lock file is left');
  } finally {
    trySh(AP, 'kill $(cat /tmp/hil-iperf.pid) 2>/dev/null; killall -q netserver; rm -f /tmp/hil-iperf.*; true');
    if (states[0]) dropPackages(states[0], ['iperf3', 'speedtest-netperf']);
    if (states[1]) dropPackages(states[1], ['iperf3', 'netperf']);
  }
});

test("@mutate @speedmore SPD-01 The router's processor is busy: the page says that it limits the result", async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, GW);
  await openSpeed(page, 'http');
  sh(
    GW,
    `printf '#!/bin/sh\\nwhile :; do :; done\\n' > /tmp/hilload; chmod +x /tmp/hilload; for i in $(seq $(grep -c ^processor /proc/cpuinfo)) 1 2; do setsid /tmp/hilload >/dev/null 2>&1 & done; sleep 3`
  );
  await measure(page);
  await expect(notice(page).filter({ hasText: /processor|CPU/i })).toBeVisible({ timeout: 10_000 });
  proof('SPD-01', "when the router's CPU is the limit the page says so");
});

// ---- SPD-02
test('@mutate @speedmore SPD-02 No internet and a blocked server: a clear message, nothing stored', async ({
  page
}) => {
  test.setTimeout(500_000);
  await signIn(page, GW);
  await openSpeed(page, 'http');
  sh(GW, 'ifdown wwan; sleep 2');
  try {
    expect(online(), 'control: offline').toBe(false);
    expect(await fails(page), 'a sentence for the owner, not the text of a tool').toMatch(/internet|reach|resolve/i);
  } finally {
    sh(GW, 'ifup wwan');
    expect(await waitFor(online, 90_000), 'online again').toBe(true);
  }
  proof('SPD-02', 'no internet: a clear message, no result stored as 0');

  shIn(
    GW,
    'nft -f -',
    'table inet hil_speed { chain o { type filter hook output priority 0; tcp dport 443 drop; }; }\n'
  );
  expect(online(), 'control: the internet works').toBe(true);
  expect(await fails(page)).toContain('speed.cloudflare.com');
  proof('SPD-02', 'the test server blocked: the message names it');
  sh(GW, 'nft delete table inet hil_speed');
  await measure(page);
  proof('SPD-02', 'the next test works');
  await nothingLeft('after a failure');
  proof('SPD-02', 'no process and no lock file is left');
});

test('@mutate @speedmore SPD-02 Page closed during a test; a second start is refused', async ({ page, context }) => {
  test.setTimeout(400_000);
  await signIn(page, GW);
  await openSpeed(page, 'http');
  const other = await context.newPage();
  await signIn(other, GW);
  await openSpeed(other, 'http');
  const n = runs().length;
  await start(page);
  expect(await waitFor(() => trySh(GW, `test -e ${LOCK} && echo y`) === 'y', 10_000, 300), 'the test runs').toBe(true);
  await start(other);
  await expect(
    other.locator('.toast').filter({ hasText: 'A speed test is already in progress.' }).first()
  ).toBeVisible();
  proof('SPD-02', 'a second start during a test is refused as already running');
  await other.close();
  await page.goto('about:blank');
  expect(runs(), 'closed before the end').toHaveLength(n);
  expect(await waitFor(() => runs().length === n + 1, 90_000), 'the result is in the log').toBe(true);
  await nothingLeft('page closed');
  proof('SPD-02', 'page closed during a test: the test ends by itself and its result is in the log');
});

// ---- SPD-03
test('@mutate @speedmore SPD-03 SQM is on: the page says that it limits the result', async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(!sh(GW, 'apk info -e sqm-scripts; true'), 'needs the sqm-scripts of this router');
  const dev = sh(GW, `echo ${UPLINK}`).trim();
  sh(
    GW,
    `uci batch <<'EOF'
set sqm.hil=queue
set sqm.hil.enabled='1'
set sqm.hil.interface='${dev}'
set sqm.hil.download='20000'
set sqm.hil.upload='10000'
set sqm.hil.qdisc='cake'
set sqm.hil.script='piece_of_cake.qos'
set sqm.hil.linklayer='none'
commit sqm
EOF
/etc/init.d/sqm restart >/dev/null 2>&1`
  );
  try {
    expect(await waitFor(() => /bandwidth 20Mbit/.test(trySh(GW, `tc qdisc show dev ifb4${dev}`) ?? ''), 30_000)).toBe(
      true
    );
    await signIn(page, GW);
    await openSpeed(page, 'http');
    expect((await measure(page)).downMbps, 'held by SQM').toBeLessThan(23);
    await expect(
      main(page)
        .getByText(/\bSQM\b/)
        .first()
    ).toBeVisible({ timeout: 10_000 });
    proof('SPD-03', 'SQM on: the page says that the result is limited by SQM');
  } finally {
    trySh(GW, '/etc/init.d/sqm stop', 60_000);
  }
});

test('@mutate @speedmore SPD-03 Two internet lines: the page names the one that was tested', async ({ page }) => {
  test.setTimeout(600_000);
  try {
    await openLine();
    ispDhcp();
    sh(
      GW,
      `uci set network.wan.device='${LINE}'; uci set network.wan.proto='dhcp'; uci commit network; ubus call network reload; ifup wan`
    );
    await wanOnline(PUBLIC_NET);
    await signIn(page, GW);
    await openSpeed(page, 'http');
    await measure(page);
    await expect(main(page).locator('.tbl-desktop tbody tr').first(), 'the newest result names its line').toContainText(
      new RegExp(`\\bwan\\b|${LINE}`),
      { timeout: 10_000 }
    );
    proof('SPD-03', 'two lines: the page says which one was tested');
  } finally {
    await closeLine();
  }
});

// ---- SPD-04
const eventLine = (ts: number, action: string, iface = 'hilif') =>
  JSON.stringify({ ts, iface, action, ip: '', durationSec: action === 'up' ? 5 : 0, anyWanUp: 1, source: 'hotplug' });
const downtime = (page: Page) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: /^Internet Downtime Log/ }) });

test('@mutate @speedmore SPD-04 10000 entries are cut, and the page and its CSV stay quick', async ({ page }) => {
  test.setTimeout(400_000);
  await signIn(page, GW);
  await openSpeed(page, 'http');
  const now = Number(sh(GW, 'date +%s'));
  sh(
    GW,
    `awk -v t=${now} 'BEGIN{for(i=0;i<10000;i++) printf "{\\"ts\\":%d,\\"iface\\":\\"hilif\\",\\"action\\":\\"%s\\",\\"ip\\":\\"\\",\\"durationSec\\":5,\\"anyWanUp\\":1,\\"source\\":\\"hotplug\\"}\\n", t-600000+i*60, i%2?"up":"down"}' > ${EVENTS}
awk -v t=${now} 'BEGIN{for(i=0;i<10000;i++) printf "{\\"ts\\":%d,\\"backend\\":\\"http\\",\\"server\\":\\"hil\\",\\"downMbps\\":%d,\\"upMbps\\":5,\\"pingMs\\":9,\\"loadedPingMs\\":0}\\n", t-600000+i*60, i%90+1}' > ${SPEED}
echo 'down ${now - 60}' > ${STATE}`
  );
  await start(page);
  expect(await waitFor(() => lineCount(SPEED) === 50, 90_000), `speed tests kept: ${lineCount(SPEED)}`).toBe(true);
  await nothingLeft('long log');
  expect(lineCount(EVENTS), 'the test closed the open outage: one more event, then cut').toBe(200);
  expect(runs().at(-1)!.server, 'the newest is kept').toBe('speed.cloudflare.com');
  proof('SPD-04', '10000 entries: the log is cut to 200 events and 50 speed tests');

  await page.reload();
  await expect(main(page)).toBeVisible();
  await openRoute(page, 'overview');
  const t0 = Date.now();
  await openRoute(page, 'speed-uptime');
  await expect(downtime(page).locator('.tbl-desktop tbody tr')).toHaveCount(200);
  const shown = Date.now() - t0;
  const dl = page.waitForEvent('download');
  await downtime(page).getByRole('button', { name: 'Export CSV' }).click();
  const csv = readFileSync(await (await dl).path(), 'utf8')
    .trim()
    .split('\n');
  console.log(`SPD-04 page after ${shown} ms, CSV after ${Date.now() - t0} ms`);
  expect(csv).toHaveLength(201);
  expect(Date.now() - t0, 'page and CSV within 5 s').toBeLessThan(5000);
  proof('SPD-04', 'the page and the CSV open within 5 seconds with a full log');
});

test('@mutate @speedmore SPD-04 Storage is full: the test runs and the saved log stays whole', async ({ page }) => {
  test.setTimeout(400_000);
  const kept = Array.from({ length: 50 }, (_, i) =>
    JSON.stringify({
      ts: 1790000000 + i * 60,
      backend: 'http',
      server: 'hil',
      downMbps: 10,
      upMbps: 5,
      pingMs: 9,
      loadedPingMs: 0
    })
  ).join('\n');
  sh(
    GW,
    'uci -q get flux.monitor >/dev/null || uci set flux.monitor=monitor; uci set flux.monitor.persist_flash=1; uci commit flux'
  );
  shIn(GW, `cat > ${SPEED}`, `${kept}\n`);
  // The same files on a small disk without a free block, laid over /etc/flux for this test only.
  sh(
    GW,
    `mkdir -p /tmp/hil-full && mount -t tmpfs -o size=2m,mode=700 tmpfs /tmp/hil-full && cp -a /etc/flux/. /tmp/hil-full/`
  );
  shIn(GW, 'cat > /tmp/hil-full/speed-history.json', `${kept}\n`);
  sh(GW, 'dd if=/dev/zero of=/tmp/hil-full/hil-filler bs=4096 2>/dev/null; mount --bind /tmp/hil-full /etc/flux');
  try {
    expect(
      sh(GW, 'echo x > /etc/flux/hil-x 2>/dev/null && [ -s /etc/flux/hil-x ] && echo room; rm -f /etc/flux/hil-x'),
      'control: full'
    ).toBe('');
    await signIn(page, GW);
    await openSpeed(page, 'http');
    const r = await measure(page);
    expect(r.downMbps).toBeGreaterThan(0);
    const saved = sh(GW, 'cat /etc/flux/speed-history.json').split('\n').filter(Boolean);
    expect(saved.length, 'the saved log still has its 50 entries').toBe(50);
    for (const l of saved) expect(() => void JSON.parse(l), 'a whole line').not.toThrow();
    proof('SPD-04', 'storage full: the test still runs and the saved log is not destroyed');
  } finally {
    sh(GW, 'umount /etc/flux; umount /tmp/hil-full; rmdir /tmp/hil-full; ! grep -q " /etc/flux " /proc/mounts');
  }
});

test('@mutate @speedmore SPD-04 The clock is set back during an outage', async ({ page }) => {
  test.setTimeout(200_000);
  const now = Number(sh(GW, 'date +%s'));
  shIn(GW, `cat > ${EVENTS}`, `${eventLine(now + 3600, 'down')}\n`);
  sh(GW, `echo 'down ${now + 3600}' > ${STATE}`);
  await signIn(page, GW);
  await openSpeed(page);
  await main(page).getByRole('button', { name: 'Check connectivity' }).click();
  expect(await waitFor(() => lineCount(EVENTS) === 2, 20_000), 'the end of the outage is logged').toBe(true);
  const last = JSON.parse(sh(GW, `tail -n 1 ${EVENTS}`)) as { action: string; durationSec: number };
  expect(last.action).toBe('up');
  expect(last.durationSec).toBeGreaterThanOrEqual(0);
  await expect(downtime(page).locator('.tbl-desktop tbody tr')).toHaveCount(2, { timeout: 20_000 });
  expect(await downtime(page).innerText(), 'no negative time').not.toMatch(/[-−]\d+\s*(s|m|h)\b/);
  const rows = downtime(page).locator('.tbl-desktop tbody tr');
  await expect(rows.first(), 'the internet is back: that was written last').toContainText('Connected');
  proof('SPD-04', 'clock set back: no negative length of an outage, order stays');
});

test('@mutate @speedmore SPD-04 A broken line in the log hides only itself', async ({ page }) => {
  test.setTimeout(200_000);
  const now = Number(sh(GW, 'date +%s'));
  shIn(
    GW,
    `cat > ${EVENTS}`,
    [
      eventLine(now - 300, 'down'),
      eventLine(now - 200, 'up'),
      '{"ts":17985',
      '\u0000\u0001',
      eventLine(now - 100, 'down'),
      eventLine(now - 50, 'up'),
      ''
    ].join('\n')
  );
  await signIn(page, GW);
  await openSpeed(page);
  await expect(downtime(page).locator('.tbl-desktop tbody tr')).toHaveCount(4, { timeout: 20_000 });
  await expect(downtime(page)).toContainText('4 events');
  proof('SPD-04', 'a broken line in the log does not empty the page');
});

// ---- SPD-05
test('@mutate @speedmore SPD-05 Speed test, connectivity check and channel move in the same minute', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  expect(uciGet(GW, 'system.@system[0].timezone') || 'UTC', 'the router runs on UTC').toMatch(/UTC/);
  const now = Number(sh(GW, 'date +%s'));
  const quarter = Math.ceil((now + 150) / 900) * 900; // the automatic channel runs every quarter of an hour
  const at = new Date(quarter * 1000);
  const hhmm = `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
  await signIn(page, GW);
  await openSpeed(page, 'http');
  await main(page).getByRole('checkbox', { name: 'Active connectivity probe' }).check({ force: true });
  await main(page)
    .getByRole('combobox')
    .filter({ has: page.getByRole('option', { name: 'Every 1 minute' }) })
    .selectOption({ label: 'Every 1 minute' });
  await main(page).getByRole('checkbox', { name: 'Enable automated speed test schedule' }).check({ force: true });
  await chooseTime(clock(main(page), 'Scheduled speed test time'), hhmm);
  for (let i = 0; i < 2; i++) {
    const save = main(page).getByRole('button', { name: 'Save settings' });
    if (i) await main(page).getByRole('checkbox', { name: 'Save logs across reboots' }).check({ force: true });
    await save.click();
    await expect(page.locator('.toast').filter({ hasText: 'Monitoring settings saved' }).first()).toBeVisible({
      timeout: 60_000
    });
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  }
  const table = sh(GW, 'cat /etc/crontabs/root').split('\n');
  const jobs = ['call run_speedtest', 'call probe_now', 'auto-channel.uc'];
  for (const j of jobs)
    expect(
      table.filter((l) => l.includes(j)),
      `${j} in the schedule`
    ).toHaveLength(1);
  proof('SPD-05', 'the schedule holds each of them once');

  await page.goto('about:blank');
  const n = runs().length;
  const wait = quarter - Number(sh(GW, 'date +%s'));
  await page.waitForTimeout(Math.max(0, wait) * 1000 + 55_000);
  const stamp = sh(GW, `date -d @${quarter} '+%a %b %e %H:%M'`).trim();
  const ran = sh(GW, `logread -e crond | grep '^${stamp}:'; true`);
  for (const j of jobs)
    expect(
      ran.split('\n').filter((l) => l.includes(j)),
      `${j} started once at ${hhmm}`
    ).toHaveLength(1);
  expect(await waitFor(() => runs().length === n + 1, 60_000), 'one speed test, with a result').toBe(true);
  expect(runs().at(-1)!.downMbps).toBeGreaterThan(0);
  expect(sh(GW, `cat ${STATE}`), 'the connectivity check ran through').toMatch(/^up \d+$/);
  expect(Number(sh(GW, `cut -d' ' -f2 ${STATE}`))).toBeGreaterThanOrEqual(quarter);
  await nothingLeft('all three');
  proof(
    'SPD-05',
    'speed test, connectivity check and channel move in the same minute: each runs once or is skipped with a reason in the log'
  );
  if (!before.flux?.includes('persist_flash'))
    trySh(GW, 'rm -f /etc/flux/speed-history.json /etc/flux/wan-history.json');
});
