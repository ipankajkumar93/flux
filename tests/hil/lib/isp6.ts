// IPv6 from the provider on the line of lib/ispLine.ts: a second odhcpd on R2 (own configuration, no ubus) announces a
// network on the line and hands out a prefix; a web server on R2 with an address of its own is the IPv6 internet. No
// real IPv6 line is needed: R1 runs the same code as with one.
import { expect } from '@playwright/test';
import { LINE } from './ispLine';
import { onLan, run } from './laptop';
import { AP, GW, sh, shIn, trySh, waitFor } from './router';

const ISP = 'hilisp';
const DIR = '/tmp/hil6';
const FAR = '2001:db8:dead::1';
/** The address of the IPv6 internet's only site. laptopWay() moves it. */
export let SITE = FAR;
export const SITE_NAME = 'only6.hil.example';
export const SITE_PORT = 18080;

export interface Isp6 {
  /** Address of the provider on the line, with its length: the prefix is taken out of what is longer than /64. */
  address: string;
  /** Hands out a prefix as well. */
  pd: boolean;
  /** Length of that prefix (odhcpd gives a /62 to a router that asks for no size, so R1 asks). A /62 is used up by the LAN (ip6assign 60): nothing is left for guests. */
  length?: number;
}
export const WIDE: Isp6 = { address: '2001:db8:100::1/56', pd: true, length: 58 };
export const OTHER: Isp6 = { address: '2001:db8:200::1/56', pd: true, length: 58 };
export const ONE_64: Isp6 = { address: '2001:db8:300::1/63', pd: true };
export const NO_PREFIX: Isp6 = { address: '2001:db8:400::1/64', pd: false };
const net = (i: Isp6) => i.address.split('::')[0]!;
export const inside = (i: Isp6, address: string) => address.startsWith(`${net(i)}:`);

export function isp6Stop(): void {
  trySh(
    AP,
    `for p in d w; do [ -s ${DIR}/$p ] && kill $(cat ${DIR}/$p); done; rm -rf ${DIR}
ip -6 addr show dev ${ISP} 2>/dev/null | sed -n 's/.*inet6 \\(2001:db8[^ ]*\\).*/\\1/p' | while read a; do ip -6 addr del $a dev ${ISP}; done
ip -6 addr show dev lo | sed -n 's/.*inet6 \\(2001:db8[^ ]*\\).*/\\1/p' | while read a; do ip -6 addr del $a dev lo; done
ip -6 route flush root 2001:db8::/32 2>/dev/null; true`
  );
  trySh(
    GW,
    `rm -f /tmp/hosts/hil6; killall -HUP dnsmasq; echo 0 > /proc/sys/net/ipv6/conf/br-lan/proxy_ndp
ip -6 neigh show proxy | awk '/^2001:db8:/ {print $1}' | while read a; do ip -6 neigh del proxy $a dev br-lan; ip -6 route del $a/128; done; true`
  );
  SITE = FAR;
}
/** First half of an IPv6 address, as four groups. */
const half = (address: string): string => {
  const [a = '', b = ''] = address.split('::');
  const [x, y] = [a, b].map((s) => s.split(':').filter(Boolean)) as [string[], string[]];
  const all = address.includes('::') ? [...x, ...Array<string>(8 - x.length - y.length).fill('0'), ...y] : x;
  return all.slice(0, 4).join(':');
};
/**
 * This computer takes its internet over its own Wi-Fi and has no IPv6 way out through the Gateway, only the way to the
 * LAN's own range. So the site moves to an address of that range (`mine` = one of this computer) that is not on the LAN:
 * R1 answers for it there and sends it to the provider, through the same firewall zones as any other site.
 */
export async function laptopWay(mine: string): Promise<void> {
  const to = `${half(mine)}::517e`;
  const via = sh(
    AP,
    `ip -6 addr show dev ${ISP} scope link | sed -n 's/.*inet6 \\([0-9a-f:]*\\)\\/.*/\\1/p' | head -1`
  );
  sh(
    AP,
    `kill $(cat ${DIR}/w); ip -6 addr add ${to}/128 dev lo || exit 1; sleep 2
(uhttpd -f -p [${to}]:${SITE_PORT} -h ${DIR}/www >/dev/null 2>&1 & echo $! > ${DIR}/w); sleep 1; kill -0 $(cat ${DIR}/w)`
  );
  sh(
    GW,
    `ip -6 route replace ${to}/128 via ${via} dev ${LINE} && ip -6 neigh replace proxy ${to} dev br-lan && echo 1 > /proc/sys/net/ipv6/conf/br-lan/proxy_ndp
echo '${to} ${SITE_NAME}' > /tmp/hosts/hil6; killall -HUP dnsmasq`
  );
  SITE = to;
  expect(await waitFor(() => openSite(mine), 30_000), 'this computer reaches the IPv6 site').toBe(true);
}
export function isp6(i: Isp6): void {
  isp6Stop();
  shIn(
    AP,
    `mkdir -p ${DIR}/uci ${DIR}/www; cat > ${DIR}/uci/dhcp`,
    `config dhcp 'isp'
\toption interface 'isp'
\toption ifname '${ISP}'
\toption ra 'server'
\toption dhcpv6 'server'
\toption ra_default '2'
\tlist ra_flags 'managed-config'
\tlist ra_flags 'other-config'
\toption dhcpv6_pd '${i.pd ? 1 : 0}'
${i.length ? `\toption dhcpv6_pd_min_len '${i.length}'\n` : ''}`
  );
  sh(
    AP,
    `echo hil-only6 > ${DIR}/www/index.html
ip -6 addr add ${i.address} dev ${ISP} && ip -6 addr add ${SITE}/128 dev lo || exit 1
sleep 2 # the address is not used before nobody else claimed it (the ip of BusyBox has no nodad)
(odhcpd -u -f -l 6 -c ${DIR}/uci > ${DIR}/log 2>&1 & echo $! > ${DIR}/d)
(uhttpd -f -p [${SITE}]:${SITE_PORT} -h ${DIR}/www >/dev/null 2>&1 & echo $! > ${DIR}/w)
sleep 1; kill -0 $(cat ${DIR}/d) && kill -0 $(cat ${DIR}/w)`
  );
  shIn(GW, 'cat > /tmp/hosts/hil6', `${SITE} ${SITE_NAME}\n`);
  sh(GW, 'chmod 644 /tmp/hosts/hil6; killall -HUP dnsmasq');
}

