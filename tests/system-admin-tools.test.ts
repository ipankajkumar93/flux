import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  loadSystem, saveSystem, loadTimezones, normalizeTimezoneChoice,
  loadNtp, saveNtp, loadSsh, saveSsh,
  loadHttpsRedirect, setHttpsRedirect, loadDefaultPage, setDefaultPage,
  loadRebootSchedule, saveRebootSchedule,
  parseLedTriggers, buildLedTriggerOptions, parseLuciGetLeds, buildLedNetDevices,
  loadLeds, saveLed, addLed, deleteLed, setAllLeds, luciInstalled
} from '../src/lib/system';
import { getFirmware, getFreeStorageKb, listPackages, refreshPackageFeed, searchAvailablePackages, installPackage, removePackage } from '../src/lib/software';
import { listServices, runServiceAction, loadCronTasks, saveCronTasks } from '../src/lib/services';
import { shareablePath, loadUsb, setSmb, setDlna, ejectMount } from '../src/lib/usb';
import { loadKeepList, saveKeepList, downloadBackup, uploadFirmware, restoreBackup, factoryReset } from '../src/lib/firmware';
import { checkForUpdate, parseApkUpgradable } from '../src/lib/update';
import { overall, type Finding } from '../src/lib/doctor';
import { runChecks } from '../src/lib/doctorChecks';
import { loadVnstat, loadPerDevice } from '../src/lib/history';
import { wifiQrPayload, qrSvgData } from '../src/lib/qr';
import { setSession, type UbusClient } from '../src/lib/ubus';
import { formatRouterClock } from '../src/lib/adminView';

