import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  clearMonitorHistory,
  downtimeCsv,
  formatDuration,
  loadMonitorSnapshot,
  runConnectivityProbe,
  runSpeedTest,
  saveMonitorConfig,
  speedHistoryCsv,
  summarizeDowntime,
  validateMonitorConfig,
  validateServerTarget,
  DEFAULT_MONITOR_CONFIG,
  type WanEvent
} from '../src/lib/monitor';
import { probeCapabilities } from '../src/lib/capabilities';
import { readSource } from './helpers/source';
import { getWan } from '../src/lib/net';
import { FEATURE_APPS } from '../src/lib/software';

test('monitor pure helpers format durations, validate server hosts, and escape CSV formulas', () => {
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(45), '45s');
  assert.equal(formatDuration(195), '3m 15s');
  assert.equal(formatDuration(3660), '1h 1m');
  assert.equal(formatDuration(90000), '1d 1h');

  assert.equal(validateServerTarget('netperf.bufferbloat.net'), true);
  assert.equal(validateServerTarget('iperf.he.net:5201'), true);
  assert.equal(validateServerTarget('192.168.1.50:5201'), true);
  assert.equal(validateServerTarget('bad host; rm -rf /'), false);
  assert.equal(validateServerTarget('-H evil'), false);
  assert.equal(validateServerTarget('host:99999'), false);

  assert.equal(validateMonitorConfig(DEFAULT_MONITOR_CONFIG), null);
  assert.match(validateMonitorConfig({ ...DEFAULT_MONITOR_CONFIG, probeTarget: 'not valid!!' }) || '', /Probe target/);
  assert.match(validateMonitorConfig({ ...DEFAULT_MONITOR_CONFIG, probeIntervalMin: 120 }) || '', /Probe interval/);
  assert.match(validateMonitorConfig({ ...DEFAULT_MONITOR_CONFIG, iperfServer: 'host;bad' }) || '', /iperf3 server/);
  assert.match(validateMonitorConfig({ ...DEFAULT_MONITOR_CONFIG, iperfServer: '1.1.1.1' }) || '', /DNS\/ping IP/);
  assert.match(validateMonitorConfig({ ...DEFAULT_MONITOR_CONFIG, speedCronTime: '25:99' }) || '', /24-hour time/);

  const csvD = downtimeCsv([
    { ts: 1700000000, iface: '=wan', action: 'down', ip: '', durationSec: 0, source: 'hotplug' },
    { ts: 1700000042, iface: 'wan', action: 'up', ip: '203.0.113.47', durationSec: 42, source: 'hotplug' }
  ]);
  assert.match(csvD, /,'=wan,down,/);
  assert.match(csvD, /,hotplug,42,/);

  const csvS = speedHistoryCsv([
    { ts: 1700000100, backend: 'netperf', server: 'netperf.bufferbloat.net', downMbps: 250.4, upMbps: 50.2, pingMs: 11.2, loadedPingMs: 19.5 }
  ]);
  assert.match(csvS, /,250\.40,50\.20,11\.2,19\.5$/m);
});

test('summarizeDowntime tracks completed outages, ongoing downtime, and availability', () => {
  const base = 1700000000;
  const events: WanEvent[] = [
    { ts: base, iface: 'wan', action: 'down', ip: '', durationSec: 0 },
    { ts: base + 60, iface: 'wan', action: 'up', ip: '203.0.113.10', durationSec: 60 },
    { ts: base + 300, iface: 'probe', action: 'down', ip: '1.1.1.1', durationSec: 0, source: 'probe' }
  ];
  const s = summarizeDowntime(events, base + 360);
  assert.equal(s.outageCount, 2);
  assert.equal(s.currentlyDown, true);
  assert.equal(s.totalDowntimeSec, 120);
  assert.equal(s.lastOutage?.iface, 'probe');
  assert.equal(s.lastOutage?.durationSec, 60);
  assert.ok(s.availabilityPct !== null && s.availabilityPct < 100 && s.availabilityPct > 60);
});

