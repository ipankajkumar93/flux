// Anti-lockout guard edge cases: an interface with no addresses, a browser host Flux cannot read,
// the "unnamed" LAN SSID warning with its device count, and the per-SSID client probe when parts
// of the router do not answer (it must still return what it could count, never throw).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessLanRisk,
  assessWirelessRisk,
  carriesManagementPath,
  getAssociatedCountsByIfname,
  isSameSubnet
} from '../src/lib/mgmtGuard';
import { createMockRouter, ubusError } from './helpers/mockRouter';
import { setSession } from '../src/lib/ubus';

test('isSameSubnet refuses an invalid mask; an IPv6 host on an address-less interface is not on it', () => {
  assert.equal(isSameSubnet('192.168.1.1', 'junk', '192.168.1.2'), false);
  assert.equal(carriesManagementPath({ ipv4: [], ipv6: [] }, '[fd00::5]'), 'no');
  assert.equal(carriesManagementPath({ ipv4: ['192.168.1.1/24'], ipv6: [] }, '[fd00::5]'), 'unknown');
});

test('assessLanRisk without a readable browser host cannot promise a reconnect URL', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'location');
  // No location at all (e.g. a worker): host '' and http: are assumed.
  Reflect.deleteProperty(globalThis, 'location');
  try {
    const r = assessLanRisk({
      prevIp: '192.168.1.1',
      prevMask: '255.255.255.0',
      nextIp: '192.168.1.2',
      nextMask: '255.255.255.0',
      prevDhcp: true,
      nextDhcp: true
    });
    assert.equal(r.newUrl, undefined);
    assert.deepEqual(r.warnings, [
      'Changing the router LAN IP from 192.168.1.1 to 192.168.1.2 moves the LAN gateway address.'
    ]);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'location', saved);
  }
});

test('assessWirelessRisk: radio off with clients counts them; an unnamed LAN SSID shows its device count', () => {
  const radioOff = assessWirelessRisk({
    bandLabel: '5 GHz',
    radioDisabled: true,
    prevRadioDisabled: false,
    ssids: [{ ssid: 'Home', network: 'lan', disabled: false, prevDisabled: false, connectedClients: 3 }]
  });
  assert.deepEqual(radioOff.warnings, [
    'Disabling the 5 GHz radio will disconnect 3 currently associated wireless client(s).'
  ]);
  const ssidOff = assessWirelessRisk({
    bandLabel: '2.4 GHz',
    radioDisabled: false,
    prevRadioDisabled: false,
    ssids: [{ ssid: '', network: '', disabled: true, prevDisabled: false, connectedClients: 2 }]
  });
  assert.deepEqual(ssidOff.warnings, [
    'Disabling LAN Wi-Fi "unnamed" (2 device(s) connected) may drop wireless management access.'
  ]);
});

test('getAssociatedCountsByIfname counts what answers and skips what does not', async () => {
  const router = createMockRouter({
    handlers: {
      'network.wireless.status': () => ({
        radio0: { up: true, config: {}, interfaces: [{ ifname: 'phy0-ap0' }, { ifname: 'phy0-ap1' }, {}] },
        radio1: { up: true, config: {}, interfaces: [{ ifname: 'phy1-ap0' }] }
      }),
      'hostapd.phy0-ap0.get_clients': () => ({ clients: { 'AA:BB:CC:00:00:01': {}, 'AA:BB:CC:00:00:02': {} } }),
      'hostapd.phy0-ap1.get_clients': () => ({}),
      'hostapd.phy1-ap0.get_clients': () => ubusError(4)
    }
  });
  try {
    setSession('a'.repeat(32));
    assert.deepEqual(await getAssociatedCountsByIfname(), { 'phy0-ap0': 2, 'phy0-ap1': 0 });
    router.handlers['network.wireless.status'] = () => ubusError(2);
    router.handlers['luci-rpc.getWirelessDevices'] = () => ubusError(2);
    assert.deepEqual(await getAssociatedCountsByIfname(), {}, 'no Wi-Fi status at all: nothing counted, no error');
  } finally {
    router.restore();
  }
});

test('assessLanRisk reads the browser host and scheme from the page; a radio with no clients says so', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.assign(globalThis, { location: { hostname: '192.168.1.1', protocol: 'https:' } });
  try {
    const r = assessLanRisk({
      prevIp: '192.168.1.1',
      prevMask: '255.255.255.0',
      nextIp: '192.168.1.2',
      nextMask: '255.255.255.0',
      prevDhcp: true,
      nextDhcp: true
    });
    assert.equal(r.newUrl, 'https://192.168.1.2/flux/');
  } finally {
    if (saved) Object.defineProperty(globalThis, 'location', saved);
    else Reflect.deleteProperty(globalThis, 'location');
  }
  const off = assessWirelessRisk({ bandLabel: '6 GHz', radioDisabled: true, prevRadioDisabled: false, ssids: [] });
  assert.deepEqual(off.warnings, ['Disabling the 6 GHz radio will turn off all Wi-Fi networks on this band.']);
});
