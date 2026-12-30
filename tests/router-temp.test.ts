// System card temperature (U-R-thermal): read through `flux.monitor thermal`, never `file.read` of /sys.
// rpcd checks file ACLs against the symlink-resolved path (/sys/devices/..., different per board), so a
// session read of /sys/class/thermal/* is always denied (verified on a 25.12 router, 2026-12-16).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as v from 'valibot';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { getHardwareTelemetry, routerTempC } from '../src/lib/net';
import { MonitorThermal } from '../src/lib/schemas';
import { mockCall } from '../src/lib/mockUbus';
import { tempTone } from '../src/lib/overview';
import { readUi } from './helpers/source';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const s = (milliC: number, kind: 'thermal' | 'hwmon' = 'thermal', id = 'x') => ({ kind, id, label: id, milliC });

const base = {
  'network.device.status': () => ({}),
  'flux.clients.get': () => ({ available: true, neighbors: [], fdb: [] })
};

test('routerTempC: hottest plausible sensor across any number of zones / hwmon chips', () => {
  // Shape seen on a real router: one zone mirrored in hwmon plus a Wi-Fi chip sensor.
  assert.equal(routerTempC([s(26520), s(26520, 'hwmon'), s(29000, 'hwmon'), s(29000, 'hwmon')]), 29);
  assert.equal(routerTempC([s(61000, 'hwmon', 'sfp')]), 61, 'hwmon-only boards (no thermal zone)');
  assert.equal(routerTempC([s(40000), s(52499), s(38000)]), 52, 'order does not matter; rounds to whole °C');
  assert.equal(routerTempC([]), null, 'boards with no sensor (x86 VM, some MIPS) show none');
  assert.equal(routerTempC([s(-5000)]), -5, 'cold but plausible');
  assert.equal(routerTempC([s(-274000), s(200000), s(Number.NaN)]), null, 'error / implausible values ignored');
  assert.equal(routerTempC([s(-274000), s(45000)]), 45);
});

test('MonitorThermal schema: bad items dropped, wrong shape reads as no sensors', () => {
  const r = v.parse(MonitorThermal, {
    sensors: [s(45000), { kind: 'thermal', milliC: '45000' }, { milliC: 30000 }, null, { kind: 'odd', milliC: 31000 }]
  });
  assert.deepEqual(r.sensors.map((x) => x.milliC), [45000, 30000, 31000]);
  assert.equal(r.sensors[2].kind, 'hwmon');
  assert.deepEqual(v.parse(MonitorThermal, { sensors: 'x' }).sensors, []);
  assert.deepEqual(v.parse(MonitorThermal, {}).sensors, []);
});

test('getHardwareTelemetry reads flux.monitor thermal and never file.read under /sys', async () => {
  const router = createMockRouter({
    handlers: {
      ...base,
      'flux.monitor.thermal': () => ({ sensors: [s(26520), s(29000, 'hwmon', 'hwmon1/temp1')] })
    }
  });
  try {
    const hw = await getHardwareTelemetry();
    assert.equal(hw.tempC, 29);
    assert.ok(router.calls.some((c) => c.object === 'flux.monitor' && c.method === 'thermal'));
    assert.ok(!router.calls.some((c) => c.object === 'file' && String(c.params.path ?? '').startsWith('/sys/')));
  } finally {
    router.restore();
  }
});

test('getHardwareTelemetry: no temperature (not an error) when the node lacks the method, is denied, or replies junk', async () => {
  for (const reply of [() => ubusError(3), () => ubusError(6), () => ({ sensors: [{ milliC: 'hot' }] }), () => ({ sensors: [] })]) {
    const router = createMockRouter({ handlers: { ...base, 'flux.monitor.thermal': reply } });
    try {
      const hw = await getHardwareTelemetry();
      assert.equal(hw.tempC, null);
      assert.deepEqual(hw.ports, []);
    } finally {
      router.restore();
    }
  }
});

