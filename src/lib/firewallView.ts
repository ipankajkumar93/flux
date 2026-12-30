// Firewall page helpers (U-R5q): policy and protocol choices, rule drafts and their checks, rule order.
import type { FwForward, FwRule, FwZone, Policy } from './firewall';
import { tr } from './i18n';
import { isCidr4, isCidr6, isIpv4, isIpv6, isMac, isPortOrRange } from './validate';

export const POLICIES: Policy[] = ['ACCEPT', 'REJECT', 'DROP'];
export const PROTOS = [
  { v: 'all', label: 'Any' },
  { v: 'tcp udp', label: 'TCP+UDP' },
  { v: 'tcp', label: 'TCP' },
  { v: 'udp', label: 'UDP' },
  { v: 'icmp', label: 'ICMP' }
];

export type RuleDraft = Omit<FwRule, 'id'>;

/** New rule: first zone → the WAN zone (by network, then name, then the second zone). */
export function newRuleDraft(zones: FwZone[]): RuleDraft {
  const wanZone = zones.find((z) => z.networks.includes('wan') || z.name === 'wan')?.name ?? zones[1]?.name ?? 'wan';
  return {
    name: '',
    src: zones[0]?.name ?? 'lan',
    dest: wanZone,
    proto: 'all',
    destPort: '',
    target: 'ACCEPT',
    enabled: true,
    srcMac: '',
    srcIp: '',
    srcPort: ''
  };
}

export const draftFromRule = (r: FwRule): RuleDraft => ({
  name: r.name,
  src: r.src,
  dest: r.dest,
  proto: r.proto,
  destPort: r.destPort,
  target: r.target,
  enabled: r.enabled,
  srcMac: r.srcMac,
  srcIp: r.srcIp,
  srcPort: r.srcPort
});

/** Why the draft cannot be saved, or '' when it can. */
export function ruleDraftProblem(d: RuleDraft): string {
  if (!d.name.trim()) return 'Give the rule a name';
  const ports = (v: string) =>
    v
      .trim()
      .split(/[\s,;]+/)
      .filter(Boolean);
  if ([...ports(d.destPort), ...ports(d.srcPort)].some((p) => !isPortOrRange(p))) {
    return 'Ports are numbers 1–65535 or a range like 5000-5010';
  }
  const srcIpOk = (v: string) => isIpv4(v) || isCidr4(v) || isIpv6(v) || isCidr6(v);
  if (
    d.srcIp &&
    !d.srcIp
      .split(/[\s,]+/)
      .filter(Boolean)
      .every(srcIpOk)
  ) {
    return 'Source address must be an IP address or network such as 192.168.1.0/24';
  }
  if (d.srcMac && !isMac(d.srcMac)) return 'MAC address looks like AA:BB:CC:DD:EE:FF';
  return '';
}

export const zoneDirty = (z: FwZone, orig: FwZone | undefined): boolean =>
  Boolean(orig) && JSON.stringify(z) !== JSON.stringify(orig);

/** Rule ids after moving one up or down; null when it is already at that end. */
export function movedRuleIds(rules: FwRule[], idx: number, dir: -1 | 1): string[] | null {
  const j = idx + dir;
  if (j < 0 || j >= rules.length || idx < 0 || idx >= rules.length) return null;
  const copy = [...rules];
  [copy[idx], copy[j]] = [copy[j]!, copy[idx]!]; // both indices range-checked above
  return copy.map((r) => r.id);
}

/** "from AA:… 10.0.0.0/8 :1024-65535", or '' when the rule matches any source. */
export const ruleSourceText = (r: Pick<FwRule, 'srcMac' | 'srcIp' | 'srcPort'>): string =>
  r.srcMac || r.srcIp || r.srcPort
    ? `from ${[r.srcMac, r.srcIp, r.srcPort && ':' + r.srcPort].filter(Boolean).join(' ')}`
    : '';

export const removeRuleMessage = (r: FwRule): string =>
  `Delete "${r.name || 'Unnamed'}"? Traffic it ${
    r.target === 'ACCEPT'
      ? 'allowed will fall back to the zone defaults (often blocked)'
      : 'blocked will be allowed again by the zone defaults'
  }. You can undo it from the rollback timer.`;

export const removeForwardMessage = (f: FwForward): string =>
  tr(
    'firewallView.removeForward',
    'Devices in "{src}" can no longer reach "{dest}". If that is their way to the internet, they lose the internet at once. The router undoes it by itself unless you press Keep.',
    { src: f.src, dest: f.dest }
  );

export const FIREWALL_LUCI_ROWS = [
  {
    what: 'Zone policies, masquerading & inter-zone forwarding',
    luci: 'Network → Firewall → General Settings (Zones)',
    config: '/etc/config/firewall'
  },
  {
    what: 'Custom traffic rules (allow/reject/drop, reorder, delete)',
    luci: 'Network → Firewall → Traffic Rules',
    config: '/etc/config/firewall'
  },
  {
    what: 'Flow offloading, SYN-flood protection & drop invalid packets',
    luci: 'Network → Firewall → General Settings',
    config: '/etc/config/firewall'
  }
];
