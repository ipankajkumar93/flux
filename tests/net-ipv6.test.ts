// TO_DO F-8: IPv6 for the Guest and IoT networks (netIpv6.ts). What the settings do with packets:
// scripts/test/net-ipv6-checks.sh.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { createGuest } from '../src/lib/guest';
import { createIot, saveIotPolicy } from '../src/lib/iot';
import { loadV6, setV6, v6Room, v6Text, type V6State } from '../src/lib/netIpv6';
import { buildAccessMap } from '../src/lib/accessMap';
import { InterfaceDump, parseReply } from '../src/lib/schemas';
import { saveGuest, loadGuestState } from '../src/lib/guest';
import { followRename } from '../src/lib/wirelessRun';
import { removeIsolatedWifiNetwork } from '../src/lib/wifiNetTx';

type Took = Record<string, { address: string; mask: number }>;
/** The uplink with a range of this size (0 = none) and what the networks took of it. */
const uplink = (mask: number, assigned: Took = {}) => ({
  interface: 'wan6',
  up: true,
  proto: 'dhcpv6',
  'ipv6-prefix': mask ? [{ address: '2001:db8:0:100::', mask, assigned }] : []
});
const took = (...parts: [string, number][]): Took =>
  Object.fromEntries(parts.map(([id, mask], i) => [id, { address: `2001:db8:0:1${i}0::`, mask }]));

function router(
  up: unknown = uplink(56, took(['lan', 60])),
  lan: Record<string, string> = { ip6assign: '60' },
  ula = true
) {
  return createMockRouter({
    uci: {
      network: {
        ...(ula ? { globals: { '.type': 'globals', ula_prefix: 'fd12:3456:789a::/48' } } : {}),
        lan: {
          '.type': 'interface',
          device: 'br-lan',
          proto: 'static',
          ipaddr: '192.168.1.1',
          netmask: '255.255.255.0',
          ...lan
        }
      },
      dhcp: { lan: { '.type': 'dhcp', interface: 'lan', ra: 'server', dhcpv6: 'server' } },
      firewall: {
        lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
        wan: { '.type': 'zone', name: 'wan', network: ['wan', 'wan6'] }
      },
      wireless: { radio0: { '.type': 'wifi-device', band: '2g', channel: '1' } }
    } as never,
    handlers: { 'network.interface.dump': () => ({ interface: [up] }) }
  });
}
type Sec = Record<string, Record<string, unknown>>;
const at = (r: ReturnType<typeof router>, config: string) => r.uci[config] as Sec;
const snapshot = (r: ReturnType<typeof router>) =>
  structuredClone({ n: r.uci.network, d: r.uci.dhcp, f: r.uci.firewall });
async function withRouter(r: ReturnType<typeof router>, fn: (r: ReturnType<typeof router>) => Promise<void>) {
  try {
    await fn(r);
  } finally {
    r.restore();
  }
}

test('is there room in the range of the provider?', () => {
  const room = (...ifaces: unknown[]) =>
    v6Room(parseReply(InterfaceDump, { interface: ifaces }, 'network.interface.dump'), 'guest');
  assert.equal(room(), 'none');
  assert.equal(room(uplink(0)), 'none');
  assert.equal(room(uplink(56, took(['lan', 60]))), 'yes');
  assert.equal(room(uplink(60, took(['lan', 60]))), 'main', 'the main network takes everything, but needs less');
  assert.equal(room(uplink(62, took(['lan', 62]))), 'main');
  assert.equal(room(uplink(64, took(['lan', 64]))), 'single');
  assert.equal(room(uplink(60, took(['lan', 64]))), 'yes');
  assert.equal(room(uplink(63, took(['lan', 64], ['iot', 64]))), 'single', 'both halves are used');
  assert.equal(room(uplink(63, took(['lan', 64], ['guest', 64]))), 'yes', 'its own part does not count');
  assert.equal(room(uplink(64, took(['lan', 64])), uplink(56, took(['lan', 60]))), 'yes', 'two lines: the better one');
  assert.equal(
    room({ interface: 'wg', 'ipv6-prefix': [{ address: 'fd00::', mask: 48, assigned: {} }] }),
    'none',
    'a private range is no way to the internet'
  );
  assert.equal(room({ interface: 'odd', 'ipv6-prefix': [{ address: '2001:db8::', mask: 80 }, {}] }), 'none');
});

