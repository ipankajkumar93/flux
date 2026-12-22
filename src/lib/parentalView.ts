// Parental Controls screen logic (U-R5k): which devices are listed, their order and search, and opening a
// device handed over by another screen. Pure helpers; drafts and checks are shared with the Device
// Inspector (deviceDrawer.ts).
import type { DeviceRow } from './devices';
import type { FleetDeviceRow } from './fleet';
import type { DeviceLimits, FleetControls } from './fleetControls';
import type { Client } from './net';
import type { ParentalTarget } from './stores';

export const toClient = (d: FleetDeviceRow): Client => ({
  id: d.mac,
  name: d.name,
  mac: d.mac,
  ip: d.ip || '—',
  kind: d.kind,
  band: d.band,
  signal: d.signal
});

/** Online devices plus every offline device that still has a limit on any router. */
export function mergeKnownClients(
  onlineList: Client[],
  all: FleetControls,
  devs: Record<string, DeviceRow | FleetDeviceRow>
): Client[] {
  const out = [...onlineList];
  const seen = new Set(out.map((c) => c.mac.toUpperCase()));
  for (const r of Object.values(all)) {
    for (const m of new Set([...Object.keys(r.blocks), ...Object.keys(r.parental), ...Object.keys(r.bw)])) {
      if (seen.has(m)) continue;
      seen.add(m);
      const d = devs[m];
      out.push({
        id: m,
        name: d?.name || r.bw[m]?.name || m,
        mac: m,
        ip: d?.ip || d?.reservedIp || r.bw[m]?.ip || 'offline',
        kind: d?.kind || 'd-generic',
        band: d?.band || '?',
        signal: d?.signal || 0
      });
    }
  }
  return out;
}

/** The listed device for a hand-over from another screen; an unknown one is added at the top. */
export function clientForTarget(target: ParentalTarget, clients: Client[]): { match: Client; clients: Client[] } {
  const mac = target.mac.toUpperCase();
  const found = clients.find((c) => c.mac.toUpperCase() === mac);
  if (found) return { match: found, clients };
  const match: Client = {
    id: mac,
    name: target.name || mac,
    mac,
    ip: target.ip || 'offline',
    kind: target.kind || 'd-generic',
    band: '?',
    signal: 0
  };
  return { match, clients: [match, ...clients] };
}

/** Blocked or paused first, then limited, then devices without limits. */
export function ruleRank(l: DeviceLimits | undefined): number {
  if (!l) return 2;
  if (l.blocked || l.parental?.paused) return 0;
  if (l.parental?.scheduled || (l.bw?.enabled && (l.bw.downMbps || l.bw.upMbps))) return 1;
  return 2;
}

export function sortClients(clients: Client[], mergedByMac: Record<string, DeviceLimits>): Client[] {
  return [...clients].sort(
    (a, b) =>
      ruleRank(mergedByMac[a.mac.toUpperCase()]) - ruleRank(mergedByMac[b.mac.toUpperCase()]) ||
      a.name.localeCompare(b.name)
  );
}

export function filterClients(clients: Client[], query: string): Client[] {
  const q = query.trim().toLowerCase();
  if (!q) return clients;
  return clients.filter(
    (c) => c.name.toLowerCase().includes(q) || c.ip.toLowerCase().includes(q) || c.mac.toLowerCase().includes(q)
  );
}

