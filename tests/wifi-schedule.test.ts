// U-TD5B: per-SSID Wi-Fi schedules (`flux.wifisched_*` + `# flux-wifisched` cron + wifi-sched.uc).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  coversAll,
  deleteWifiSchedule,
  formatScheduleDays,
  isInQuietWindow,
  loadWifiSchedules,
  moveSchedules,
  renamedNetworks,
  routerWallClock,
  scheduleNetworks,
  scheduleRisk,
  sectionIdFor,
  selectAllSsids,
  toggleSsid,
  saveWifiSchedule,
  saveWifiSchedulesForAll,
  updateWifiSchedCron,
  validateWifiSchedule,
  WIFISCHED_CRON_LINE,
  WIFISCHED_CRON_PATH
} from '../src/lib/wifiSchedule';
import type { DayKey } from '../src/lib/people';
import type { WifiRadio } from '../src/lib/wireless';
import { followRenames } from '../src/lib/wirelessRun';
import { createMockRouter, ubusError } from './helpers/mockRouter';

test('wifi schedule validation and overnight quiet-window calculation', () => {
  assert.ok(validateWifiSchedule({ ssid: '', enabled: true, days: ['mon'], offFrom: '23:00', offTo: '06:00' }));
  assert.ok(validateWifiSchedule({ ssid: 'Home', enabled: true, days: [], offFrom: '23:00', offTo: '06:00' }));
  assert.ok(validateWifiSchedule({ ssid: 'Home', enabled: true, days: ['mon'], offFrom: '23:00', offTo: '23:00' }));
  assert.equal(
    validateWifiSchedule({ ssid: 'Home', enabled: true, days: ['fri'], offFrom: '22:00', offTo: '07:00' }),
    null
  );

  // Overnight Friday 22:00 -> Saturday 07:00
  const overnight = { enabled: true, days: ['fri'] as 'fri'[], offFrom: '22:00', offTo: '07:00' };
  assert.equal(isInQuietWindow(overnight, new Date(Date.UTC(2026, 11, 18, 22, 30))), true); // Fri 22:30
  assert.equal(isInQuietWindow(overnight, new Date(Date.UTC(2026, 11, 19, 6, 59))), true); // Sat 06:59
  assert.equal(isInQuietWindow(overnight, new Date(Date.UTC(2026, 11, 19, 7, 0))), false); // Sat 07:00
  assert.equal(isInQuietWindow(overnight, new Date(Date.UTC(2026, 11, 18, 1, 0))), false); // Fri 01:00 (Thu night not scheduled)

  // Same-day
  const sameDay = { enabled: true, days: ['mon'] as 'mon'[], offFrom: '13:00', offTo: '15:00' };
  assert.equal(isInQuietWindow(sameDay, new Date(Date.UTC(2026, 11, 21, 14, 0))), true);
  assert.equal(isInQuietWindow(sameDay, new Date(Date.UTC(2026, 11, 21, 15, 0))), false);
});

