// Traffic & SQM > Speed & Uptime on the Gateway (R1, internet over the Wi-Fi uplink).
//  SU1: Check connectivity (router pings its probe target), Run speed test (the result lands in the
//       router's /tmp/flux-speedtest.jsonl with the numbers the UI shows), Export CSV = the router's
//       /tmp/flux-wan-events.jsonl, Clear removes the log on the router (restored after).
//  SU2: "Active connectivity probe" every 1 minute: saved to flux.monitor, and the router must then
//       actually probe on its own (watched for 150 s: any ping to the target, cron line or service).
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');
const EVENTS = '/tmp/flux-wan-events.jsonl';
const SPEED = '/tmp/flux-speedtest.jsonl';
const lines = (f: string) => (trySh(DUT, `cat ${f} 2>/dev/null; true`) ?? '').split('\n').filter(Boolean);

let flux0 = '';
let events0 = '';
let speed0: string | null = null;
let cron0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  flux0 = sh(DUT, 'uci export flux');
  events0 = sh(DUT, `cat ${EVENTS} 2>/dev/null; true`);
  speed0 = trySh(DUT, `cat ${SPEED}`);
  cron0 = sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true');
});
test.afterAll(() => {
  if (sh(DUT, 'uci export flux') !== flux0) {
    console.log('SU afterAll: restoring flux');
    sh(DUT, `uci import flux <<'EOF'\n${flux0}\nEOF\nuci commit flux`);
  }
  if (sh(DUT, `cat ${EVENTS} 2>/dev/null; true`) !== events0) sh(DUT, `cat > ${EVENTS} <<'EOF'\n${events0}\nEOF`);
  if (speed0 === null) trySh(DUT, `rm -f ${SPEED} /tmp/flux-speedtest.job`);
  if (sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true') !== cron0) {
    console.log('SU afterAll: restoring the crontab');
    sh(
      DUT,
      `printf '%s' '${cron0.replace(/'/g, "'\\''")}' > /etc/crontabs/root; [ -s /etc/crontabs/root ] && echo >> /etc/crontabs/root; echo root > /etc/crontabs/cron.update; true`
    );
  }
});

test(`@mutate @su1 ${rowId('SU1')} Speed & Uptime: connectivity check, speed test, CSV = router log, Clear`, async ({
  page
}) => {
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await openRoute(page, 'speed-uptime');

  await main(page).getByRole('button', { name: 'Check connectivity' }).click();
  const probe = page
    .locator('.toast')
    .filter({ hasText: /Internet probe OK \([\d.]+ ms\)/ })
    .first();
  await expect(probe).toBeVisible({ timeout: 30_000 });
  console.log('SU1', await probe.innerText());
  const shownMs = Number(/\(([\d.]+) ms\)/.exec(await probe.innerText())?.[1]);
  const byHand =
    trySh(DUT, 'for i in 1 2 3; do ping -c 2 -w 3 1.1.1.1; done | sed -n "s/.*min.avg.max = \\([0-9.]*\\).*/\\1/p"') ??
    '';
  const hand = byHand.split('\n').filter(Boolean).map(Number);
  expect(hand, 'the same ping by hand').toHaveLength(3);
  expect(shownMs, `the router measures ${hand.join(', ')} ms itself`).toBeGreaterThan(Math.min(...hand) / 3);
  expect(shownMs).toBeLessThan(Math.max(...hand) * 3 + 10);
  proof('SU1', "Check connectivity: the page shows the router's own answer time");

  const nSpeed = lines(SPEED).length;
  await main(page).getByRole('button', { name: 'Run speed test' }).click();
  const res = page
    .locator('.toast')
    .filter({ hasText: /Speed test: ↓ [\d.]+ Mbps/ })
    .first();
  await expect(res).toBeVisible({ timeout: 180_000 });
  const shown = Number(/↓ ([\d.]+)/.exec(await res.innerText())?.[1]);
  const rec = JSON.parse(lines(SPEED).at(-1) ?? '{}') as Record<string, unknown>;
  console.log(`SU1 UI ↓ ${shown} Mbps; router record ${JSON.stringify(rec).slice(0, 200)}`);
  expect(lines(SPEED).length, 'one new record on the router').toBe(nSpeed + 1);
  const recDown = Number(rec.downMbps ?? rec.down_mbps ?? rec.down);
  expect(shown, "UI shows the router's number").toBeCloseTo(recDown, 1);
  expect(recDown, 'a real download happened').toBeGreaterThan(0.5);
  // The history lists the new run as an entry whose name carries the router's number.
  const entry = main(page)
    .getByRole('button', { name: new RegExp(`: download ${recDown.toFixed(1).replace('.', '\\.')} Mbps`, 'i') })
    .first();
  await expect(entry, 'speed history entry for this run').toBeVisible({ timeout: 30_000 });
  await entry.click();
  proof('SU1', "Run speed test: the number on the page is the one in the router's log");
  console.log(`SU1 history entry: ${(await entry.getAttribute('aria-label')) ?? (await entry.innerText())}`);

  // CSV: one data row per router event, same order of magnitude of fields.
  const downtime = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: /^Internet Downtime Log/ }) });
  if (lines(EVENTS).length === 0) {
    // No WAN interface drops logged on this router (an AP has none): honest empty state, nothing to export.
    await expect(downtime).toContainText('0 events');
    await expect(downtime.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);
    console.log('SU1 router has no downtime events: 0 events shown, no Export / Clear');
    return;
  }
  const dl = page.waitForEvent('download');
  await downtime.getByRole('button', { name: 'Export CSV' }).click();
  const csv = readFileSync(await (await dl).path(), 'utf8')
    .trim()
    .split('\n');
  const ev = lines(EVENTS);
  console.log(`SU1 CSV rows=${csv.length - 1} router events=${ev.length}; head: ${csv[0]}`);
  expect(csv.length - 1, 'CSV rows = router events').toBe(ev.length);
  const lastIp = /"ip":"([\d.]+)"/.exec(ev.join('\n'))?.[1];
  if (lastIp) expect(csv.join('\n')).toContain(lastIp);
  proof('SU1', "Export CSV: one row for each event of the router's log");

  await downtime.getByRole('button', { name: 'Clear', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Clear/ })
    .click();
  await expect(page.locator('.toast').filter({ hasText: 'Downtime log cleared' }).first()).toBeVisible({
    timeout: 30_000
  });
  expect(trySh(DUT, `test -e ${EVENTS} && echo yes || echo no`), 'router log removed').toBe('no');
  await expect(downtime).toContainText('0 events');
  proof('SU1', 'Clear empties the log on the router and on the page');
});

