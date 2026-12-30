import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import {
  loadSystem, saveSystem, setPassword, reboot, loadTimezones, normalizeTimezoneChoice,
  getLocalTime, syncTimeWithBrowser, loadNtp, saveNtp, loadSsh, saveSsh,
  loadHttpsRedirect, setHttpsRedirect, parseLedTriggers, parseLuciGetLeds, loadHardwareLeds, loadLeds, loadLedSysfsHints, buildLedNetDevices, loadLedNetDevices, saveLed, addLed, deleteLed, setAllLeds,
  loadRebootSchedule, saveRebootSchedule, loadDefaultPage, setDefaultPage
} from '../src/lib/system';
import {
  getFirmware, getFreeStorageKb, listPackages, refreshPackageFeed,
  searchAvailablePackages, installPackage, removePackage
} from '../src/lib/software';
import { parseApkUpgradable, checkForUpdate, applyUpdate } from '../src/lib/update';
import {
  firmwareInfo, uploadFirmware, testFirmware, flashFirmware, cleanFirmware,
  downloadBackup, restoreBackup, loadKeepList, saveKeepList, factoryReset
} from '../src/lib/firmware';
import { listServices, runServiceAction, loadCronTasks, saveCronTasks } from '../src/lib/services';
import { configureVnstatInterfaces, loadVnstat, loadPerDevice } from '../src/lib/history';
import { shareablePath, loadUsb, setSmb, setDlna, ejectMount } from '../src/lib/usb';
import { qrSvgData, wifiQrPayload } from '../src/lib/qr';
import { buildNav } from '../src/lib/plugins';
import { nav, HUBS, QUICK_PAGES, titles, resolveRoute, buildPageSearchText, matchesQuery, pageVisual } from '../src/lib/nav';
import { capabilities } from '../src/lib/capabilities';
import { rebootingState } from '../src/lib/stores';

