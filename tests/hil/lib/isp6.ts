// IPv6 from the provider on the line of lib/ispLine.ts: a second odhcpd on R2 (own configuration, no ubus) announces a
// network on the line and hands out a prefix; a web server on R2 with an address of its own is the IPv6 internet. No
// real IPv6 line is needed: R1 runs the same code as with one.
import { expect } from '@playwright/test';
import { LINE } from './ispLine';
import { onLan, run } from './laptop';
import { AP, GW, sh, shIn, trySh, waitFor } from './router';

const ISP = 'hilisp';
const DIR = '/tmp/hil6';
export const SITE = '2001:db8:dead::1';
export const SITE_NAME = 'only6.hil.example';
export const SITE_PORT = 18080;

export interface Isp6 {
  /** Address of the provider on the line, with its length: the prefix is taken out of what is longer than /64. */
  address: string;
  /** Hands out a prefix as well. */
  pd: boolean;
}
export const WIDE: Isp6 = { address: '2001:db8:100::1/56', pd: true };
export const OTHER: Isp6 = { address: '2001:db8:200::1/56', pd: true };
export const ONE_64: Isp6 = { address: '2001:db8:300::1/63', pd: true };
export const NO_PREFIX: Isp6 = { address: '2001:db8:400::1/64', pd: false };
const net = (i: Isp6) => i.address.split('::')[0]!;
export const inside = (i: Isp6, address: string) => address.startsWith(`${net(i)}:`);

export function isp6Stop(): void {
  trySh(
    AP,
    `for p in d w; do [ -s ${DIR}/$p ] && kill $(cat ${DIR}/$p); done; rm -rf ${DIR}
ip -6 addr show dev ${ISP} 2>/dev/null | sed -n 's/.*inet6 \\(2001:db8[^ ]*\\).*/\\1/p' | while read a; do ip -6 addr del $a dev ${ISP}; done
ip -6 addr del ${SITE}/128 dev lo 2>/dev/null; ip -6 route flush root 2001:db8::/32 2>/dev/null; true`
  );
  trySh(GW, 'rm -f /tmp/hosts/hil6; killall -HUP dnsmasq; true');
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
`
  );
  sh(
    AP,
    `echo hil-only6 > ${DIR}/www/index.html
ip -6 addr add ${i.address} dev ${ISP} nodad; ip -6 addr add ${SITE}/128 dev lo nodad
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
/** The line is plugged into `wan6`; ends when R1 has its address (and prefix) from this provider. */
export async function connect6(i: Isp6): Promise<void> {
  isp6(i);
  sh(
    GW,
    `uci set network.wan6.device='${LINE}'; uci commit network; ubus call network reload; sleep 1; ifdown wan6; ifup wan6`
  );
  const have = () => {
    const s = status6('wan6');
    const list = i.pd ? s['ipv6-prefix'] : s['ipv6-address'];
    return Boolean(s.up) && (list ?? []).some((a) => a.address.startsWith(net(i).slice(0, 12)));
  };
  expect(
    await waitFor(have, 90_000),
    `wan6 has what the provider gives: ${JSON.stringify(status6('wan6')).slice(0, 400)}`
  ).toBe(true);
  expect(
    trySh(GW, `ping -6 -c 2 -W 3 ${SITE} >/dev/null 2>&1 && echo ok`, 20_000),
    'R1 reaches the IPv6 internet'
  ).toBe('ok');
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
