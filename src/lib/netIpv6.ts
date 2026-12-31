// IPv6 of the Guest and IoT networks (TO_DO F-8). The main network comes first: it gets its part of the provider's
// range before any other network, whatever the size, and keeps its addresses when it makes room for them.
// Measured on OpenWrt 25.12.7 (netifd): scripts/test/net-ipv6-checks.sh.
import { tr } from './i18n';
import { InterfaceDump, callChecked, getUciConfig, optStr, type UciSection } from './schemas';
import { defaultUbusClient, type UbusClient } from './ubus';
import { asStringArray, readUciValues, runWifiNetTx } from './wifiNetTx';

export type V6Net = 'guest' | 'iot';
/** `local`: private addresses only, with no way to the internet. */
export type V6Mode = 'off' | 'local' | 'full';
/**
 * Is there a part of the provider's range for this network? `main`: the main network takes all of it, but can do with
 * less; `single`: one range that cannot be shared out; `none`: the provider gives none.
 */
export type V6Room = 'yes' | 'main' | 'single' | 'none';

type Uci = Record<string, UciSection>;
export interface V6State {
  mode: V6Mode;
  room: V6Room;
  /** What the network has right now, as "2001:db8:0:101::/64"; '' = nothing. */
  range: string;
  privateRange: string;
  /** The router has private addresses to give (network.globals.ula_prefix). */
  canPrivate: boolean;
}

const NETS: V6Net[] = ['guest', 'iot'];
const LAN_WEIGHT = '10';
/** Keeps what the main network asked for before Flux changed it; netifd ignores options it does not know. */
const LAN_BEFORE = 'flux_ip6assign';
const WEIGHT_BEFORE = 'flux_ip6weight';
const WEIGHT: Record<V6Net, string> = { guest: '2', iot: '1' };
/**
 * A fixed place in the provider's range. Otherwise IoT moves to the place of the guests when those are switched off, and
 * the router keeps the old place on the guest side for two hours: no answer reaches IoT (measured). A place that does
 * not exist in a small range is ignored, and one inside the part of the main network would push that one away.
 */
function place(id: V6Net, lan: number): string | null {
  if (lan === 64) return id === 'guest' ? '2' : '3';
  return lan === 0 || lan >= 60 ? (id === 'guest' ? '1f' : '1e') : null;
}
const RULE_NAME: Record<V6Net, string> = { guest: 'Guest', iot: 'IoT' };
const icmpRule = (id: V6Net) => `${id}_icmpv6`;
const closedRule = (id: V6Net) => `${id}_no_ipv6_wan`;

const isPrivate = (address: string) => /^f[cd]/i.test(address);
const len = (s: UciSection | undefined) => Number(optStr(s?.ip6assign, '0')) || 0;
const dhcpOf = (dhcp: Uci, id: string) =>
  Object.entries(dhcp).find(([, s]) => s['.type'] === 'dhcp' && optStr(s.interface) === id);

export function v6Mode(net: Uci, dhcp: Uci, id: V6Net): V6Mode {
  const s = net[id];
  if (!s || !len(s)) return 'off';
  if (!['server', 'hybrid'].includes(optStr(dhcpOf(dhcp, id)?.[1].ra))) return 'off';
  const from = asStringArray(s.ip6class);
  return from.length && from.every((c) => c === 'local') ? 'local' : 'full';
}

export function v6Room(dump: InterfaceDump, id: V6Net): V6Room {
  let best: V6Room = 'none';
  const rank: V6Room[] = ['none', 'single', 'main', 'yes'];
  for (const i of dump.interface)
    for (const p of i['ipv6-prefix']) {
      const size = p.mask ?? 0;
      if (!p.address || isPrivate(p.address) || size < 1 || size > 64) continue;
      const parts = Object.entries(p.assigned).filter(([name]) => name !== id);
      const used = parts.reduce((sum, [, a]) => sum + 2 ** (64 - (a.mask ?? 64)), 0);
      const lan = p.assigned.lan?.mask ?? 64;
      const here: V6Room = used < 2 ** (64 - size) ? 'yes' : lan < 64 ? 'main' : 'single';
      if (rank.indexOf(here) > rank.indexOf(best)) best = here;
    }
  return best;
}

export function v6State(net: Uci, dhcp: Uci, dump: InterfaceDump, id: V6Net): V6State {
  const has = dump.interface.find((i) => i.interface === id)?.['ipv6-prefix-assignment'] ?? [];
  const show = (want: boolean) => {
    const p = has.find((a) => a.address && isPrivate(a.address) === want);
    return p ? `${p.address}/${p.mask ?? 64}` : '';
  };
  return {
    mode: v6Mode(net, dhcp, id),
    room: v6Room(dump, id),
    range: show(false),
    privateRange: show(true),
    canPrivate: optStr(net.globals?.ula_prefix) !== ''
  };
}

