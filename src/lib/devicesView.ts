// Devices screen (src/screens/Devices.svelte) pure helpers: status / AP / connection filters, the
// pill options with counts, search, and keeping a typed static IP across polls.
import type { BandwidthLimit } from './bandwidth';
import { nodeKindOf, type FleetBeaconNode, type FleetDeviceRow } from './fleet';
import { bandName, bandStroke } from './net';
import type { ParentalRule } from './parental';
import type { WifiRadio } from './wireless';

export type DeviceFilter = 'all' | 'online' | 'offline' | 'static-ip' | 'parental' | 'limited' | 'blocked';
export type ConnFilter = 'all' | 'wired' | 'wireless' | '24' | '5' | '6';
export type WifiBand = '24' | '5' | '6';

export const FILTERS: [DeviceFilter, string][] = [
  ['all', 'All'],
  ['online', 'Online'],
  ['offline', 'Offline'],
  ['static-ip', 'Static IP'],
  ['parental', 'Parental'],
  ['limited', 'Limited'],
  ['blocked', 'Blocked']
];
const WIFI_BAND_ORDER: WifiBand[] = ['24', '5', '6'];

export const isWifiBand = (b: string): b is WifiBand => b === '24' || b === '5' || b === '6';

export interface LimitLookups {
  parentalByMac: Record<string, ParentalRule>;
  bwByMac: Record<string, BandwidthLimit>;
}

/** Rows passing the status tab (All, Online, Static IP, Parental, Limited, Blocked…). */
export function statusFilter<T extends FleetDeviceRow>(rows: T[], filter: DeviceFilter, lim: LimitLookups): T[] {
  return rows.filter((r) => {
    const mac = r.mac.toUpperCase();
    if (filter === 'online' && !r.online) return false;
    if (filter === 'offline' && r.online) return false;
    if (filter === 'static-ip' && !r.reservedIp) return false;
    if (filter === 'parental') {
      const p = lim.parentalByMac[mac];
      if (!p || p.mode === 'off') return false;
    }
    if (filter === 'limited') {
      const bw = lim.bwByMac[mac];
      if (!bw?.enabled || (!bw.downMbps && !bw.upMbps)) return false;
    }
    if (filter === 'blocked' && !r.blocked) return false;
    return true;
  });
}

/** Wi-Fi bands worth a filter pill: enabled radios plus bands an online device uses. */
export function applicableWifiBands(
  radios: Pick<WifiRadio, 'band' | 'disabled'>[],
  rows: FleetDeviceRow[]
): WifiBand[] {
  const present = new Set<WifiBand>();
  for (const r of radios) if (!r.disabled && isWifiBand(r.band)) present.add(r.band);
  for (const d of rows) if (d.online && isWifiBand(d.band)) present.add(d.band);
  return WIFI_BAND_ORDER.filter((b) => present.has(b));
}

export interface ConnOption {
  id: ConnFilter;
  label: string;
  count: number;
  dot?: string;
}

/** Connection pills: All, Wired, Wireless (only with 2+ bands), then one per band, with online counts. */
export function connOptions(statusRows: FleetDeviceRow[], bands: WifiBand[]): ConnOption[] {
  const online = statusRows.filter((r) => r.online);
  const opts: ConnOption[] = [
    { id: 'all', label: 'All', count: statusRows.length },
    { id: 'wired', label: 'Wired', count: online.filter((r) => r.band === 'wired').length, dot: bandStroke.wired }
  ];
  if (bands.length > 1) {
    opts.push({ id: 'wireless', label: 'Wireless', count: online.filter((r) => isWifiBand(r.band)).length });
  }
  for (const b of bands) {
    opts.push({
      id: b,
      label: bands.length === 1 ? `Wireless (${bandName[b]})` : bandName[b],
      count: online.filter((r) => r.band === b).length,
      dot: bandStroke[b]
    });
  }
  return opts;
}

export interface ApOption {
  id: string;
  label: string;
  count: number;
  cls?: string;
}

export interface ApContext {
  gatewayIp: string;
  selfLabel: string;
  meshRole: string;
  meshMode: string;
  controllerIp: string;
  controllerLabel: string;
  beacons: FleetBeaconNode[];
  nameOf: (ip: string, fallback: string) => string;
}

/** AP / Node pills: All, the Gateway this AP reports to (when it has clients), this router, each beacon. */
export function apOptions(statusRows: FleetDeviceRow[], ctx: ApContext): ApOption[] {
  const onlineAt = (ip: string) => statusRows.filter((r) => r.online && r.apIp === ip).length;
  const opts: ApOption[] = [{ id: 'all', label: 'All APs', count: statusRows.length }];
  if (ctx.controllerIp && ctx.controllerLabel && onlineAt(ctx.controllerIp) > 0) {
    opts.push({ id: ctx.controllerIp, label: ctx.controllerLabel, count: onlineAt(ctx.controllerIp), cls: 'node-gw' });
  }
  opts.push({
    id: ctx.gatewayIp,
    label: ctx.selfLabel,
    count: onlineAt(ctx.gatewayIp),
    cls: `node-${nodeKindOf(ctx.meshRole, ctx.meshMode)}`
  });
  for (const b of ctx.beacons) {
    opts.push({
      id: b.ip,
      label: ctx.nameOf(b.ip, b.name),
      count: onlineAt(b.ip),
      cls: `node-${nodeKindOf('agent', b.mode)}`
    });
  }
  return opts;
}

/** Pill toggle: 'all' clears the list, any other id is added or removed. */
export function togglePill<T extends string>(list: T[], id: T | 'all'): T[] {
  if (id === 'all') return [];
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

/** Drop selected pills that are no longer offered; the same array when nothing changes. */
export function keepOffered<T extends string>(selected: T[], offered: { id: string }[]): T[] {
  const valid = new Set(offered.filter((o) => o.id !== 'all').map((o) => o.id));
  const kept = selected.filter((id) => valid.has(id));
  return kept.length === selected.length ? selected : kept;
}

/** Rows passing the AP and connection pills and the search (name, IP, MAC or AP name). */
export function filterDevices<T extends FleetDeviceRow>(
  statusRows: T[],
  apFilters: string[],
  connFilters: Exclude<ConnFilter, 'all'>[],
  query: string
): T[] {
  const q = query.trim().toLowerCase();
  return statusRows.filter((r) => {
    if (apFilters.length && !apFilters.includes(r.apIp)) return false;
    if (connFilters.length) {
      if (!r.online) return false;
      const matches = connFilters.some((cf) => {
        if (cf === 'wired') return r.band === 'wired';
        if (cf === 'wireless') return isWifiBand(r.band);
        return r.band === cf;
      });
      if (!matches) return false;
    }
    if (!q) return true;
    return (
      r.name.toLowerCase().includes(q) ||
      r.ip.toLowerCase().includes(q) ||
      r.mac.toLowerCase().includes(q) ||
      r.apName.toLowerCase().includes(q)
    );
  });
}

/**
 * A poll must not wipe a static IP the user is typing: keep the old draft when it differs from the
 * saved address and the reservation did not change. A forced (post-save) reload takes fresh data.
 */
export function keepDraftIps(next: FleetDeviceRow[], prev: FleetDeviceRow[], force: boolean): FleetDeviceRow[] {
  if (force) return next;
  return next.map((row) => {
    const old = prev.find((p) => p.mac === row.mac);
    if (old && old.draftIp !== (old.reservedIp ?? old.ip) && old.reservedIp === row.reservedIp) {
      return { ...row, draftIp: old.draftIp };
    }
    return row;
  });
}