interface Status {
  up?: boolean;
  'ipv6-address'?: { address: string }[];
  'ipv6-prefix'?: { address: string; mask: number }[];
  'ipv6-prefix-assignment'?: { address: string; mask: number; 'local-address'?: { address: string } }[];
}
export const status6 = (iface: string): Status =>
  JSON.parse(trySh(GW, `ubus call network.interface.${iface} status`) || '{}') as Status;
/**
 * The line is plugged into `wan6`; ends when R1 has its address (and prefix) from this provider. The firewall learns a new
 * device when an interface comes up, and without it drops what the provider announces: so it is told here.
 */
export async function connect6(i: Isp6): Promise<void> {
  isp6(i);
  sh(
    GW,
    `uci set network.wan6.device='${LINE}'; uci -q delete network.wan6.reqprefix; ${i.length ? `uci set network.wan6.reqprefix=${i.length}; ` : ''}uci commit network; ubus call network reload; sleep 1; /etc/init.d/firewall reload >/dev/null 2>&1; ifdown wan6; ifup wan6`,
    60_000
  );
  const have = () => {
    const s = status6('wan6');
    const mine = (a: { address: string }) => a.address.startsWith(net(i).slice(0, 12));
    if (!s.up) return false;
    if (!i.pd) return (s['ipv6-address'] ?? []).some(mine);
    return (s['ipv6-prefix'] ?? []).some((p) => mine(p) && (!i.length || p.mask === i.length));
  };
  expect(
    await waitFor(have, 90_000),
    `wan6 has what the provider gives: ${JSON.stringify(status6('wan6')).slice(0, 400)}`
  ).toBe(true);
  // A new address is not used before the check that nobody else has it.
  const reaches = () => trySh(GW, `ping -6 -c 2 -W 3 ${SITE} >/dev/null 2>&1 && echo ok`, 20_000) === 'ok';
  expect(await waitFor(reaches, 30_000), 'R1 reaches the IPv6 internet').toBe(true);
}
export const lanPrefix = (): string =>
  (status6('lan')['ipv6-prefix-assignment'] ?? []).find((p) => p.address.startsWith('2001:db8:'))?.address ?? '';

export interface Address6 {
  address: string;
  prefix: number;
  /** Not used for new connections any more. */
  old: boolean;
}
/** Global test addresses of this computer on the LAN. */
export function myAddresses(): Address6[] {
  const out = run('ip', ['-j', '-6', 'addr', 'show', 'dev', onLan().name]);
  const parsed = JSON.parse(out || '[]') as {
    addr_info?: { local?: string; prefixlen: number; preferred_life_time?: number; deprecated?: boolean }[];
  }[];
  return parsed
    .flatMap((d) => d.addr_info ?? [])
    .filter((a) => a.local?.startsWith('2001:db8:'))
    .map((a) => ({
      address: a.local!,
      prefix: a.prefixlen,
      old: Boolean(a.deprecated) || a.preferred_life_time === 0
    }));
}
/** This computer opens the IPv6-only site; `from` = the address it uses. */
export function openSite(from = ''): boolean {
  const args = ['-6', '-s', '-m', '5', '--interface', from || onLan().name];
  return (
    run('curl', [...args, '--resolve', `${SITE_NAME}:${SITE_PORT}:[${SITE}]`, `http://${SITE_NAME}:${SITE_PORT}/`]) ===
    'hil-only6'
  );
}
/** The address this computer takes for a new connection to the IPv6 internet. */
export const sourceNow = (): string =>
  / src ([0-9a-f:]+)/.exec(run('ip', ['-6', 'route', 'get', SITE, 'oif', onLan().name]))?.[1] ?? '';
/** Asks from the IPv6 internet; the HTTP code, or '' when nothing answered. */
export function askFrom6(host: string, port: number): string {
  const out =
    trySh(
      AP,
      `curl -6 -s -k -m 5 -o /dev/null -w '%{http_code} %{errormsg}' --interface ${SITE} 'http${port === 443 ? 's' : ''}://[${host}]:${port}/'; true`
    ) ?? '';
  return out.startsWith('000') ? '' : out.slice(0, 3);
}