export async function loadV6(id: V6Net, client: UbusClient = defaultUbusClient): Promise<V6State> {
  const [net, dhcp, dump] = await Promise.all([
    getUciConfig('network', client),
    getUciConfig('dhcp', client),
    callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client)
  ]);
  return v6State(net, dhcp, dump, id);
}

/** What a new network starts with: guests get IPv6 when there is room, IoT devices private addresses. */
export function v6Default(net: Uci, dump: InterfaceDump | null, id: V6Net): V6Mode {
  if (id === 'iot') return optStr(net.globals?.ula_prefix) ? 'local' : 'off';
  return dump && v6Room(dump, id) === 'yes' ? 'full' : 'off';
}

async function drop(client: UbusClient, config: string, id: string, s: UciSection | undefined, keys: string[]) {
  for (const k of keys) if (s?.[k] !== undefined) await client.uciDelete(config, id, k);
}

/**
 * The main network is served first; with `room` it also takes no more than it needs. Undone when nobody needs it.
 * `fresh`: the network is made in this very change. netifd gives a new interface no part of a range it has already
 * shared out, until another interface asks for something else (measured on 25.12.7): the weight then goes up or down by one.
 */
async function stageLan(net: Uci, modes: V6Mode[], room: boolean, fresh: boolean, client: UbusClient) {
  const lan = net.lan;
  if (!lan || !len(lan)) return; // no IPv6 in the main network: nothing to protect
  const before = optStr(lan[LAN_BEFORE]);
  const weight = optStr(lan.ip6weight);
  const own = optStr(lan[WEIGHT_BEFORE]); // a weight that was there before Flux
  const up = (w: string) => String(Number(w) + 1);
  const first = own || LAN_WEIGHT;
  if (modes.every((m) => m === 'off')) {
    if (!before) return;
    // Changed by hand since: that stays.
    if (len(lan) === 64 && before !== '64') await client.uciSet('network', 'lan', { ip6assign: before });
    const ours = weight === first || weight === up(first);
    if (own && ours) await client.uciSet('network', 'lan', { ip6weight: own });
    await drop(client, 'network', 'lan', lan, [LAN_BEFORE, WEIGHT_BEFORE, ...(!own && ours ? ['ip6weight'] : [])]);
    return;
  }
  const v: Record<string, string> = {};
  if (!before && (room || fresh || !weight)) v[LAN_BEFORE] = String(len(lan));
  if (!weight) v.ip6weight = LAN_WEIGHT;
  else if (fresh) {
    if (!before) v[WEIGHT_BEFORE] = weight;
    v.ip6weight = weight === up(before ? first : weight) ? first : up(weight);
  }
  if (room && len(lan) < 64) v.ip6assign = '64';
  if (Object.keys(v).length) await client.uciSet('network', 'lan', v);
}