test('monitor.ts loads flux.monitor capabilities/logs, runs probe & speedtest, saves UCI+cron, and guards concurrent LuCI edits', async () => {
  const storedCron = '0 4 * * * /sbin/reboot # flux-reboot\n';
  const router = createMockRouter({
    uci: {
      network: {
        wan: { '.type': 'interface', proto: 'dhcp', device: 'eth1' }
      },
      flux: {}
    },
    files: {
      '/etc/crontabs/root': storedCron
    },
    objects: {
      'flux.monitor': { status: {}, downtime_log: {}, speed_history: {}, speed_job: {}, capabilities: {}, probe_now: {}, run_speedtest: {}, clear_history: {} }
    },
    handlers: {
      'network.interface.dump': () => ({
        interface: [{ interface: 'wan', up: true, proto: 'dhcp', device: 'eth1', uptime: 1200 }]
      }),
      'flux.monitor.capabilities': (_p, { uci }) => {
        const m = uci.flux?.monitor ?? {};
        return {
          available: true,
          tools: { netperf: true, iperf3: true, cli: false, http: true, ping: true },
          preferredBackend: 'netperf',
          config: {
            persistFlash: m.persist_flash === '1',
            probeEnabled: m.probe_enabled === '1',
            probeIntervalMin: Number(m.probe_interval_min) || 5,
            probeTarget: m.probe_target || '1.1.1.1',
            speedBackend: m.speed_backend || 'auto',
            iperfServer: m.iperf_server || '',
            speedCron: m.speed_cron || 'off',
            speedCronTime: m.speed_cron_time || '04:15'
          }
        };
      },
      'flux.monitor.status': () => ({
        available: true,
        probeDown: false,
        probeDownSince: 0,
        events: [{ ts: 1700000100, iface: 'wan', action: 'up', ip: '203.0.113.10', durationSec: 30, source: 'hotplug' }],
        results: [{ ts: 1700000200, backend: 'netperf', server: 'netperf.bufferbloat.net', downMbps: 312.5, upMbps: 61.4, pingMs: 10.2, loadedPingMs: 16.8 }],
        job: { running: false }
      }),
      'flux.monitor.speed_job': () => ({
        running: false,
        ok: true,
        phase: 'Complete',
        result: { ts: 1700000500, backend: 'http', server: 'speed.cloudflare.com', downMbps: 410.2, upMbps: 95.4, pingMs: 8.4, loadedPingMs: 0 }
      }),
      'flux.monitor.probe_now': () => ({ ok: true, reachable: true, target: '1.1.1.1', latencyMs: 9.8, ts: 1700000300 }),
      'flux.monitor.run_speedtest': (p) => {
        if (p.backend === 'iperf3' && !p.server) return { ok: false, error: 'Enter an iperf3 server host first' };
        if (p.backend === 'http') return { ok: true, started: true, backend: 'http' };
        return {
          ok: true,
          result: { ts: 1700000400, backend: 'netperf', server: 'netperf.bufferbloat.net', downMbps: 325.1, upMbps: 62.0, pingMs: 9.5, loadedPingMs: 15.2 }
        };
      },
      'flux.monitor.clear_history': () => ({ ok: true })
    }
  });

  try {
    const caps = await probeCapabilities();
    assert.equal(caps.hasMonitor, true);

    const snap = await loadMonitorSnapshot();
    assert.equal(snap.available, true);
    assert.equal(snap.tools.netperf, true);
    assert.equal(snap.events.length, 1);
    assert.equal(snap.results[0].downMbps, 312.5);

    const probe = await runConnectivityProbe();
    assert.equal(probe.reachable, true);
    assert.equal(probe.latencyMs, 9.8);

    const sp = await runSpeedTest('netperf', '');
    assert.equal(sp.downMbps, 325.1);

    const spHttp = await runSpeedTest('http', '');
    assert.equal(spHttp.backend, 'http');
    assert.equal(spHttp.downMbps, 410.2);

    await assert.rejects(() => runSpeedTest('iperf3', 'bad;server'), /valid hostname/);

    // Save config writes UCI flux.monitor + preserves existing # flux-reboot cron
    await saveMonitorConfig({
      persistFlash: true,
      probeEnabled: true,
      probeIntervalMin: 5,
      probeTarget: '8.8.8.8',
      speedBackend: 'netperf',
      iperfServer: '',
      speedCron: 'every6h',
      speedCronTime: DEFAULT_MONITOR_CONFIG.speedCronTime
    });
    assert.equal(router.uci.flux.monitor.persist_flash, '1');
    assert.equal(router.uci.flux.monitor.probe_target, '8.8.8.8');
    const cronTxt = router.files['/etc/crontabs/root'];
    assert.match(cronTxt, /# flux-reboot/);
    assert.match(cronTxt, /# flux-wan-probe/);
    assert.match(cronTxt, /15 \*\/6 \* \* \* .* # flux-speedtest/);

    // These saves keep the probe on explicitly: the default is off since R8.
    const PROBE_ON = { ...DEFAULT_MONITOR_CONFIG, probeEnabled: true };
    await saveMonitorConfig({ ...PROBE_ON, speedCron: 'hourly' });
    assert.match(router.files['/etc/crontabs/root'], /15 \* \* \* \* .* # flux-speedtest/);
    await saveMonitorConfig({ ...PROBE_ON, speedCron: 'every12h' });
    assert.match(router.files['/etc/crontabs/root'], /15 \*\/12 \* \* \* .* # flux-speedtest/);
    await saveMonitorConfig({ ...PROBE_ON, speedCron: 'daily', speedCronTime: '22:30' });
    assert.match(router.files['/etc/crontabs/root'], /30 22 \* \* \* .* # flux-speedtest/);
    assert.equal(router.uci.flux.monitor.speed_cron_time, '22:30');
    await saveMonitorConfig({ ...PROBE_ON, speedCron: 'weekly', speedCronTime: '09:05' });
    assert.match(router.files['/etc/crontabs/root'], /5 9 \* \* 0 .* # flux-speedtest/);
    assert.match(router.files['/etc/crontabs/root'], /\*\/5 \* \* \* \* .* # flux-wan-probe/);

    await saveMonitorConfig({ ...DEFAULT_MONITOR_CONFIG, probeEnabled: false });
    assert.equal(router.uci.flux.monitor.probe_enabled, '0');
    assert.ok(!router.files['/etc/crontabs/root'].includes('# flux-wan-probe'));

    await clearMonitorHistory('speed');

    // Concurrent external UCI edits to /etc/config/flux must block silent overwrite
    router.stagedChanges.flux = [['set', 'monitor', 'probe_target', '9.9.9.9']];
    await assert.rejects(
      () => saveMonitorConfig({ ...DEFAULT_MONITOR_CONFIG, probeEnabled: false }),
      /Pending LuCI changes/
    );
    delete router.stagedChanges.flux;
  } finally {
    router.restore();
  }
});

test('monitor.ts degrades cleanly when flux.monitor is absent or permission denied / busy', async () => {
  const router = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [{ interface: 'wan', up: true, proto: 'dhcp', device: 'eth1', uptime: 600 }]
      }),
      'flux.monitor.capabilities': () => ubusError(4),
      'flux.monitor.status': () => ubusError(4),
      'flux.monitor.run_speedtest': () => ({ ok: false, busy: true, error: 'A speed test is already in progress.' })
    }
  });

  try {
    const snap = await loadMonitorSnapshot();
    assert.equal(snap.available, false);
    assert.equal(snap.wanUp, true);
    assert.equal(snap.wanUptimeSec, 600);
    assert.deepEqual(snap.events, []);
    await assert.rejects(() => runSpeedTest('auto', ''), /already in progress/);
  } finally {
    router.restore();
  }
});

test('OpenWrt packaging, ACLs, hotplug, rpcd helper, and UI wiring stay in sync', () => {
  const acl = JSON.parse(readFileSync(join(process.cwd(), 'openwrt/files/usr/share/rpcd/acl.d/flux.json'), 'utf8'));
  assert.ok(acl.flux.read.ubus['flux.monitor'].includes('downtime_log'));
  assert.ok(acl.flux.write.ubus['flux.monitor'].includes('run_speedtest'));
  assert.ok(acl['flux-readonly'].read.ubus['flux.monitor'].includes('speed_history'));
  assert.equal(Object.keys(acl['flux-readonly'].write).length, 0);

  const mk = readFileSync(join(process.cwd(), 'openwrt/Makefile'), 'utf8');
  assert.match(mk, /flux\.monitor/);
  assert.match(mk, /99-flux-wan/);
  assert.match(mk, /flux-wan-events\.jsonl/);
  assert.match(mk, /\+ucode-mod-fs/);

  const hp = readFileSync(join(process.cwd(), 'openwrt/files/etc/hotplug.d/iface/99-flux-wan'), 'utf8');
  assert.match(hp, /firewall\.\$\{z\}\.network/);
  assert.match(hp, /\/tmp\/flux-wan-events\.jsonl/);

  const rpcd = readFileSync(join(process.cwd(), 'openwrt/files/usr/libexec/rpcd/flux.monitor'), 'utf8');
  assert.match(rpcd, /speedtest-netperf\.sh/);
  assert.match(rpcd, /flux-speedtest\.lock/);
  assert.match(rpcd, /--connect-timeout 4000/);
  assert.match(rpcd, /speed\.cloudflare\.com/);
  assert.match(rpcd, /reap_stale_lock/);
  assert.match(rpcd, /\/etc\/ssl\/cert\.pem/);
  assert.match(rpcd, /--ca-certificate=\/etc\/ssl\/cert\.pem/);
  assert.match(rpcd, /-X POST -H "Expect:" -H "Content-Type: application\/octet-stream" --data-binary "@\$\{up_tmp\}"/);
  // capabilities JSON is built with jshn so UCI strings are escaped (no printf-built JSON)
  assert.match(rpcd, /json_add_boolean curl /);
  assert.match(rpcd, /json_add_string probeTarget "\$\{probe_tgt\}"/);
  assert.doesNotMatch(rpcd, /"probeTarget":"%s"/);
  assert.match(rpcd, /rows\s*=\s*reverse\(rows\);/);
  assert.match(rpcd, /is_dns_only_ip/);
  assert.ok(!/json_err_str[\s\S]{0,200}"Speed test failed"/.test(rpcd), 'json_err_str fallback must not mask errors as "Speed test failed"');

  // Every ucode snippet that reads stdin must import { stdin } from "fs" (not a global in OpenWrt 25.12 ucode)
  const ucodeSnippets = rpcd.match(/ucode -e '[\s\S]*?'/g) || [];
  assert.ok(ucodeSnippets.length >= 6);
  for (const snippet of ucodeSnippets) {
    if (snippet.includes('stdin.read')) {
      assert.match(snippet, /import\s*\{\s*stdin\s*\}\s*from\s*["']fs["']/, `ucode stdin call missing fs import: ${snippet.slice(0, 80)}`);
    }
  }

  assert.ok(acl.flux.read.ubus['flux.monitor'].includes('speed_job'));
  assert.equal(FEATURE_APPS.find((a) => a.id === 'speedtest')?.pkg, 'curl');

  const speedUi = readSource('src/screens/SpeedUptime.svelte');
  assert.match(speedUi, /usesServer\(engine\) && s !== '' && DNS_ONLY_IPS\.has\(s\)/);
  assert.match(speedUi, /export const usesServer = \(engine: SpeedBackend\) => engine === 'netperf' \|\| engine === 'iperf3';/);
  assert.match(speedUi, /Cloudflare HTTPS · Recommended/);
  assert.match(speedUi, /Save across reboots/);
  assert.match(speedUi, /Automated speed test/);
  assert.ok(!/<details class="adv"[\s\S]*Automated speed test/.test(speedUi), 'Automated speed test schedule should use a flat toggle instead of a nested details card');

  const ddns = readFileSync(join(process.cwd(), 'src/screens/Ddns.svelte'), 'utf8');
  assert.match(ddns, /class="u-max-w-720 u-w-100p u-m-0-auto u-flex u-justify-center"[\s\S]*Add a hostname/);
});

test('monitor.ts surfaces backend speed_job errors and validates iperf3 empty server', async () => {
  const router = createMockRouter({
    handlers: {
      'flux.monitor.run_speedtest': (p) => {
        if (p.backend === 'iperf3' && !p.server) return { ok: false, error: 'Enter an iperf3 server host first.' };
        return { ok: true, started: true, backend: String(p.backend || 'http') };
      },
      'flux.monitor.speed_job': () => ({
        running: false,
        ok: false,
        phase: 'Failed',
        error: 'iperf3 (iperf.he.net) failed: the server is busy running a test.'
      })
    }
  });
  try {
    await assert.rejects(() => runSpeedTest('iperf3', ''), /Enter an iperf3 server host/);
    await assert.rejects(() => runSpeedTest('iperf3', 'iperf.he.net'), /server is busy running a test/);

    const routerStale = createMockRouter({
      handlers: {
        'network.interface.dump': () => ({ interface: [{ interface: 'wan', up: true, uptime: 100 }] }),
        'flux.monitor.capabilities': () => ({
          available: true,
          tools: { netperf: false, iperf3: true, cli: false, http: true, ping: true },
          preferredBackend: 'http',
          config: { persistFlash: false, probeEnabled: false, probeIntervalMin: 5, probeTarget: '1.1.1.1', speedBackend: 'auto', iperfServer: '1.1.1.1', speedCron: 'off' }
        }),
        'flux.monitor.status': () => ({
          available: true,
          events: [{ ts: 100, iface: 'wan', action: 'down', durationSec: 0 }, { ts: 200, iface: 'wan', action: 'up', durationSec: 100 }],
          results: [{ ts: 100, backend: 'http', server: 'speed.cloudflare.com', downMbps: 50, upMbps: 10, pingMs: 5, loadedPingMs: 0 }, { ts: 200, backend: 'http', server: 'speed.cloudflare.com', downMbps: 111.3, upMbps: 90.4, pingMs: 5.3, loadedPingMs: 0 }],
          job: { running: false }
        })
      }
    });
    try {
      const sanitized = await loadMonitorSnapshot();
      assert.equal(sanitized.config.iperfServer, '');
      assert.equal(sanitized.results[0].downMbps, 111.3);
      assert.equal(sanitized.events[0].ts, 200);
    } finally {
      routerStale.restore();
    }
  } finally {
    router.restore();
  }
});

test('summarizeDowntime ignores duplicate closing up events, getWan handles bridge AP lan default route, and flux.monitor closes stale down logs', async () => {
  const base = 1700001000;
  const deduped = summarizeDowntime(
    [
      { ts: base, iface: 'wan', action: 'down', ip: '', durationSec: 0, source: 'hotplug' },
      { ts: base + 40, iface: 'probe', action: 'up', ip: '1.1.1.1', durationSec: 40, source: 'probe' },
      { ts: base + 55, iface: 'wan', action: 'up', ip: '203.0.113.5', durationSec: 55, source: 'hotplug' }
    ],
    base + 100
  );
  assert.equal(deduped.outageCount, 1);
  assert.equal(deduped.currentlyDown, false);
  assert.equal(deduped.totalDowntimeSec, 40);

  // Wired/Adopted AP: wan port unplugged (up:false), lan bridge holds default route (up:true) -> up:true
  const apRouter = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          { interface: 'loopback', up: true },
          { interface: 'wan', up: false, proto: 'dhcp' },
          { interface: 'lan', up: true, proto: 'static', uptime: 900, 'ipv4-address': [{ address: '192.168.1.2', mask: 24 }], route: [{ target: '0.0.0.0', nexthop: '192.168.1.1' }] }
        ]
      })
    }
  });
  try {
    const wanAp = await getWan();
    assert.equal(wanAp.up, true);
    assert.equal(wanAp.gateway, '192.168.1.1');
  } finally {
    apRouter.restore();
  }

  // Disconnected Gateway: wan up:false, lan has NO default route -> up:false
  const offlineGw = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({
        interface: [
          { interface: 'loopback', up: true },
          { interface: 'lan', up: true, proto: 'static', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], route: [] },
          { interface: 'wan', up: false, proto: 'dhcp' }
        ]
      })
    }
  });
  try {
    const wanGw = await getWan();
    assert.equal(wanGw.up, false);
  } finally {
    offlineGw.restore();
  }

  const rpcd = readFileSync(join(process.cwd(), 'openwrt/files/usr/libexec/rpcd/flux.monitor'), 'utf8');
  assert.match(rpcd, /_record_probe_up_if_open\(\)/);
  assert.match(rpcd, /last_action.*=.*"down"/);
  // HW-51: the path is WAN_DOWN_DIR (99-flux-wan's DOWN_DIR) so the probe test can stub it.
  assert.match(rpcd, /WAN_DOWN_DIR="\/tmp\/flux-wan-down"/);
  assert.match(rpcd, /rm -f "\$\{WAN_DOWN_DIR\}"\/\*/);
  // R8 (2026-12-14): the connectivity probe contacts a third party, so it is opt-in. The rpcd helper,
  // the UI defaults and a fresh install all agree on "off"; an existing explicit setting is kept.
  assert.match(rpcd, /uci -q get flux\.monitor\.probe_enabled 2>\/dev\/null \|\| echo 0/);
  assert.equal(DEFAULT_MONITOR_CONFIG.probeEnabled, false);
  assert.equal(DEFAULT_MONITOR_CONFIG.probeIntervalMin, 5);
  assert.equal(DEFAULT_MONITOR_CONFIG.probeTarget, '1.1.1.1');
  assert.equal(DEFAULT_MONITOR_CONFIG.speedCron, 'off');

  const uciDefaults = readFileSync(join(process.cwd(), 'openwrt/files/etc/uci-defaults/90-flux'), 'utf8');
  assert.match(uciDefaults, /if \[ -z "\$\(uci -q get flux\.monitor\.probe_enabled[^\n]*\n[\s\S]*?set flux\.monitor\.probe_enabled='0'/);
  assert.doesNotMatch(uciDefaults, /probe_enabled='1'/);
  assert.match(uciDefaults, /set flux\.monitor\.probe_interval_min='5'/);
  assert.match(uciDefaults, /set flux\.monitor\.probe_target='1\.1\.1\.1'/);
  assert.doesNotMatch(uciDefaults, /# flux-wan-probe/, 'a fresh install must not schedule the probe');
});

test('monitor preserves router event order across clock jumps and carries iface, cpuPct, and sqmActive (SPD-01..04)', async () => {
  const router = createMockRouter({
    handlers: {
      'network.interface.dump': () => ({ interface: [{ interface: 'wan', up: true, uptime: 120 }] }),
      'flux.monitor.capabilities': () => ({
        available: true,
        sqmActive: true,
        tools: { netperf: false, iperf3: false, cli: false, http: true, curl: true, ping: true },
        preferredBackend: 'http',
        config: { persistFlash: false, probeEnabled: false, probeIntervalMin: 5, probeTarget: '1.1.1.1', speedBackend: 'auto', iperfServer: '', speedCron: 'off', speedCronTime: '04:15' }
      }),
      'flux.monitor.status': () => ({
        available: true,
        eventsOrdered: true,
        events: [
          { ts: 1000, iface: 'probe', action: 'up', ip: 'speed.cloudflare.com', durationSec: 0, source: 'probe' },
          { ts: 4600, iface: 'hilif', action: 'down', ip: '', durationSec: 0, source: 'hotplug' }
        ],
        results: [
          { ts: 1000, backend: 'http', server: 'speed.cloudflare.com', downMbps: 24.1, upMbps: 12.2, pingMs: 6.1, loadedPingMs: 0, cpuPct: 94, iface: 'wan' }
        ],
        job: { running: false }
      })
    }
  });
  try {
    const snap = await loadMonitorSnapshot();
    assert.equal(snap.sqmActive, true);
    assert.equal(snap.events[0]?.action, 'up');
    assert.equal(snap.events[1]?.action, 'down');
    assert.equal(snap.results[0]?.cpuPct, 94);
    assert.equal(snap.results[0]?.iface, 'wan');
  } finally {
    router.restore();
  }

  const rpcd = readFileSync(join(process.cwd(), 'openwrt/files/usr/libexec/rpcd/flux.monitor'), 'utf8');
  assert.match(rpcd, /format_http_err\(\)/);
  assert.match(rpcd, /active_wan_iface\(\)/);
  assert.match(rpcd, /read_cpu_sample\(\)/);
  assert.match(rpcd, /json_add_boolean sqmActive/);
  assert.match(rpcd, /"eventsOrdered":true/);
});
