// Does the Access Map say what packets do? A device in each network of the Gateway (R2 on its Wi-Fi, R2 on its cable, a
// VPN device, this computer in front of it) sends single packets; what the Gateway's firewall lets through is seen by
// counting behind it (input and postrouting after every zone rule). Nobody has to live at the target address for that.
import { expect, type Page } from '@playwright/test';
import { DUT } from './dut';
import { dropClients, joinClient } from './guests';
import { outside, run } from './laptop';
import { tcpOpen, udpFromOutside, wanIp } from './outside';
import { AP, sh, shIn, trySh, uciGet, waitFor } from './router';
import { keepChanges, openRoute } from './ui';

const main = (page: Page) => page.locator('.main');
const SEE = 'hil_see';
const IN = 'hil_in';
const TABLE = 190;

export type Proto = 'tcp' | 'udp' | 'icmp';
export interface Sender {
  what: string;
  /** Sends one packet to the address; for a sender in front of the Gateway the Gateway puts the address in. */
  send(to: string, proto: Proto, port: number): Promise<void> | void;
}

export function startSeeing(): void {
  shIn(
    DUT,
    'nft -f -',
    `table inet ${SEE} {
  set seen { type ipv4_addr . inet_proto . inet_service; flags dynamic; size 4096; }
  set pings { type ipv4_addr; flags dynamic; size 256; }
  chain in { type filter hook input priority 300; meta l4proto { tcp, udp } add @seen { ip daddr . meta l4proto . th dport }; ip protocol icmp add @pings { ip daddr }; }
  chain post { type filter hook postrouting priority 300; meta l4proto { tcp, udp } add @seen { ip daddr . meta l4proto . th dport }; ip protocol icmp add @pings { ip daddr }; }
}
`
  );
}
export function stopSeeing(): void {
  trySh(DUT, `nft delete table inet ${SEE} 2>/dev/null; nft delete table ip ${IN} 2>/dev/null; true`);
  dropClients(AP);
  trySh(
    AP,
    `for t in 0 1 2 3; do n=$((${TABLE} + t)); while ip rule del prio $n 2>/dev/null; do :; done; ip route flush table $n 2>/dev/null; done; true`
  );
}
const seen = (to: string, proto: Proto, port: number): boolean => {
  const [set, key] = proto === 'icmp' ? ['pings', to] : ['seen', `${to} . ${proto} . ${port}`];
  return trySh(DUT, `nft get element inet ${SEE} ${set} '{ ${key} }' >/dev/null 2>&1 && echo y`) === 'y';
};
/** Whether the firewall lets such a packet through. The way back is not asked about. */
export async function passes(from: Sender, to: string, proto: Proto, port = 0): Promise<boolean> {
  sh(DUT, `nft flush set inet ${SEE} seen; nft flush set inet ${SEE} pings`);
  await from.send(to, proto, port);
  return seen(to, proto, port);
}

/** A sender at an address of R2 whose packets go to the Gateway by themselves. */
export function deviceSender(what: string, ip: string): Sender {
  return {
    what,
    send: (to, proto, port) => {
      const cmd = {
        tcp: `curl -s -m 1 --interface ${ip} http://${to}:${port}/ >/dev/null`,
        udp: `traceroute -n -s ${ip} -f 9 -m 9 -q 2 -w 1 -p ${port - 1} ${to} >/dev/null 2>&1`,
        icmp: `ping -c 1 -W 1 -I ${ip} ${to} >/dev/null`
      }[proto];
      trySh(AP, `${cmd}; true`, 20_000);
    }
  };
}
/** Sends packets of `ip` (an address of R2) to the Gateway at `gw`, whatever else R2 knows about the target. */
export function routeToGateway(n: number, ip: string, gw: string, dev: string): void {
  sh(
    AP,
    `ip route add default via ${gw} dev ${dev} src ${ip} onlink table ${TABLE + n}; ip rule add from ${ip} lookup ${TABLE + n} prio ${TABLE + n}`
  );
}
/** This computer in front of the Gateway. The Gateway swaps the target in before it looks at anything else. */
export const internetSender: Sender = {
  what: 'the internet side',
  send: async (to, proto, port) => {
    const me = outside().address;
    const swap = to !== wanIp();
    if (swap)
      shIn(
        DUT,
        'nft -f -',
        `table ip ${IN} { chain pre { type filter hook prerouting priority -350; ip saddr ${me} ip daddr ${wanIp()} ip daddr set ${to}; }; }\n`
      );
    try {
      if (proto === 'tcp') tcpOpen(port);
      else if (proto === 'udp') await udpFromOutside(port);
      else run('ping', ['-c', '1', '-W', '1', '-I', outside().name, wanIp()]);
    } finally {
      if (swap) sh(DUT, `nft delete table ip ${IN}`);
    }
  }
};