test('a new guest network gets IPv6 when there is room, and nothing else opens', () =>
  withRouter(router(), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    const n = at(r, 'network');
    assert.deepEqual(
      [n.guest!.ip6assign, n.guest!.ip6weight, n.guest!.ip6hint, n.guest!.ip6class],
      ['64', '2', '1f', undefined]
    );
    assert.deepEqual([n.lan!.ip6assign, n.lan!.ip6weight], ['60', '10'], 'the main network is served first');
    const d = at(r, 'dhcp').guest!;
    assert.deepEqual(
      [d.ra, d.ra_flags, d.dhcpv6],
      ['server', ['none'], 'disabled'],
      'Android takes no address by DHCPv6'
    );
    const f = at(r, 'firewall');
    assert.equal(f.guest!.input, 'REJECT');
    assert.equal(f.guest!.forward, 'REJECT');
    assert.deepEqual([f.guest_icmpv6!.src, f.guest_icmpv6!.dest, f.guest_icmpv6!.family], ['guest', undefined, 'ipv6']);
    assert.deepEqual(f.guest_icmpv6!.proto, ['icmp'], 'no port is opened');
    assert.ok(!(f.guest_icmpv6!.icmp_type as string[]).includes('echo-request'));
    assert.deepEqual([f.guest_no_ipv6_wan!.src_ip, f.guest_no_ipv6_wan!.target], [['fc00::/7'], 'REJECT']);
    const allowed = Object.values(f).filter((s) => s['.type'] === 'forwarding' && s.src === 'guest');
    assert.deepEqual(
      allowed.map((s) => s.dest),
      ['wan']
    );
  }));

test('no room, no range or no answer: a new guest network stays on IPv4 and the main network is not touched', async () => {
  for (const up of [uplink(60, took(['lan', 60])), uplink(64, took(['lan', 64])), uplink(0)])
    await withRouter(router(up), async (r) => {
      await createGuest('Visitors', 'welcome123', 'psk2');
      assert.equal(at(r, 'network').guest!.ip6assign, undefined);
      assert.equal(at(r, 'dhcp').guest!.ra, undefined);
      assert.equal(at(r, 'firewall').guest_icmpv6, undefined);
      assert.deepEqual([at(r, 'network').lan!.ip6assign, at(r, 'network').lan!.ip6weight], ['60', undefined]);
    });
});

test('a new IoT network gets private addresses only, whatever the provider gives', async () => {
  for (const up of [uplink(56, took(['lan', 60])), uplink(64, took(['lan', 64])), uplink(0)])
    await withRouter(router(up), async (r) => {
      await createIot();
      assert.deepEqual(at(r, 'network').iot!.ip6class, ['local']);
      assert.equal(
        at(r, 'dhcp').iot!.ra_lifetime,
        undefined,
        'without a way back they could not answer the main network'
      );
      const closed = at(r, 'firewall').iot_no_ipv6_wan!;
      assert.deepEqual(
        [closed.src, closed.dest, closed.family, closed.target, closed.src_ip],
        ['iot', 'wan', 'ipv6', 'REJECT', undefined]
      );
    });
  await withRouter(router(uplink(0), {}, false), async (r) => {
    await createIot();
    assert.equal(at(r, 'network').iot!.ip6assign, undefined, 'no private range on this router: IPv4, no error');
  });
});

test('a network that was kept keeps its choice when its Wi-Fi is made again', () =>
  withRouter(router(), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    await setV6('guest', 'off', 'Guest Wi-Fi');
    await removeIsolatedWifiNetwork('Guest Wi-Fi', 'guest');
    await createGuest('Visitors', 'welcome123', 'psk2');
    assert.equal(at(r, 'network').guest!.ip6assign, undefined);
  }));