test('system.ts handles timezones, NTP, Dropbear SSH + keys, cron reboot schedule, and uhttpd home/HTTPS', async () => {
  const router = createMockRouter({
    uci: {
      system: {
        '@system[0]': { '.type': 'system', hostname: 'MyRouter', timezone: 'UTC', zonename: 'UTC' },
        ntp: { '.type': 'timeserver', enabled: '1', server: ['0.openwrt.pool.ntp.org'] }
      },
      dropbear: {
        '@dropbear[0]': { '.type': 'dropbear', Port: '2222', PasswordAuth: 'on', RootPasswordAuth: 'off' }
      },
      uhttpd: {
        main: { '.type': 'uhttpd', redirect_https: '0', index_page: ['index.html'] }
      }
    },
    files: {
      '/etc/dropbear/authorized_keys': 'ssh-ed25519 AAAAuser\n',
      '/etc/crontabs/root': '0 2 * * * /usr/bin/custom\n15 4 * * 0 /sbin/reboot # flux-reboot\n'
    },
    handlers: {
      'luci.getTimezones': () => ({
        'Asia/Kolkata': { tzstring: 'IST-5:30' },
        'America/New_York': { tzstring: 'EST5EDT,M3.2.0,M11.1.0' },
        'Europe/London': { tzstring: 'GMT0BST,M3.5.0/1,M10.5.0' },
        'Asia/Tokyo': { tzstring: 'JST-9' },
        'Asia/Singapore': { tzstring: '<+08>-8' },
        'Australia/Sydney': { tzstring: 'AEST-10AEDT,M10.1.0,M4.1.0/3' }
      })
    }
  });

  try {
    const sys = await loadSystem();
    assert.equal(sys.hostname, 'MyRouter');
    await saveSystem({ ...sys, hostname: 'HomeRouter' }, sys);
    assert.equal(router.uci.system['@system[0]'].hostname, 'HomeRouter');

    const tzs = await loadTimezones();
    assert.equal(tzs[0].zonename, 'UTC'); // UTC inserted when luci omits it
    const normCustom = normalizeTimezoneChoice(tzs, { zonename: 'Custom/Zone', timezone: 'XYZ0' });
    assert.equal(normCustom.zonename, 'Custom/Zone');

    await saveNtp(false, ['1.openwrt.pool.ntp.org']);
    assert.equal((await loadNtp()).enabled, false);

    const ssh = await loadSsh();
    assert.equal(ssh.port, '2222');
    assert.equal(ssh.rootPasswordAuth, false);
    await saveSsh({ ...ssh, port: '22', keys: 'ssh-ed25519 BBBBnew\n' });
    assert.equal(router.files['/etc/dropbear/authorized_keys'], 'ssh-ed25519 BBBBnew\n');

    // Refuses to enable the redirect while HTTPS cannot actually be served (anti-lockout).
    await assert.rejects(() => setHttpsRedirect(true), /no HTTPS listener/);
    router.uci.uhttpd.main.listen_https = ['0.0.0.0:443'];
    await assert.rejects(() => setHttpsRedirect(true), /No TLS library/);
    assert.equal(await loadHttpsRedirect(), false);
    router.stats['/lib/libustream-ssl.so'] = { type: 'file', size: 1024 };
    await setHttpsRedirect(true);
    assert.equal(await loadHttpsRedirect(), true);
    const httpsApply = router.calls.filter((c) => c.object === 'uci' && c.method === 'apply').pop();
    assert.deepEqual(httpsApply?.params, { rollback: true, timeout: 140 });

    await setDefaultPage(true);
    assert.equal(await loadDefaultPage(), true);
    await setDefaultPage(false);
    assert.equal(await loadDefaultPage(), false);
    assert.equal(router.uci.uhttpd.main.index_page, undefined);

    // Scheduled reboot refuses out-of-range fields and preserves other cron entries
    const rb = await loadRebootSchedule();
    assert.deepEqual(rb, { enabled: true, hour: 4, minute: 15, day: '0' });
    const cronBefore = router.files['/etc/crontabs/root'];
    for (const bad of [{ hour: 99 }, { minute: -5 }, { hour: NaN }, { minute: 2.5 }, { day: 'bad' }, { day: '7' }])
      await assert.rejects(saveRebootSchedule({ enabled: true, hour: 4, minute: 0, day: '*', ...bad }), /between 00:00 and 23:59/);
    assert.equal(router.files['/etc/crontabs/root'], cronBefore, 'nothing written');
    await saveRebootSchedule({ enabled: true, hour: 23, minute: 0, day: '*' });
    assert.match(router.files['/etc/crontabs/root'], /0 23 \* \* \* \/sbin\/reboot # flux-reboot/);
    assert.match(router.files['/etc/crontabs/root'], /0 2 \* \* \* \/usr\/bin\/custom/);
    await saveRebootSchedule({ enabled: false, hour: 4, minute: 0, day: '*' });
    assert.equal(router.files['/etc/crontabs/root'].includes('# flux-reboot'), false);
  } finally {
    router.restore();
  }
});

test('system.ts LEDs parse luci.getLEDs + sysfs triggers, classify LuCI netdev devices, and manage UCI rules', async () => {
  assert.deepEqual(parseLedTriggers('none timer [default-on] netdev'), ['none', 'timer', 'default-on', 'netdev']);
  assert.equal(buildLedTriggerOptions(['none', 'timer'], 'custom_trig').some((t) => t.value === 'custom_trig'), true);

  const parsedArr = parseLuciGetLeds({
    leds: [{ sysfs: 'blue:status', triggers: ['none', 'default-on'], active_trigger: 'default-on', brightness: 255 }]
  });
  assert.equal(parsedArr[0].sysfs, 'blue:status');

  const devs = buildLedNetDevices(
    {
      lo: { up: true },
      eth0: { up: true },
      lan1: { devtype: 'dsa', conduit: 'eth0', up: true },
      'br-lan': { type: 'bridge', up: true },
      'eth1.35': { devtype: 'vlan', up: true },
      'phy0-ap0': { devtype: 'wlan', up: true }
    },
    { interface: [{ interface: 'lan', device: 'br-lan' }, { interface: 'wan', device: 'eth1.35' }] },
    { radio0: { interfaces: [{ ifname: 'phy0-ap0', config: { mode: 'ap', ssid: 'Home-5G', network: ['lan'] } }] } }
  );
  assert.equal(devs.find((d) => d.value === 'br-lan')?.label, 'Bridge: "br-lan" (lan)');
  assert.equal(devs.find((d) => d.value === 'eth0')?.kind, 'switch');
  assert.equal(devs.find((d) => d.value === 'lan1')?.kind, 'port');
  assert.equal(devs.find((d) => d.value === 'eth1.35')?.kind, 'vlan');
  assert.equal(devs.find((d) => d.value === 'phy0-ap0')?.label, 'Wireless Network: Master "Home-5G" (lan)');

  const router = createMockRouter({
    uci: {
      system: {
        led1: { '.type': 'led', name: 'Status', sysfs: 'blue:status', trigger: 'netdev', dev: 'br-lan', interval: '50', mode: ['link', 'tx'], default: '1' },
        led2: { '.type': 'led', name: 'FallbackLed', sysfs: 'amber:wan', trigger: 'heartbeat', default: '1' }
      }
    },
    files: {
      '/sys/class/leds/amber:wan/trigger': 'none [heartbeat] default-on\n'
    },
    handlers: {
      'luci.getLEDs': () => ({
        'blue:status': { triggers: ['none', 'default-on', 'timer', 'netdev'], active_trigger: 'netdev' }
      })
    }
  });

  try {
    const leds = await loadLeds();
    assert.equal(leds.length, 2);
    assert.equal(leds[1].triggers.some((t) => t.value === 'heartbeat'), true);

    // Switching trigger clears stale netdev/timer options and clamps delay bounds
    await saveLed({ ...leds[0], trigger: 'timer', delayon: '999999', delayoff: '0' });
    assert.equal(router.uci.system.led1.dev, undefined);
    assert.equal(router.uci.system.led1.delayon, '60000');

    await assert.rejects(() => addLed({ name: 'Bad', sysfs: '', trigger: 'none', defaultOn: false, dev: '', interval: '', mode: [], delayon: '500', delayoff: '500' }), /Enter a sysfs LED/);
    await assert.rejects(() => addLed({ name: 'Bad', sysfs: '../etc', trigger: 'none', defaultOn: false, dev: '', interval: '', mode: [], delayon: '500', delayoff: '500' }), /only contain/);

    const newId = await addLed({ name: 'Power', sysfs: 'white:pwr', trigger: 'default-on', defaultOn: true, dev: '', interval: '', mode: [], delayon: '500', delayoff: '500' });
    assert.ok(newId);

    await setAllLeds(false);
    assert.equal(router.uci.system.led1.trigger, 'none');
    await deleteLed(newId);
    assert.equal(router.uci.system[newId], undefined);
  } finally {
    router.restore();
  }
});

test('software.ts, services.ts, and usb.ts validate names/paths and handle apk/rc/mounts edge cases', async () => {
  assert.equal(shareablePath('/mnt/usb/media', [{ device: '/dev/sda1', mountpoint: '/mnt/usb', fstype: 'ext4' }]), true);
  assert.equal(shareablePath('/mnt/usb/../etc', [{ device: '/dev/sda1', mountpoint: '/mnt/usb', fstype: 'ext4' }]), false);
  assert.equal(shareablePath('/etc', [{ device: '/dev/sda1', mountpoint: '/mnt/usb', fstype: 'ext4' }]), false);

  const router = createMockRouter({
    uci: {
      samba4: { s1: { '.type': 'sambashare', name: 'Flux', path: '/mnt/usb' } },
      minidlna: { config: { '.type': 'minidlna', enabled: '1', media_dir: ['/mnt/usb'] } }
    },
    files: {
      '/proc/mounts': '/dev/root /rom squashfs ro 0 0\n/dev/sda1 /mnt/usb ext4 rw 0 0\n',
      '/etc/crontabs/root': '*/5 * * * * /usr/bin/check\n0 4 * * * /sbin/reboot # flux-reboot\n'
    },
    handlers: {
      'system.board': () => ({ kernel: '6.6.70', release: { description: 'OpenWrt 25.12.6', target: 'x86/64' } }),
      'system.info': () => ({ storage: { free: 2048 * 1024 } }),
      'rc.list': () => ({ dnsmasq: { enabled: true, running: true }, cron: { enabled: true, running: false } })
    },
    execHandlers: [
      {
        match: (c, p) => c === 'apk' && p[0] === 'list',
        reply: () => ({ code: 0, stdout: 'zebra-1.0-r1 noarch\nsamba4-server-4.20-r1 aarch64\ntailscale-nginx-1.0-r1 aarch64\n' })
      },
      {
        match: (c, p) => c === 'apk' && p[0] === 'search',
        reply: () => ({ code: 0, stdout: 'sqm-scripts-1.6-r1 noarch\n' })
      },
      {
        match: (c) => c === '/bin/umount',
        reply: () => ({ code: 1, stderr: 'target is busy' })
      }
    ]
  });

  try {
    const fw = await getFirmware();
    assert.equal(fw.firmware, 'OpenWrt 25.12.6');
    assert.equal(await getFreeStorageKb(), 2048);

    const sw = await listPackages();
    assert.equal(sw.pm, 'apk');
    // Notable packages sorted first
    assert.equal(sw.packages[0].notable?.id, 'ksmbd');
    assert.equal(sw.packages[1].notable?.id, 'tailscale');

    await assert.rejects(() => searchAvailablePackages('apk', 'bad pkg; id'), /not a valid package name/);
    assert.equal((await searchAvailablePackages('apk', 'sqm')).length, 1);
    await assert.rejects(() => installPackage('apk', 'bad;pkg'), /Invalid package name/);
    await assert.rejects(() => removePackage('apk', '../bad'), /Invalid package name/);
    assert.equal((await refreshPackageFeed('apk')).ok, true);

    const svcs = await listServices();
    assert.equal(svcs.available, true);
    await assert.rejects(() => runServiceAction('bad;svc', 'restart'), /Invalid service name/);
    await runServiceAction('dnsmasq', 'restart');

    // service.list distinguishes oneshot init scripts ('No background task') from stopped daemons
    router.handlers['rc.list'] = () => ({
      dnsmasq: { enabled: true, running: true },
      firewall: { enabled: true, running: false },
      boot: { enabled: true, running: false },
      banip: { enabled: false, running: false }
    });
    router.handlers['service.list'] = () => ({
      dnsmasq: { instances: { cfg01: {} } },
      firewall: { triggers: [] }
    });
    const svcClassified = await listServices();
    assert.equal(svcClassified.services.find((s) => s.name === 'firewall')?.noBackgroundTask, true);
    assert.equal(svcClassified.services.find((s) => s.name === 'boot')?.noBackgroundTask, true);
    assert.equal(svcClassified.services.find((s) => s.name === 'banip')?.noBackgroundTask, false);

    const crons = await loadCronTasks();
    assert.equal(crons.length, 2);
    assert.equal(crons[1].isSystemManaged, true);
    await saveCronTasks(crons.slice(0, 1));
    assert.equal(router.files['/etc/crontabs/root'], '*/5 * * * * /usr/bin/check\n');

    const usb = await loadUsb();
    assert.equal(usb.mounts.length, 1);
    assert.equal(usb.smb.server, 'samba4');
    await setSmb(false, '', usb.smb.id, 'samba4');
    assert.equal(router.uci.samba4.s1, undefined);
    await setDlna(false, '', 'config');
    assert.equal(router.uci.minidlna.config.enabled, '0');

    await assert.rejects(() => ejectMount('/etc'), /Unsafe mountpoint/);
    await assert.rejects(() => ejectMount('/mnt/usb'), /target is busy/);
  } finally {
    router.restore();
  }
});

test('firmware.ts handles cgi-io upload/backup 404s, factoryReset ACL hierarchy, and keep-list read/write', async () => {
  const router = createMockRouter({
    objects: { 'rpc-sys': { factory: {} } },
    files: { '/etc/sysupgrade.conf': '/etc/custom/\n' },
    fetchRoutes: [
      {
        match: (u) => u.includes('/cgi-bin/cgi-upload'),
        respond: () => new Response('not found', { status: 404 })
      },
      {
        match: (u) => u.includes('/cgi-bin/cgi-download') || u.includes('/cgi-bin/cgi-backup'),
        respond: () => new Response('missing', { status: 404 })
      }
    ],
    handlers: {
      'session.access': () => ({ access: false })
    },
    execHandlers: [
      { match: (c) => c === 'sysupgrade', reply: () => ({ code: 0 }) },
      { match: (c) => c.includes('firstboot'), reply: () => ubusError(6) }
    ]
  });

  try {
    assert.equal(await loadKeepList(), '/etc/custom/\n');
    await saveKeepList('/etc/custom/\n/etc/flux/\n');
    assert.equal(router.files['/etc/sysupgrade.conf'], '/etc/custom/\n/etc/flux/\n');

    const dummyFile = new File(['abc'], 'fw.bin');
    await assert.rejects(() => uploadFirmware(dummyFile), /cgi-io missing/);
    await assert.rejects(() => restoreBackup(dummyFile), /cgi-io missing/);
    await assert.rejects(() => downloadBackup(), /cgi-io missing/);

    setSession('deadbeef000000000000000000000001');
    await assert.rejects(() => factoryReset(), /Factory reset denied by router ACL/);
  } finally {
    router.restore();
  }
});

test('doctor.ts, history.ts, and qr.ts detect CGNAT/RAM/log alerts, vnstat/nlbw JSON, and Wi-Fi QR limits', async () => {
  const errs = Array.from({ length: 10 }, (_, i) => ({ time: 1700000000 + i, priority: 3, source: 1, msg: `err ${i}` }));
  const router = createMockRouter({
    files: { '/proc/net/arp': '' },
    fetchRoutes: [
      {
        match: (u) => u.includes('api.ipify.org'),
        respond: () => new Response(JSON.stringify({ ip: '198.51.100.42' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
    ],
    handlers: {
      'network.interface.dump': () => ({
        interface: [{ interface: 'wan', up: true, proto: 'dhcp', device: 'eth1', 'ipv4-address': [{ address: '100.64.0.10', mask: 24 }], 'dns-server': [] }]
      }),
      'system.info': () => ({ memory: { total: 100, available: 5 } }),
      'network.wireless.status': () => ({}),
      'log.read': () => ({ log: errs })
    },
    execHandlers: [
      {
        match: (c) => c === 'vnstat',
        reply: () => ({
          code: 0,
          stdout: JSON.stringify({
            interfaces: [{ name: 'eth1', traffic: { day: [{ date: { day: 8, month: 12 }, rx: 1000, tx: 500 }], month: [{ date: { month: 12 }, rx: 9000, tx: 3000 }] } }]
          })
        })
      },
      {
        match: (c) => c === 'nlbw',
        reply: () => ({
          code: 0,
          stdout: JSON.stringify({ columns: ['ip', 'mac', 'rx_bytes', 'tx_bytes'], data: [['192.168.1.50', 'aa:bb:cc:11:22:33', 4000, 1000]] })
        })
      }
    ]
  });

  try {
    const findings = await runChecks();
    assert.equal(findings.find((f) => f.id === 'dns')?.severity, 'warn');
    assert.equal(findings.find((f) => f.id === 'cgnat')?.severity, 'warn');
    assert.equal(findings.find((f) => f.id === 'mem')?.severity, 'warn');
    assert.equal(findings.find((f) => f.id === 'wifi')?.severity, 'ok'); // wired-only ok
    assert.equal(findings.find((f) => f.id === 'log')?.severity, 'crit'); // >= 10 errors
    assert.equal(overall(findings), 'crit');

    // Routine BusyBox crond started / passwd changed err-level messages must not trigger Doctor error alerts
    router.handlers['log.read'] = () => ({
      log: [
        { time: Date.now(), priority: 3, source: 1, msg: 'cron.err crond[1234]: crond (busybox 1.37.0) started, log level 8' },
        { time: Date.now(), priority: 3, source: 1, msg: 'auth.err passwd: password for root changed by root' }
      ]
    });
    const cleanLogFindings = await runChecks();
    assert.equal(cleanLogFindings.find((f) => f.id === 'log')?.severity, 'ok');

    router.stats['/usr/bin/vnstat'] = { type: 'file' }; // HW-44: installed needs the binary

    const vn = await loadVnstat();
    assert.equal(vn.installed, true);
    assert.equal(vn.days[0].label, '08/12');
    assert.equal(vn.months[0].label, 'Dec');

    const pd = await loadPerDevice();
    assert.equal(pd.installed, true);
    assert.equal(pd.rows[0].rx, 4000);

    // QR escaping & capacity
    assert.equal(wifiQrPayload('My;Wi:Fi', 'p@ss"1', 'sae-mixed', true), 'WIFI:T:WPA;S:My\\;Wi\\:Fi;P:p@ss\\"1;H:true;;');
    assert.equal(wifiQrPayload('Cafe', '', 'owe', false), 'WIFI:T:nopass;S:Cafe;P:;H:false;;');
    assert.ok(qrSvgData('WIFI:T:WPA;S:Test;P:12345678;H:false;;')?.path.length);
    assert.equal(qrSvgData('x'.repeat(500)), null);
  } finally {
    router.restore();
  }
});

test('update.ts checks apk availability, flux feed configuration, ACL/timeout errors, and parses upgradable Flux packages', async () => {
  const parsed = parseApkUpgradable(
    'flux-0.1.17-r1 noarch {flux} (GPL-3.0-or-later) [upgradable from: flux-0.1.16-r1]\n' +
    'busybox-1.36.1-r2 x86_64 {busybox} [upgradable from: busybox-1.36.1-r1]\n'
  );
  assert.deepEqual(parsed, [{ name: 'flux', from: '0.1.16-r1', to: '0.1.17-r1' }]);

  const router = createMockRouter({
    files: {
      '/etc/apk/repositories.d/flux.list': '# custom\n'
    },
    execHandlers: [
      { match: (c, p) => c === 'apk' && p[0] === 'list' && p[1] === '--installed', reply: () => ({ code: 0, stdout: 'flux-0.1.16-r1 noarch {flux} [installed]\n' }) },
      { match: (c, p) => c === 'apk' && p[0] === 'update', reply: () => ({ code: 0, stdout: 'OK\n' }) },
      { match: (c, p) => c === 'apk' && p[0] === 'list' && p[1] === '--upgradable', reply: () => ({ code: 0, stdout: 'flux-0.1.17-r1 noarch {flux} [upgradable from: flux-0.1.16-r1]\n' }) }
    ]
  });

  try {
    // Unconfigured feed returns feed: false without calling apk update
    const noFeed = await checkForUpdate();
    assert.equal(noFeed.feed, false);
    assert.equal(noFeed.items.length, 0);

    // Configured feed + ACL denied on apk update reports clear guidance
    router.files['/etc/apk/repositories.d/flux.list'] = 'https://ipankajkumar93.github.io/flux/apk/packages.adb\n';
    router.execHandlers.unshift({ match: (c, p) => c === 'apk' && p[0] === 'update', reply: () => ubusError(6) });
    const denied = await checkForUpdate();
    assert.match(denied.problem, /does not allow updating from the web interface/);
    router.execHandlers.shift();

    // Valid feed + upgradable package detected
    const ok = await checkForUpdate();
    assert.equal(ok.feed, true);
    assert.deepEqual(ok.items, [{ name: 'flux', from: '0.1.16-r1', to: '0.1.17-r1' }]);
  } finally {
    router.restore();
  }
});

test('services: lifeline services cannot be stopped/disabled; risky actions state their consequence', async () => {
  const { serviceActionRisk, runServiceAction } = await import('../src/lib/services');
  for (const name of ['uhttpd', 'rpcd', 'network', 'dropbear']) {
    assert.ok(serviceActionRisk(name, 'stop').blocked, `${name} stop blocked`);
    assert.ok(serviceActionRisk(name, 'disable').blocked, `${name} disable blocked`);
    assert.equal(serviceActionRisk(name, 'enable').blocked, undefined);
  }
  assert.match(serviceActionRisk('rpcd', 'restart').confirm ?? '', /signs everyone out/);
  assert.match(serviceActionRisk('network', 'restart').confirm ?? '', /drops every connection/);
  assert.match(serviceActionRisk('dnsmasq', 'stop').confirm ?? '', /IP addresses/);
  assert.match(serviceActionRisk('vnstat', 'disable').confirm ?? '', /next reboot/);
  assert.deepEqual(serviceActionRisk('vnstat', 'restart'), {});
  assert.deepEqual(serviceActionRisk('vnstat', 'start'), {});
  const router = createMockRouter();
  try {
    await assert.rejects(() => runServiceAction('uhttpd', 'stop'), /cannot be stopped/);
    assert.equal(router.calls.some((c) => c.object === 'rc'), false, 'blocked before any rc call');
    await runServiceAction('vnstat', 'restart');
    assert.ok(router.calls.some((c) => c.object === 'rc' && c.params?.name === 'vnstat'));
  } finally {
    router.restore();
  }
  const { readFileSync } = await import('node:fs');
  const ui = readFileSync(new URL('../src/screens/Services.svelte', import.meta.url), 'utf8');
  assert.doesNotMatch(ui, /onclick=\{\(\) => act\(/, 'every button goes through request() (risk check)');
});

test('cron: saving keeps comments, VAR= lines and @reboot entries; only Flux markers are protected', async () => {
  const { mergeCrontab, loadCronTasks } = await import('../src/lib/services');
  const cur = [
    'MAILTO=""',
    '# nightly backup (LuCI)',
    '0 2 * * * /usr/bin/backup.sh',
    '@reboot /usr/bin/warmup',
    '',
    '*/5 * * * * /usr/libexec/rpcd/flux.monitor call probe_now # flux-wan-probe',
    '30   4 * * *   /bin/old-task'
  ].join('\n') + '\n';
  // Remove /bin/old-task, add a new one, keep the rest.
  const next = mergeCrontab(cur, [
    { schedule: '0 2 * * *', command: '/usr/bin/backup.sh' },
    { schedule: '@reboot', command: '/usr/bin/warmup' },
    { schedule: '*/5 * * * *', command: '/usr/libexec/rpcd/flux.monitor call probe_now # flux-wan-probe' },
    { schedule: '17 3 * * *', command: '/bin/true' }
  ]);
  assert.equal(next, [
    'MAILTO=""', '# nightly backup (LuCI)', '0 2 * * * /usr/bin/backup.sh', '@reboot /usr/bin/warmup', '',
    '*/5 * * * * /usr/libexec/rpcd/flux.monitor call probe_now # flux-wan-probe', '17 3 * * * /bin/true'
  ].join('\n') + '\n');
  assert.equal(mergeCrontab('', []), '');

  const router = createMockRouter({ files: { '/etc/crontabs/root': cur + '9 9 * * * /bin/x # flux-qa\n' } });
  try {
    const tasks = await loadCronTasks();
    assert.deepEqual(tasks.map((t) => t.schedule), ['0 2 * * *', '@reboot', '*/5 * * * *', '30   4 * * *', '9 9 * * *']);
    assert.equal(tasks.find((t) => t.schedule === '*/5 * * * *')?.isSystemManaged, true);
    assert.equal(tasks.find((t) => t.schedule === '9 9 * * *')?.isSystemManaged, false, 'a user "# flux-qa" comment is not Flux-managed');
  } finally {
    router.restore();
  }
});

test('doctor: RFC 1918 WAN is double NAT (not CGNAT); an access point is not flagged at all', async () => {
  const mk = (iface: unknown) => createMockRouter({
    files: { '/proc/net/arp': '' },
    fetchRoutes: [{ match: (u) => u.includes('api.ipify.org'), respond: () => new Response(JSON.stringify({ ip: '198.51.100.42' }), { status: 200, headers: { 'Content-Type': 'application/json' } }) }],
    handlers: { 'network.interface.dump': () => ({ interface: [iface] }), 'network.wireless.status': () => ({}), 'log.read': () => ({ log: [] }) }
  });
  // Recorded on hardware: Gateway's Wi-Fi uplink gets 192.168.0.x from the home router.
  let router = mk({ interface: 'wwan', up: true, proto: 'dhcp', 'ipv4-address': [{ address: '192.168.0.149', mask: 24 }], 'dns-server': ['192.168.0.12'], route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.0.1' }] });
  try {
    const f = await runChecks({ allowPublicIpLookup: true });
    assert.equal(f.some((x) => x.id === 'cgnat'), false, 'not carrier-grade NAT');
    const dn = f.find((x) => x.id === 'double-nat');
    assert.equal(dn?.severity, 'warn');
    assert.match(dn!.detail!, /192\.168\.0\.1/);
    assert.match(dn!.detail!, /bridge \/ IP-passthrough/);
  } finally { router.restore(); }

  // Even when api.ipify.org is unreachable, an RFC 1918 WAN address with a gateway is double NAT (FWD-06).
  const noIpify = createMockRouter({
    files: { '/proc/net/arp': '' },
    fetchRoutes: [{ match: (u) => u.includes('api.ipify.org'), respond: () => Promise.reject(new Error('offline')) }],
    handlers: {
      'network.interface.dump': () => ({
        interface: [{ interface: 'wwan', up: true, proto: 'dhcp', 'ipv4-address': [{ address: '192.168.0.149', mask: 24 }], 'dns-server': ['192.168.0.12'], route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.0.1' }] }]
      }),
      'network.wireless.status': () => ({}),
      'log.read': () => ({ log: [] })
    }
  });
  try {
    const f = await runChecks({ allowPublicIpLookup: true });
    const dn = f.find((x) => x.id === 'double-nat');
    assert.equal(dn?.severity, 'warn');
    assert.match(dn!.title, /behind another router \(double NAT\)/i);
  } finally { noIpify.restore(); }

  // Adopted AP: default route via the LAN; no WAN warnings.
  router = mk({ interface: 'lan', up: true, proto: 'static', 'ipv4-address': [{ address: '192.168.1.2', mask: 24 }], 'dns-server': ['192.168.1.1'], route: [{ target: '0.0.0.0', mask: 0, nexthop: '192.168.1.1' }] });
  try {
    const f = await runChecks({ allowPublicIpLookup: true });
    assert.equal(f.find((x) => x.id === 'wan')?.severity, 'ok');
    assert.match(f.find((x) => x.id === 'wan')!.title, /through the LAN from 192\.168\.1\.1/);
    assert.equal(f.some((x) => x.id === 'cgnat' || x.id === 'double-nat'), false);
  } finally { router.restore(); }
});

test('doctor: routine BusyBox crond job lines and hostapd rmdir notices are not "errors"', async () => {
  const noise = [
    'crond[6582]: USER root pid 18830 cmd /usr/libexec/rpcd/flux.monitor call probe_now </dev/null >/dev/null 2>&1',
    'hostapd: rmdir[ctrl_interface=/var/run/hostapd]: Permission denied'
  ];
  const real = 'kernel: mt7915e 0000:01:00.0: Message 00000010 (seq 3) timeout';
  const log = [...noise, ...noise, real].map((msg, i) => ({ time: 1700000000 + i, priority: 3, source: 1, msg }));
  const router = createMockRouter({
    files: { '/proc/net/arp': '' },
    handlers: {
      'network.interface.dump': () => ({ interface: [{ interface: 'wan', up: true, proto: 'dhcp', 'ipv4-address': [{ address: '203.0.113.5', mask: 24 }], 'dns-server': ['1.1.1.1'], route: [{ target: '0.0.0.0', mask: 0 }] }] }),
      'network.wireless.status': () => ({}),
      'log.read': () => ({ log })
    }
  });
  try {
    const f = (await runChecks()).find((x) => x.id === 'log');
    assert.equal(f?.severity, 'warn');
    assert.match(f!.title, /^1 error-level event/);
    assert.match(f!.detail!, /mt7915e/);
  } finally { router.restore(); }
});

test('serviceBootState reads whether a service starts at boot (node Firewall tab: fw4 never reports running)', async () => {
  const { serviceBootState } = await import('../src/lib/services');
  // A client fake: serviceBootState only calls `call`.
  const mk = (r: unknown) => ({ call: async () => r }) as unknown as UbusClient;
  // Hardware: an Adopted/Monitored access point reports firewall {enabled:false, running:false}.
  assert.equal(await serviceBootState('firewall', mk({ firewall: { enabled: false, running: false } })), 'disabled');
  assert.equal(await serviceBootState('firewall', mk({ firewall: { enabled: true, running: false } })), 'enabled', 'fw4 loaded its rules and exited');
  assert.equal(await serviceBootState('firewall', mk({})), 'unknown');
  assert.equal(await serviceBootState('firewall', { call: async () => { throw new Error('denied'); } } as unknown as UbusClient), 'unknown');
});

test('luciInstalled: the file is enough; when it cannot be read, the web server decides', async () => {
  const router = createMockRouter({
    handlers: { 'file.stat': (p) => (p.path === '/www/cgi-bin/luci' ? { type: 'file', size: 900 } : ubusError(4)) }
  });
  try {
    assert.equal(await luciInstalled(), true);
  } finally {
    router.restore();
  }
  const denied = createMockRouter({ handlers: { 'file.stat': () => ubusError(6) } });
  const ubus = globalThis.fetch;
  try {
    for (const [status, want] of [[200, true], [403, true], [404, false]] as const) {
      globalThis.fetch = ((url: string, init?: RequestInit) =>
        url === '/cgi-bin/luci' ? Promise.resolve(new Response(null, { status })) : ubus(url, init)) as typeof fetch;
      assert.equal(await luciInstalled(), want, String(status));
    }
  } finally {
    globalThis.fetch = ubus;
    denied.restore();
  }
});

// Regression (HW-80, HIL 2026-12-29): with every DNS server dead the Doctor said "Internet connection is up" and nothing else.
test('HW-80: the Doctor says when names do not resolve, and tells dead DNS from a dead line', async () => {
  const run = async (o: { lookup: number | 'denied'; ping?: number; iface?: string; dns?: string[] }) => {
    const router = createMockRouter({
      files: { '/proc/net/arp': '' },
      handlers: {
        'network.interface.dump': () => ({
          interface: [
            {
              interface: o.iface ?? 'wan',
              up: true,
              proto: 'dhcp',
              'ipv4-address': [{ address: '203.0.113.5', mask: 24 }],
              'dns-server': o.dns ?? ['192.0.2.1'],
              route: [{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1' }]
            }
          ]
        }),
        'network.wireless.status': () => ({}),
        'log.read': () => ({ log: [] })
      },
      execHandlers: [
        {
          match: (c) => /nslookup$/.test(c),
          reply: () => (o.lookup === 'denied' ? ubusError(6) : { code: o.lookup, stdout: '', stderr: '' })
        },
        { match: (c) => /ping$/.test(c), reply: () => ({ code: o.ping ?? 0, stdout: '', stderr: '' }) }
      ]
    });
    try {
      return (await runChecks({ allowPublicIpLookup: false })).filter((f) => f.id === 'wan' || f.id === 'dns');
    } finally {
      router.restore();
    }
  };
  const brief = (f: Finding[]) => f.map((x) => `${x.id} ${x.severity} ${x.screen ?? ''}`.trim());

  assert.deepEqual(brief(await run({ lookup: 0 })), ['wan ok']);
  const dead = await run({ lookup: 1 });
  assert.deepEqual(brief(dead), ['wan ok', 'dns crit local-network/dns-local-names']);
  assert.match(dead[1]!.title, /Names do not resolve/);
  assert.deepEqual(brief(await run({ lookup: 1, dns: [] })), ['wan ok', 'dns crit local-network/dns-local-names'], 'one line about DNS');
  const line = await run({ lookup: 1, ping: 1 });
  assert.deepEqual(brief(line), ['wan crit connection-vlan'], 'never "connection is up" next to it');
  assert.match(line[0]!.title, /internet does not answer/);
  assert.deepEqual(brief(await run({ lookup: 1, iface: 'lan' })), ['wan ok', 'dns crit local-network'], 'access point');
  assert.deepEqual(brief(await run({ lookup: 'denied' })), ['wan ok'], 'not able to test is not a fault');
});

test('ADM-06: formatRouterClock uses the router timezone instead of browser local time', () => {
  const sample = new Date(Date.UTC(2027, 0, 15, 12, 0, 0));
  const ist = formatRouterClock(sample, 'Asia/Kolkata');
  const syd = formatRouterClock(sample, 'Australia/Sydney');
  const utc = formatRouterClock(sample, 'UTC');
  const fallback = formatRouterClock(sample, 'Not/A_Real_Zone');
  assert.match(ist.time, /17:30|5:30/);
  assert.match(syd.time, /23:00|11:00/);
  assert.match(utc.time, /12:00/);
  assert.equal(fallback.time, utc.time);
});
