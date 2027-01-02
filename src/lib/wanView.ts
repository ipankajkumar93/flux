// Internet (WAN) page helpers (U-R5v): protocol choices, the review diff and live-status texts.
import { tr } from './i18n';
import type { WanStatus } from './net';
import { isPrivateIp } from './net';
import type { WanCfg } from './wan';
import { isIntIn } from './validate';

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
    if (b.password && a.password !== b.password)
      rows.push({ label: 'PPPoE password', before: a.passwordSaved || a.password ? 'set' : '—', after: 'changed' });
  }
  add('WAN device', v(a.device), v(b.device));
  add('ISP VLAN', v(a.vlanId), v(b.vlanId));
  add('Cloned MAC', v(a.macaddr), v(b.macaddr));
  add('MTU', v(a.mtu), v(b.mtu));
  return rows;
}

/** What an empty PPPoE password field says: the saved password stays, or there is none yet. */
export const pppoePasswordHint = (cfg: Pick<WanCfg, 'passwordSaved'>): string =>
  cfg.passwordSaved
    ? tr('wanView.passwordSaved', 'Saved. Leave empty to keep it')
    : tr('common.pppoePasswordPlaceholder', 'Password from your ISP');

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

/** Warning when a valid WAN MTU is below IPv6's 1280-byte minimum (HW-179 / WAN-08). */
export function mtuWarning(mtu: string): string {
  const v = mtu.trim();
  if (!v || !isIntIn(v, 576, 1279)) return '';
  return tr(
    'wanView.mtuBelow1280',
    'MTU {mtu} is below 1280 bytes, so IPv6 will stop working on this connection.',
    { mtu: v }
  );
}

/**
 * Plain-language reason for a disconnected PPPoE link from recent pppd logs (F-10 / WAN-02).
 * Only patterns verified on OpenWrt 25.12.7 (`authentication failed` / `auth.*fail`) are surfaced;
 * never echoes raw log lines.
 */
export function pppoeFailureReason(entries: { msg: string }[]): string {
  for (let i = entries.length - 1; i >= 0; i--) {
    const msg = entries[i]?.msg ?? '';
    if (!/pppd/i.test(msg)) continue;
    if (/remote IP address|local\s+IP address|secondary DNS/i.test(msg)) return '';
    if (/authentication failed|auth\S*\s+fail/i.test(msg)) {
      return tr(
        'wanView.pppoeAuthFailed',
        'Your provider refused the PPPoE username or password. Check them below and click Apply.'
      );
    }
  }
  return '';
}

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
