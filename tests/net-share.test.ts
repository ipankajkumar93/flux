// TO_DO F-1: Adopted APs broadcast the Gateway's Guest and IoT Wi-Fi (netShare.ts, meshSync.ts).
import { syncSharedNets } from '../src/lib/wirelessRun';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { createGuest, saveGuest } from '../src/lib/guest';
import { createIot, saveIotWifi } from '../src/lib/iot';
import { readGatewayMainWifiProfile, reconcileOutOfSyncNodes, missedSyncs } from '../src/lib/meshSync';
import { apNetState, apNetText, isShared, laneVids, setShare, sharedNets } from '../src/lib/netShare';
import { buildDisableVlanModeOps, buildEnableVlanModeOps, detectSwitchInventory } from '../src/lib/vlanAdapters';
import { removeIsolatedWifiNetwork } from '../src/lib/wifiNetTx';
import { get } from 'svelte/store';

const base = () => ({
  network: {
    br_lan: { '.type': 'device', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'] },
    lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' }
  },
  dhcp: {},
  firewall: {},
  wireless: {
    radio0: { '.type': 'wifi-device', band: '2g', channel: '1' },
    radio1: { '.type': 'wifi-device', band: '5g', channel: '36' },
    home: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'psk2', key: 'homehome1' }
  }
});
type Router = ReturnType<typeof createMockRouter>;
function gateway(uci: Record<string, unknown> = base(), role = 'controller'): Router {
  const r = createMockRouter({ uci: uci as never });
  r.handlers['flux.mesh.status'] = () => ({ role, mesh_id: 'flux' });
  r.handlers['flux.mesh.info'] = () => ({ wnm: true });
  return r;
}
const guestIfaces = (r: Router) => Object.values(r.uci.wireless!).filter((s) => s.network === 'guest');

test('a new guest network on a mesh Gateway is shared from the start, with fast roaming', async () => {
  const r = gateway();
  try {
    await createGuest('Visitors', 'welcome123', 'psk2');
    const n = r.uci.network!;
    assert.equal(n.flux_share_guest?.type, '8021q');
    assert.equal(n.flux_share_guest?.ifname, 'br-lan');
    assert.equal(n.flux_share_guest?.name, 'br-lan.101');
    assert.equal(n.flux_share_guest?.isolate, '1', 'guests of the Gateway and of an access point stay apart');
    assert.deepEqual(n.br_guest?.ports, ['br-lan.101']);
    assert.match(String(n.br_guest?.macaddr), /^02(:[0-9a-f]{2}){5}$/);
    assert.deepEqual(n.br_lan?.ports, ['lan1', 'lan2'], 'the LAN is not changed');
    assert.equal(guestIfaces(r).length, 2);
    for (const s of guestIfaces(r)) {
      assert.equal(s.ieee80211r, '1');
      assert.equal(s.mobility_domain, undefined, 'OpenWrt makes it from the name');
      assert.equal(s.ft_over_ds, '0');
      assert.equal(s.ft_psk_generate_local, undefined, 'netifd chooses it');
    }
  } finally {
    r.restore();
  }
});

test('a new IoT network is shared without fast roaming and on a lane of its own', async () => {
  const r = gateway();
  try {
    await createGuest('Visitors', 'welcome123', 'psk2');
    await createIot({ ssid: 'Things', key: 'things1234', encryption: 'psk2' });
    assert.deepEqual(laneVids(r.uci.network as never), [101, 111]);
    for (const s of Object.values(r.uci.wireless!).filter((x) => x.network === 'iot')) assert.notEqual(s.ieee80211r, '1');
  } finally {
    r.restore();
  }
});

test('a router without access points of its own gets no lane', async () => {
  for (const role of ['standalone', 'agent']) {
    const r = gateway(base(), role);
    try {
      await createGuest('Visitors', 'welcome123', 'psk2');
      assert.equal(isShared(r.uci.network as never, 'guest'), false);
      for (const s of guestIfaces(r)) assert.equal(s.ieee80211r, undefined);
    } finally {
      r.restore();
    }
  }
});

