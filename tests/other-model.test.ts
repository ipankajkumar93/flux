// HW-111, HW-112, HW-113: a MAP-E line made in LuCI keeps its range; two segments never share internal names; a
// snapshot of another router model leaves the ports, radios and LEDs of this router alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planRestore } from '../src/lib/changeHistory';
import { fitOtherModel } from '../src/lib/otherModel';
import type { UciSection } from '../src/lib/schemas';
import { sharesIds } from '../src/lib/segmentsModel';
import { parseUciFile } from '../src/lib/uciText';
import { loadWan, saveWan } from '../src/lib/wan';
import { createMockRouter } from './helpers/mockRouter';

const fit = (cfg: string, snapshot: string, current: Record<string, Record<string, unknown>>) =>
  fitOtherModel(cfg, parseUciFile(snapshot), current as Record<string, UciSection>);
const plan = (cfg: string, snapshot: string, current: Record<string, Record<string, unknown>>) =>
  planRestore(fit(cfg, snapshot, current), current as Record<string, UciSection>);

test('saving the page keeps the address range of a MAP-E line; a change of type clears it', async () => {
  const router = createMockRouter({
    uci: {
      network: {
        lan: {
          '.type': 'interface',
          device: 'br-lan',
          proto: 'static',
          ipaddr: '192.168.1.1',
          netmask: '255.255.255.0'
        },
        wan: {
          '.type': 'interface',
          device: 'wan',
          proto: 'map',
          maptype: 'map-e',
          ipaddr: '192.0.2.0',
          ip4prefixlen: '24'
        }
      },
      wireless: {}
    }
  });
  try {
    const wan = await loadWan();
    await saveWan({ ...wan, proto: 'map', mtu: '1460' });
    assert.equal(router.uci.network.wan.ipaddr, '192.0.2.0');
    assert.equal(router.uci.network.wan.mtu, '1460');
    await saveWan({ ...wan, proto: 'dhcp' });
    assert.equal(router.uci.network.wan.ipaddr, undefined);
  } finally {
    router.restore();
  }
});

test('segments: names that meet inside the router are found in both directions, others are free', () => {
  for (const end of ['lan', 'wan', 'dns', 'dhcp', 'dev', 'vlan', 'admin', 'to_lan']) {
    assert.equal(sharesIds(`x_${end}`, ['kids', 'x']), 'x', end);
    assert.equal(sharesIds('x', [`x_${end}`]), `x_${end}`, end);
  }
  assert.equal(sharesIds('kids_room', ['kids', 'kids_room']), undefined, 'only its own name');
});

const NET = {
  lo: { '.type': 'interface', '.index': 0, device: 'lo', proto: 'static' },
  dev: { '.type': 'device', '.index': 1, '.anonymous': true, name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'] },
  lan: { '.type': 'interface', '.index': 2, device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1' },
  wan: { '.type': 'interface', '.index': 3, device: 'wan', proto: 'dhcp' }
};
const OTHER_NET = `
config interface 'lo'
	option device 'lo'
	option proto 'static'

config device
	option name 'br-lan'
	option type 'bridge'
	list ports 'eth7'

config device
	option name 'eth7'
	option macaddr '02:00:00:00:00:01'

config bridge-vlan
	option device 'br-lan'
	option vlan '1'
	list ports 'eth7:u*'

config interface 'lan'
	option device 'br-lan.1'
	option proto 'static'
	option ipaddr '192.168.5.1'

config interface 'wan'
	option device 'eth1'
	option proto 'pppoe'

config device 'guest_dev'
	option name 'br-guest'
	option type 'bridge'

config interface 'guest'
	option device 'br-guest'
	option proto 'static'

config interface 'extra'
	option device 'eth9'
	option proto 'dhcp'
`;

test('snapshot of another model, network: settings come over, ports and switch do not', () => {
  const got = fit('network', OTHER_NET, NET);
  const by = (name: string) => got.find((s) => s.name === name)?.values;
  assert.equal(by('lan')?.ipaddr, '192.168.5.1');
  assert.equal(by('lan')?.device, 'br-lan', 'not a VLAN that is not here');
  assert.deepEqual([by('wan')?.proto, by('wan')?.device], ['pppoe', 'wan']);
  assert.equal(by('guest')?.device, 'br-guest');
  assert.equal(by('extra')?.device, undefined, 'no such port');
  assert.deepEqual(
    got.filter((s) => s.type === 'device').map((s) => [s.values.name, s.values.ports]),
    [
      ['br-lan', ['lan1', 'lan2']],
      ['br-guest', undefined]
    ]
  );
  assert.doesNotMatch(JSON.stringify(plan('network', OTHER_NET, NET)), /eth\d|bridge-vlan/);
});

test('snapshot of another model, Wi-Fi: networks move to the radio of their band, radios stay', () => {
  const here = {
    radio0: { '.type': 'wifi-device', '.index': 0, path: 'soc/wifi', band: '5g', channel: '36' },
    radio1: { '.type': 'wifi-device', '.index': 1, path: 'soc/wifi+1', band: '2g', channel: '1' },
    home5: { '.type': 'wifi-iface', '.index': 2, device: 'radio0', ssid: 'Old', mode: 'ap' }
  };
  const snap = `
config wifi-device 'radio0'
	option path 'pci/other'
	option hwmode '11g'
	option channel '6'

config wifi-device 'radio1'
	option path 'pci/other+1'
	option band '5g'

config wifi-device 'radio2'
	option path 'pci/other+2'
	option band '6g'

config wifi-iface 'home2'
	option device 'radio0'
	option ssid 'Home'

config wifi-iface 'home5'
	option device 'radio1'
	option ssid 'Home'

config wifi-iface 'home6'
	option device 'radio2'
	option ssid 'Home 6'
`;
  const got = fit('wireless', snap, here);
  assert.deepEqual(
    got.filter((s) => s.type === 'wifi-iface').map((s) => [s.name, s.values.device]),
    [
      ['home2', 'radio1'],
      ['home5', 'radio0']
    ],
    'no 6 GHz here: that network is left out'
  );
  assert.deepEqual(
    plan('wireless', snap, here),
    [
      { op: 'set', section: 'home5', values: { ssid: 'Home' } },
      { op: 'unset', section: 'home5', option: 'mode' },
      { op: 'add', key: 'new:0', type: 'wifi-iface', name: 'home2', values: { ssid: 'Home', device: 'radio1' } },
      { op: 'order', sections: ['radio0', 'radio1', 'new:0', 'home5'] }
    ].sort(byOp) as never
  );
});
const RANK: Record<string, number> = { add: 0, set: 1, unset: 2, order: 3 };
const byOp = (a: { op: string }, b: { op: string }) => RANK[a.op]! - RANK[b.op]!;

test('snapshot of another model, system: name yes, LEDs no; other files untouched', () => {
  const here = {
    sys: { '.type': 'system', '.index': 0, '.anonymous': true, hostname: 'here' },
    led: { '.type': 'led', '.index': 1, sysfs: 'green:wan' }
  };
  const got = fit(
    'system',
    "config system\n\toption hostname 'Attic'\n\nconfig led 'x'\n\toption sysfs 'blue:other'\n",
    here
  );
  assert.deepEqual(
    got.map((s) => [s.type, s.values.hostname ?? s.values.sysfs]),
    [
      ['system', 'Attic'],
      ['led', 'green:wan']
    ]
  );
  const dhcp = parseUciFile("config dnsmasq\n\toption domain 'lan'\n");
  assert.equal(fitOtherModel('dhcp', dhcp, {}), dhcp);
});
