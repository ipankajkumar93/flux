// Network Segments page display helpers (U-R5l): quick templates, card summaries and the VLAN mode label.
import type { Segment, SegmentPreset } from './segmentsModel';
import type { SwitchInventory } from './vlanAdapters';

export interface QuickTemplate {
  key: SegmentPreset;
  title: string;
  tag: string;
  blurb: string;
  icon: string;
  tone: string;
}

export const QUICK_TEMPLATES: QuickTemplate[] = [
  {
    key: 'guest',
    title: 'Guest',
    tag: 'VLAN 10',
    blurb: 'Internet only · isolated',
    icon: 'i-guest',
    tone: 'tone-good'
  },
  { key: 'iot', title: 'IoT', tag: 'VLAN 20', blurb: 'Smart home · one-way LAN', icon: 'i-cpu', tone: 'tone-warn' },
  {
    key: 'kids',
    title: 'Kids',
    tag: 'VLAN 30',
    blurb: 'Safe internet · isolated',
    icon: 'i-kids',
    tone: 'tone-violet'
  },
  {
    key: 'cameras',
    title: 'Cameras',
    tag: 'VLAN 40',
    blurb: 'No internet · local only',
    icon: 'i-eye',
    tone: 'tone-crit'
  },
  {
    key: 'servers',
    title: 'Servers',
    tag: 'VLAN 50',
    blurb: 'Homelab · NAS access',
    icon: 'i-services',
    tone: 'tone-cyan'
  },
  { key: 'custom', title: 'Custom', tag: 'Flexible', blurb: 'Custom IP, Wi-Fi & ports', icon: 'i-lan', tone: '' }
];

export function policySummary(seg: Pick<Segment, 'interSegment'>): string {
  if (seg.interSegment === 'full') return 'Two-way LAN';
  if (seg.interSegment === 'lan_to_seg') return 'One-way LAN';
  return 'Isolated';
}

export function assignedPortTags(seg: Pick<Segment, 'ports'>): string[] {
  return Object.entries(seg.ports)
    .filter(([, m]) => m !== 'off')
    .map(([p, m]) => `${p.toUpperCase()} (${m === 'tagged' ? 'Trunk' : 'Direct'})`);
}

export function dhcpText(seg: Pick<Segment, 'dhcpEnabled' | 'dhcpStart' | 'dhcpLimit'>): string {
  return seg.dhcpEnabled ? `DHCP .${seg.dhcpStart}–.${seg.dhcpStart + seg.dhcpLimit - 1}` : 'DHCP Off';
}

export function portModeLabel(inv: SwitchInventory, mgmtVlanId: number | null | undefined): string {
  const head = `${inv.model.toUpperCase()} · ${inv.mainLanDevice}`;
  if (inv.needsVlanMigration) return `${head} · VLAN Mode Off`;
  return `${head} · VLAN Mode Active${mgmtVlanId ? ` (VLAN ${mgmtVlanId})` : ''}`;
}

export function orphanPortsText(ports: string[]): string {
  return `${ports.map((p) => p.toUpperCase()).join(', ')} ${ports.length === 1 ? 'is' : 'are'} not on any network.`;
}

/** The "Where to verify in LuCI" table. */
export const SEGMENTS_LUCI_ROWS = [
  {
    what: 'Segment bridge VLANs, subnet interfaces & DHCP pools',
    luci: 'Network → Interfaces & Interfaces → Devices → br-lan → Bridge VLAN filtering',
    config: '/etc/config/network · /etc/config/dhcp'
  },
  {
    what: 'Segment Wi-Fi SSIDs & firewall zones / isolation rules',
    luci: 'Network → Wireless & Network → Firewall → General Settings (Zones) / Traffic Rules',
    config: '/etc/config/wireless · /etc/config/firewall'
  }
];