test('system.ts handles hostname/timezone/NTP, SSH, uhttpd HTTPS/default-page, LEDs, cron reboot, and reboot fallback', async () => {
  const router = createMockRouter({
    uci: {
      system: {
        '@system[0]': { '.type': 'system', hostname: 'flux-rt', timezone: 'UTC', zonename: 'UTC' },
        ntp: { '.type': 'timeserver', enabled: '1', server: ['0.openwrt.pool.ntp.org'] },
        led_wan: { '.type': 'led', name: 'WAN', sysfs: 'green:wan', trigger: 'netdev', dev: 'eth1', interval: '50', mode: ['link', 'tx', 'rx'], default: '1' }
      },
      dropbear: { '@dropbear[0]': { '.type': 'dropbear', Port: '22', PasswordAuth: 'on', RootPasswordAuth: 'on' } },
      uhttpd: { main: { '.type': 'uhttpd', redirect_https: '0', index_page: ['index.html'], listen_https: ['0.0.0.0:443'] } }
    },
    stats: { '/lib/libustream-ssl.so': { type: 'file', size: 1024 } },
    files: {
      '/etc/dropbear/authorized_keys': 'ssh-ed25519 AAAA test\n',
      '/sys/class/leds/green:wan/trigger': 'none default-on [netdev] heartbeat\n',
      '/etc/crontabs/root': '0 2 * * * /usr/bin/custom\n'
    },
    handlers: {
      'luci.getTimezones': () => ({
        'Asia/Kolkata': { tzstring: 'IST-5:30' },
        'America/New_York': { tzstring: 'EST5EDT,M3.2.0,M11.1.0' },
        'Europe/London': { tzstring: 'GMT0BST,M3.5.0/1,M10.5.0' },
        'Asia/Tokyo': { tzstring: 'JST-9' },
        'Asia/Singapore': { tzstring: '<+08>-8' },
        'Europe/Berlin': { tzstring: 'CET-1CEST,M3.5.0,M10.5.0/3' }
      }),
      'luci.getLocaltime': () => ({ result: 1733300000 }),
      'luci.getLEDs': () => ({
        'blue:status': { triggers: ['default-on', 'heartbeat', 'netdev', 'none', 'timer', 'pattern', 'phy0rx', 'phy0tpt'], active_trigger: 'default-on' },
        'green:wan': { triggers: ['default-on', 'heartbeat', 'none', 'timer', 'pattern'], active_trigger: 'default-on' },
        'mt76-phy0': { triggers: ['none', 'phy0tpt', 'default-on'], active_trigger: 'phy0tpt' }
      }),
      'network.device.status': () => ({
        'br-lan': { type: 'bridge', up: true },
        eth0: { up: true },
        lan1: { devtype: 'dsa', conduit: 'eth0', up: true },
        wan: { devtype: 'dsa', conduit: 'eth0', up: true },
        'phy0-ap0': { up: true }
      }),
      'network.interface.dump': () => ({
        interface: [
          { interface: 'lan', device: 'br-lan', l3_device: 'br-lan' },
          { interface: 'wan', device: 'wan', l3_device: 'wan' },
          { interface: 'wan6', device: 'wan', l3_device: 'wan' }
        ]
      }),
      'network.wireless.status': () => ({
        radio0: { interfaces: [{ ifname: 'phy0-ap0', config: { mode: 'ap', ssid: 'OpenWrt 5.0', network: ['lan'] } }] }
      }),
      'luci-rpc.getBoardJSON': () => ({ led: { status: { name: 'Status', sysfs: 'blue:status' } } }),
      'system.reboot': () => ubusError(4) // exercises /sbin/reboot fallback
    }
  });
  try {
    const sys = await loadSystem();
    assert.equal(sys.hostname, 'flux-rt');
    await saveSystem({ ...sys, hostname: 'my-router' }, sys);
    assert.equal(router.uci.system['@system[0]'].hostname, 'my-router');

    const tzs = await loadTimezones();
    assert.equal(tzs[0].zonename, 'UTC'); // UTC injected at top even if omitted by luci.getTimezones
    const norm = normalizeTimezoneChoice(tzs, { zonename: '', timezone: 'IST-5:30' });
    assert.equal(norm.zonename, 'Asia/Kolkata');

    assert.equal(await getLocalTime(), 1733300000);
    await syncTimeWithBrowser();
    assert.ok(router.calls.some((c) => c.object === 'luci' && c.method === 'setLocaltime'));

    await saveNtp(true, ['1.openwrt.pool.ntp.org']);
    assert.deepEqual((await loadNtp()).servers, ['1.openwrt.pool.ntp.org']);

    const ssh = await loadSsh();
    assert.equal(ssh.installed, true);
    await saveSsh({ ...ssh, port: '2222' });
    assert.equal(router.uci.dropbear['@dropbear[0]'].Port, '2222');

    assert.equal(await loadHttpsRedirect(), false);
    await setHttpsRedirect(true);
    assert.equal(await loadHttpsRedirect(), true);

    assert.deepEqual(parseLedTriggers('none [netdev] default-on'), ['none', 'netdev', 'default-on']);
    assert.equal(parseLuciGetLeds({ leds: [{ name: 'red:status', triggers: ['none', 'timer'], trigger: 'timer' }] })[0].activeTrigger, 'timer');

    const hwLeds = await loadHardwareLeds();
    assert.deepEqual(hwLeds.map((h) => h.sysfs), ['blue:status', 'green:wan', 'mt76-phy0']);
    // Filters raw kernel-only triggers (pattern, phy0rx, etc.) to match LuCI's supported list
    assert.deepEqual(hwLeds[0].triggers.map((t) => t.value), ['default-on', 'heartbeat', 'netdev', 'none', 'timer']);
    assert.deepEqual(hwLeds[1].triggers.map((t) => t.value), ['default-on', 'heartbeat', 'none', 'timer']);

    const hints = await loadLedSysfsHints();
    assert.deepEqual(hints, [{ name: 'Status', sysfs: 'blue:status' }]);

    const leds = await loadLeds();
    assert.deepEqual(leds[0].triggers.map((t) => t.value), ['default-on', 'heartbeat', 'none', 'timer', 'netdev']);
    assert.deepEqual(leds[0].mode, ['link', 'tx', 'rx']);
    assert.equal(leds[0].interval, '50');
    await saveLed({ ...leds[0], trigger: 'timer', delayon: '250', delayoff: '750' });
    assert.equal(router.uci.system.led_wan.delayon, '250');
    assert.equal(router.uci.system.led_wan.dev, undefined);
    assert.equal(router.uci.system.led_wan.interval, undefined);
    await saveLed({ ...leds[0], trigger: 'none' });
    assert.equal(router.uci.system.led_wan.delayon, undefined);
    await setAllLeds(true);
    assert.equal(router.uci.system.led_wan.trigger, 'default-on');
    assert.ok(router.calls.some((c) => c.object === 'rc' && c.method === 'init' && c.params.name === 'led'));

    await assert.rejects(() => addLed({ name: 'Bad', sysfs: '../etc/passwd', trigger: 'none', defaultOn: false, dev: '', interval: '', mode: ['link'], delayon: '500', delayoff: '500' }), /Sysfs LED/);
    const ledDevs = await loadLedNetDevices();
    assert.deepEqual(ledDevs, [
      { value: 'br-lan', label: 'Bridge: "br-lan" (lan)', kind: 'bridge' },
      { value: 'eth0', label: 'Ethernet Switch: "eth0"', kind: 'switch' },
      { value: 'lan1', label: 'Switch port: "lan1"', kind: 'port' },
      { value: 'wan', label: 'Switch port: "wan" (wan, wan6)', kind: 'port' },
      { value: 'phy0-ap0', label: 'Wireless Network: Master "OpenWrt 5.0" (lan)', kind: 'wifi' }
    ]);
    assert.deepEqual(
      buildLedNetDevices(
        { eth0: { up: true }, lan1: { devtype: 'dsa' } },
        {},
        { radio0: { interfaces: [{ ifname: 'phy0-ap0', section: 'wifinet0', config: { mode: 'ap' } }] } },
        { wifinet0: { '.type': 'wifi-iface', mode: 'ap', ssid: 'OpenWrt 2.4', network: 'lan' } }
      ),
      [
        { value: 'eth0', label: 'Ethernet Switch: "eth0"', kind: 'switch' },
        { value: 'lan1', label: 'Switch port: "lan1"', kind: 'port' },
        { value: 'phy0-ap0', label: 'Wireless Network: Master "OpenWrt 2.4" (lan)', kind: 'wifi' }
      ]
    );
    assert.equal(buildLedNetDevices({}, {}, {}).length, 0);
    // Unvalidated luci-rpc trees with the wrong shapes are skipped, never thrown on (pinned when the any types went).
    assert.deepEqual(
      buildLedNetDevices(
        {},
        {},
        {},
        { wifinet0: 'not-an-object' },
        { 'phy1-ap0': { wireless: true, iwinfo: 'garbled' }, bad: 'x', nul: null },
        { radio0: { interfaces: 'not-a-list' }, radio1: [1, 2], radio2: { interfaces: [null, 5, { ifname: 'phy0-ap0', config: 'x', iwinfo: { ssid: 'Home' } }] } }
      ),
      [
        { value: 'bad', label: 'Ethernet Adapter: "bad"', kind: 'eth' },
        { value: 'nul', label: 'Ethernet Adapter: "nul"', kind: 'eth' },
        { value: 'phy0-ap0', label: 'Wireless Network: Master "Home"', kind: 'wifi' },
        { value: 'phy1-ap0', label: 'Wireless Network: Master "phy1-ap0"', kind: 'wifi' }
      ]
    );

    const addedId = await addLed({ name: 'Status', sysfs: 'blue:status', trigger: 'netdev', defaultOn: true, dev: 'br-lan', interval: '75', mode: ['link', 'link_1000', 'link_2500', 'full_duplex', 'rx'], delayon: '500', delayoff: '500' });
    assert.equal(router.uci.system[addedId].dev, 'br-lan');
    assert.equal(router.uci.system[addedId].interval, '75');
    assert.deepEqual(router.uci.system[addedId].mode, ['link', 'link_1000', 'link_2500', 'full_duplex', 'rx']);
    await deleteLed(addedId);
    assert.equal(router.uci.system[addedId], undefined);

    await saveRebootSchedule({ enabled: true, hour: 3, minute: 30, day: '0' });
    assert.match(router.files['/etc/crontabs/root'], /0 2 \* \* \* \/usr\/bin\/custom/);
    assert.deepEqual(await loadRebootSchedule(), { enabled: true, hour: 3, minute: 30, day: '0' });

    assert.equal(await loadDefaultPage(), false);
    await setDefaultPage(true);
    assert.equal(await loadDefaultPage(), true);
    await setDefaultPage(false);
    assert.equal(await loadDefaultPage(), false);

    await setPassword('NewPass1!');
    await reboot('Testing reboot');
    assert.ok(router.calls.some((c) => c.object === 'file' && c.method === 'exec' && c.params.command === '/sbin/reboot'));
  } finally {
    rebootingState.set({ active: false, startedAt: 0, reason: '' });
    router.restore();
  }
});