test('off again leaves nothing behind, for every way through the choices', () =>
  withRouter(router(uplink(0)), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    await createIot();
    await setV6('iot', 'off', 'IoT Wi-Fi');
    await setV6('guest', 'off', 'Guest Wi-Fi');
    const before = snapshot(r);
    for (const path of [['full'], ['local', 'full'], ['full', 'local'], ['full', 'full']] as const) {
      for (const mode of path) await setV6('iot', mode, 'IoT Wi-Fi');
      await setV6('guest', 'full', 'Guest Wi-Fi', true);
      await setV6('iot', 'off', 'IoT Wi-Fi');
      assert.equal(at(r, 'network').lan!.ip6weight, '10', 'guests still need it');
      await setV6('guest', 'off', 'Guest Wi-Fi');
      assert.deepEqual(snapshot(r), before, path.join(' → '));
    }
  }));

test('HW-159: off refuses IPv6 at once for a device that missed the message; deleting the network takes the rule along', () =>
  withRouter(router(), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    for (const from of ['full', 'local'] as const) {
      await setV6('guest', from, 'Guest Wi-Fi');
      await setV6('guest', 'off', 'Guest Wi-Fi');
      const f = at(r, 'firewall');
      const { src, dest, family, target, src_ip, proto } = f.guest_no_ipv6_wan!;
      assert.deepEqual([src, dest, family, target], ['guest', 'wan', 'ipv6', 'REJECT'], from);
      assert.deepEqual([proto, src_ip], [['all'], undefined], 'whatever its address');
      assert.deepEqual(
        [f.guest_icmpv6!.src, f.guest_icmpv6!.proto],
        ['guest', ['icmp']],
        'else the refusal never arrives'
      );
      assert.equal(at(r, 'network').guest!.ip6assign, undefined);
    }
    await removeIsolatedWifiNetwork('Guest Wi-Fi', 'guest', { alsoNetwork: true });
    assert.equal(at(r, 'firewall').guest_no_ipv6_wan, undefined);
    assert.equal(at(r, 'firewall').guest_icmpv6, undefined);
  }));

test('private → with internet → private: the rule follows', () =>
  withRouter(router(), async (r) => {
    await createIot();
    await setV6('iot', 'full', 'IoT Wi-Fi');
    assert.equal(at(r, 'network').iot!.ip6class, undefined);
    assert.deepEqual(at(r, 'firewall').iot_no_ipv6_wan!.src_ip, ['fc00::/7']);
    await setV6('iot', 'local', 'IoT Wi-Fi');
    assert.deepEqual(at(r, 'network').iot!.ip6class, ['local']);
    assert.equal(at(r, 'firewall').iot_no_ipv6_wan!.src_ip, undefined, 'nothing leaves, whatever its address');
  }));

test('making room: the main network asks for less, and gets its size back at the end', () =>
  withRouter(router(uplink(60, took(['lan', 60]))), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    await setV6('guest', 'full', 'Guest Wi-Fi', true);
    const lan = () => at(r, 'network').lan!;
    assert.deepEqual([lan().ip6assign, lan().ip6weight, lan().flux_ip6assign], ['64', '10', '60']);
    assert.equal(at(r, 'network').guest!.ip6hint, '2');
    await setV6('guest', 'off', 'Guest Wi-Fi');
    assert.deepEqual([lan().ip6assign, lan().ip6weight, lan().flux_ip6assign], ['60', undefined, undefined]);
  }));

test('a second new network gets its part at once: the main network asks for something else in the same change', () =>
  withRouter(router(), async (r) => {
    const lan = () => at(r, 'network').lan!;
    await createIot();
    assert.equal(lan().ip6weight, '10');
    await createGuest('Visitors', 'welcome123', 'psk2');
    assert.equal(lan().ip6weight, '11', 'or netifd gives the new interface nothing');
    await setV6('guest', 'off', 'Guest Wi-Fi');
    await setV6('guest', 'full', 'Guest Wi-Fi');
    assert.equal(lan().ip6weight, '11', 'a choice for a network that is there needs no help');
    await removeIsolatedWifiNetwork('Guest Wi-Fi', 'guest', { alsoNetwork: true });
    await createGuest('Visitors', 'welcome123', 'psk2');
    assert.equal(lan().ip6weight, '10', 'back and forth, it never grows');
    await setV6('guest', 'off', 'Guest Wi-Fi');
    await setV6('iot', 'off', 'IoT Wi-Fi');
    assert.deepEqual([lan().ip6assign, lan().ip6weight, lan().flux_ip6assign], ['60', undefined, undefined]);
  }));

