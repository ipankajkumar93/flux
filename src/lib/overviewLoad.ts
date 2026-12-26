// Overview (NetworkMap) data loading: the first load, the 5 s light poll and the manual Refresh read the
// same sources with different fallbacks. Dependencies are injectable for tests.
import {
  getBoard,
  getClients,
  getHardwareTelemetry,
  getSysInfo,
  getWan,
  type BoardInfo,
  type HardwareTelemetry,
  type SysInfo,
  type WanStatus
} from './net';
import type { Client } from './clients';
import { loadWireless, type WifiRadio } from './wireless';
import { loadDnsAndRecords, type DnsCfg } from './lan';
import { loadLimitMaps, type LimitMaps } from './fleetControls';
import { normEvent, normSpeed, type SpeedTestResult, type WanEvent } from './monitor';
import { MonitorStatus, callChecked } from './schemas';
import { collectFleetSnapshot, type FleetSnapshot } from './fleet';
import { EMPTY_TELEMETRY } from './overview';
import { sharedReads } from './sharedReads';
import { POLL_MS } from './defaults';
import type { UbusClient } from './ubus';

/** What one load read. `null` members mean "keep what the page has". */
export interface OverviewData {
  board: BoardInfo | null;
  sys: SysInfo;
  wan: WanStatus;
  clients: Client[];
  radios: WifiRadio[] | null;
  hw: HardwareTelemetry;
  dnsCfg: DnsCfg | null;
  limits: LimitMaps | null;
  fleet: FleetSnapshot | null;
  monitor: { events: WanEvent[]; latestSpeedTest: SpeedTestResult | null } | null;
}

/** Last good values, used as fallbacks when a source fails. */
export interface OverviewPrev {
  board: BoardInfo | null;
  hw: HardwareTelemetry;
  radios: WifiRadio[];
  fleet: FleetSnapshot | null;
}

/**
 * initial: first load; board, system, WAN and clients must answer (else the page shows its error).
 * poll: background refresh; board and every node only on a full node scan, last good values on error.
 * manual: Refresh button; everything incl. every node.
 */
export type OverviewLoadKind = 'initial' | 'poll' | 'manual';

export const overviewDeps = {
  getBoard,
  getSysInfo,
  getWan,
  getClients,
  getHardwareTelemetry,
  loadWireless,
  loadDnsAndRecords,
  loadLimitMaps,
  monitorStatus: (client?: UbusClient) => callChecked(MonitorStatus, 'flux.monitor', 'status', {}, { retries: 0 }, client),
  collectFleetSnapshot
};

/** Limits from every router (a Monitored AP keeps those for devices it routes); null (keep last good) on error. */
export function loadLimitsFor(fleet: FleetSnapshot | null, deps = overviewDeps, client?: UbusClient): Promise<LimitMaps | null> {
  return deps.loadLimitMaps(fleet?.gatewayIp ?? '', fleet?.beacons ?? [], client).catch(() => null);
}

export async function fetchOverview(
  kind: OverviewLoadKind,
  prev: OverviewPrev,
  fullNodeScan = false,
  deps = overviewDeps
): Promise<OverviewData> {
  const initial = kind === 'initial';
  const refreshNodes = kind === 'manual' || fullNodeScan;
  // Every source below reads through this one, so the router answers each question once per refresh.
  const client = sharedReads();
  const [board, sys, wan, clients, radios, hw, dns, limits, mon, fleet] = await Promise.all([
    initial ? deps.getBoard(client) : refreshNodes ? deps.getBoard(client).catch(() => prev.board) : Promise.resolve(prev.board),
    deps.getSysInfo(client),
    deps.getWan(client),
    deps.getClients(client),
    initial
      ? deps.loadWireless(client).catch((): WifiRadio[] => [])
      : kind === 'manual'
        ? deps.loadWireless(client).catch(() => prev.radios)
        : Promise.resolve(null),
    deps.getHardwareTelemetry(client).catch(() => (initial ? EMPTY_TELEMETRY : prev.hw)),
    deps.loadDnsAndRecords(client).catch(() => null),
    loadLimitsFor(prev.fleet, deps, client),
    initial ? deps.monitorStatus(client).catch(() => null) : Promise.resolve(null),
    (initial
      ? deps.collectFleetSnapshot({ client })
      : deps.collectFleetSnapshot({ client, refreshNodes, ...(kind === 'poll' ? { beaconMaxAgeMs: POLL_MS.beaconAnswer } : {}) })
    ).catch(() =>
      kind === 'poll' ? prev.fleet : null
    )
  ]);
  const monitor = mon?.available
    ? {
        events: mon.events.map(normEvent).filter((x): x is WanEvent => x !== null),
        latestSpeedTest: mon.results.length ? normSpeed(mon.results[0]) : null
      }
    : null;
  return { board, sys, wan, clients, radios, hw, dnsCfg: dns?.dns ?? null, limits, fleet, monitor };
}