/** Stages the choice for one network. Runs inside a transaction of the caller, after the network itself is staged. */
export async function stageV6(
  id: V6Net,
  mode: V6Mode,
  room = false,
  client: UbusClient = defaultUbusClient,
  fresh = false,
  /** The network itself goes too: no rule about it may stay. */
  gone = false
): Promise<void> {
  const [net, dhcp, fw] = await Promise.all([
    readUciValues(client, 'network'),
    readUciValues(client, 'dhcp'),
    readUciValues(client, 'firewall')
  ]);
  const s = net[id];
  if (s?.['.type'] !== 'interface')
    throw new Error(tr('netIpv6.gone', 'This network does not exist any more. Reload the page.'));
  const server = dhcpOf(dhcp, id);
  const zone = Object.values(fw).find((z) => z['.type'] === 'zone' && asStringArray(z.network).includes(id));
  const other = NETS.filter((n) => n !== id).map((n) => v6Mode(net, dhcp, n));

  if (mode !== 'off') {
    // Without them the devices would get addresses and no protection, or no addresses at all.
    if (!zone) throw new Error(tr('netIpv6.noZone', 'This network has no firewall zone, so IPv6 stays off.'));
    if (!server || optStr(server[1].ignore) === '1')
      throw new Error(
        tr('netIpv6.noDhcp', 'DHCP is off for this network, so it cannot give out IPv6 addresses either.')
      );
    if (mode === 'local' && !optStr(net.globals?.ula_prefix))
      throw new Error(tr('netIpv6.noUla', 'This router has no private IPv6 range (ULA) to give out.'));
  }

  const rule = (name: string, values: Record<string, unknown>) =>
    fw[name] ? client.uciSet('firewall', name, values) : client.uciAdd('firewall', 'rule', name, values);
  const src = optStr(zone?.name);
  // Off: devices are told once that there is no way out, and a sleeping Wi-Fi device misses that. Refused at once it goes
  // on over IPv4; without this rule it waits for answers that never come (HW-159, measured).
  const close = (from?: string[]) =>
    rule(closedRule(id), {
      name: `${RULE_NAME[id]}-${from ? 'Private-IPv6-Stays' : 'No-IPv6-Internet'}`,
      src,
      dest: 'wan',
      ...(from ? { src_ip: from } : {}),
      proto: ['all'],
      family: 'ipv6',
      target: 'REJECT'
    });
  const neighbours = () =>
    rule(icmpRule(id), {
      name: `${RULE_NAME[id]}-ICMPv6`,
      src,
      proto: ['icmp'],
      family: 'ipv6',
      icmp_type: [
        'router-solicitation',
        'neighbour-solicitation',
        'neighbour-advertisement',
        '130/0',
        '131/0',
        '132/0',
        '143/0'
      ],
      target: 'ACCEPT'
    });
  if (mode === 'off' && (gone || !zone))
    for (const name of [icmpRule(id), closedRule(id)]) if (fw[name]) await client.uciDelete('firewall', name);
  if (mode !== 'full' && zone && !gone) await drop(client, 'firewall', closedRule(id), fw[closedRule(id)], ['src_ip']);
  await stageLan(net, [mode, ...other], room && mode === 'full', fresh, client);
  if (mode === 'off') {
    await drop(client, 'network', id, s, ['ip6assign', 'ip6weight', 'ip6class', 'ip6hint', 'ip6ifaceid']);
    if (server) await drop(client, 'dhcp', server[0], server[1], ['ra', 'ra_flags', 'ra_slaac', 'dhcpv6', 'ndp']);
    if (!zone || gone) return;
    // The refusal reaches a device only while it may still tell the router its hardware address.
    await neighbours();
    await close();
    return;
  }
  if (!zone || !server) return; // refused above
  const lan = room && mode === 'full' ? 64 : len(net.lan);
  const hint = place(id, lan);
  await client.uciSet('network', id, {
    ip6assign: '64',
    ip6weight: WEIGHT[id],
    ...(hint ? { ip6hint: hint } : {}),
    ...(mode === 'local' ? { ip6class: ['local'] } : {})
  });
  await drop(client, 'network', id, s, [...(mode === 'full' ? ['ip6class'] : []), ...(hint ? [] : ['ip6hint'])]);
  // Devices make their own address (Android can do nothing else), so no DHCPv6 and no port for it.
  // No `ra_lifetime 0` for private addresses: the devices could then not answer the main network either (measured).
  await client.uciSet('dhcp', server[0], { ra: 'server', ra_flags: ['none'], dhcpv6: 'disabled' });
  await neighbours();
  // Private only: nothing leaves, not even from a device that gives itself a public address. With internet: private
  // addresses do not leave; without a range of the provider a device would otherwise wait for an answer (measured).
  await close(mode === 'full' ? ['fc00::/7'] : undefined);
}

/** Before a network is deleted: as "off", without leaving a rule, and no error when the network is not there. */
export async function stageV6Gone(id: V6Net, client: UbusClient): Promise<void> {
  if ((await readUciValues(client, 'network'))[id]?.['.type'] === 'interface')
    await stageV6(id, 'off', false, client, false, true);
}

export async function setV6(
  id: V6Net,
  mode: V6Mode,
  network: string,
  room = false,
  client: UbusClient = defaultUbusClient
) {
  await runWifiNetTx(network, ['network', 'dhcp', 'firewall'], () => stageV6(id, mode, room, client), client);
}

/** The sentence below the choice: what the devices have now, and why not more. */
export function v6Text(id: V6Net, s: V6State): string {
  if (s.mode === 'local')
    return s.privateRange
      ? tr('netIpv6.localNow', 'Devices have private addresses ({range}) and no IPv6 way to the internet.', {
          range: s.privateRange
        })
      : tr('netIpv6.starting', 'Starting. This takes a few seconds.');
  if (s.mode === 'full' && s.range)
    return tr('netIpv6.fullNow', 'Devices have IPv6 addresses of your provider ({range}).', { range: s.range });
  switch (s.room) {
    case 'single':
      return tr(
        'netIpv6.single',
        'Your provider gives one IPv6 range only, and the main network uses it. Devices here use IPv4.'
      );
    case 'none':
      return s.mode === 'full'
        ? tr('netIpv6.waiting', 'Your provider gives no IPv6 range right now. It starts by itself when there is one.')
        : tr('netIpv6.none', 'Devices here use IPv4. Your provider gives no IPv6 range right now.');
    case 'main':
      return tr('netIpv6.main', 'Devices here use IPv4. The main network takes the whole IPv6 range of your provider.');
    default:
      if (s.mode === 'full') return tr('netIpv6.starting', 'Starting. This takes a few seconds.');
      return id === 'guest'
        ? tr('netIpv6.offGuest', 'Guests use IPv4. A website that exists only over IPv6 does not open.')
        : tr('netIpv6.offIot', 'IoT devices use IPv4.');
  }
}