test('software.ts and update.ts support OpenWrt 25.12+ (apk) packages + self-update', async () => {
  assert.deepEqual(
    parseApkUpgradable('flux-full-0.1.19-r1 noarch {flux} (GPL-3.0) [upgradable from: flux-full-0.1.18-r1]\n'),
    [{ name: 'flux-full', from: '0.1.18-r1', to: '0.1.19-r1' }]
  );

  let upgradedCore = false;
  const router = createMockRouter({
    files: { '/etc/apk/repositories': 'https://ipankajkumar93.github.io/flux/apk/packages.adb\n' },
    handlers: {
      'system.board': () => ({ kernel: '6.6.60', release: { description: 'OpenWrt 25.12.0', target: 'x86/64' } }),
      'system.info': () => ({ root: { avail: 8192 } })
    },
    execHandlers: [
      {
        match: (c, a) => c === 'apk' && a[0] === 'list' && a[1] === '--installed',
        reply: () => ({
          code: 0,
          stdout: upgradedCore
            ? 'flux-0.1.19-r1 noarch {flux} (GPL-3.0) [installed]\nsqm-scripts-1.6.0-r1 noarch [installed]\nsamba4-server-4.20.0-r1 x86_64 [installed]\n'
            : 'flux-0.1.18-r1 noarch {flux} (GPL-3.0) [installed]\nsqm-scripts-1.6.0-r1 noarch [installed]\nsamba4-server-4.20.0-r1 x86_64 [installed]\n'
        })
      },
      { match: (c, a) => c === 'apk' && a[0] === 'list' && a[1] === '--upgradable', reply: () => ({ code: 0, stdout: 'flux-0.1.19-r1 noarch {flux} [upgradable from: flux-0.1.18-r1]\n' }) },
      { match: (c, a) => c === 'apk' && a[0] === 'search', reply: () => ({ code: 0, stdout: 'tailscale-1.80.0-r1\n' }) },
      { match: (c, a) => c === 'apk' && a[0] === 'add' && a[1] === '--upgrade', reply: () => { upgradedCore = true; return { code: 0, stdout: 'OK' }; } },
      { match: (c) => c === 'apk', reply: () => ({ code: 0, stdout: 'OK' }) }
    ]
  });
  const origSetTimeout = globalThis.setTimeout;
  try {
    assert.equal((await getFirmware()).kernel, '6.6.60');
    assert.equal(await getFreeStorageKb(), 8192);

    const list = await listPackages();
    assert.equal(list.pm, 'apk');
    assert.ok(list.packages.some((p) => p.notable?.id === 'sqm'));
    assert.ok(list.packages.some((p) => p.name === 'samba4-server' && p.notable?.id === 'ksmbd'));
    assert.equal((await refreshPackageFeed('apk')).ok, true);
    assert.equal((await searchAvailablePackages('apk', 'tailscale'))[0].notable?.id, 'tailscale');
    await assert.rejects(() => installPackage('apk', 'bad;pkg'), /Invalid package/);
    assert.equal((await installPackage('apk', 'tailscale')).ok, true);
    assert.equal((await removePackage('apk', 'tailscale')).ok, true);

    const upd = await checkForUpdate();
    assert.equal(upd.pm, 'apk');
    assert.equal(upd.feed, true);
    assert.equal(upd.items.length, 1);

    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      origSetTimeout(fn, Math.min(ms ?? 0, 5), ...args)) as typeof setTimeout;
    const steps: string[] = [];
    await applyUpdate(upd, (m) => steps.push(m));
    assert.match(steps[0], /Updating flux to 0\.1\.19-r1/);
  } finally {
    globalThis.setTimeout = origSetTimeout;
    router.restore();
  }
});

