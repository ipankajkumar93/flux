// LAN screen (src/screens/Lan.svelte) pure helpers: lease presets, lease search, the form checks and
// the change list shown before Apply, and where each tab's settings live in LuCI.
import { ownAddressProblem } from './addressRules';
import { lanDnsProblem, type ActiveLease, type LanCfg, type NetInterfaceStatus } from './lan';
import {
  dhcpOctetsToStartLimit,
  dhcpPoolToOctets,
  formatDhcpPoolRange,
  isIpv4,
  isLeaseTime,
  isNetmask
} from './validate';

export type LanTab = 'ip-dhcp' | 'interfaces' | 'active-leases' | 'dns-local-names' | 'ports-routes';

export const LEASE_PRESETS = [
  { label: '1h', value: '1h' },
  { label: '12h', value: '12h' },
  { label: '24h', value: '24h' },
  { label: '7 days', value: '7d' }
] as const;

/** True when a saved lease time (any dnsmasq spelling) equals a preset. */
export function leaseMatches(current: string, presetValue: string): boolean {
  const v = current.trim().toLowerCase();
  if (v === presetValue) return true;
  if (presetValue === '1h') return v === '60m' || v === '3600' || v === '3600s';
  if (presetValue === '12h') return v === '720m' || v === '43200' || v === '43200s';
  if (presetValue === '24h') return v === '1d' || v === '86400' || v === '86400s';
  if (presetValue === '7d') return v === '168h' || v === '1w';
  return false;
}

/** Leases whose hostname, IP or MAC contains the query (case-insensitive). */
export function filterLeases(leases: ActiveLease[], query: string): ActiveLease[] {
  const q = query.trim().toLowerCase();
  if (!q) return leases;
  return leases.filter(
    (l) =>
      (l.hostname || '').toLowerCase().includes(q) || l.ip.toLowerCase().includes(q) || l.mac.toLowerCase().includes(q)
  );
}

export const leaseExpiresText = (sec: number) => (sec > 0 ? Math.round(sec / 60) + 'm' : '—');

/** Interfaces a static route can use: every reported one, the current choice, and lan. */
export function routeIfOptions(ifaces: NetInterfaceStatus[], current: string): string[] {
  return Array.from(new Set([...ifaces.map((i) => i.name).filter(Boolean), ...(current ? [current] : []), 'lan']));
}

/** The DHCP pool typed as last octets, checked against the LAN it belongs to. */
export interface PoolInput {
  fromOctet: string;
  toOctet: string;
  /** The /24 block the pool was read in (a LAN wider than /24 may keep it outside the router's own). */
  poolBlock: string;
  /** The saved pool spans more than one /24: it is shown but kept as it is. */
  poolCrossesBlock: boolean;
}

/** First problem in the LAN form, or ''. */
export function lanFormProblem(c: LanCfg, pool: PoolInput): string {
  if (!isIpv4(c.ipaddr)) return 'Enter a valid router address (e.g. 192.168.1.1)';
  if (!isNetmask(c.netmask)) return 'Enter a valid subnet mask (e.g. 255.255.255.0)';
  const wrong = ownAddressProblem(c.ipaddr, c.netmask);
  if (wrong) return wrong;
  if (c.dhcp) {
    const res = dhcpOctetsToStartLimit(c.ipaddr, c.netmask, pool.fromOctet, pool.toOctet, pool.poolBlock);
    if (!pool.poolCrossesBlock && !res.ok) return res.error;
    if (!isLeaseTime(c.leasetime)) return 'Lease time looks like 12h, 30m or 7d, two minutes or more';
  }
  return lanDnsProblem(c);
}

export interface LanDiff {
  label: string;
  before: string;
  after: string;
}

const poolText = (c: LanCfg) =>
  c.dhcp ? formatDhcpPoolRange(c.ipaddr, c.netmask, c.start, c.limit) || `${c.start}+${c.limit}` : 'Off';
const dnsText = (c: LanCfg) => (c.dhcpDnsOption || '').trim() || 'Router address';

/** What Apply will change, for the review dialog. */
export function lanDiffs(prev: LanCfg, next: LanCfg): LanDiff[] {
  const diffs: LanDiff[] = [];
  if (prev.ipaddr !== next.ipaddr)
    diffs.push({ label: 'Router address', before: prev.ipaddr || '—', after: next.ipaddr });
  if (prev.netmask !== next.netmask)
    diffs.push({ label: 'Subnet mask', before: prev.netmask || '—', after: next.netmask });
  if (prev.dhcp !== next.dhcp) {
    diffs.push({
      label: 'DHCP server',
      before: prev.dhcp ? 'Enabled' : 'Disabled',
      after: next.dhcp ? 'Enabled' : 'Disabled'
    });
  }
  if (poolText(prev) !== poolText(next))
    diffs.push({ label: 'DHCP pool', before: poolText(prev), after: poolText(next) });
  if (next.dhcp && prev.leasetime !== next.leasetime) {
    diffs.push({ label: 'Lease time', before: prev.leasetime || '12h', after: next.leasetime });
  }
  if (dnsText(prev) !== dnsText(next)) diffs.push({ label: 'Custom DNS', before: dnsText(prev), after: dnsText(next) });
  return diffs;
}