test(`@mutate @su2 ${rowId('SU2')} Active connectivity probe every 1 min → the router probes on its own`, async ({
  page
}) => {
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await openRoute(page, 'speed-uptime');
  await main(page).getByRole('checkbox', { name: 'Active connectivity probe' }).check({ force: true });
  await main(page)
    .getByRole('combobox')
    .filter({ has: page.getByRole('option', { name: 'Every 1 minute' }) })
    .selectOption({ label: 'Every 1 minute' });
  await main(page).getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Monitoring settings saved' }).first()).toBeVisible({
    timeout: 60_000
  });
  await page.goto('about:blank'); // nobody looks at the page while the router is watched
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000)).toBe(true);
  expect([sh(DUT, 'uci get flux.monitor.probe_enabled'), sh(DUT, 'uci get flux.monitor.probe_interval_min')]).toEqual([
    '1',
    '1'
  ]);

  // Watch 150 s, once a second, for the router pinging the target by itself.
  const seen = sh(
    DUT,
    'n=0; i=0; while [ $i -lt 150 ]; do for p in $(pidof ping); do tr "\\0" " " </proc/$p/cmdline 2>/dev/null | grep -q "1.1.1.1" && n=$((n+1)); done; sleep 1; i=$((i+1)); done; echo $n',
    200_000
  ).trim();
  const cron = sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true');
  expect(cron, 'a cron line runs probe_now every minute').toMatch(
    /^(\*|\*\/1) \* \* \* \* \/usr\/libexec\/rpcd\/flux\.monitor call probe_now /m
  );
  proof('SU2', "on: a check every minute is in the router's schedule");
  const svc = sh(DUT, 'ls /etc/init.d | grep -iE "flux.*(probe|monitor)"; true');
  console.log(
    `SU2 probe pings seen in 150 s: ${seen}; crontab changed: ${cron !== cron0}; service: ${svc || '(none)'}`
  );

  // Put it back off before judging.
  await signIn(page, DUT);
  await openRoute(page, 'speed-uptime');
  await main(page).getByRole('checkbox', { name: 'Active connectivity probe' }).uncheck({ force: true });
  await main(page).getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Monitoring settings saved' }).nth(0)).toBeVisible({
    timeout: 60_000
  });
  expect(await waitFor(() => sh(DUT, 'uci get flux.monitor.probe_enabled') === '0', 30_000)).toBe(true);
  // Saving writes every monitor option explicitly (defaults included); log it, then put the file back.
  const after = sh(DUT, 'uci export flux').split('\n');
  const added = after.filter((l) => !flux0.split('\n').includes(l));
  console.log('SU2 flux lines the save added/changed:\n' + added.join('\n'));
  expect(
    added.every((l) =>
      /^\toption (persist_flash|probe_interval_min|speed_backend|iperf_server|speed_cron|speed_cron_time) /.test(l)
    ),
    'only monitor options'
  ).toBe(true);
  sh(DUT, `uci import flux <<'EOF'\n${flux0}\nEOF\nuci commit flux`);
  expect(sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true'), 'crontab back as before').toBe(cron0);

  expect(Number(seen), 'the router probes on its own (cron)').toBeGreaterThan(0);
  proof('SU2', 'the router pings the target by itself, with no page open');
  proof('SU2', 'off: the schedule line is gone, configuration and schedule as before');
});