test('the switch turns it on for an old network and off again without a trace', async () => {
  const r = gateway(base(), 'standalone');
  try {
    await createGuest('Visitors', 'welcome123', 'psk2');
    const before = structuredClone(r.uci);
    r.handlers['flux.mesh.status'] = () => ({ role: 'controller' });
    await setShare('guest', true, 'Guest Wi-Fi');
    assert.equal(isShared(r.uci.network as never, 'guest'), true);
    await setShare('guest', false, 'Guest Wi-Fi');
    const mac = r.uci.network!.br_guest!.macaddr;
    assert.ok(mac, 'the address of the bridge stays: guests know the router by it');
    delete r.uci.network!.br_guest!.macaddr;
    assert.deepEqual(r.uci.network, before.network);
    assert.deepEqual(r.uci.wireless, before.wireless);
  } finally {
    r.restore();
  }
});

test('a failed write is taken back; a network made elsewhere is refused with the reason', async () => {
  const r = gateway(base(), 'standalone');
  try {
    await createGuest('Visitors', 'welcome123', 'psk2');
    r.handlers['uci.apply'] = () => ubusError(6);
    await assert.rejects(setShare('guest', true, 'Guest Wi-Fi'));
    assert.ok(r.calls.some((c) => c.object === 'uci' && c.method === 'revert'));
    delete r.handlers['uci.apply'];
    r.uci.network!.guest!.device = 'eth1.30';
    await assert.rejects(setShare('guest', true, 'Guest Wi-Fi'), /set up outside Flux on eth1\.30/);
  } finally {
    r.restore();
  }
});

test('the lane never takes a VLAN number in use', async () => {
  const uci = base() as Record<string, Record<string, Record<string, unknown>>>;
  uci.network!.v1 = { '.type': 'bridge-vlan', device: 'br-other', vlan: '101', ports: ['x'] };
  uci.network!.wan = { '.type': 'interface', device: 'eth1.111', proto: 'dhcp' };
  uci.network!.dev = { '.type': 'device', type: '8021q', vid: '121', name: 'eth9.121' };
  const r = gateway(uci);
  try {
    await createGuest('Visitors', 'welcome123', 'psk2');
    assert.deepEqual(laneVids(r.uci.network as never), [131]);
  } finally {
    r.restore();
  }
});