test('flux.monitor helper: thermal method is board-agnostic and in the read ACL; no /sys file ACL left', () => {
  const sh = read('openwrt/files/usr/libexec/rpcd/flux.monitor');
  assert.match(sh, /"thermal":\{\}/, 'listed');
  assert.match(sh, /\n\t\t\tthermal\) emit_thermal ;;/, 'dispatched');
  const fn = sh.slice(sh.indexOf('emit_thermal() {'), sh.indexOf('emit_capabilities() {'));
  assert.match(fn, /lsdir\(tz\)/, 'enumerates thermal zones');
  assert.match(fn, /lsdir\(hm\)/, 'enumerates hwmon chips');
  assert.match(fn, /\^temp\(\[0-9\]\+\)_input\$/, 'every hwmon temp input');
  assert.doesNotMatch(fn, /thermal_zone\d|hwmon\d/, 'no fixed zone or chip index');
  assert.doesNotMatch(fn, /board|model|compatible/i, 'no board identity');
  assert.match(fn, /-40000 \|\| m > 150000/, 'implausible values skipped');
  const ucodeSrc = fn.slice(fn.indexOf("ucode -e '") + 10, fn.lastIndexOf("' 2>/dev/null"));
  assert.doesNotMatch(ucodeSrc, /'/, 'ucode source has no single quote (would end the shell string)');
  assert.match(fn, /\|\| printf '\{"sensors":\[\]\}\\n'/, 'falls back to an empty list');

  const acl = JSON.parse(read('openwrt/files/usr/share/rpcd/acl.d/flux.json'));
  type Group = { read?: { ubus?: Record<string, string[]> } };
  const groups = Object.values(acl) as Group[];
  const monitorReads = groups.map((g) => g.read?.ubus?.['flux.monitor']).filter((m): m is string[] => Array.isArray(m));
  assert.equal(monitorReads.length, 2);
  for (const m of monitorReads) assert.ok(m.includes('thermal'), 'every role that reads monitor status reads thermal');
  assert.doesNotMatch(read('openwrt/files/usr/share/rpcd/acl.d/flux.json'), /\/sys\/class\/thermal/);
});

test('mock router (dev/demo) answers flux.monitor thermal', async () => {
  const r = v.parse(MonitorThermal, await mockCall('flux.monitor', 'thermal', {}));
  assert.ok(r.sensors.length > 0);
  assert.equal(typeof routerTempC(r.sensors), 'number');
});

test('System card: temperature and uptime are separate labelled pills; temperature toned by heat', () => {
  assert.equal(tempTone(null), 'ok');
  assert.equal(tempTone(45), 'ok');
  assert.equal(tempTone(70), 'warn');
  assert.equal(tempTone(84), 'warn');
  assert.equal(tempTone(85), 'crit');
  const card = readUi('src/components/overview/OverviewSystemCard.svelte');
  assert.match(card, /\{#if hw\.tempC != null\}\s*<span class="sys-stat t-\{tempTone\(hw\.tempC\)\}"/, 'temp pill only when a sensor exists');
  assert.match(card, /name="i-temp"[\s\S]*sr-only">Temperature</);
  assert.match(card, /name="i-timer"[\s\S]*sr-only">Uptime</);
  assert.doesNotMatch(card, /°C · /, 'no longer one run-on chip');
  assert.match(read('src/components/IconSprite.svelte'), /<symbol id="i-temp"/);
  const css = read('src/app.css');
  for (const t of ['ok', 'warn', 'crit']) assert.match(css, new RegExp(`\\.sys-stat\\.t-${t}\\{[^}]*color:var\\(--${t === 'ok' ? 'good' : t}-text\\)`));
});

// HW-94: the limit per radio comes from the driver and is part of a reply every Wi-Fi page may read.
test('flux.monitor capabilities: networks per radio, from the driver, nothing without Wi-Fi', () => {
  const sh = read('openwrt/files/usr/libexec/rpcd/flux.monitor');
  const fn = sh.slice(sh.indexOf('wifi_ap_limits() {'), sh.indexOf('emit_downtime_log() {'));
  assert.match(fn, /\[ -f \/usr\/lib\/ucode\/nl80211\.so \] \|\| return 0/, 'no Wi-Fi, no error');
  assert.match(fn, /interface_combinations/);
  const src = fn.slice(fn.indexOf("ucode -e '") + 10, fn.lastIndexOf("' 2>/dev/null"));
  assert.doesNotMatch(src, /'/, 'ucode source has no single quote (would end the shell string)');
  assert.match(sh, /json_add_object apLimits/);
});