test('firmware.ts handles upload, upgrade_test/start/clean, backup/restore, keep-list, and factoryReset ACL fallbacks', async () => {
  const router = createMockRouter({
    files: { '/etc/sysupgrade.conf': '/etc/openvpn/\n' },
    handlers: {
      'system.board': () => ({ model: 'Generic x86', release: { description: 'OpenWrt 25.12.0', target: 'x86/64' } }),
      'rpc-sys.upgrade_test': () => ({ code: 0, stdout: 'Image valid', stderr: '' }),
      'session.access': (p) => ({ access: p.object !== 'rpc-sys' && p.object !== '/sbin/firstboot -r -y' })
    },
    fetchRoutes: [
      {
        match: (u) => u.endsWith('/cgi-bin/cgi-upload'),
        respond: () => new Response(JSON.stringify({ size: 1024, checksum: 'abc', sha256sum: 'def' }), { status: 200 })
      },
      {
        match: (u) => u.endsWith('/cgi-bin/cgi-download'),
        respond: () => new Response('backup-bytes', { status: 200 })
      }
    ]
  });

  const origSetTimeout = globalThis.setTimeout;
  const origCreateUrl = URL.createObjectURL;
  const origRevokeUrl = URL.revokeObjectURL;
  try {
    capabilities.set({
      probed: true, objects: { 'rpc-sys': { factory: {} } },
      hasIwinfo: false, hasLuciRpc: true, hasLuci: true, hasRc: true, hasRpcSys: true,
      hasMesh: false, hasMonitor: false, hasMwan3: false, hasHostapd: false, pm: 'apk',
      bins: { wg: false, traceroute: false, nslookup: false, dmesg: false, ping: true, etherwake: false }
    });

    assert.equal((await firmwareInfo()).model, 'Generic x86');
    const up = await uploadFirmware(new File(['img'], 'fw.bin'));
    assert.equal(up.size, 1024);
    assert.equal((await testFirmware()).code, 0);
    await flashFirmware(true);
    await cleanFirmware();

    assert.equal(await loadKeepList(), '/etc/openvpn/\n');
    await saveKeepList('/etc/openvpn/\n/etc/crontabs/\n');
    assert.match(router.files['/etc/sysupgrade.conf'], /crontabs/);

    URL.createObjectURL = () => 'blob:mock';
    URL.revokeObjectURL = () => {};
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      origSetTimeout(fn, Math.min(ms ?? 0, 1), ...args)) as typeof setTimeout;
    await downloadBackup();

    await restoreBackup(new File(['tar'], 'backup.tar.gz'));
    assert.ok(router.calls.some((c) => c.object === 'file' && c.method === 'exec' && c.params.command === 'sysupgrade'));

    // factoryReset falls back to /sbin/firstboot -y when rpc-sys.factory and -r -y aren't granted
    await factoryReset();
    assert.ok(router.calls.some((c) => c.object === 'file' && c.method === 'exec' && c.params.command === '/sbin/firstboot'));
  } finally {
    globalThis.setTimeout = origSetTimeout;
    URL.createObjectURL = origCreateUrl;
    URL.revokeObjectURL = origRevokeUrl;
    rebootingState.set({ active: false, startedAt: 0, reason: '' });
    router.restore();
  }
});