test('VLAN Mode: the lane is tagged on the ports of the LAN, not on those of other networks', async () => {
  const uci = base() as Record<string, Record<string, Record<string, unknown>>>;
  uci.network!.lan!.device = 'br-lan.1';
  uci.network!.lan_vlan_1 = { '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: ['lan1:u*'] };
  uci.network!.seg_cam_vlan = { '.type': 'bridge-vlan', device: 'br-lan', vlan: '40', ports: ['lan2:u*'] };
  const r = gateway(uci);
  try {
    await createGuest('Visitors', 'welcome123', 'psk2');
    const tag = r.uci.network!.flux_share_guest_tag;
    assert.deepEqual([tag?.device, tag?.vlan, tag?.ports], ['br-lan', '101', ['lan1:t']]);
    const inv = detectSwitchInventory(null, r.uci.network as never);
    assert.deepEqual(inv.vlanRows.map((x) => x.vlan), [1, 40], 'the lane is no segment');
    assert.deepEqual(inv.sharedLanes, [{ id: 'flux_share_guest', vid: 101 }]);
  } finally {
    r.restore();
  }
});

test('turning VLAN Mode on and off carries the lane along', async () => {
  const r = gateway();
  try {
    await createGuest('Visitors', 'welcome123', 'psk2');
    const inv = detectSwitchInventory(null, r.uci.network as never);
    const add = buildEnableVlanModeOps(inv).find((o) => 'name' in o && o.name === 'flux_share_guest_tag');
    assert.deepEqual((add as { values?: unknown }).values, { device: 'br-lan', vlan: '101', ports: ['lan1:t', 'lan2:t'] });
    r.uci.network!.lan!.device = 'br-lan.1';
    r.uci.network!.lan_vlan_1 = { '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: ['lan1:u*', 'lan2:u*'] };
    r.uci.network!.flux_share_guest_tag = { '.type': 'bridge-vlan', device: 'br-lan', vlan: '101', ports: ['lan1:t'] };
    const off = buildDisableVlanModeOps(detectSwitchInventory(null, r.uci.network as never));
    assert.deepEqual(off.filter((o) => o.op === 'delete').map((o) => (o as { section: string }).section), ['lan_vlan_1', 'flux_share_guest_tag']);
  } finally {
    r.restore();
  }
});

test('deleting the network takes the lane along, deleting only its Wi-Fi does not', async () => {
  const r = gateway();
  try {
    await createGuest('Visitors', 'welcome123', 'psk2');
    await removeIsolatedWifiNetwork('Guest Wi-Fi', 'guest');
    assert.equal(isShared(r.uci.network as never, 'guest'), true);
    assert.deepEqual((await readGatewayMainWifiProfile()).nets.map((n) => [n.id, n.ssids.length]), [['guest', 0]]);
    await removeIsolatedWifiNetwork('Guest Wi-Fi', 'guest', { alsoNetwork: true });
    assert.deepEqual(Object.keys(r.uci.network!).sort(), ['br_lan', 'lan']);
    assert.deepEqual((await readGatewayMainWifiProfile()).nets, []);
  } finally {
    r.restore();
  }
});

test('device isolation off on the page: the lane follows; a new password gets fast roaming', async () => {
  const r = gateway();
  try {
    await createGuest('Visitors', '', 'none');
    for (const s of guestIfaces(r)) assert.equal(s.ieee80211r, undefined, 'an open network cannot');
    for (const [ifaceId, s] of Object.entries(r.uci.wireless!).filter(([, x]) => x.network === 'guest'))
      await saveGuest({ ifaceId, ssid: 'Visitors', key: 'welcome123', encryption: 'psk2', disabled: false, isolate: false, device: String(s.device), band: '5', bandLabel: '5 GHz' });
    for (const s of guestIfaces(r)) assert.equal(s.ieee80211r, '1');
    assert.equal(r.uci.network!.flux_share_guest!.isolate, undefined);
    await createIot({ ssid: 'Things', key: 'things1234', encryption: 'psk2' });
    const [ifaceId, s] = Object.entries(r.uci.wireless!).find(([, x]) => x.network === 'iot')!;
    await saveIotWifi({ ifaceId, ssid: 'Things', key: 'things1234', encryption: 'psk2', disabled: false, isolate: true, device: String(s.device) } as never);
    assert.equal(r.uci.network!.flux_share_iot!.isolate, '1');
    assert.notEqual(r.uci.wireless![ifaceId]!.ieee80211r, '1');
  } finally {
    r.restore();
  }
});

test('the access points get what the Gateway really broadcasts, and nothing of other networks', () => {
  const wifi = {
    radio0: { '.type': 'wifi-device' },
    a: { '.type': 'wifi-iface', device: 'radio0', network: 'guest', ssid: 'Visitors', encryption: 'psk2', key: 'welcome123', isolate: '1', ieee80211r: '1', ieee80211w: '1', macfilter: 'deny', maclist: ['aa:bb:cc:dd:ee:ff'] },
    b: { '.type': 'wifi-iface', device: 'radio0', network: 'guest', ssid: 'Off', encryption: 'psk2', key: 'welcome123', isolate: '1', disabled: '1' },
    c: { '.type': 'wifi-iface', device: 'radio1', network: 'guest', ssid: 'RadioOff', encryption: 'psk2', key: 'welcome123', isolate: '1' },
    d: { '.type': 'wifi-iface', device: 'radio0', network: 'lan', ssid: 'Home', encryption: 'psk2', key: 'homehome1' }
  };
  const net = {
    flux_share_guest: { '.type': 'device', vid: '101' },
    br_guest: { '.type': 'device', type: 'bridge', name: 'br-guest', macaddr: '02:AA:00:00:00:01' },
    guest: { '.type': 'interface', device: 'br-guest', ipaddr: ['10.9.0.1/24'] },
    iot: { '.type': 'interface', device: 'br-iot', ipaddr: '10.8.0.1' }
  };
  assert.deepEqual(sharedNets(net as never, wifi as never, { radio0: '2g' }, new Set(['radio1'])), [
    {
      id: 'guest',
      vid: 101,
      gw: '10.9.0.1',
      mac: '02:aa:00:00:00:01',
      isolate: true,
      ssids: [
        { band: '2g', ssid: 'Visitors', enc: 'psk2', key: 'welcome123', hidden: false, roaming: true, pmf: '1', macfilter: 'deny', maclist: ['AA:BB:CC:DD:EE:FF'] }
      ]
    }
  ]);
});

test('unreadable network settings stop the sync: "nothing shared" would switch the access points off', async () => {
  const r = gateway();
  try {
    await createGuest('Visitors', 'welcome123', 'psk2');
    r.handlers['uci.get'] = (p) => (p.config === 'network' ? ubusError(7) : { values: r.uci[String(p.config)] ?? {} });
    await assert.rejects(readGatewayMainWifiProfile());
  } finally {
    r.restore();
  }
});

test('a router that just joined gets Guest and IoT Wi-Fi without a click, asked for once', () => {
  missedSyncs.set([]);
  const nodes = [{ ip: '192.168.1.2', name: 'ap', role: 'agent', mode: 'adopt', profile_rev: 'abc.main' }];
  reconcileOutOfSyncNodes(nodes, 'abc');
  assert.deepEqual(get(missedSyncs), ['192.168.1.2']);
  missedSyncs.set([]);
  reconcileOutOfSyncNodes(nodes, 'abc');
  assert.deepEqual(get(missedSyncs), []);
});

test('what an access point says becomes a state with a reason', () => {
  assert.equal(apNetState(undefined, 'guest'), 'old');
  assert.equal(apNetState('', 'guest'), 'waiting');
  assert.equal(apNetState('guest:ok iot:mixed', 'guest'), 'ok');
  assert.equal(apNetState('guest:ok iot:mixed', 'iot'), 'mixed');
  assert.equal(apNetState('guest:<b>', 'guest'), 'unknown');
  for (const s of ['checking', 'blocked', 'mixed', 'filter', 'waiting', 'old', 'unknown'] as const)
    assert.ok(apNetText(s).why, `${s} says why`);
  assert.equal(apNetText('ok').why, '');
});

test('quiet hours that moved to a new name go to the access points, also when these have the new Wi-Fi already', async () => {
  const r = gateway();
  try {
    let apRev = 'new';
    r.handlers['flux.mesh.status'] = () => ({ role: 'controller', mesh_id: 'flux', profile_rev: 'new' });
    r.handlers['flux.mesh.nodes'] = () => ({
      nodes: [{ ip: '192.168.1.2', mac: '02:00:00:00:00:02', role: 'agent', mode: 'adopt', profile_rev: apRev }]
    });
    const did: string[] = [];
    let ok = true;
    const deps = {
      syncAdoptedBeacons: async () => {
        did.push('sync');
        return { attempted: 0, synced: 0, syncedIps: [], outOfSyncIps: [] };
      },
      checkBeaconRadios: async () => [],
      mirrorToAdoptedAps: async () => {
        did.push('schedules');
        return [{ ip: '192.168.1.2', name: 'AP', ok, changed: 1 }];
      },
      toast: (m: string) => void did.push(m)
    } as unknown as Parameters<typeof syncSharedNets>[1];
    await syncSharedNets(false, deps);
    assert.deepEqual(did, [], 'nothing changed: the Wi-Fi of the access point is left alone');
    await syncSharedNets(true, deps);
    assert.deepEqual(did, ['schedules'], 'an earlier sync took the name along, the quiet hours still have to go');
    ok = false;
    await syncSharedNets(true, deps);
    assert.match(did.at(-1) ?? '', /not on every access point/);
    apRev = 'old';
    did.length = 0;
    await syncSharedNets(true, deps);
    assert.deepEqual(did, ['sync'], 'a sync takes them along itself');
  } finally {
    r.restore();
  }
});
