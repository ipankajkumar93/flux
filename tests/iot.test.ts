import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isIotWifiIface,
  parseIotSnapshot,
  pickFreeIotSubnet,
  selectMasterToggleTargets
} from '../src/lib/iotModel';

test('pickFreeIotSubnet derives from any main LAN address and avoids runtime WAN overlaps', () => {
  // Router on default 192.168.1.1 -> Guest takes +2 (.3.1), IoT takes +3 (.4.1)
  assert.equal(
    pickFreeIotSubnet({
      lan: { '.type': 'interface', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
      guest: { '.type': 'interface', ipaddr: '192.168.3.1', netmask: '255.255.255.0' }
    }),
    '192.168.4.1'
  );

  // Router on 10.0.0.1/24 -> IoT stays in 10.x family (10.0.3.1), avoiding 10.0.2.1 Guest
  assert.equal(
    pickFreeIotSubnet({
      lan: { '.type': 'interface', ipaddr: '10.0.0.1', netmask: '255.255.255.0' },
      guest: { '.type': 'interface', ipaddr: '10.0.2.1', netmask: '255.255.255.0' }
    }),
    '10.0.3.1'
  );

  // Router on 10.0.0.1/24 + DHCP WAN on 10.0.3.x -> skips to 10.0.4.1
  assert.equal(
    pickFreeIotSubnet(
      { lan: { '.type': 'interface', ipaddr: '10.0.0.1', netmask: '255.255.255.0' }, wan: { '.type': 'interface', proto: 'dhcp' } },
      { interface: [{ interface: 'wan', 'ipv4-address': [{ address: '10.0.3.50', mask: 24 }] }] }
    ),
    '10.0.4.1'
  );

  // Router on 10.0.0.1/8 covering all of 10.x -> cleanly moves to another RFC1918 space
  assert.equal(
    pickFreeIotSubnet({
      lan: { '.type': 'interface', ipaddr: '10.0.0.1', netmask: '255.0.0.0' }
    }),
    '192.168.2.1'
  );
});

test('parseIotSnapshot detects live WAN/IoT subnet overlap and suggests a free subnet', () => {
  const snap = parseIotSnapshot({
    radios: [
      { id: 'radio0', band: '5', bandLabel: '5 GHz' },
      { id: 'radio1', band: '24', bandLabel: '2.4 GHz' }
    ],
    networkValues: {
      lan: { '.type': 'interface', ipaddr: '10.0.0.1', netmask: '255.255.255.0' },
      iot: { '.type': 'interface', proto: 'static', device: 'br-iot', ipaddr: '10.0.3.1', netmask: '255.255.255.0' }
    },
    ifaceDump: {
      interface: [
        { interface: 'wan', 'ipv4-address': [{ address: '10.0.3.99', mask: 24 }] },
        { interface: 'iot', 'ipv4-address': [{ address: '10.0.3.1', mask: 24 }] }
      ]
    },
    firewallValues: {
      iot: { '.type': 'zone', name: 'iot', network: ['iot'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' },
      iot_wan: { '.type': 'forwarding', src: 'iot', dest: 'wan' },
      lan_iot: { '.type': 'forwarding', src: 'lan', dest: 'iot' }
    },
    wirelessValues: {
      wifinet2: {
        '.type': 'wifi-iface',
        device: 'radio0',
        mode: 'ap',
        network: 'iot',
        ssid: 'Home-IoT',
        encryption: 'psk2',
        key: 'SmartHome123',
        disabled: '1',
        isolate: '1'
      },
      wifinet3: {
        '.type': 'wifi-iface',
        device: 'radio1',
        mode: 'ap',
        network: 'iot',
        ssid: 'Home-IoT',
        encryption: 'psk2',
        key: 'SmartHome123',
        disabled: '0',
        isolate: '1'
      },
      default_radio1: {
        '.type': 'wifi-iface',
        device: 'radio1',
        mode: 'ap',
        network: 'lan',
        ssid: 'Main',
        encryption: 'sae-mixed'
      }
    }
  });

  assert.equal(snap.nets.length, 2);
  assert.equal(snap.nets[0].band, '24');
  assert.equal(snap.nets[0].disabled, false);
  assert.equal(snap.nets[1].band, '5');
  assert.equal(snap.nets[1].disabled, true);
  assert.equal(snap.policy.subnetIp, '10.0.3.1');
  assert.equal(snap.policy.subnetClash, 'active interface wan (10.0.3.99)');
  assert.equal(snap.policy.suggestedFreeIp, '10.0.4.1');
  assert.equal(snap.policy.allowWan, true);
  assert.equal(snap.policy.allowLanToIot, true);
  assert.equal(snap.hasMissing5gRadio, false);
});

test('selectMasterToggleTargets keeps optional 5 GHz off when enabling IoT Wi-Fi', () => {
  const nets = [
    { ifaceId: 'wifinet1', ssid: 'IoT', key: '12345678', encryption: 'psk2', disabled: true, isolate: true, device: 'radio1', band: '24' as const, bandLabel: '2.4 GHz' },
    { ifaceId: 'wifinet0', ssid: 'IoT', key: '12345678', encryption: 'psk2', disabled: true, isolate: true, device: 'radio0', band: '5' as const, bandLabel: '5 GHz' }
  ];
  assert.deepEqual(selectMasterToggleTargets(nets, true), [{ ifaceId: 'wifinet1', disabled: '0' }]);
  assert.deepEqual(selectMasterToggleTargets(nets, false), [
    { ifaceId: 'wifinet1', disabled: '1' },
    { ifaceId: 'wifinet0', disabled: '1' }
  ]);
});

test('isIotWifiIface ignores non-AP modes and non-IoT networks', () => {
  assert.equal(isIotWifiIface({ '.type': 'wifi-iface', mode: 'sta', network: 'iot', ssid: 'IoT' }), false);
  assert.equal(isIotWifiIface({ '.type': 'wifi-iface', mode: 'ap', network: 'guest', ssid: 'Guest' }), false);
  assert.equal(isIotWifiIface({ '.type': 'wifi-iface', mode: 'ap', network: 'iot', ssid: 'Sensors' }), true);
});