test('settings of the owner in the main network stay', async () => {
  await withRouter(router(undefined, { ip6assign: '60', ip6weight: '50' }), async (r) => {
    const lan = () => at(r, 'network').lan!;
    await createGuest('Visitors', 'welcome123', 'psk2');
    assert.deepEqual([lan().ip6weight, lan().flux_ip6weight], ['51', '50'], 'the first one needs the help too');
    await createIot();
    assert.deepEqual([lan().ip6weight, lan().flux_ip6weight], ['50', '50']);
    await setV6('guest', 'off', 'Guest Wi-Fi');
    await setV6('iot', 'off', 'IoT Wi-Fi');
    assert.deepEqual([lan().ip6weight, lan().flux_ip6weight, lan().flux_ip6assign], ['50', undefined, undefined]);
    // Changed by hand since: that stays.
    await setV6('guest', 'full', 'Guest Wi-Fi');
    lan().ip6weight = '70';
    await setV6('guest', 'off', 'Guest Wi-Fi');
    assert.equal(lan().ip6weight, '70');
  });
  await withRouter(router(undefined, { ip6assign: '60', ip6weight: '50' }), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    await setV6('guest', 'off', 'Guest Wi-Fi');
    assert.equal(at(r, 'network').lan!.ip6weight, '50');
  });
  // IPv6 switched off there: nothing to protect and nothing written.
  await withRouter(router(undefined, {}), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    assert.deepEqual([at(r, 'network').lan!.ip6weight, at(r, 'network').lan!.flux_ip6assign], [undefined, undefined]);
  });
  // A main network that wants more than /60 may own the fixed places: then none are used.
  await withRouter(router(uplink(48, took(['lan', 56])), { ip6assign: '56' }), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    assert.equal(at(r, 'network').guest!.ip6hint, undefined);
  });
  // Changed in LuCI after Flux made room: that is not undone.
  await withRouter(router(uplink(60, took(['lan', 60]))), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    await setV6('guest', 'full', 'Guest Wi-Fi', true);
    at(r, 'network').lan!.ip6assign = '62';
    await setV6('guest', 'off', 'Guest Wi-Fi');
    assert.equal(at(r, 'network').lan!.ip6assign, '62');
  });
});

test('no addresses without protection: refused, and nothing is written', async () => {
  for (const [spoil, why] of [
    [(r: ReturnType<typeof router>) => delete at(r, 'firewall').guest, /no firewall zone/],
    [(r: ReturnType<typeof router>) => (at(r, 'dhcp').guest!.ignore = '1'), /DHCP is off/],
    [(r: ReturnType<typeof router>) => delete at(r, 'dhcp').guest, /DHCP is off/],
    [(r: ReturnType<typeof router>) => delete at(r, 'network').guest, /does not exist any more/]
  ] as const)
    await withRouter(router(uplink(0)), async (r) => {
      await createGuest('Visitors', 'welcome123', 'psk2');
      spoil(r);
      const before = snapshot(r);
      await assert.rejects(setV6('guest', 'full', 'Guest Wi-Fi'), why);
      assert.deepEqual(snapshot(r), before);
    });
});

test('deleting the network takes its IPv6 rules along', () =>
  withRouter(router(), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    await removeIsolatedWifiNetwork('Guest Wi-Fi', 'guest', { alsoNetwork: true });
    assert.deepEqual(Object.keys(at(r, 'firewall')).sort(), ['lan', 'wan']);
    assert.deepEqual([at(r, 'network').lan!.ip6weight, at(r, 'network').lan!.flux_ip6assign], [undefined, undefined]);
  }));

test('Apply restrictions still repairs a missing DHCP and DNS rule', () =>
  withRouter(router(), async (r) => {
    await createIot();
    delete at(r, 'firewall').iot_dhcp_dns;
    await saveIotPolicy({ allowWan: true, allowLanToIot: true });
    assert.equal(at(r, 'firewall').iot_dhcp_dns?.dest_port, '53 67 68');
  }));