test('services.ts, history.ts, and usb.ts handle rc services, cron, vnstat/nlbw, USB mounts, SMB, and DLNA', async () => {
  const router = createMockRouter({
    uci: {
      ksmbd: { s1: { '.type': 'share', name: 'Flux', path: '/mnt/sda1' } },
      minidlna: { config: { '.type': 'minidlna', enabled: '1', media_dir: ['/mnt/sda1'] } }
    },
    files: {
      '/etc/crontabs/root': '0 4 * * * /sbin/reboot # flux-reboot\n15 3 * * 1 /usr/bin/backup\n',
      '/proc/mounts': '/dev/sda1 /mnt/sda1 ext4 rw 0 0\n/dev/root /rom squashfs ro 0 0\n'
    },
    handlers: {
      'rc.list': () => ({ dnsmasq: { enabled: true, running: true, start: 19 }, custom_app: { enabled: false, running: false } }),
      'network.interface.dump': () => ({ interface: [{ interface: 'wan', up: true, l3_device: 'eth1' }] }),
      'luci-rpc.getHostHints': () => ({ 'AA:BB:CC:DD:EE:01': { name: 'Laptop', ipv4: '192.168.1.50' } })
    },
    execHandlers: [
      {
        match: (c) => c === 'vnstat',
        reply: () => ({
          code: 0,
          stdout: JSON.stringify({
            interfaces: [{
              name: 'eth1',
              traffic: {
                day: [{ date: { day: 6, month: 12 }, rx: 1000, tx: 500 }],
                month: [{ date: { month: 12 }, rx: 50000, tx: 10000 }]
              }
            }]
          })
        })
      },
      {
        match: (c) => c === 'nlbw',
        reply: () => ({
          code: 0,
          stdout: JSON.stringify({
            columns: ['ip', 'mac', 'rx_bytes', 'tx_bytes'],
            data: [['192.168.1.50', 'aa:bb:cc:dd:ee:01', 9000, 1000]]
          })
        })
      }
    ]
  });
  try {
    const svcs = await listServices();
    assert.equal(svcs.available, true);
    assert.equal(svcs.services[0].name, 'dnsmasq');
    await assert.rejects(() => runServiceAction('bad name!', 'restart'), /Invalid service/);
    await runServiceAction('dnsmasq', 'restart');

    const crons = await loadCronTasks();
    assert.equal(crons.length, 2);
    assert.equal(crons[0].isSystemManaged, true);
    await saveCronTasks(crons);

    router.stats['/usr/bin/vnstat'] = { type: 'file' }; // HW-44: installed needs the binary

    const vn = await loadVnstat();
    assert.equal(vn.installed, true);
    assert.equal(vn.days[0].label, '06/12');
    assert.equal(vn.months[0].label, 'Dec');

    const pd = await loadPerDevice();
    assert.equal(pd.rows[0].name, 'Laptop');

    router.stats['/usr/sbin/ksmbd.mountd'] = { type: 'file' }; // U-PKG: installed needs the binary
    router.stats['/usr/sbin/minidlnad'] = { type: 'file' };
    const usb = await loadUsb();
    assert.equal(usb.mounts.length, 1);
    assert.equal(shareablePath('/mnt/sda1/media', usb.mounts), true);
    assert.equal(shareablePath('/mnt/sda1/../etc', usb.mounts), false);
    assert.equal(shareablePath('/etc', usb.mounts), false);

    await setSmb(false, '', usb.smb.id, 'ksmbd');
    assert.equal(router.uci.ksmbd.s1, undefined);
    await setDlna(false, '', usb.dlna.id);
    assert.equal(router.uci.minidlna.config.enabled, '0');
    await assert.rejects(() => ejectMount('/etc'), /Unsafe mountpoint/);
    await ejectMount('/mnt/sda1');
  } finally {
    router.restore();
  }
});

