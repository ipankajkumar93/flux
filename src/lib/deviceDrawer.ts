// Device Inspector drawer logic (U-R5i): the row shown for a MAC, and the bandwidth / parental drafts with
// their checks. Pure helpers; the drawer keeps the router calls.
import type { DeviceRow } from './devices';
import type { FleetDeviceRow, FleetSnapshot } from './fleet';
import { offlineReservationRow, withNodeReservations, type FleetControls } from './fleetControls';
import type { BandwidthLimit } from './bandwidth';
import { validateBandwidthRate } from './bandwidth';
import { t, tr } from './i18n';
import { WEEKDAYS, type ParentalRule } from './parental';
import { isIpv4 } from './validate';

export const DAY_PILLS = [
  { id: 'Sun', label: 'Su' },
  { id: 'Mon', label: 'Mo' },
  { id: 'Tue', label: 'Tu' },
  { id: 'Wed', label: 'We' },
  { id: 'Thu', label: 'Th' },
  { id: 'Fri', label: 'Fr' },
  { id: 'Sat', label: 'Sa' }
] as const;

/**
 * The row the drawer shows for `normMac` (upper case): the fleet row with the local name and reservation,
 * else the local row, else an offline reservation held by a Monitored AP; then that AP's own reservation.
 */
export function drawerRow(
  normMac: string,
  snap: FleetSnapshot | null,
  list: DeviceRow[],
  controls: FleetControls,
  gatewayIp: string
): FleetDeviceRow | null {
  const fleetRow = snap?.devices.find((d) => d.mac.toUpperCase() === normMac) ?? null;
  const baseRow = list.find((d) => d.mac.toUpperCase() === normMac) ?? null;
  let row: FleetDeviceRow | null;
  if (fleetRow) {
    row = {
      ...fleetRow,
      name: baseRow?.name || fleetRow.name,
      reservedIp: baseRow?.reservedIp ?? fleetRow.reservedIp,
      reserveId: baseRow?.reserveId ?? fleetRow.reserveId
    };
  } else if (baseRow) {
    row = {
      ...baseRow,
      apIp: baseRow.online ? snap?.gatewayIp || '' : 'offline',
      apName: baseRow.online ? snap?.selfLabel || 'Router' : 'Offline',
      vlanId: '—',
      portLabel: '',
      linkSpeedMbps: null,
      downMbps: null,
      upMbps: null,
      rxBytes: null,
      txBytes: null,
      controlAt: { kind: 'self' }
    };
  } else {
    // Known only from a Monitored AP's reservation (offline): show and edit it there.
    const res = Object.values(controls).find((r) => r.owner !== gatewayIp && r.reservations?.[normMac]);
    const held = res?.reservations[normMac];
    row = res && held ? offlineReservationRow(held, res.owner) : null;
  }
  // A device a Monitored AP routes takes its static IP + name from that AP's DHCP.
  return row ? (withNodeReservations([row], controls, gatewayIp)[0] ?? null) : null;
}

/** Static reservations are IPv4 (dhcp host ip); an IPv6-only device starts with an empty field. */
export function initialDraftIp(row: { reservedIp: string | null; ip: string }): string {
  return row.reservedIp || (isIpv4(row.ip) ? row.ip : '');
}

export interface BwDraft {
  enabled: boolean;
  down: string | number | null;
  up: string | number | null;
}
export function bwDraftFrom(rule: BandwidthLimit | null): BwDraft {
  return {
    enabled: rule ? rule.enabled : false,
    down: rule?.downMbps != null ? String(rule.downMbps) : '',
    up: rule?.upMbps != null ? String(rule.upMbps) : ''
  };
}
/** Comparable form of a draft (typed numbers and strings compare equal). */
export function bwKey(d: BwDraft): string {
  return JSON.stringify({ bwEnabled: d.enabled, bwDown: String(d.down ?? '').trim(), bwUp: String(d.up ?? '').trim() });
}

export type BwLimitInput = Omit<BandwidthLimit, 'id'>;
export type BwCheck = { ok: true; limit: BwLimitInput } | { ok: false; error: string };

/** The limit to save for `targetIp`, or why it cannot be saved (a download limit needs an IPv4 target). */
export function bwLimitCheck(
  d: BwDraft,
  dev: { mac: string; name: string },
  targetIp: string,
  noIpError: string
): BwCheck {
  const dRes = validateBandwidthRate(d.down, 'Download');
  if (!dRes.ok) return { ok: false, error: dRes.error };
  const uRes = validateBandwidthRate(d.up, 'Upload');
  if (!uRes.ok) return { ok: false, error: uRes.error };
  if (d.enabled && dRes.value == null && uRes.value == null) {
    return { ok: false, error: 'Enter a Download or Upload Mbps limit, or turn off Bandwidth limit.' };
  }
  if (d.enabled && dRes.value != null && !isIpv4(targetIp)) return { ok: false, error: noIpError };
  return {
    ok: true,
    limit: { mac: dev.mac, ip: targetIp, name: dev.name, enabled: d.enabled, downMbps: dRes.value, upMbps: uRes.value }
  };
}

/** Device Inspector: a download limit is keyed on the static reservation only (C-66). */
export function bwSaveCheck(d: BwDraft, row: { mac: string; name: string; reservedIp: string | null }): BwCheck {
  // Keyed on the static reservation only: a DHCP lease can move to another device (C-66).
  const targetIp = (row.reservedIp || '').trim();
  return bwLimitCheck(
    d,
    row,
    targetIp,
    t(
      'devices.bw.needReservation',
      {},
      'A download limit needs a static IP reservation for this device. Reserve its IP address first.'
    )
  );
}

export interface ParentalDraft {
  enabled: boolean;
  days: string[];
  from: string;
  to: string;
}
export function parentalDraftFrom(rule: ParentalRule | null): ParentalDraft {
  return {
    enabled: Boolean(rule?.scheduled),
    days: rule?.scheduled && rule.days.length ? [...rule.days] : [...WEEKDAYS],
    from: rule?.scheduled ? rule.from : '21:00',
    to: rule?.scheduled ? rule.to : '07:00'
  };
}
export function parentalKey(d: ParentalDraft): string {
  return JSON.stringify({
    pSchedEnabled: d.enabled,
    pDays: WEEKDAYS.filter((x) => d.days.includes(x)),
    pFrom: d.from,
    pTo: d.to
  });
}
export function toggleDay(days: string[], id: string): string[] {
  return days.includes(id) ? days.filter((d) => d !== id) : [...days, id];
}

/** What saving the parental draft does: schedule, turn the saved schedule off, nothing, or why not. */
export type ParentalPlan =
  | { kind: 'schedule'; days: string[]; from: string; to: string }
  | { kind: 'clear'; ids: string[] }
  | { kind: 'none' }
  | { kind: 'error'; error: string };
export function parentalPlan(
  d: ParentalDraft,
  rule: ParentalRule | null
): ParentalPlan {
  if (d.enabled) {
    if (!d.days.length) return { kind: 'error', error: 'Select at least one day.' };
    if (!d.from || !d.to || d.from === d.to) return { kind: 'error', error: tr('deviceDrawer.startAndEndMustDiffer', 'The start and end times must be set and different.') };
    return { kind: 'schedule', days: WEEKDAYS.filter((x) => d.days.includes(x)), from: d.from, to: d.to };
  }
  if (rule?.scheduleIds?.length && rule.scheduled) return { kind: 'clear', ids: rule.scheduleIds };
  return { kind: 'none' };
}
