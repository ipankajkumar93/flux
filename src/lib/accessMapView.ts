// Access Map screen helpers (U-TD9b): labels, sentences and the purpose store. Pure except the
// localStorage read/write, which tolerates missing or tampered data.
import { tr } from './i18n';
import {
  INTERNET,
  PURPOSES,
  ROUTER,
  pathBetween,
  type AccessMap,
  type AccessPath,
  type Mismatch,
  type Purpose
} from './accessMap';

/** Purposes stay in this browser until the write side (U-TD9c) stores them on the router. */
export const PURPOSE_STORAGE_KEY = 'flux-zone-purpose';
const ZONE_NAME = /^[A-Za-z0-9_-]{1,32}$/;

export function loadPurposes(
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage
): Record<string, Purpose> {
  const out: Record<string, Purpose> = {};
  let raw: unknown;
  try {
    raw = JSON.parse(storage?.getItem(PURPOSE_STORAGE_KEY) ?? '{}');
  } catch {
    return out;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [zone, p] of Object.entries(raw)) {
    if (ZONE_NAME.test(zone) && (PURPOSES as readonly unknown[]).includes(p)) out[zone] = p as Purpose;
  }
  return out;
}

export function savePurposes(
  purposes: Record<string, Purpose | undefined>,
  storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage
): void {
  const clean: Record<string, Purpose> = {};
  for (const [zone, p] of Object.entries(purposes)) if (p && ZONE_NAME.test(zone)) clean[zone] = p;
  try {
    storage?.setItem(PURPOSE_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Storage full or blocked (private mode): purposes then last for this visit only.
  }
}

export function purposeLabel(p: Purpose): string {
  switch (p) {
    case 'trusted':
      return tr('accessmap.purposeTrusted', 'Trusted (my devices)');
    case 'guests':
      return tr('accessmap.purposeGuests', 'Guests');
    case 'smart-home':
      return tr('accessmap.purposeSmartHome', 'Smart home');
    case 'kids':
      return tr('accessmap.purposeKids', 'Kids');
    case 'servers':
      return tr('accessmap.purposeServers', 'Servers');
  }
}

export function endpointLabel(id: string): string {
  if (id === ROUTER) return tr('accessmap.theRouter', 'This router');
  if (id === INTERNET) return tr('accessmap.theInternet', 'The internet');
  return id;
}

/** Why the path has its overall outcome, in one short sentence. */
export function becauseText(p: AccessPath): string {
  switch (p.because) {
    case 'forwarding':
      return tr('accessmap.becauseForwarding', 'Allowed by a zone forwarding.');
    case 'default-policy':
      return p.allowed
        ? tr('accessmap.becauseDefaultAllow', 'The firewall’s default lets it through.')
        : tr('accessmap.becauseDefaultBlock', 'No forwarding allows it, so the firewall’s default blocks it.');
    case 'zone-input':
      return p.allowed
        ? tr('accessmap.becauseInputAllow', 'The zone may open connections to the router.')
        : tr('accessmap.becauseInputBlock', 'The zone may not open connections to the router.');
    case 'zone-forward':
      return p.allowed
        ? tr('accessmap.becauseInsideAllow', 'Networks in this zone may reach each other.')
        : tr('accessmap.becauseInsideBlock', 'Networks in this zone are kept apart.');
    case 'rule':
      return tr('accessmap.becauseRule', 'Decided by the rule “{name}”.', { name: p.ref ?? '' });
    case 'no-wan':
      return tr('accessmap.becauseNoWan', 'No internet zone is set up.');
  }
}

/** What the user sees as the outcome: fully allowed, blocked, or partly (exceptions open/close some traffic). */
export type Outcome = 'allowed' | 'blocked' | 'partly';
export function outcome(p: AccessPath): Outcome {
  if (!p.exceptions.length) return p.allowed ? 'allowed' : 'blocked';
  return 'partly';
}

export function outcomeLabel(o: Outcome): string {
  if (o === 'allowed') return tr('accessmap.allowed', 'Allowed');
  if (o === 'blocked') return tr('accessmap.blocked', 'Blocked');
  return tr('accessmap.partly', 'Partly');
}

export function mismatchText(m: Mismatch): string {
  switch (m.code) {
    case 'open-from-internet':
      return tr('accessmap.mmOpen', 'Anyone on the internet can reach every device in {zone}.', { zone: m.zone });
    case 'forwards-in':
      return tr('accessmap.mmForwardsIn', 'Port forwards or firewall rules let some internet traffic into the guest network {zone}.', { zone: m.zone });
    case 'no-internet':
      return tr('accessmap.mmNoInternet', '{zone} has no internet access.', { zone: m.zone });
    case 'reaches-other':
      return tr('accessmap.mmReachesOther', '{zone} can reach {other}.', { zone: m.zone, other: m.other ?? '' });
    case 'reaches-router':
      return tr(
        'accessmap.mmReachesRouter',
        '{zone} can open the router’s settings pages and other services, not only DHCP and DNS.',
        { zone: m.zone }
      );
    case 'no-isolation':
      return tr(
        'accessmap.mmNoIsolation',
        'Devices on the Wi-Fi network “{ssid}” can see each other (client isolation is off).',
        { ssid: m.other ?? '' }
      );
  }
}

// ---- overview grid (U-TD9ui) ----------------------------------------------------------------------
export interface MatrixCell {
  from: string;
  to: string;
  /** undefined: no such path (a zone with one network to itself, the internet to itself). */
  path: AccessPath | undefined;
}
export interface AccessMatrix {
  cols: string[];
  rows: { from: string; cells: MatrixCell[] }[];
}

/** Zones (in firewall order), then the router and the internet as destinations; the internet also as a source. */
export function accessMatrix(map: AccessMap): AccessMatrix {
  const zones = map.zones.map((z) => z.name);
  const cols = [...zones, ROUTER, INTERNET];
  const rows = [...zones, INTERNET].map((from) => ({
    from,
    cells: cols.map((to) => ({
      from,
      to,
      path: from === INTERNET && to === INTERNET ? undefined : pathBetween(map, from, to)
    }))
  }));
  return { cols, rows };
}

export const OUTCOME_CHIP: Record<Outcome, string> = { allowed: 'st-ok', blocked: 'st-paused', partly: 'st-sched' };
export const OUTCOME_ICON: Record<Outcome, string> = { allowed: 'i-check', blocked: 'i-x', partly: 'i-info' };

export function endpointIcon(id: string): string {
  if (id === INTERNET) return 'i-wan';
  if (id === ROUTER) return 'i-flux';
  return 'i-lan';
}

/** Accessible name of a grid cell, e.g. "guest to lan: Blocked". */
export function cellLabel(c: MatrixCell): string {
  const res = c.path ? outcomeLabel(outcome(c.path)) : tr('accessmap.notApplicable', 'not applicable');
  return tr('accessmap.cellLabel', '{from} to {to}: {result}', {
    from: endpointLabel(c.from),
    to: endpointLabel(c.to),
    result: res
  });
}

export function exceptionsLabel(n: number): string {
  return n === 1 ? tr('accessmap.oneException', '1 exception') : tr('accessmap.nExceptions', '{n} exceptions', { n });
}
