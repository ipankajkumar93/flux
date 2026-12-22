// Regression tests for the Dec 13 user-reported fixes: 1 s Live badge, node client lists polluted
// by the node's own Wi-Fi uplink, Monitored AP wording (Beacons, Mesh Wi-Fi), node Clients/Firewall
// tabs, uniform address labels, Topology header, and the shared DNS preset picker (LAN + WAN).
import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshCountdownLabel } from '../src/lib/countdown';
import { nodeClientScope } from '../src/lib/fleet';
import { resolveClients } from '../src/lib/clients';
import { dnsPresetId, splitDnsServers } from '../src/lib/lan';
import { readSource } from './helpers/source';
import type { UbusClient } from '../src/lib/ubus';

const read = (p: string) => readSource(p);

test('a 1 s refresh badge reads a steady "1s"; longer periods count down to 0 and never above the period', () => {
  for (const now of [0, 300, 999, 1000, 1700, 2500]) assert.equal(refreshCountdownLabel(1000, 1000, now), '1s');
  assert.equal(refreshCountdownLabel(10_000, 3000, 10_000), '3s');
  assert.equal(refreshCountdownLabel(10_000, 3000, 11_500), '2s');
  assert.equal(refreshCountdownLabel(10_000, 3000, 12_500), '1s');
  assert.equal(refreshCountdownLabel(10_000, 3000, 13_100), '0s');
  assert.equal(refreshCountdownLabel(10_500, 3000, 10_000), '3s', 'a sample stamped slightly ahead never shows more than the period');
});