export interface OtherNet {
  zone: string;
  gw: string;
  /** A free address in it. */
  free: string;
}
/** Makes the guest or the smart home network with Flux's own button. */
export async function createNet(page: Page, net: 'guest' | 'iot'): Promise<OtherNet> {
  await openRoute(page, `${net}-wi-fi`);
  await main(page)
    .getByRole('button', { name: net === 'guest' ? 'Create guest network' : 'Create IoT Wi-Fi' })
    .click();
  await keepChanges(page, 120_000);
  return netInfo(net);
}
/** A network of the owner's own, as LuCI would write it: its bridge, zone and Wi-Fi. */
export function writeOwnNet(gw: string, key: string): OtherNet {
  sh(
    DUT,
    `uci batch <<'X'
set network.hil_br=device
set network.hil_br.type='bridge'
set network.hil_br.name='br-hilown'
set network.hil_br.bridge_empty='1'
set network.hilown=interface
set network.hilown.proto='static'
set network.hilown.device='br-hilown'
set network.hilown.ipaddr='${gw}'
set network.hilown.netmask='255.255.255.0'
set wireless.hil_own=wifi-iface
set wireless.hil_own.device='radio0'
set wireless.hil_own.mode='ap'
set wireless.hil_own.network='hilown'
set wireless.hil_own.ssid='FluxHIL-Own'
set wireless.hil_own.encryption='psk2'
set wireless.hil_own.key='${key}'
set wireless.hil_own.isolate='0'
set firewall.hil_zone=zone
set firewall.hil_zone.name='hilown'
set firewall.hil_zone.input='REJECT'
set firewall.hil_zone.output='ACCEPT'
set firewall.hil_zone.forward='REJECT'
add_list firewall.hil_zone.network='hilown'
set firewall.hil_fwd=forwarding
set firewall.hil_fwd.src='hilown'
set firewall.hil_fwd.dest='wan'
commit network
commit wireless
commit firewall
X
/etc/init.d/network reload; sleep 4; wifi reload; sleep 2; fw4 -q reload`,
    90_000
  );
  return netInfo('hilown');
}
export function netInfo(net: string): OtherNet {
  const gw = uciGet(DUT, `network.${net}.ipaddr`).split('/')[0]!;
  const zone = sh(
    DUT,
    `for z in $(uci show firewall | sed -n "s/^firewall\\.\\([^=.]*\\)=zone$/\\1/p"); do for n in $(uci -q get firewall.$z.network); do [ $n = ${net} ] && uci get firewall.$z.name; done; done; true`
  );
  expect([gw !== '', zone !== ''], `the network ${net} has an address and a zone`).toEqual([true, true]);
  return { zone, gw, free: gw.replace(/\d+$/, '77') };
}
/** R2 as client `n` (0 to 2) on the 2.4 GHz Wi-Fi of that network. */
export async function joinNet(n: number, net: string, info: OtherNet): Promise<Sender> {
  const secs = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='${net}'$/\\1/p"`).split('\n');
  const sec = secs.find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0');
  if (!sec) throw new Error(`no 2.4 GHz Wi-Fi on ${net}`);
  const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
  const bssid = () =>
    sh(DUT, `iw dev | awk '/Interface/{i=$2} /addr/{a=$2} /ssid ${ssid}$/{if (i ~ /^phy0/) print a}'`).split('\n')[0]!;
  expect(await waitFor(() => bssid() !== '', 120_000), `${ssid} is on 2.4 GHz`).toBe(true);
  const base = info.gw.replace(/\.\d+$/, '');
  const c = joinClient(AP, n, 'phy0', bssid(), ssid, uciGet(DUT, `wireless.${sec}.key`), base);
  const ip = `${base}.${240 + n}`;
  routeToGateway(n, ip, info.gw, c.dev);
  return deviceSender(`a device of ${net}`, ip);
}

