// Parental Controls screen logic (U-R5k): which devices are listed, their order and search, and opening a
// device handed over by another screen; drafts and checks are shared with the Device
// Inspector (deviceDrawer.ts).
import type { DeviceRow } from './devices';
import { collectFleetSnapshot, type FleetBeaconNode, type FleetDeviceRow } from './fleet';
import { loadFleetControls, type DeviceLimits, type FleetControls } from './fleetControls';
import type { Client } from './net';
import { sharedReads } from './sharedReads';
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

/** Where each part of the page is kept (the "Where to verify in LuCI" table). */
export const PARENTAL_LUCI_ROWS = [
  {
    what: 'Pause/resume/block internet & blocked days/hours schedules per device MAC (rules named "Parental…" / "Block:")',
    luci: 'Network → Firewall → Traffic Rules',
    config: '/etc/config/firewall'
  },
  {
    what: 'People groups, timed pause, and bedtime schedules (table inet flux forward hook, priority filter - 1)',
    luci: 'Status → Firewall (inet flux chain forward)',
    config: '/etc/config/flux · /etc/config/firewall (flux_fw)'
  },
  {
    what: 'Per-device Download / Upload Mbps bandwidth limits (nftables fw4 include)',
    luci: 'Status → Firewall (inet flux chain forward)',
    config: '/etc/config/flux · /etc/config/firewall (flux_fw)'
  },
  {
    what: 'Devices on a Monitored AP that runs its own network: the same rules, kept on that AP',
    luci: "That AP's LuCI → Network → Firewall → Traffic Rules",
    config: '/etc/config/firewall on that AP'
  }
];

/** Everything the page reads, by MAC in upper case. */
export interface ParentalData {
  selfIp: string;
  controls: FleetControls;
  devByMac: Record<string, FleetDeviceRow>;
  apByMac: Record<string, string>;
  apIpByMac: Record<string, string>;
  beacons: FleetBeaconNode[];
  self: { ip?: string; role?: string; mode?: string; controllerIp?: string };
}

export const EMPTY_PARENTAL_DATA: ParentalData = {
  selfIp: '',
  controls: {},
  devByMac: {},
  apByMac: {},
  apIpByMac: {},
  beacons: [],
  self: {}
};

/** Devices and every router's limits; throws when this router's devices or limits are unreadable. */
export async function loadParentalData(): Promise<{ data: ParentalData; clients: Client[] }> {
  const reads = sharedReads();
  const snap = await collectFleetSnapshot({ client: reads });
  const controls = await loadFleetControls(snap.gatewayIp, snap.beacons, reads);
  const byMac = <T>(pick: (d: FleetDeviceRow) => T) =>
    Object.fromEntries(snap.devices.map((d) => [d.mac.toUpperCase(), pick(d)]));
  const devByMac = byMac((d) => d);
  return {
    data: {
      selfIp: snap.gatewayIp,
      controls,
      devByMac,
      apByMac: byMac((d) => d.apName),
      apIpByMac: byMac((d) => d.apIp),
      beacons: snap.beacons,
      self: { ip: snap.gatewayIp, role: snap.meshRole, mode: snap.meshMode, controllerIp: snap.controllerIp }
    },
    clients: mergeKnownClients(snap.devices.filter((d) => d.online).map(toClient), controls, devByMac)
  };
}