type LuciRow = { what: string; luci: string; config: string };

/** Where each tab's settings live in LuCI, and the width its panels use. */
export const LAN_LUCI: Record<LanTab, { maxWidth: string; rows: LuciRow[] }> = {
  'ip-dhcp': {
    maxWidth: '820px',
    rows: [
      {
        what: 'Router LAN IP address & subnet mask',
        luci: 'Network → Interfaces → lan → Edit → General Settings',
        config: '/etc/config/network'
      },
      {
        what: 'DHCP Server toggle, IP pool From/To (start/limit), lease time & custom DHCP DNS (Option 6)',
        luci: 'Network → Interfaces → lan → Edit → DHCP Server',
        config: '/etc/config/dhcp'
      }
    ]
  },
  interfaces: {
    maxWidth: 'none',
    rows: [
      {
        what: 'Live interface status & Connect / Stop / Restart controls',
        luci: 'Network → Interfaces',
        config: 'netifd (network.interface.*)'
      }
    ]
  },
  'active-leases': {
    maxWidth: '820px',
    rows: [
      {
        what: 'Active DHCP leases list',
        luci: 'Network → DHCP → Leases (also Status → Overview → Active DHCPv4 Leases)',
        config: '/tmp/dhcp.leases'
      },
      { what: 'Reserve / pin a device IP statically', luci: 'Network → DHCP → Leases', config: '/etc/config/dhcp' }
    ]
  },
  'dns-local-names': {
    maxWidth: '760px',
    rows: [
      {
        what: 'Upstream DNS forwarders, rebind protection, boguspriv, authoritative DHCP & query logging',
        luci: 'Network → DNS → Forwards / Filter / Resolv & Hosts Files / Log (authoritative: Network → DHCP → General)',
        config: '/etc/config/dhcp (dnsmasq)'
      },
      { what: 'Local Hostnames & CNAME aliases', luci: 'Network → DNS → Hostnames / CNAME', config: '/etc/config/dhcp' }
    ]
  },
  'ports-routes': {
    maxWidth: '820px',
    rows: [
      {
        what: 'Port → network map (read-only; edit VLANs in Network Segments)',
        luci: 'Network → Interfaces → Devices → br-lan → Configure → Bridge VLAN filtering (DSA) / Network → Switch (swconfig)',
        config: '/etc/config/network'
      },
      { what: 'Static IPv4 routes', luci: 'Network → Routing → Static IPv4 Routes', config: '/etc/config/network' }
    ]
  }
};

/**
 * Interface button guard: never restart the interface this browser reaches the router through, and
 * ask first before stopping one that may carry it ('unknown' counts as may).
 */
export function ifaceActionGate(
  mgmtPath: 'yes' | 'no' | 'unknown',
  action: 'up' | 'down' | 'restart',
  confirmedLosingAccess: boolean
): 'blocked' | 'confirm' | 'go' {
  if (action === 'restart' && mgmtPath === 'yes') return 'blocked';
  if (action === 'down' && mgmtPath !== 'no' && !confirmedLosingAccess) return 'confirm';
  return 'go';
}

/** Has netifd reached what the button asked for? A Wi-Fi uplink is down, and not yet connecting, for a moment (HW-117). */
export function ifaceSettled(
  action: 'up' | 'down' | 'restart',
  now: { up: boolean; pending?: boolean | undefined } | undefined
): boolean {
  return action === 'down' ? !now?.up && !now?.pending : Boolean(now?.up);
}

/** Entries typed on the DNS tab, kept by the page so they survive switching tabs. */
export interface DnsDrafts {
  domName: string;
  domIp: string;
  cnAlias: string;
  cnTarget: string;
}

/** A static route being typed on the Ports & Routes tab. */
export interface RouteDraft {
  target: string;
  mask: string;
  gateway: string;
  iface: string;
}

/** The pool inputs for a saved LAN: last octets, the /24 block they are in, and whether the pool spans more. */
export function poolFromCfg(l: LanCfg): PoolInput & { prefix: string } {
  const pool = dhcpPoolToOctets(l.ipaddr, l.netmask, l.start, l.limit);
  return {
    fromOctet: pool?.fromOctet ?? l.start,
    toOctet: pool?.toOctet ?? '249',
    poolBlock: pool?.prefix ?? '',
    poolCrossesBlock: Boolean(pool?.crossesBlock),
    prefix: pool?.prefix ?? ''
  };
}
