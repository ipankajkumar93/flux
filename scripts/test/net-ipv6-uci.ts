// The uci commands with which Flux goes from one IPv6 choice to another, for net-ipv6-checks.sh: made by the real code
// (guest.ts, iot.ts, netIpv6.ts), so the packet test checks what Flux writes.
// usage: node --import ./scripts/ts-resolve.mjs scripts/test/net-ipv6-uci.ts "<from>" "<to>"
//   "" = no such networks; "guest=off iot=local"; ":room" after a mode makes room in the provider's range.
import { createGuest } from '../../src/lib/guest';
import { createIot } from '../../src/lib/iot';
import { setV6, type V6Mode, type V6Net } from '../../src/lib/netIpv6';
import { createMockRouter } from '../../tests/helpers/mockRouter';

const r = createMockRouter({
  uci: {
    network: {
      globals: { '.type': 'globals', ula_prefix: 'fdaa:bbcc:dd00::/48' },
      lan: { '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.77.1', netmask: '255.255.255.0', ip6assign: '60' }
    },
    dhcp: {},
    firewall: {
      lan: { '.type': 'zone', name: 'lan', network: ['lan'] },
      wan: { '.type': 'zone', name: 'wan', network: ['wan', 'wan6'] }
    },
    wireless: {}
  } as never,
  // Room for everybody, so that a new network starts with IPv6 as on a real line.
  handlers: {
    'network.interface.dump': () => ({
      interface: [{ interface: 'wan6', up: true, 'ipv6-prefix': [{ address: '2001:db8:0:100::', mask: 56, assigned: {} }] }]
    })
  }
});

async function go(state: string) {
  for (const word of state.split(' ').filter(Boolean)) {
    const [id = '', how = ''] = word.split('=');
    const [mode = '', room = ''] = how.split(':');
    if (!r.uci.network![id]) await (id === 'guest' ? createGuest() : createIot());
    await setV6(id as V6Net, mode as V6Mode, id, room === 'room');
  }
}
type Sections = Record<string, Record<string, unknown>>;
const copy = () => structuredClone({ network: r.uci.network, dhcp: r.uci.dhcp, firewall: r.uci.firewall }) as Record<string, Sections>;
const q = (v: unknown) => `'${String(v).replaceAll("'", '')}'`;
const text = (v: unknown) => JSON.stringify(v);

await go(process.argv[2] ?? '');
const before = copy();
await go(process.argv[3] ?? '');
const after = copy();
const out: string[] = [];
for (const [config, sections] of Object.entries(after)) {
  const old = before[config] ?? {};
  for (const id of Object.keys(old)) if (!sections[id]) out.push(`delete ${config}.${id}`);
  for (const [id, s] of Object.entries(sections)) {
    if (!old[id]) out.push(`set ${config}.${id}=${String(s['.type'])}`);
    for (const k of Object.keys(old[id] ?? {})) if (s[k] === undefined) out.push(`delete ${config}.${id}.${k}`);
    for (const [k, v] of Object.entries(s)) {
      if (k.startsWith('.') || text(v) === text(old[id]?.[k])) continue;
      if (Array.isArray(v)) {
        if (old[id]?.[k] !== undefined) out.push(`delete ${config}.${id}.${k}`);
        for (const one of v) out.push(`add_list ${config}.${id}.${k}=${q(one)}`);
      } else out.push(`set ${config}.${id}.${k}=${q(v)}`);
    }
  }
}
console.log(out.join('\n'));
r.restore();
process.exit(0);