test("a node's Wi-Fi uplink network is never listed as that node's devices", () => {
  const wifiStatus = {
    radio0: { config: { band: '2g' }, interfaces: [{ ifname: 'phy0-ap0', config: { mode: 'ap' } }] },
    radio1: { config: { band: '5g' }, interfaces: [{ ifname: 'phy1-ap0', config: { mode: 'ap' } }, { ifname: 'phy1-sta0', config: { mode: 'sta' } }] }
  };
  const ifaceDump = {
    interface: [
      { interface: 'lan', device: 'br-lan', l3_device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.2', mask: 24 }], route: [{ target: '0.0.0.0' }] },
      { interface: 'wwan', device: 'phy1-sta0', l3_device: 'phy1-sta0', 'ipv4-address': [{ address: '192.168.0.150', mask: 24 }], route: [{ target: '0.0.0.0' }] }
    ]
  };
  const { apIfaces, scope } = nodeClientScope({ devStatus: { 'br-lan': { type: 'bridge' } }, wifiStatus, ifaceDump });
  assert.deepEqual(apIfaces.map((w) => `${w.ifname}:${w.band}`), ['phy0-ap0:24', 'phy1-ap0:5'], 'the uplink is not an access point');
  assert.ok(scope.upstreamDevices.has('phy1-sta0'));
  assert.ok(!scope.upstreamDevices.has('br-lan'), 'the AP LAN (with its default route via the Gateway) stays local');

  const kernelClients: Parameters<typeof resolveClients>[0]['kernelClients'] = {
    available: true,
    fdb: [{ mac: 'AA:00:00:00:00:01', dev: 'lan1', master: 'br-lan' }],
    neighbors: [
      { ip: '192.168.0.1', mac: '74:FE:CE:65:44:0D', dev: 'phy1-sta0', nud: 'reachable' },
      { ip: '192.168.0.10', mac: '88:A2:9E:B6:D4:AC', dev: 'phy1-sta0', nud: 'reachable' },
      { ip: '192.168.1.50', mac: 'AA:00:00:00:00:01', dev: 'br-lan', nud: 'reachable' }
    ]
  };
  const clients = resolveClients({ hints: {}, leases: {}, assoc: {}, wifiOk: true, arp: [], kernelClients, scope });
  assert.deepEqual(clients.map((c) => c.ip), ['192.168.1.50']);
});

test('Monitored AP: "Joined to network" (no Mesh Wi-Fi link), Leave on the Gateway row, no mesh routers or Leave Mesh in Mesh Wi-Fi', () => {
  const beacons = read('src/screens/Beacons.svelte');
  assert.match(beacons, /isMonitoredAgent \? 'Joined to network' : 'Joined to mesh'/);
  assert.match(beacons, /This router is already part of a network\./);
  const card = beacons.slice(beacons.indexOf('{#if isMonitoredAgent}'), beacons.indexOf('{:else}', beacons.indexOf('{#if isMonitoredAgent}')));
  assert.doesNotMatch(card, /Open Mesh Wi-Fi/);
  // Adopted and Monitored APs leave with the same button, dialog and confirmation.
  assert.match(beacons, /isAgent\s*\?\s*LEAVE_NETWORK\.title\s*:/);
  assert.match(beacons, /isAgent\s*\?\s*LEAVE_NETWORK\.confirmLabel\s*:\s*'Remove Beacon'/);
  assert.doesNotMatch(beacons, /Leave mesh network\?|Remove from Mesh/);

  const mesh = read('public/plugins/mesh/mesh.js');
  assert.match(mesh, /const monitored = status\.role === 'agent' && status\.mode === 'monitor';/);
  assert.match(mesh, /const n = monitored \? \[\]/);
  assert.match(mesh, /inMesh = status\.role === 'controller' \|\| \(status\.role === 'agent' && !monitored\)/);
  assert.match(mesh, /Not part of Mesh Wi-Fi/);
});

test('node Clients tab names bands from the shared map (2.4 GHz, Other), Firewall tab shows all three zone policies', () => {
  const ap = read('src/components/ApDetailPage.svelte');
  assert.match(ap, /\{bandName\[c\.band\] \?\? bandName\['\?'\]\}/);
  assert.doesNotMatch(ap, /`\$\{c\.band\} GHz`/);
  assert.match(ap, /<th>Incoming<\/th><th>Outgoing<\/th><th>Forward<\/th>/);
  assert.match(ap, /\{z\.input\}<\/td>\s*<td class="mono">\{z\.output\}<\/td>\s*<td class="mono">\s*\{z\.forward\}/);
  assert.match(ap, /fwBoot === 'disabled'/, 'fw4 never reports running, so the note follows "starts at boot"');
});

test('one name per address field across Flux: Router address, Subnet mask, Gateway address', () => {
  const files = ['src/components/ApDetailPage.svelte', 'src/screens/AccessPoint.svelte', 'src/screens/GuestNetwork.svelte', 'src/screens/IotNetwork.svelte',
    'src/screens/Lan.svelte', 'src/screens/Beacons.svelte', 'src/screens/Wan.svelte', 'src/components/SegmentWizard.svelte'];
  for (const f of files) {
    const src = read(f);
    for (const bad of [/>LAN IPv4</, />Netmask</, />AP IPv4</, />AP IP address</, />Router LAN IP</, />Router IP</, />Gateway IP</, />Subnet Mask</, /label: 'Router IP'/]) {
      assert.doesNotMatch(src, bad, `${f}: ${bad}`);
    }
  }
  assert.match(read('src/components/ApDetailPage.svelte'), /for="ap-lan-ip">Router address</);
  assert.match(read('src/components/ApDetailPage.svelte'), /for="ap-lan-mask">Subnet mask</);
});

test('Topology header has no floating WAN device name (the Speed card shows it)', () => {
  const map = read('src/screens/NetworkMap.svelte');
  assert.doesNotMatch(map, /<h2>Topology<\/h2>\s*<span class="sub">/);
});

test('LAN and WAN pick upstream DNS with the same preset picker', () => {
  assert.equal(dnsPresetId(true, '1.1.1.1'), 'isp');
  assert.equal(dnsPresetId(false, '1.1.1.1, 1.0.0.1'), 'cf');
  assert.equal(dnsPresetId(false, '1.1.1.1'), 'custom');
  assert.equal(dnsPresetId(false, ''), 'custom');
  assert.deepEqual(splitDnsServers(' 9.9.9.9;149.112.112.112 '), ['9.9.9.9', '149.112.112.112']);
  assert.match(read('src/screens/Lan.svelte'), /<DnsPresetPicker\s+bind:useIsp=\{dnsUseIsp\}\s+bind:servers=\{dnsServersTxt\}/);
  const wan = read('src/screens/Wan.svelte');
  assert.match(wan, /bind:useIsp=\{cfg\.peerdns\}/);
  // C-15 moved the WAN checks into the lib; the screen uses them.
  assert.match(read('src/lib/wan.ts'), /Add at least one DNS server, or use your ISP's DNS/);
});

test('CI builds pull requests to master only', () => {
  assert.match(read('.github/workflows/release.yml'), /pull_request:\n\s+branches: \[master\]/);
});

test('Devices: one 10 s auto-refresh (no 5 s poll option); the sign-in banner is vertically centred', () => {
  const dev = read('src/screens/Devices.svelte');
  assert.doesNotMatch(dev, /5s poll|fastPoll|FLEET_FAST_POLL_MS/);
  assert.match(dev, /intervalMs=\{FLEET_DEFAULT_POLL_MS\}/);
  assert.match(dev, /class="caution"\s+style="[^"]*align-items:center[^"]*"\s*>\s*<span\s*>\s*<b>\{unauthenticatedIps\.length\} beacon/);
});

test('ask(): plugins confirm in the shared popup; cancel, replacement and the checkbox resolve correctly', async () => {
  const { ask, settleAsk, askState } = await import('../src/lib/ask');
  const { get } = await import('svelte/store');
  const first = ask({ title: 'A', checkbox: 'x' });
  const second = ask({ title: 'B', checkbox: 'x' });
  assert.deepEqual(await first, { confirmed: false, checked: false }, 'a replaced request reads as cancelled');
  assert.equal(get(askState)?.title, 'B');
  settleAsk(true, true);
  assert.deepEqual(await second, { confirmed: true, checked: true });
  assert.equal(get(askState), null);
  const third = ask({ title: 'C' });
  settleAsk(false, true);
  assert.deepEqual(await third, { confirmed: false, checked: false }, 'cancel never reports the box as ticked');
  assert.match(read('src/components/Shell.svelte'), /<AskHost \/>/);
});

test('Monitored → Adopted saves the pre-Adopt backup before converting the network (so reset can un-bridge WAN)', async () => {
  const { savePreAdoptBackup } = await import('../src/lib/apMode');
  const calls: string[] = [];
  const mk = (r: unknown, fail = false) => ({ call: async (o: string, m: string) => { calls.push(`${o}.${m}`); if (fail) throw new Error('Method not found'); return r; } }) as unknown as UbusClient;
  await savePreAdoptBackup(mk({ ok: true }));
  assert.deepEqual(calls, ['flux.mesh.save_snapshot']);
  await assert.rejects(() => savePreAdoptBackup(mk({ ok: false, message: 'This router is an Adopted AP; its pre-Adopt backup is kept as it is.' })), /kept as it is\. Nothing was changed/);
  await assert.rejects(() => savePreAdoptBackup(mk(null, true)), /Method not found\); nothing was changed/);

  const ap = read('src/components/ApDetailPage.svelte');
  const fn = ap.slice(ap.indexOf('async function doToggleBeaconMode'), ap.indexOf('async function doToggleBeaconMode') + 6000);
  const backupAt = fn.indexOf('await savePreAdoptBackup(c)');
  assert.ok(backupAt > 0 && backupAt < fn.indexOf('await applyWiredAp(') && backupAt < fn.indexOf("'set_mode', { mode: 'adopt'"), 'backup first');

  const rpcd = read('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh');
  assert.match(rpcd, /"save_snapshot": \{\}/);
  const branch = rpcd.slice(rpcd.indexOf('\t\t\tsave_snapshot)'), rpcd.indexOf('\t\t\trestore_snapshot)'));
  assert.match(branch, /\[ "\$cur_role" = "agent" \] && \[ "\$cur_mode" != "monitor" \]/, 'refused while Adopted');
  assert.ok(branch.indexOf('rm -rf "$SNAP_DIR"') < branch.indexOf('_save_pre_adopt_snapshot'), 'replaces an older backup outside Adopted mode');
  assert.match(read('openwrt/files/usr/share/rpcd/acl.d/flux.json'), /"restore_snapshot", "save_snapshot"/);
  // Every reset option explains what "unticked" means.
  assert.match(ap, /\{LEAVE_NETWORK\.restoreHint\}/);
  assert.match(read('src/screens/Beacons.svelte'), /\{LEAVE_NETWORK\.restoreHint\}/);
});
