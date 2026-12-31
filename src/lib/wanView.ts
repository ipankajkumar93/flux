// Internet (WAN) page helpers (U-R5v): protocol choices, the review diff and live-status texts.
import { tr } from './i18n';
import type { WanStatus } from './net';
import { isPrivateIp } from './net';
import type { WanCfg } from './wan';

export const PROTO_LABEL: Record<string, string> = { dhcp: 'Automatic (DHCP)', static: 'Static IP', pppoe: 'PPPoE' };

export const WAN_PROTOS = [
  { v: 'dhcp', label: 'Automatic (DHCP)' },
  { v: 'pppoe', label: 'PPPoE' },
  { v: 'static', label: 'Static IP' }
];

/** PPPoE does not apply to a Wi-Fi uplink. */
export const wanProtoChoices = (cfg: Pick<WanCfg, 'wifiUplink'>) =>
  WAN_PROTOS.filter((p) => !cfg.wifiUplink || p.v !== 'pppoe');

/** A protocol set outside Flux (e.g. LuCI) stays selectable as itself. */
export const isOtherProto = (proto: string): boolean => Boolean(proto) && !WAN_PROTOS.some((p) => p.v === proto);

export interface DiffRow {
  label: string;
  before: string;
  after: string;
}

/** Before/after of every field the user changed (AGENTS.md §4: show the diff before applying). */
export function wanDiff(a: WanCfg, b: WanCfg): DiffRow[] {
  const v = (x: string) => x.trim() || '—';
  const rows: DiffRow[] = [];
  const add = (label: string, x: string, y: string) => {
    if (x !== y) rows.push({ label, before: x, after: y });
  };
  add('Connection type', PROTO_LABEL[a.proto] ?? a.proto, PROTO_LABEL[b.proto] ?? b.proto);
  add('DNS', a.peerdns ? "ISP's DNS" : v(a.dns), b.peerdns ? "ISP's DNS" : v(b.dns));
  if (b.proto === 'static' || a.proto === 'static') {
    add('IP address', v(a.ipaddr), v(b.ipaddr));
    add('Subnet mask', v(a.netmask), v(b.netmask));
    add('Gateway', v(a.gateway), v(b.gateway));
  }
  if (b.proto === 'pppoe' || a.proto === 'pppoe') {
    add('PPPoE username', v(a.username), v(b.username));
    if (a.password !== b.password)
      rows.push({ label: 'PPPoE password', before: a.password ? 'set' : '—', after: 'changed' });
  }
  add('WAN device', v(a.device), v(b.device));
  add('ISP VLAN', v(a.vlanId), v(b.vlanId));
  add('Cloned MAC', v(a.macaddr), v(b.macaddr));
  add('MTU', v(a.mtu), v(b.mtu));
  return rows;
}

/** Behind NAT (private WAN address) and the public address is not known to be the same. */
export const showPublicIpRow = (live: WanStatus, publicIp: string | null): boolean =>
  live.up && isPrivateIp(live.ipv4) && publicIp !== live.ipv4;

/** A line that is up with IPv6 only says so (WAN-12); one that is down has no address yet. */
export const liveIpText = (live: Pick<WanStatus, 'ipv4' | 'ipv4Mask'> & { up?: boolean }): string =>
  live.ipv4
    ? `${live.ipv4}${live.ipv4Mask != null ? `/${live.ipv4Mask}` : ''}`
    : live.up
      ? tr('wanView.noIpv4', 'No IPv4 address')
      : '—';

export const pingText = (res: { ok: boolean; output?: string }): string =>
  res.output || (res.ok ? 'Internet reachable (1.1.1.1)' : 'No response');

export const wanLuciRows = (iface: string | undefined) => [
  {
    what: 'Connection type (DHCP / PPPoE / Static IP) & custom DNS servers',
    luci: `Network → Interfaces → ${iface || 'wan'} → Edit`,
    config: '/etc/config/network'
  },
  {
    what: 'ISP VLAN ID (802.1Q), cloned MAC address & MTU',
    luci: 'Network → Interfaces → Devices → [WAN device] → Configure',
    config: '/etc/config/network'
  }
];
