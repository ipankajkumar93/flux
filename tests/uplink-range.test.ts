// HW-131: right after a Wi-Fi change the uplink over Wi-Fi has no address. Its range must not look free in that time.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { createGuest, renumberGuestSubnet } from '../src/lib/guest';
import { createIot, renumberIotSubnet } from '../src/lib/iot';
import { lanProblem, saveLan, type LanCfg } from '../src/lib/lan';
import { dumpWithUplink, wifiUplinks } from '../src/lib/uplinkRange';

const addr = (address: string) => [{ address, mask: 24 }];
/** A router whose Wi-Fi uplink gets 192.168.4.149 at the `after`th question; 0 = never. */
function router(after: number, sta: Record<string, string> = {}) {
  let asked = 0;
  const r = createMockRouter({
    uci: {
      network: {
        lan: { '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
        wwan: { '.type': 'interface', proto: 'dhcp' }
      },
      dhcp: { lan: { '.type': 'dhcp' } },
      firewall: { lan: { '.type': 'zone', name: 'lan', network: ['lan'] } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '2g', channel: '6' },
        radio1: { '.type': 'wifi-device', band: '5g', channel: '36' },
        up: { '.type': 'wifi-iface', device: 'radio1', mode: 'sta', network: 'wwan', ssid: 'Upstream', ...sta }
      }
    },
    handlers: {
      'network.interface.dump': () => {
        asked++;
        const up = after > 0 && asked >= after;
        return {
          interface: [
            { interface: 'lan', up: true, proto: 'static', autostart: true, 'ipv4-address': addr('192.168.1.1') },
            { interface: 'wan', up: false, proto: 'dhcp', autostart: true, 'ipv4-address': [] },
            {
              interface: 'wwan',
              up,
              proto: 'dhcp',
              autostart: true,
              'ipv4-address': up ? addr('192.168.4.149') : []
            }
          ]
        };
      }
    }
  });
  return { r, asked: () => asked };
}

test('an IoT network on the range of an uplink that is just reconnecting is refused, nothing is written', async () => {
  const { r } = router(3);
  try {
    await assert.rejects(
      createIot({ subnetIp: '192.168.4.77' }),
      /overlaps active interface wwan \(192\.168\.4\.149\)/
    );
    assert.equal(r.uci.network.iot, undefined);
  } finally {
    r.restore();
  }
});

test('a range that Flux chooses itself is not the one of the uplink either', async () => {
  for (const make of [
    async () => (await createIot({}), 'iot'),
    async () => (await createGuest('Guests', 'GuestPass123!'), 'guest')
  ]) {
    const { r } = router(3);
    try {
      const net = await make();
      assert.doesNotMatch(String(r.uci.network[net].ipaddr), /^192\.168\.4\./);
    } finally {
      r.restore();
    }
  }
  const { r } = router(3);
  try {
    r.uci.network.iot = { '.type': 'interface', proto: 'static', ipaddr: '10.9.9.1' };
    r.uci.network.guest = { '.type': 'interface', proto: 'static', ipaddr: '10.9.8.1' };
    await assert.rejects(renumberIotSubnet('192.168.4.1'), /overlaps/);
    // A suggestion from when the page was read is replaced when it is taken now.
    assert.doesNotMatch(await renumberGuestSubnet('192.168.4.1'), /^192\.168\.4\./);
    assert.equal(await renumberGuestSubnet('10.20.30.1'), '10.20.30.1');
  } finally {
    r.restore();
  }
});

test('the LAN cannot move onto the range of a reconnecting uplink', async () => {
  const { r } = router(3);
  const cfg = {
    ipaddr: '192.168.4.1',
    netmask: '255.255.255.0',
    dhcp: false,
    start: '100',
    limit: '50',
    leasetime: '12h',
    dhcpDnsOption: ''
  } as unknown as LanCfg;
  try {
    assert.equal(lanProblem(cfg), '');
    await assert.rejects(saveLan(cfg), /overlaps/);
  } finally {
    r.restore();
  }
});

test('only a Wi-Fi uplink is waited for, and not for ever', async () => {
  const away = router(0);
  try {
    assert.equal((await dumpWithUplink()).interface.length, 3);
    assert.ok(away.asked() > 2, 'asked again');
  } finally {
    away.r.restore();
  }
  // Switched off by the user: nothing to wait for. The empty cable port ("wan") is never waited for.
  const off = router(0, { disabled: '1' });
  try {
    await dumpWithUplink();
    assert.equal(off.asked(), 1);
  } finally {
    off.r.restore();
  }
  const radio = { '.type': 'wifi-device', disabled: '1' };
  const sta = { '.type': 'wifi-iface', mode: 'sta', device: 'r', network: ['wwan', 'wwan6'] };
  assert.deepEqual([...wifiUplinks({ r: { '.type': 'wifi-device' }, sta })], ['wwan', 'wwan6']);
  assert.equal(wifiUplinks({ r: radio, sta }).size, 0);
});
