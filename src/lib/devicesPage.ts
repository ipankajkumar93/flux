/** Devices screen: reading the device list, and the last good list for an instant revisit. */
import { OPENWRT_LAN_IP } from './defaults';
import { keepDraftIps, type LimitLookups } from './devicesView';
import { collectFleetSnapshot, type FleetSnapshot } from './fleet';
import { limitMaps, loadFleetControls, withNodeReservations, type FleetControls } from './fleetControls';
import { sharedReads } from './sharedReads';
import { registerLogoutHook } from './ubus';
import { loadWireless, type WifiRadio } from './wireless';
import type { FleetDeviceRow } from './fleet';

type FromSnapshot = Pick<
  FleetSnapshot,
  | 'beacons'
  | 'gatewayIp'
  | 'selfLabel'
  | 'meshRole'
  | 'meshMode'
  | 'controllerIp'
  | 'controllerLabel'
  | 'unauthenticatedIps'
>;
export interface DevicesData extends FromSnapshot {
  /** When it was read (ms epoch); 0 = never. */
  at: number;
  rows: FleetDeviceRow[];
  radios: WifiRadio[];
  limits: LimitLookups;
}

export const EMPTY_DEVICES: DevicesData = {
  at: 0,
  rows: [],
  beacons: [],
  gatewayIp: OPENWRT_LAN_IP,
  selfLabel: 'Gateway',
  meshRole: 'standalone',
  meshMode: '',
  controllerIp: '',
  controllerLabel: '',
  unauthenticatedIps: [],
  radios: [],
  limits: { parentalByMac: {}, bwByMac: {} }
};

/** Every router's devices, radios and limits. Unreadable limits keep the ones known before. */
export async function readDevices(known: FleetControls): Promise<{ data: DevicesData; controls: FleetControls }> {
  const reads = sharedReads();
  const [snap, radios] = await Promise.all([
    collectFleetSnapshot({ client: reads }),
    loadWireless(reads).catch(() => [] as WifiRadio[])
  ]);
  // Limits live on whichever router forwards each device (lib/controlPlacement.ts): read them all.
  const controls = await loadFleetControls(snap.gatewayIp, snap.beacons, reads).catch(() => known);
  const maps = limitMaps(controls);
  // Devices a Monitored AP routes take their static IP + name from that AP's DHCP.
  const rows = withNodeReservations(snap.devices, controls, snap.gatewayIp).map((d) => ({
    ...d,
    blocked: Boolean(maps.blockedByMac[d.mac.toUpperCase()])
  }));
  const { beacons, gatewayIp, selfLabel, meshRole, meshMode, controllerIp, controllerLabel, unauthenticatedIps } = snap;
  return {
    controls,
    data: {
      at: Date.now(),
      rows,
      beacons,
      gatewayIp,
      selfLabel,
      meshRole,
      meshMode,
      controllerIp,
      controllerLabel,
      unauthenticatedIps,
      radios,
      limits: { parentalByMac: maps.parentalByMac, bwByMac: maps.bwByMac }
    }
  };
}

/** Static-IP drafts the user is typing survive a poll; after a save (`force`) the router's values win. */
export const mergeDevices = (fresh: DevicesData, shown: FleetDeviceRow[], force: boolean): DevicesData => ({
  ...fresh,
  rows: keepDraftIps(fresh.rows, shown, force)
});

// Last good device list for this tab session: a revisit renders it instantly and refreshes in the background.
// Cleared on logout; ignored when older than 5 minutes.
const SNAPSHOT_MAX_AGE_MS = 5 * 60_000;
let lastGood: DevicesData | null = null;
registerLogoutHook(() => {
  lastGood = null;
});
export function rememberDevices(data: DevicesData): void {
  lastGood = data;
}
export function recallDevices(now = Date.now()): DevicesData | null {
  return lastGood && now - lastGood.at < SNAPSHOT_MAX_AGE_MS ? lastGood : null;
}