test('qr.ts, plugins.ts, and nav.ts maintain QR payloads, plugin nav merging, and route consistency', () => {
  const payload = wifiQrPayload('My;Net:1', 'Pass"word\\1', 'sae-mixed', true);
  assert.equal(payload, 'WIFI:T:WPA;S:My\\;Net\\:1;P:Pass\\"word\\\\1;H:true;;');
  assert.equal(wifiQrPayload('Open', 'ignored', 'none', false), 'WIFI:T:nopass;S:Open;P:;H:false;;');

  const qr = qrSvgData(payload);
  assert.ok(qr && qr.size >= 21 && qr.path.includes('M'));
  assert.equal(qrSvgData('x'.repeat(500)), null);

  const merged = buildNav(nav, [
    { id: 'mesh-wi-fi', title: 'Mesh', mount: () => {} }, // hosted in wi-fi-mesh -> skipped
    { id: 'ping-test', title: 'Ping Tool', icon: 'bad-icon', group: 'System', mount: () => {} }
  ]);
  const sysGroup = merged.find((g) => g.label === 'System')!;
  assert.equal(sysGroup.items.some((i) => i.id === 'ping-test' && i.icon === 'i-plugin'), true);
  assert.equal(merged.some((g) => g.items.some((i) => i.id === 'mesh-wi-fi')), false);

  // Every HUB tab must resolve via resolveRoute and have a title + pageVisual icon in QUICK_PAGES
  for (const [hubId, hub] of Object.entries(HUBS)) {
    for (const tab of hub.tabs) {
      assert.deepEqual(resolveRoute(tab.id), { id: hubId, tab: tab.id });
      assert.ok(titles[tab.id], `Missing QUICK_PAGES title for hub tab "${tab.id}"`);
      const vis = pageVisual(tab.id);
      assert.match(vis.icon, /^i-/);
      assert.ok(vis.tone);
    }
  }
  assert.equal(QUICK_PAGES.length, Object.keys(titles).length);
  for (const p of QUICK_PAGES) {
    assert.match(pageVisual(p.id).icon, /^i-/);
  }
  assert.equal(pageVisual('iot-wi-fi').icon, 'i-smart-home');
  assert.equal(pageVisual('guest-wi-fi').tone, 'good');

  // Global search matches both tab names and full page titles (e.g. "Operation Mode" & "Access Point")
  const apPage = QUICK_PAGES.find((p) => p.id === 'operation-mode')!;
  const apSearch = buildPageSearchText(apPage);
  assert.equal(matchesQuery(apSearch, 'operation mode'), true);
  assert.equal(matchesQuery(apSearch, 'access point'), true);

  const wanPage = QUICK_PAGES.find((p) => p.id === 'connection-vlan')!;
  assert.equal(matchesQuery(buildPageSearchText(wanPage), 'connection vlan'), true);
});