test('cron delta preserves non-Flux lines and save/delete syncs crontab cleanly', async () => {
  const base = '0 3 * * * /usr/bin/backup\n';
  const added = updateWifiSchedCron(base, true);
  assert.equal(added, `${base}${WIFISCHED_CRON_LINE}\n`);
  assert.equal(updateWifiSchedCron(added, true), added, 'idempotent');
  assert.equal(updateWifiSchedCron(added, false), base);

  let cronData = base;
  const router = createMockRouter({
    uci: { flux: {} },
    handlers: {
      'file.read': (p) => (p.path === WIFISCHED_CRON_PATH ? { data: cronData } : { data: '' }),
      'file.write': (p) => {
        if (p.path === WIFISCHED_CRON_PATH) cronData = String(p.data ?? '');
        return {};
      }
    }
  });
  try {
    const id = await saveWifiSchedule({
      ssid: 'Guest Wi-Fi',
      enabled: true,
      days: ['mon', 'tue'],
      offFrom: '23:00',
      offTo: '06:30'
    });
    assert.ok(router.uci.flux[id]);
    assert.match(cronData, /# flux-wifisched/);
    assert.match(cronData, /\/usr\/bin\/backup/);

    await deleteWifiSchedule(id);
    assert.equal(router.uci.flux[id], undefined);
    // The helper removes its own line once every SSID it turned off is back on (deleting mid-window
    // must still bring the Wi-Fi back), so the UI never removes it.
    assert.match(cronData, /# flux-wifisched/);
    assert.match(cronData, /\/usr\/bin\/backup/);
  } finally {
    router.restore();
  }
});

test('saveWifiSchedulesForAll creates separate per-SSID sections in one apply without duplicates', async () => {
  let cronData = '';
  const router = createMockRouter({
    uci: { flux: {} },
    handlers: {
      'file.read': (p) => (p.path === WIFISCHED_CRON_PATH ? { data: cronData } : { data: '' }),
      'file.write': (p) => {
        if (p.path === WIFISCHED_CRON_PATH) cronData = String(p.data ?? '');
        return {};
      }
    }
  });
  try {
    const ids = await saveWifiSchedulesForAll(['Home-2.4G', 'Home-5G', 'Home-2.4G'], {
      enabled: true,
      days: ['mon', 'tue', 'wed', 'thu', 'fri'],
      offFrom: '23:00',
      offTo: '06:30'
    });
    assert.equal(ids.length, 2);
    assert.notEqual(ids[0], ids[1]);
    assert.equal(router.uci.flux[ids[0]!]?.ssid, 'Home-2.4G');
    assert.equal(router.uci.flux[ids[1]!]?.ssid, 'Home-5G');
    assert.match(cronData, /# flux-wifisched/);
  } finally {
    router.restore();
  }
});

test('wifi-sched.uc skips non-AP interfaces, validates ifnames, maps ucode wday 1..7, and Makefile cleans cron tag', () => {
  const uc = readFileSync('openwrt/files/usr/libexec/flux/wifi-sched.uc', 'utf8');
  assert.match(uc, /const WDAY_KEY = \['', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'\];/);
  assert.doesNotMatch(uc, /\[\\s/);
  assert.match(uc, /if \(mode != 'ap'\) continue;/);
  assert.match(uc, /isSafeIfname/);
  assert.match(uc, /index\(substr\(line, i \+ 1\), "'"\)/);
  assert.match(readFileSync('openwrt/Makefile', 'utf8'), /flux-wifisched/);
});

test('a failed crontab read aborts the save instead of wiping other jobs (C-72 via editCrontab)', async () => {
  let wrote = false;
  const router = createMockRouter({
    uci: { flux: {} },
    handlers: {
      'file.read': () => ubusError(7),
      'file.write': () => {
        wrote = true;
        return {};
      }
    }
  });
  try {
    await assert.rejects(saveWifiSchedule({ ssid: 'Kids', enabled: true, days: ['mon'], offFrom: '21:00', offTo: '07:00' }));
    assert.equal(wrote, false, 'crontab never written after a failed read');
  } finally {
    router.restore();
  }
});

test('a failed flux read aborts before any write (no duplicate sections)', async () => {
  const router = createMockRouter({ uci: { flux: {} }, handlers: { 'uci.get': () => ubusError(7) } });
  try {
    await assert.rejects(saveWifiSchedule({ ssid: 'Kids', enabled: true, days: ['mon'], offFrom: '21:00', offTo: '07:00' }));
    assert.ok(!router.calls.some((c) => c.object === 'uci' && (c.method === 'add' || c.method === 'set')));
  } finally {
    router.restore();
  }
});

test('section ids never collide: same slug gets a suffix; only the very same schedule reuses its section (HW-98)', () => {
  const t = { days: ['mon', 'tue'] as DayKey[], offFrom: '22:00', offTo: '06:00' };
  const vals = {
    wifisched_home_5g: { '.type': 'wifisched', ssid: 'Home 5G', days: ['mon', 'tue'], off_from: '22:00', off_to: '06:00' }
  } as never;
  assert.deepEqual(sectionIdFor('Home 5G', vals, t), { id: 'wifisched_home_5g', exists: true });
  assert.deepEqual(sectionIdFor('Home 5G', vals, { ...t, offFrom: '13:00' }), { id: 'wifisched_home_5g_2', exists: false });
  assert.deepEqual(sectionIdFor('Home 5G', vals, { ...t, days: ['mon'] }), { id: 'wifisched_home_5g_2', exists: false });
  assert.deepEqual(sectionIdFor('Home-5G', vals, t), { id: 'wifisched_home_5g_2', exists: false });
  assert.deepEqual(sectionIdFor('📶', {}, t), { id: 'wifisched_ssid', exists: false });
});

test('a second schedule for the same network does not replace the first (HW-98)', async () => {
  const router = createMockRouter({ uci: { flux: {} }, handlers: { 'file.read': () => ({ data: '' }), 'file.write': () => ({}) } });
  try {
    const base = { ssid: 'Kids', enabled: true, days: ['mon'] as DayKey[] };
    const noon = await saveWifiSchedule({ ...base, offFrom: '13:00', offTo: '14:00' });
    const night = await saveWifiSchedule({ ...base, offFrom: '22:00', offTo: '06:00' });
    assert.notEqual(noon, night);
    assert.equal(router.uci.flux[noon]?.off_from, '13:00');
    assert.equal(await saveWifiSchedule({ ...base, offFrom: '22:00', offTo: '06:00' }), night, 'pressed twice: one schedule');
    assert.equal((await loadWifiSchedules()).length, 2);
  } finally {
    router.restore();
  }
});

test('schedules follow a renamed network, not a name another network still has (HW-99)', async () => {
  const before = [
    { ifaceId: 'a', ssid: 'Home' },
    { ifaceId: 'b', ssid: 'Home' },
    { ifaceId: 'c', ssid: 'Kids' },
    { ifaceId: 'd', ssid: 'Old' }
  ];
  const after = [
    { ifaceId: 'a', ssid: 'Home-new' },
    { ifaceId: 'b', ssid: 'Home' },
    { ifaceId: 'c', ssid: 'Teens' }
  ];
  const renamed = renamedNetworks(before, after);
  assert.deepEqual([...renamed], [['Kids', 'Teens']], 'Home is still on air on the other band; Old was deleted');
  const sec = (ssid: string, more = {}) => ({ '.type': 'wifisched', ssid, days: ['mon'], off_from: '22:00', off_to: '06:00', ...more });
  const router = createMockRouter({
    uci: { flux: { s1: sec('Kids'), s2: sec('Kids'), s3: sec('Home'), s4: sec('Kids', { origin: 'gateway' }) } }
  });
  try {
    assert.equal(await moveSchedules(renamed), 2);
    const name = (id: string) => router.uci.flux[id]?.ssid;
    assert.deepEqual([name('s1'), name('s2'), name('s3'), name('s4')], ['Teens', 'Teens', 'Home', 'Kids'], "the Gateway's copy stays");
    const n = router.calls.length;
    assert.equal(await moveSchedules(new Map()), 0);
    assert.equal(router.calls.length, n, 'nothing renamed: nothing asked');
  } finally {
    router.restore();
  }
});

test('followRenames: moves schedules, then the access points; says when one of them fails', async () => {
  const net = (ssid: string) => [{ ssids: [{ ifaceId: 'a', ssid }] }] as unknown as WifiRadio[];
  const run = async (from: string, to: string, over: Record<string, unknown> = {}) => {
    const log: string[] = [];
    await followRenames(net(from), net(to), {
      moveSchedules: async (m: ReadonlyMap<string, string>) => (log.push(`move ${[...m].join()}`), 1),
      mirrorToAdoptedAps: async () => (log.push('mirror'), [{ ok: true }]),
      toast: (_: string, kind: string) => void log.push(kind),
      ...over
    } as never);
    return log;
  };
  assert.deepEqual(await run('A', 'A'), []);
  assert.deepEqual(await run('A', 'B'), ['move A,B', 'mirror']);
  assert.deepEqual(await run('A', 'B', { moveSchedules: async () => 0 }), [], 'no schedule: nothing to copy');
  assert.deepEqual(await run('A', 'B', { mirrorToAdoptedAps: async () => [{ ok: false }] }), ['move A,B', 'warning']);
  assert.deepEqual(await run('A', 'B', { moveSchedules: async () => Promise.reject(new Error('no')) }), ['error']);
});

test('the runner turns nothing off while the clock is not set after a start (HW-100)', () => {
  const uc = readFileSync('openwrt/files/usr/libexec/flux/wifi-sched.uc', 'utf8');
  assert.match(uc, /if \(known && inQuietWindow\(/);
  assert.match(uc, /\/var\/state\/dnsmasqsec/, "OpenWrt's own marker (/etc/hotplug.d/ntp/25-dnsmasqsec, read on 25.12.7)");
  assert.match(uc, /CLOCK_WAIT_SEC = 900/, 'without internet it counts after 15 minutes');
});

// Behaviour with the real ucode: scripts/test/wifisched-checks.sh, part HW-118.
test('HW-118: a network that stays silent after its quiet hours: its radio is restarted, not the whole Wi-Fi', () => {
  const uc = readFileSync('openwrt/files/usr/libexec/flux/wifi-sched.uc', 'utf8');
  assert.doesNotMatch(uc, /'wifi', 'reload'/, 'does nothing while the settings are the same');
  assert.match(uc, /radioCall\('down', radio\);\s+radioCall\('up', radio\);/);
  assert.match(uc, /filter\(keys\(nextDown\), \(n\) => silent\[radioOf\[n\]\]\)/, 'others in quiet hours go off again');
});

test('SSID length is checked in UTF-8 bytes', () => {
  const t = { enabled: true, days: ['mon'] as 'mon'[], offFrom: '21:00', offTo: '07:00' };
  assert.equal(validateWifiSchedule({ ...t, ssid: 'a'.repeat(32) }), null);
  assert.ok(validateWifiSchedule({ ...t, ssid: 'é'.repeat(17) }), '34 bytes');
});

test('network picker and "Schedule all SSIDs" stay in step both ways (user request 2026-12-21)', () => {
  const all = ['Guest', 'Home', 'IoT'];
  let sel = toggleSsid(['Home'], 'Guest', all);
  assert.deepEqual(sel, ['Guest', 'Home'], 'multi-select keeps network order');
  assert.equal(coversAll(sel, all), false);
  sel = toggleSsid(sel, 'IoT', all);
  assert.equal(coversAll(sel, all), true, 'picking every network turns the toggle on');
  sel = toggleSsid(sel, 'Home', all);
  assert.equal(coversAll(sel, all), false, 'dropping one turns it off');
  assert.deepEqual(selectAllSsids(true, all, ['Home']), all, 'toggle on selects everything');
  assert.deepEqual(selectAllSsids(false, all, ['Guest', 'IoT']), ['Guest', 'IoT'], 'toggle off keeps a partial pick');
  assert.deepEqual(selectAllSsids(false, all, all), ['Guest'], 'toggle off from all leaves one network');
  assert.equal(coversAll([], []), false);
});

test('management guard: scheduling a LAN SSID off is a warning; guest/IoT are not', () => {
  const nets = [
    { ssid: 'Home', network: 'lan' },
    { ssid: 'Guest', network: 'guest' }
  ];
  assert.equal(scheduleRisk(['Guest'], nets).length, 0);
  assert.equal(scheduleRisk(['Home', 'Guest'], nets).length, 1);
  assert.match(scheduleRisk(['Home'], nets)[0]!, /Home/);
  const panel = readFileSync('src/components/wireless/WifiSchedulePanel.svelte', 'utf8');
  assert.match(panel, /scheduleRisk\(draft\.ssids, networks\)/);
  assert.match(panel, /open=\{pending !== null\}/);
});

test('scheduleNetworks: AP SSIDs only, one per SSID, LAN wins across bands', () => {
  assert.deepEqual(
    scheduleNetworks([
      { ssid: 'Home', mode: 'ap', network: 'guest' },
      { ssid: 'Home', mode: 'ap', network: 'lan' },
      { ssid: 'Uplink', mode: 'sta', network: 'wwan' },
      { ssid: '', mode: 'ap', network: 'lan' }
    ]),
    [{ ssid: 'Home', network: 'lan' }]
  );
  assert.equal(formatScheduleDays(['sat', 'sun']), 'Weekends');
  assert.equal(formatScheduleDays(['mon', 'wed']), 'Mon, Wed');
});

test('helper re-asserts off after a wifi reload, skips WDS/multi-AP backhaul, self-cleans its cron line', () => {
  const uc = readFileSync('openwrt/files/usr/libexec/flux/wifi-sched.uc', 'utf8');
  assert.match(uc, /if \(up === true\) push\(actions, \{ op: 'down'/);
  assert.match(uc, /c\.wds == '1'[\s\S]*c\.multi_ap/);
  assert.match(uc, /let removeCron = enabledCount == 0 && !length\(keys\(nextDown\)\)/);
  assert.match(uc, /cron\.update/);
  assert.match(uc, /chmod\(CRON_PATH \+ '\.flux-tmp', 0o600\)/);
  // Behaviour on a real 25.12 rootfs: scripts/test/wifisched-checks.sh (dummy links, container only).
  assert.match(readFileSync('scripts/test/wifisched-checks.sh', 'utf8'), /refusing: container shares the host network namespace/);
});

// HIL W6: the router runs the schedule on its own clock and zone. "Off now" uses the router wall clock
// (epoch + router offset, read through UTC fields), so a browser in another zone does not change it.
test('isInQuietWindow + routerWallClock: judged on the router clock, whatever the browser zone', () => {
  const sched = { enabled: true, days: ['wed'] as 'wed'[], offFrom: '04:30', offTo: '04:40' };
  const epoch = Date.UTC(2026, 11, 23, 4, 35) / 1000; // Wed 04:35 UTC
  assert.equal(isInQuietWindow(sched, routerWallClock({ nowSec: epoch, offsetSec: 0 })), true, 'UTC router: inside');
  // Same instant on a router set to IST (+05:30) is 10:05 local: outside.
  assert.equal(isInQuietWindow(sched, routerWallClock({ nowSec: epoch, offsetSec: 19800 })), false, 'IST router: outside');
  assert.equal(isInQuietWindow(sched, routerWallClock({ nowSec: epoch, offsetSec: 0 }, 6 * 60_000)), false, '6 min later');
});
