// IPv6 of the Guest and IoT networks (GUEST-13, 14, IOT-08): a device in one of them that takes its addresses from what
// the Gateway announces, as a phone does. The device is R2 on 2.4 GHz. R2 is also the provider and a device of the LAN,
// so what it sends uses a routing table of its own, and what gets through is counted on the Gateway.
import { expect, type Page } from '@playwright/test';
import { apBssidOf } from './dut';
import { joinClient } from './guests';
import { status6 } from './isp6';
import { KINDS, makeNet, type Kind } from './ownNet';
import { AP, GW, sh, trySh, uciGet, waitFor } from './router';
import { keepChanges } from './ui';

const TABLE = 'hilnet6';
const PRIO = 178;
/** An address of the IPv6 internet that nobody has: only the way there counts. */
export const FAR6 = '2001:db8:dead::99';

export const card6 = (page: Page) =>
  page.locator('.main section.panel', { has: page.getByRole('heading', { name: /^IPv6/ }) });
export const switch6 = (page: Page) => card6(page).getByRole('checkbox', { name: 'IPv6' });
export async function setSwitch6(page: Page, on: boolean): Promise<void> {
  await expect(switch6(page)).toBeEnabled({ timeout: 30_000 });
  if ((await switch6(page).isChecked()) === on) return;
  await card6(page).locator('label.toggle').click();
  await keepChanges(page, 120_000);
}

export interface Device6 {
  dev: string;
  /** Its addresses now; the ones it may no longer use are left out. */
  addresses(): string[];
  /** Pings from its address `from`; how many of 4 packets the Gateway lets through to where `match` (nft) looks. */
  through(from: string, to: string, match: string): number;
  /** How many of 4 pings from this address are answered. */
  answers(from: string, to: string): number;
}

/** Creates the network in Flux and joins it. */
export async function join6(page: Page, kind: Kind): Promise<Device6> {
  const net = await makeNet(page, kind);
  const c = joinClient(AP, 0, 'phy0', apBssidOf(GW, net.ssid), net.ssid, net.key, net.ip.replace(/\.\d+$/, ''));
  const conf = `net.ipv6.conf.${c.dev}`;
  // R2's own firewall would drop what the Gateway announces. A phone takes it.
  sh(
    AP,
    `nft insert rule inet fw4 input iifname "${c.dev}" meta l4proto ipv6-icmp accept comment '"${TABLE}"'
sysctl -qw ${conf}.accept_ra=2 ${conf}.accept_ra_defrtr=0; sysctl -qw ${conf}.disable_ipv6=1; sysctl -qw ${conf}.disable_ipv6=0`
  );
  const router = sh(GW, `ip -6 -o addr show dev br-${kind} scope link | awk '{print $4}' | cut -d/ -f1`);
  sh(AP, `ip -6 route replace default via ${router} dev ${c.dev} table ${PRIO}`);
  const ping = (from: string, to: string) =>
    sh(
      AP,
      `ip -6 rule add from ${from} lookup ${PRIO} prio ${PRIO}; ping -6 -c 4 -W 1 -I ${from} ${to} 2>&1 | sed -n 's/.* \\([0-9]*\\) packets received.*/\\1/p'; ip -6 rule del prio ${PRIO}`,
      40_000
    );
  return {
    dev: c.dev,
    addresses: () =>
      sh(AP, `ip -6 -o addr show dev ${c.dev} scope global | grep -v deprecated | awk '{print $4}' | cut -d/ -f1; true`)
        .split('\n')
        .filter(Boolean),
    answers: (from, to) => Number(ping(from, to) || 0),
    through: (from, to, match) => {
      count(`${match} ip6 saddr ${from} ip6 daddr ${to}`);
      ping(from, to);
      return counted();
    }
  };
}
/** Counts what the Gateway's firewall lets out, after every rule. */
function count(match: string): void {
  sh(
    GW,
    `nft delete table inet ${TABLE} 2>/dev/null; nft add table inet ${TABLE}; nft 'add chain inet ${TABLE} c { type filter hook postrouting priority -300; }'; nft 'add rule inet ${TABLE} c ${match} counter'`
  );
}
const counted = () => Number(/packets (\d+)/.exec(sh(GW, `nft list table inet ${TABLE}`))?.[1]);

/** How many of 4 pings the Gateway sends into the network towards the device: from this address of the LAN. */
export function intoNetwork(send: () => void, kind: Kind, to: string): number {
  count(`oifname "br-${kind}" ip6 daddr ${to}`);
  send();
  return counted();
}
/**
 * How often the Gateway tells this network during `change` that it is no longer the way to the IPv6 internet
 * (announcement with a lifetime of 0). Devices then use IPv4 at once; the address without a way may stay until it runs out.
 */
export async function farewells(kind: Kind, change: () => Promise<void>): Promise<number> {
  count(`oifname "br-${kind}" icmpv6 type nd-router-advert @th,48,16 0`);
  await change();
  await waitFor(() => counted() > 0, 60_000);
  return counted();
}
export function end6(): void {
  trySh(GW, `nft delete table inet ${TABLE} 2>/dev/null; true`);
  trySh(
    AP,
    `nft -a list chain inet fw4 input | sed -n 's/.*${TABLE}.*handle \\([0-9]*\\)$/\\1/p' | while read h; do nft delete rule inet fw4 input handle $h; done
while ip -6 rule del prio ${PRIO} 2>/dev/null; do :; done; ip -6 route flush table ${PRIO} 2>/dev/null; true`
  );
}

/** The /64 of this network, out of the provider's range or out of the private one. */
export const range6 = (kind: Kind | 'lan', want: 'public' | 'private'): string =>
  (status6(kind)['ipv6-prefix-assignment'] ?? []).find((p) => p.address.startsWith('fd') === (want === 'private'))
    ?.address ?? '';
export const inRange = (address: string, range: string): boolean =>
  range !== '' && address.startsWith(range.replace(/::$/, ':'));

/** What the settings hold about IPv6 of this network. */
export const settings6 = (kind: Kind): string =>
  sh(
    GW,
    `uci show network | grep -E "^network\\.(${kind}\\.ip6|lan\\.flux_)"; uci show dhcp | grep -E "^dhcp\\.${kind}\\.(ra|dhcpv6|ndp)"; true`
  );
/** The firewall rules about IPv6 of this network that stay after "off": a device that missed the message is refused at once. */
export const rules6 = (kind: Kind): string[] =>
  sh(GW, `uci show firewall | sed -nE "s/^firewall\\.${kind}_(icmpv6|no_ipv6_wan)=rule$/\\1/p"`)
    .split('\n')
    .filter(Boolean)
    .sort();

export async function waitRange(kind: Kind, want: 'public' | 'private'): Promise<string> {
  await waitFor(() => range6(kind, want) !== '', 60_000);
  const r = range6(kind, want);
  expect(r, `${KINDS[kind].name} has a ${want} IPv6 range`).not.toBe('');
  return r;
}
export const lanSize = () => uciGet(GW, 'network.lan.ip6assign');