// SU3: Engine "Built-in HTTPS", Save across reboots on, Automated speed test daily at router time +3 min.
// The router must run it by itself from cron (backend http in the record) and mirror the record to flash
// (/etc/flux/speed-history.json). Then all off; flux, crontab and /etc/flux restored.
test(`@mutate @su3 ${rowId('SU3')} Engine + Save across reboots + Automated speed test: the router runs it from cron and keeps it on flash`, async ({
  page
}) => {
  test.setTimeout(900_000);
  const FLASH = '/etc/flux/speed-history.json';
  const flash0 = trySh(DUT, `cat ${FLASH}`);
  try {
    expect(sh(DUT, 'date +%z').trim(), 'router clock in UTC').toBe('+0000');
    const start = Number(sh(DUT, 'date +%s'));
    const at = new Date((start + 180) * 1000);
    const hhmm = `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
    await signIn(page, DUT);
    await openRoute(page, 'speed-uptime');
    await main(page)
      .getByRole('combobox')
      .filter({ has: page.getByRole('option', { name: 'Built-in HTTPS (Cloudflare)' }) })
      .selectOption('http');
    await main(page).getByRole('checkbox', { name: 'Save logs across reboots' }).check({ force: true });
    await main(page).getByRole('checkbox', { name: 'Enable automated speed test schedule' }).check({ force: true });
    await main(page)
      .getByRole('combobox')
      .filter({ has: page.getByRole('option', { name: 'Every 24 hours (daily)' }) })
      .selectOption('daily');
    const t = main(page).getByLabel('Scheduled speed test time');
    await t.fill(hhmm);
    await t.dispatchEvent('change');
    await main(page).getByRole('button', { name: 'Save settings' }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Monitoring settings saved' }).first()).toBeVisible({
      timeout: 60_000
    });
    expect(await waitFor(() => uciChanges(DUT) === '', 30_000)).toBe(true);
    expect(
      sh(
        DUT,
        'uci get flux.monitor.speed_backend; uci get flux.monitor.persist_flash; uci get flux.monitor.speed_cron; uci get flux.monitor.speed_cron_time'
      ).split('\n')
    ).toEqual(['http', '1', 'daily', hhmm]);
    const [h, m] = hhmm.split(':').map(Number);
    expect(sh(DUT, 'cat /etc/crontabs/root'), 'cron line for the daily run').toMatch(
      new RegExp(`^${m} ${h} \\* \\* \\* /usr/libexec/rpcd/flux\\.monitor call run_speedtest `, 'm')
    );

    // The router runs it by itself.
    let rec = '';
    expect(
      await waitFor(
        () => {
          rec =
            lines(SPEED)
              .reverse()
              .find((l) => Number(JSON.parse(l).ts) >= start) ?? '';
          return Boolean(rec);
        },
        420_000,
        10_000
      ),
      'a new speed record written by the cron run'
    ).toBe(true);
    proof('SU3', 'the router runs the test by itself at the set time');
    const r = JSON.parse(rec) as { backend: string; downMbps: number };
    console.log(`SU3 cron run at ${hhmm} UTC: ${rec}`);
    expect(r.backend, 'the chosen engine ran').toBe('http');
    proof('SU3', 'the chosen engine is the one that ran');
    expect(r.downMbps).toBeGreaterThan(0);
    expect(
      await waitFor(() => (trySh(DUT, `tail -n1 ${FLASH}`) ?? '') === rec, 30_000),
      'the record mirrored to flash'
    ).toBe(true);
    proof('SU3', 'Save across reboots: the result is copied to storage');

    // All off.
    await page.reload();
    await signIn(page, DUT);
    await openRoute(page, 'speed-uptime');
    await main(page).getByRole('checkbox', { name: 'Enable automated speed test schedule' }).uncheck({ force: true });
    await main(page).getByRole('checkbox', { name: 'Save logs across reboots' }).uncheck({ force: true });
    await main(page).getByRole('button', { name: 'Save settings' }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Monitoring settings saved' }).first()).toBeVisible({
      timeout: 60_000
    });
    expect(
      await waitFor(() => !/run_speedtest/.test(sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true')), 30_000),
      'cron line removed'
    ).toBe(true);
    expect(sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true'), 'crontab back as before').toBe(cron0);
    sh(DUT, `uci import flux <<'EOF'\n${flux0}\nEOF\nuci commit flux`);
    expect(sh(DUT, 'uci export flux'), 'configuration as before').toBe(flux0);
    proof('SU3', 'off: schedule line gone, configuration as before');
  } finally {
    if (flash0 === null) trySh(DUT, `rm -f ${FLASH}`);
    else sh(DUT, `cat > ${FLASH} <<'EOF'\n${flash0}\nEOF`);
  }
});
