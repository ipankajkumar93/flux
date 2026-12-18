// Access Map model (TO_DO item 9, U-TD9a): fw4 reachability from firewall UCI, exceptions, purposes, loader.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAccessMap,
  checkPurpose,
  loadAccessMap,
  pathBetween,
  reachesAtAll,
  ROUTER,
  INTERNET
} from '../src/lib/accessMap';
import type { UciSection } from '../src/lib/schemas';
import { createMockRouter, ubusError } from './helpers/mockRouter';

type Cfg = Record<string, UciSection>;
let idx = 0;
const sec = (type: string, o: Record<string, unknown>): UciSection =>
  ({ '.type': type, '.index': idx++, ...o }) as UciSection;

/** OpenWrt 25.12 default firewall + a Flux guest zone (DHCP/DNS only to the router) + an IoT zone. */
function baseFw(): Cfg {
  idx = 0;
  return {
    defaults: sec('defaults', { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', synflood_protect: '1' }),
    lan: sec('zone', { name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }),
    wan: sec('zone', {
      name: 'wan',
      network: ['wan', 'wan6'],
      input: 'REJECT',
      output: 'ACCEPT',
      forward: 'REJECT',
      masq: '1',
      mtu_fix: '1'
    }),
    guest: sec('zone', { name: 'guest', network: ['guest'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }),
    iot: sec('zone', { name: 'iot', network: ['iot', 'iot2'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }),
    f1: sec('forwarding', { src: 'lan', dest: 'wan' }),
    f2: sec('forwarding', { src: 'guest', dest: 'wan' }),
    f3: sec('forwarding', { src: 'iot', dest: 'wan' }),
    f4: sec('forwarding', { src: 'lan', dest: 'iot' }),
    r1: sec('rule', {
      name: 'Allow-DHCP-Renew',
      src: 'wan',
      proto: 'udp',
      dest_port: '68',
      target: 'ACCEPT',
      family: 'ipv4'
    }),
    r2: sec('rule', {
      name: 'Allow-Ping',
      src: 'wan',
      proto: 'icmp',
      icmp_type: 'echo-request',
      family: 'ipv4',
      target: 'ACCEPT'
    }),
    r3: sec('rule', { name: 'Guest-DHCP', src: 'guest', proto: 'udp', dest_port: '67-68', target: 'ACCEPT' }),
    r4: sec('rule', { name: 'Guest-DNS', src: 'guest', dest_port: '53', target: 'ACCEPT' })
  };
}
const wireless = (): Cfg => ({
  radio0: { '.type': 'wifi-device' } as UciSection,
  home: { '.type': 'wifi-iface', mode: 'ap', network: 'lan', ssid: 'Home' } as UciSection,
  g: { '.type': 'wifi-iface', mode: 'ap', network: 'guest', ssid: 'Guest', isolate: '1' } as UciSection,
  off: { '.type': 'wifi-iface', mode: 'ap', network: 'guest', ssid: 'Old', disabled: '1' } as UciSection,
  sta: { '.type': 'wifi-iface', mode: 'sta', network: 'wwan', ssid: 'Upstream' } as UciSection
});

test('default OpenWrt policy: lan reaches everything, guest only the internet, internet nothing', () => {
  const m = buildAccessMap(baseFw(), wireless());
  assert.deepEqual(m.wanZones, ['wan']);
  assert.deepEqual(
    m.zones.map((z) => z.name),
    ['lan', 'guest', 'iot']
  );
  const p = (a: string, b: string) => pathBetween(m, a, b)!;
  assert.equal(p('lan', INTERNET).allowed, true);
  assert.equal(p('lan', INTERNET).because, 'forwarding');
  assert.equal(p('lan', ROUTER).allowed, true);
  assert.equal(p('lan', 'iot').allowed, true);
  assert.equal(p('lan', 'guest').allowed, false);
  assert.equal(p('lan', 'guest').because, 'default-policy');
  assert.equal(p('guest', 'lan').allowed, false);
  assert.equal(p('iot', 'lan').allowed, false, 'forwarding is one-way');
  assert.equal(p('guest', INTERNET).allowed, true);
  assert.equal(p(INTERNET, 'lan').allowed, false);
  assert.equal(p(INTERNET, ROUTER).allowed, false);
});

test('router access: guest blocked except DHCP and DNS (partial rules become exceptions)', () => {
  const g = pathBetween(buildAccessMap(baseFw()), 'guest', ROUTER)!;
  assert.equal(g.allowed, false);
  assert.equal(g.because, 'zone-input');
  assert.deepEqual(
    g.exceptions.map((e) => e.name),
    ['Guest-DHCP', 'Guest-DNS']
  );
  assert.match(g.exceptions[0]!.what, /udp 67-68/);
  assert.match(g.exceptions[1]!.what, /^53$/, 'no proto = TCP+UDP, shown as the port only');
});

test('internet → router lists the default WAN exceptions with their family', () => {
  const p = pathBetween(buildAccessMap(baseFw()), INTERNET, ROUTER)!;
  assert.deepEqual(
    p.exceptions.map((e) => e.name),
    ['Allow-DHCP-Renew', 'Allow-Ping']
  );
  assert.match(p.exceptions[0]!.what, /IPv4 only/);
  assert.match(p.exceptions[1]!.what, /ICMP echo-request/);
});

test('a full-match rule overrides the forwarding; later rules are shadowed; agreeing exceptions dropped', () => {
  const fw = baseFw();
  fw.x1 = sec('rule', {
    name: 'Block-printer-port',
    src: 'lan',
    dest: 'iot',
    proto: 'tcp',
    dest_port: '9100',
    target: 'REJECT'
  });
  fw.x2 = sec('rule', { name: 'Block-lan-to-iot', src: 'lan', dest: 'iot', target: 'REJECT' });
  fw.x3 = sec('rule', {
    name: 'Never-reached',
    src: 'lan',
    dest: 'iot',
    proto: 'tcp',
    dest_port: '80',
    target: 'ACCEPT'
  });
  const p = pathBetween(buildAccessMap(fw), 'lan', 'iot')!;
  assert.equal(p.allowed, false);
  assert.equal(p.because, 'rule');
  assert.equal(p.ref, 'Block-lan-to-iot');
  assert.deepEqual(p.exceptions, [], 'earlier REJECT agrees with the outcome; the later ACCEPT is shadowed');
});

test('partial ACCEPT into a blocked zone is an exception, and reachesAtAll sees it', () => {
  const fw = baseFw();
  fw.x = sec('rule', {
    name: 'Guest-to-printer',
    src: 'guest',
    dest: 'lan',
    dest_ip: '192.168.1.50',
    proto: 'tcp',
    dest_port: '631',
    target: 'ACCEPT'
  });
  const m = buildAccessMap(fw);
  const p = pathBetween(m, 'guest', 'lan')!;
  assert.equal(p.allowed, false);
  assert.equal(p.exceptions.length, 1);
  assert.match(p.exceptions[0]!.what, /tcp 631 · to 192\.168\.1\.50/);
  assert.equal(reachesAtAll(p), true);
});

test('disabled rules/forwardings/redirects are ignored; wildcard src/dest rules apply', () => {
  const fw = baseFw();
  fw.f2 = sec('forwarding', { src: 'guest', dest: 'wan', enabled: '0' });
  fw.w = sec('rule', { name: 'Any-to-lan', src: '*', dest: 'lan', target: 'ACCEPT' });
  fw.d = sec('rule', { name: 'Disabled', src: 'iot', dest: 'lan', target: 'ACCEPT', enabled: '0' });
  const m = buildAccessMap(fw);
  assert.equal(pathBetween(m, 'guest', INTERNET)!.allowed, false);
  assert.equal(pathBetween(m, 'iot', 'lan')!.allowed, true);
  assert.equal(pathBetween(m, 'iot', 'lan')!.ref, 'Any-to-lan');
  assert.equal(pathBetween(m, 'guest', ROUTER)!.allowed, false, 'a rule with dest is never input traffic');
});

test('port forwards and DMZ open internet → zone as exceptions; redirects from internal zones are ignored', () => {
  const fw = baseFw();
  fw.pf = sec('redirect', {
    name: 'NAS',
    src: 'wan',
    dest: 'lan',
    target: 'DNAT',
    proto: 'tcp',
    src_dport: '8443',
    dest_ip: '192.168.1.10',
    dest_port: '443'
  });
  fw.dmz = sec('redirect', {
    name: 'DMZ',
    src: 'wan',
    dest: 'iot',
    target: 'DNAT',
    proto: 'all',
    dest_ip: '192.168.3.9'
  });
  fw.dns = sec('redirect', {
    name: 'Force-DNS',
    src: 'lan',
    target: 'DNAT',
    proto: 'udp',
    src_dport: '53',
    dest_port: '53'
  });
  fw.off = sec('redirect', {
    name: 'Off',
    src: 'wan',
    dest: 'lan',
    target: 'DNAT',
    proto: 'tcp',
    src_dport: '22',
    dest_ip: '192.168.1.2',
    enabled: '0'
  });
  const m = buildAccessMap(fw);
  const lan = pathBetween(m, INTERNET, 'lan')!;
  assert.equal(lan.allowed, false);
  assert.deepEqual(
    lan.exceptions.map((e) => [e.kind, e.name]),
    [['port-forward', 'NAS']]
  );
  assert.match(lan.exceptions[0]!.what, /tcp 8443 · to 192\.168\.1\.10/);
  const iot = pathBetween(m, INTERNET, 'iot')!;
  assert.equal(iot.exceptions[0]!.kind, 'dmz');
  assert.match(iot.exceptions[0]!.what, /192\.168\.3\.9/);
});

test('zone with several networks gets an inside path from its own forward policy; Wi-Fi per zone', () => {
  const m = buildAccessMap(baseFw(), wireless());
  assert.equal(pathBetween(m, 'iot', 'iot')!.allowed, false);
  assert.equal(pathBetween(m, 'iot', 'iot')!.because, 'zone-forward');
  assert.equal(pathBetween(m, 'lan', 'lan'), undefined, 'one network: no inside path');
  assert.deepEqual(
    m.zones.find((z) => z.name === 'guest')!.wifi,
    [{ ssid: 'Guest', isolate: true }],
    'disabled and client-mode ifaces skipped'
  );
  assert.deepEqual(m.zones.find((z) => z.name === 'lan')!.wifi, [{ ssid: 'Home', isolate: false }]);
});

test('no WAN zone: internet path says so; time-limited and MAC rules are partial', () => {
  const fw = baseFw();
  delete fw.wan;
  fw.t = sec('rule', {
    name: 'Bedtime',
    src: 'lan',
    dest: '*',
    src_mac: 'AA:BB:CC:DD:EE:FF',
    start_time: '22:00',
    stop_time: '07:00',
    target: 'REJECT'
  });
  const m = buildAccessMap(fw);
  assert.equal(pathBetween(m, 'lan', INTERNET)!.because, 'no-wan');
  assert.equal(pathBetween(m, INTERNET, ROUTER), undefined);
  const e = pathBetween(m, 'lan', 'iot')!.exceptions[0]!;
  assert.match(e.what, /from AA:BB:CC:DD:EE:FF · at set times/);
});

test('global forward ACCEPT opens zone-to-zone traffic without forwardings', () => {
  const fw = baseFw();
  fw.defaults = sec('defaults', { forward: 'ACCEPT' });
  assert.equal(pathBetween(buildAccessMap(fw), 'guest', 'lan')!.allowed, true);
});

test('unseen: includes and rule-adding packages are listed; nftables.d note always present', () => {
  const fw = baseFw();
  fw.inc = sec('include', { type: 'script', path: '/etc/firewall.user' });
  fw.inc2 = sec('include', { type: 'nftables', path: '/etc/x.nft', enabled: '0' });
  const m = buildAccessMap(fw, {}, ['banIP']);
  assert.equal(m.unseen.length, 3);
  assert.match(m.unseen[0]!, /\/etc\/firewall\.user/);
  assert.match(m.unseen[1]!, /banIP/);
  assert.match(m.unseen[2]!, /nftables\.d/);
});

test('purposes: default guest setup passes; problems are found per purpose', () => {
  const m = buildAccessMap(baseFw(), wireless());
  assert.deepEqual(checkPurpose(m, 'guest', { guest: 'guests' }), []);
  assert.deepEqual(checkPurpose(m, 'lan', {}), [], 'no purpose, no checks');

  const fw = baseFw();
  fw.bad = sec('forwarding', { src: 'guest', dest: 'lan' });
  fw.g = sec('zone', { name: 'guest', network: ['guest'], input: 'ACCEPT', forward: 'REJECT' });
  fw.open = sec('forwarding', { src: 'wan', dest: 'guest' });
  const wl = wireless();
  wl.g = { '.type': 'wifi-iface', mode: 'ap', network: 'guest', ssid: 'Guest', isolate: '0' } as UciSection;
  delete fw.guest;
  const codes = checkPurpose(buildAccessMap(fw, wl), 'guest', { guest: 'guests' }).map(
    (x) => `${x.code}:${x.severity}${x.other ? ':' + x.other : ''}`
  );
  assert.deepEqual(
    codes.sort(),
    ['no-isolation:warn:Guest', 'open-from-internet:crit', 'reaches-other:crit:lan', 'reaches-router:warn'].sort()
  );
});

test('purposes: servers may not reach trusted zones but may reach other server/guest zones; no-internet check', () => {
  const fw = baseFw();
  fw.s = sec('forwarding', { src: 'iot', dest: 'lan' });
  fw.s2 = sec('forwarding', { src: 'iot', dest: 'guest' });
  const m = buildAccessMap(fw);
  assert.deepEqual(
    checkPurpose(m, 'iot', { iot: 'servers', guest: 'guests' }).map((x) => x.other),
    ['lan']
  );
  delete fw.f1;
  assert.deepEqual(
    checkPurpose(buildAccessMap(fw), 'lan', { lan: 'kids' }).map((x) => x.code),
    ['no-internet']
  );
});

test('purposes: port forward into a guest network is flagged', () => {
  const fw = baseFw();
  fw.pf = sec('redirect', {
    name: 'Cam',
    src: 'wan',
    dest: 'guest',
    target: 'DNAT',
    proto: 'tcp',
    src_dport: '554',
    dest_ip: '192.168.2.5'
  });
  assert.deepEqual(
    checkPurpose(buildAccessMap(fw), 'guest', { guest: 'guests' }).map((x) => x.code),
    ['forwards-in']
  );
});

test('loadAccessMap: reads firewall + wireless + rule-adding package configs; missing ones are not errors', async () => {
  const fw = baseFw();
  const router = createMockRouter({
    handlers: {
      'uci.get': (p) => {
        if (p.config === 'firewall') return { values: fw };
        if (p.config === 'wireless') return ubusError(6);
        if (p.config === 'pbr') return { values: { config: { '.type': 'main' } } };
        return ubusError(5);
      }
    }
  });
  try {
    const m = await loadAccessMap();
    assert.equal(m.zones.length, 3);
    assert.ok(m.unseen.some((u) => /pbr/.test(u)));
    assert.ok(!m.unseen.some((u) => /banIP|mwan3/.test(u)));
  } finally {
    router.restore();
  }
});

test('loadAccessMap: unreadable firewall config throws (screen shows its error state)', async () => {
  const router = createMockRouter({ handlers: { 'uci.get': () => ubusError(6) } });
  try {
    await assert.rejects(() => loadAccessMap());
  } finally {
    router.restore();
  }
});