test('the page reads what the network has and says why it has no more', async () => {
  const base: V6State = { mode: 'full', room: 'yes', range: '', privateRange: '', canPrivate: true };
  const says = (s: Partial<V6State>, id: 'guest' | 'iot' = 'guest') => v6Text(id, { ...base, ...s });
  assert.match(says({ range: '2001:db8:0:11f::/64' }), /2001:db8:0:11f::\/64/);
  assert.match(says({}), /Starting/);
  assert.match(says({ room: 'none' }), /no IPv6 range right now\. It starts by itself/);
  assert.match(says({ room: 'single' }), /one IPv6 range only, and the main network uses it/);
  assert.match(says({ mode: 'off', room: 'main' }), /takes the whole IPv6 range/);
  assert.match(says({ mode: 'off' }), /Guests use IPv4/);
  assert.match(says({ mode: 'off' }, 'iot'), /IoT devices use IPv4/);
  assert.match(says({ mode: 'local', privateRange: 'fd12::/64' }, 'iot'), /private addresses \(fd12::\/64\)/);
  await withRouter(router(), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    r.handlers['network.interface.dump'] = () => ({
      interface: [
        uplink(56, took(['lan', 60], ['guest', 64])),
        {
          interface: 'guest',
          'ipv6-prefix-assignment': [
            { address: 'fd12:3456:789a:1::', mask: 64 },
            { address: '2001:db8:0:11f::', mask: 64 }
          ]
        }
      ]
    });
    const s = await loadV6('guest');
    assert.deepEqual(s, {
      mode: 'full',
      room: 'yes',
      range: '2001:db8:0:11f::/64',
      privateRange: 'fd12:3456:789a:1::/64',
      canPrivate: true
    });
  });
});

test('quiet hours follow a guest network to its new name, once no band has the old one', () =>
  withRouter(router(), async (r) => {
    await createGuest('Visitors', 'welcome123', 'psk2');
    r.uci.flux = {
      q: { '.type': 'wifisched', ssid: 'Visitors', off_from: '23:00', off_to: '06:00', days: 'mon', enabled: '1' }
    } as never;
    const g = (await loadGuestState()).guests[0]!;
    await saveGuest({ ...g, ssid: 'Friends' });
    await followRename(g);
    assert.equal(at(r, 'flux').q!.ssid, 'Friends');
    // Another band still has this name: the quiet hours stay with it.
    at(r, 'wireless').other = {
      '.type': 'wifi-iface',
      device: 'radio0',
      mode: 'ap',
      network: 'guest',
      ssid: 'Friends'
    };
    await saveGuest({ ...g, ssid: 'Third' });
    await followRename({ ...g, ssid: 'Friends' });
    assert.equal(at(r, 'flux').q!.ssid, 'Friends');
    const said: string[] = [];
    const broken = async () => {
      throw new Error('ubus timeout');
    };
    await followRename(g, { moveSchedules: broken as never, toast: ((m: string) => said.push(m)) as never });
    assert.match(said[0] ?? '', /still has the old network name/);
  }));

test('the Access Map shows only the ICMP types as an exception, not an open router', () =>
  withRouter(router(), async (r) => {
    const paths = () =>
      buildAccessMap(r.uci.firewall as never).paths.map((p) => `${p.from}>${p.to} ${p.allowed ? 'yes' : 'no'}`);
    await createGuest('Visitors', 'welcome123', 'psk2');
    const withV6 = paths();
    assert.ok(withV6.length > 2);
    const extra = buildAccessMap(r.uci.firewall as never)
      .paths.filter((p) => p.from === 'guest')
      .flatMap((p) => p.exceptions)
      .filter((e) => e.name.includes('ICMPv6'));
    assert.deepEqual(
      extra.map((e) => /router-solicitation/.test(e.what)),
      [true]
    );
    await setV6('guest', 'off', 'Guest Wi-Fi');
    assert.deepEqual(withV6, paths(), 'IPv6 changes nobody’s access');
  }));