export interface Exception {
  allows: boolean;
  what: string;
  name: string;
}
export interface Shown {
  outcome: string;
  exceptions: Exception[];
  noDetail?: boolean;
}
/** What the page shows for one direction of a zone: the cell of the table, and the same line with its exceptions below. */
export async function shownPath(page: Page, from: string, to: string): Promise<Shown> {
  const label = main(page)
    .locator('.am-grid')
    .getByLabel(new RegExp(`^${from} to ${to}: `));
  const outcome = ((await label.getAttribute('aria-label')) ?? '').split(': ').pop()!;
  if (outcome === 'not applicable') return { outcome, exceptions: [] };
  const zone = from === 'The internet' ? to : from;
  if (zone === 'This router') return { outcome, exceptions: [], noDetail: true };
  await main(page).getByRole('tab', { name: zone, exact: true }).click();
  const side = main(page)
    .locator('.am-cols .panel')
    .nth(from === 'The internet' ? 1 : 0);
  const line = side.locator('li.pr').filter({
    has: page.locator('b', {
      hasText: new RegExp(`^${from === 'The internet' ? from : from === to ? 'Between its own networks' : to}$`)
    })
  });
  await expect(line.locator('.pr-line .statechip'), 'table and list agree').toHaveText(outcome);
  const exceptions: Exception[] = [];
  for (const li of await line.locator('.pr-exc li').all())
    exceptions.push({
      allows: ((await li.locator('.statechip').textContent()) ?? '').trim() === 'Allows',
      what: ((await li.locator('.pr-what').textContent()) ?? '').trim(),
      name: ((await li.locator('.hint').textContent()) ?? '').trim()
    });
  return { outcome, exceptions };
}

interface Try {
  proto: Proto;
  port: number;
}
/** Packets that match an exception; [] = its match (a time, an address, another protocol) cannot be tried like this. */
function matching(what: string): Try[] {
  const m = /^(tcp|udp|icmp)?\s*(\d+)?(?:[-:]\d+)?((?: · (?:IPv4 only|ICMP echo-request))*)$/.exec(what);
  if (!m || (!m[1] && !m[2])) return [];
  if (m[1] === 'icmp') return [{ proto: 'icmp', port: 0 }];
  const protos: Proto[] = m[1] ? [m[1] as Proto] : ['tcp', 'udp'];
  return protos.map((proto) => ({ proto, port: Number(m[2] ?? 18_998) }));
}

/**
 * Compares one cell with packets. Returns what does not agree; [] = the cell is right. `Partly` has to be proven both
 * ways: a packet no exception names, and one for every exception that can be tried.
 */
export async function wrongIn(shown: Shown, from: Sender, to: string): Promise<string[]> {
  if (!['Allowed', 'Blocked', 'Partly'].includes(shown.outcome)) return [`no outcome shown: "${shown.outcome}"`];
  const bad: string[] = [];
  const named = shown.exceptions.flatMap((e) =>
    matching(e.what).map((t) => ({ ...t, allows: e.allows, what: e.what }))
  );
  if (!shown.noDetail && (shown.outcome === 'Partly') !== shown.exceptions.length > 0)
    bad.push('Partly without a reason, or a reason without it');
  const firstAllow = shown.exceptions[0]?.allows;
  const base =
    shown.outcome === 'Partly' ? (firstAllow === undefined ? false : !firstAllow) : shown.outcome === 'Allowed';
  const free = (t: Try) => !named.some((n) => n.proto === t.proto && n.port === t.port);
  const plain: Try[] = (
    [
      ['tcp', 80],
      ['tcp', 18_999],
      ['udp', 18_999]
    ] as [Proto, number][]
  )
    .map(([proto, port]) => ({ proto, port }))
    .filter(free);
  for (const t of plain)
    if ((await passes(from, to, t.proto, t.port)) !== base)
      bad.push(`${t.proto} ${t.port} ${base ? 'is stopped' : 'gets through'}`);
  for (const t of named)
    if ((await passes(from, to, t.proto, t.port)) !== t.allows)
      bad.push(`${t.proto} ${t.port} ${t.allows ? 'is stopped' : 'gets through'} (exception "${t.what}")`);
  const untried = shown.exceptions.filter((e) => !matching(e.what).length).map((e) => e.what);
  console.log(
    `${from.what} to ${to}: ${shown.outcome}${named.length ? `, exceptions tried: ${named.map((n) => n.what).join('; ')}` : ''}${untried.length ? `, not tried: ${untried.join('; ')}` : ''} ${bad.length ? `WRONG: ${bad.join('; ')}` : 'right'}`
  );
  return bad;
}
