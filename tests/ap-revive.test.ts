// HIL HW-30: an AP that OpenWrt 25.12.7 leaves off the air (up, no carrier) on a radio that also runs a
// Wi-Fi client (STA) is brought back once: the router restarts that radio (flux.monitor revive_ap →
// ap-revive.uc: network.wireless down + up; the browser cannot call network.wireless, VERIFIED).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { defaultUbusClient } from '../src/lib/ubus';
import { createApReviver, darkApRadios, reviveDarkAps, setApReviveTiming, staApRadios } from '../src/lib/apRevive';
import { waitForRadiosHealthy } from '../src/lib/wireless';
import type { WirelessRadio } from '../src/lib/schemas';

setApReviveTiming({ stuckMs: 20, watchMs: 400, intervalMs: 10, quietMs: 1_000 });

const radios = (sta = true): Record<string, WirelessRadio> => ({
  radio0: {
    up: true,
    config: { band: '2g' },
    interfaces: [{ section: 'default_radio0', ifname: 'phy0-ap0', config: { mode: 'ap', ssid: 'Home', network: ['lan'] } }]
  },
  radio1: {
    up: true,
    config: { band: '5g' },
    interfaces: [
      { section: 'default_radio1', ifname: 'phy1-ap0', config: { mode: 'ap', ssid: 'Home', network: ['lan'] } },
      ...(sta ? [{ section: 'wwan', ifname: 'phy1-sta0', config: { mode: 'sta', ssid: 'Upstream', network: ['wwan'] } }] : [])
    ]
  }
});

test('darkApRadios: only an AP that is up without carrier, on a radio that also runs a STA', () => {
  assert.deepEqual(staApRadios(radios()), ['radio1']);
  assert.deepEqual(staApRadios(radios(false)), [], 'no STA: the bug cannot happen, never touched');
  const dark = { 'phy1-ap0': { up: true, carrier: false } };
  assert.deepEqual(darkApRadios(radios(), dark), ['radio1']);
  assert.deepEqual(darkApRadios(radios(), { 'phy1-ap0': { up: false, carrier: false } }), [], 'taken down on purpose (Wi-Fi schedule)');
  assert.deepEqual(darkApRadios(radios(), { 'phy1-ap0': { up: true, carrier: true } }), [], 'on the air');
  assert.deepEqual(darkApRadios(radios(), {}), [], 'unknown is not dark');
  assert.deepEqual(darkApRadios(radios(false), dark), []);
  assert.deepEqual(darkApRadios(radios(), { 'phy0-ap0': { up: true, carrier: false } }), [], '2.4 GHz has no STA');
});

/** Mock router: phy1-ap0 is dark until revive_ap restarts radio1 (which re-checks it is still dark). */
function apRouter(opts: { sta?: boolean; dark?: boolean } = {}) {
  let dark = opts.dark ?? true;
  const router = createMockRouter({
    uci: { wireless: { radio1: { '.type': 'wifi-device', band: '5g' } } },
    handlers: {
      'network.wireless.status': () => radios(opts.sta ?? true),
      'network.device.status': () => ({ 'phy1-ap0': { up: true, carrier: !dark }, 'phy0-ap0': { up: true, carrier: true } }),
      'flux.monitor.revive_ap': () => {
        const revived = dark ? ['radio1'] : [];
        dark = false;
        return { revived };
      },
      'iwinfo.info': () => ({ channel: 36 })
    }
  });
  const wCalls = () => router.calls.filter((c) => c.object === 'flux.monitor' && c.method === 'revive_ap').map((c) => c.method);
  return { router, wCalls, isDark: () => dark };
}

test('reviver: waits until the AP was dark for stuckMs, then asks the router to restart it once; never twice', async () => {
  const { router, wCalls, isDark } = apRouter();
  try {
    let t = 1000;
    const reviver = createApReviver(defaultUbusClient, () => t);
    assert.equal(await reviver.tick(), false, 'first sighting only');
    t += 10;
    assert.equal(await reviver.tick(), false, 'still within stuckMs');
    t += 20;
    assert.equal(await reviver.tick(), true);
    assert.deepEqual(wCalls(), ['revive_ap']);
    assert.equal(isDark(), false);
    t += 100;
    assert.equal(await reviver.tick(), false);
    // A second watcher on the same router within quietMs does not restart it again.
    const other = createApReviver(defaultUbusClient, () => t);
    assert.equal(await other.tick(), false);
    assert.deepEqual(wCalls(), ['revive_ap']);
  } finally {
    router.restore();
  }
});

test('reviveDarkAps: nothing without a STA radio, outside wireless and network, or when the AP is on the air', async () => {
  for (const [opts, configs] of [
    [{ sta: false }, ['wireless']],
    [{}, ['firewall', 'dhcp']],
    [{ dark: false }, ['wireless']]
  ] as const) {
    const { router, wCalls } = apRouter(opts);
    try {
      assert.deepEqual(await reviveDarkAps(defaultUbusClient, [...configs]), []);
      assert.deepEqual(wCalls(), [], JSON.stringify({ opts, configs }));
    } finally {
      router.restore();
    }
  }
});