test('history.ts detects freshly installed vnstat2 with empty DB, configures interfaces safely, and guards concurrent LuCI edits', async () => {
  const rcCalls: Record<string, unknown>[] = [];
  const router = createMockRouter({
    uci: {
      vnstat: {}
    },
    handlers: {
      'rc.list': () => ({ vnstat: { enabled: true, running: true } }),
      'rc.init': (p) => { rcCalls.push(p); return {}; },
      'network.interface.dump': () => ({
        interface: [
          { interface: 'loopback', up: true, l3_device: 'lo' },
          { interface: 'wan', up: true, l3_device: 'eth1', device: 'eth1' },
          { interface: 'lan', up: true, l3_device: 'br-lan', device: 'br-lan' }
        ]
      })
    },
    execHandlers: [
      {
        match: (c) => c === 'vnstat',
        reply: () => ({ code: 1, stdout: '', stderr: 'Error: Database is empty.\n' })
      }
    ]
  });

  try {
    router.stats['/usr/bin/vnstat'] = { type: 'file' }; // HW-44: installed needs the binary
    const emptyVn = await loadVnstat();
    assert.equal(emptyVn.installed, true);
    assert.equal(emptyVn.dbEmpty, true);
    assert.deepEqual(emptyVn.trackedInterfaces, []);
    assert.deepEqual(emptyVn.availableInterfaces, ['eth1', 'br-lan']);

    // Validation rejects empty, loopback, or shell-unsafe interface names
    await assert.rejects(() => configureVnstatInterfaces([]), /Select at least one/);
    await assert.rejects(() => configureVnstatInterfaces(['lo']), /Invalid interface/);
    await assert.rejects(() => configureVnstatInterfaces(['eth1;rm -rf /']), /Invalid interface/);

    // Configure eth1 + br-lan -> stages UCI, applies, enables and restarts vnstat
    await configureVnstatInterfaces(['eth1', 'br-lan']);
    const vnSec = Object.values(router.uci.vnstat ?? {})[0];
    assert.equal(vnSec.enabled, '1');
    assert.deepEqual(vnSec.interface, ['eth1', 'br-lan']);
    assert.ok(rcCalls.some((c) => c.name === 'vnstat' && c.action === 'enable'));
    assert.ok(rcCalls.some((c) => c.name === 'vnstat' && c.action === 'restart'));

    // Concurrent external LuCI edits to /etc/config/vnstat must block silent commit
    router.stagedChanges.vnstat = [['set', '@vnstat[0]', 'interface', 'eth0']];
    await assert.rejects(
      () => configureVnstatInterfaces(['eth1']),
      /Pending LuCI changes/
    );
    delete router.stagedChanges.vnstat;
  } finally {
    router.restore();
  }
});