test('HW-74: a network-only change (Guest "Move to …") brings the dark access point back too', async () => {
  const { router, wCalls } = apRouter();
  try {
    const client = Object.create(defaultUbusClient) as typeof defaultUbusClient; // the quiet guard is per client
    assert.deepEqual(await reviveDarkAps(client, ['network', 'dhcp', 'firewall']), ['radio1']);
    assert.deepEqual(wCalls(), ['revive_ap']);
  } finally {
    router.restore();
  }
});

test('the broadcast check after a Main Wi-Fi apply brings a dark AP back and then reports nothing', async () => {
  const { router, wCalls } = apRouter();
  try {
    // New client object: the quiet guard is per router (client).
    const client = Object.create(defaultUbusClient) as typeof defaultUbusClient;
    const warns = await waitForRadiosHealthy(['radio1'], client, 2_000, 15);
    assert.deepEqual(wCalls(), ['revive_ap']);
    assert.deepEqual(warns, []);
  } finally {
    router.restore();
  }
});

test('hooks: kept and rolled-back changes watch the APs; flux.mesh reloads Wi-Fi only through _wifi_reload', () => {
  const confirm = readFileSync('src/lib/confirm.ts', 'utf8');
  assert.equal(confirm.match(/void reviveDarkAps\(client, configs\);/g)?.length, 4, 'kept (dialog), kept (verified), 2 rollbacks');
  const mesh = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
  const bare = mesh.split('\n').filter((l) => /\bwifi reload\b/.test(l) && !/^\s*#/.test(l));
  assert.equal(bare.length, 1, 'the only `wifi reload` is inside _wifi_reload');
  assert.match(mesh, /_wifi_reload\(\) \{\n\twifi reload/);
  assert.match(mesh, /\( ucode \/usr\/libexec\/flux\/ap-revive\.uc watch \) >\/dev\/null 2>&1 <\/dev\/null &/, 'detached, so rpcd answers at once');
  const helper = readFileSync('openwrt/files/usr/libexec/flux/ap-revive.uc', 'utf8');
  assert.match(helper, /'network\.wireless', 'down'[\s\S]*'network\.wireless', 'up'/, 'down before up');
  assert.match(helper, /isUp\(i\.ifname\) && hasCarrier\(i\.ifname\) === false/, 'never an AP taken down on purpose');
  assert.doesNotMatch(helper, /import .* from 'ubus'/, 'no ucode-mod-ubus (not a package dependency)');
  const monitor = readFileSync('openwrt/files/usr/libexec/rpcd/flux.monitor', 'utf8');
  assert.match(monitor, /"revive_ap":\{\}/, 'listed without arguments');
  assert.match(monitor, /revive_ap\) ucode \/usr\/libexec\/flux\/ap-revive\.uc revive/);
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as Record<string, { write?: { ubus?: Record<string, string[]> }; read?: { ubus?: Record<string, string[]> } }>;
  const writes = Object.values(acl).flatMap((g) => g.write?.ubus?.['flux.monitor'] ?? []);
  const reads = Object.values(acl).flatMap((g) => g.read?.ubus?.['flux.monitor'] ?? []);
  assert.ok(writes.includes('revive_ap') && !reads.includes('revive_ap'), 'write ACL only');
  assert.match(readFileSync('openwrt/Makefile', 'utf8'), /files\/usr\/libexec\/flux\/ap-revive\.uc/, 'packaged');
  assert.doesNotMatch(readFileSync('src/lib/apRevive.ts', 'utf8'), /call\('network\.wireless'/, 'the browser never calls network.wireless');
});

test('HW-160: the check after a Wi-Fi change never holds up the reloads of other services', () => {
  const init = readFileSync('openwrt/files/etc/init.d/flux-fw', 'utf8').replace(/\\\n\s*/g, '');
  const job = init.split('\n').find((l) => /^\s*procd_add.*ap-revive\.uc/.test(l))!;
  assert.match(job, /"wireless" \/bin\/sh -c "ucode \S+ap-revive\.uc watch <\/dev\/null >\/dev\/null 2>&1 &"$/);
});

test('HW-157: fast roaming after a restart of the network is packaged, survives an upgrade and starts on ifup', () => {
  const file = 'etc/hotplug.d/iface/96-flux-ap-roaming';
  assert.ok(readFileSync('openwrt/Makefile', 'utf8').includes(`./files/${file} $(1)/${file}`));
  assert.ok(readFileSync('scripts/hil/deploy.sh', 'utf8').includes(`openwrt/files/${file} /${file} 755`));
  assert.match(readFileSync('openwrt/files/lib/upgrade/flux.sh', 'utf8'), /iface\/96-flux-ap-roaming/);
  const event = readFileSync(`openwrt/files/${file}`, 'utf8');
  assert.match(event, /"\$ACTION" = "ifup"/);
  assert.match(event, /ieee80211r='1'/, 'nothing runs on a router without fast roaming');
  assert.match(event, /flock -n 8 \|\| exit 0/, 'one looks, one waits');
});
