// Wireless screen flows with injectable deps (tested in tests/wireless-view.test.ts): checks before
// Apply, the broadcast check after it, and the Gateway → Adopted AP sync after a kept change.
import { MeshNodes, callChecked } from './schemas';
import { assessWirelessRisk, getAssociatedCountsByIfname, getAssociatedMacsByIfname } from './mgmtGuard';
import { get } from 'svelte/store';
import { checkBeaconRadios, missedSyncs, syncAdoptedBeacons, readGatewayMainWifiProfile } from './meshSync';
import { toast } from './toast';
import { getExternalConflictWarning } from './uciTx';
import { apLimitProblem, loadWireless, waitForRadiosHealthy, type WifiRadio, type WifiSsid } from './wireless';
import { bandSsidProblem, countryChannelWarnings, riskSsids, ssidChangeWarnings, txpowerProblem } from './wirelessView';
import { tr } from './i18n';
import { moveSchedules, renamedNetworks } from './wifiSchedule';
import { mirrorToAdoptedAps } from './wifiScheduleMesh';

export const wirelessDeps = {
  moveSchedules,
  mirrorToAdoptedAps,
  getAssociatedCountsByIfname,
  getAssociatedMacsByIfname,
  getExternalConflictWarning,
  waitForRadiosHealthy,
  syncAdoptedBeacons,
  checkBeaconRadios,
  toast
};
export type WirelessDeps = typeof wirelessDeps;

/**
 * Before applying one band: an invalid SSID or transmit power stops it (`error`); otherwise the
 * management-path warnings (clients on an SSID being turned off, foreign pending edits) to confirm.
 */
export async function wirelessPreflight(
  r: WifiRadio,
  orig: WifiRadio | undefined,
  skipPrompt: boolean,
  /** Every band as saved, for what the change means on the others. */
  radios: WifiRadio[] = [],
  deps: Pick<WirelessDeps, 'getAssociatedMacsByIfname' | 'getExternalConflictWarning'> = wirelessDeps
): Promise<{ error: string; warnings: string[] }> {
  const more = r.ssids.filter((s) => !s.disabled).length > (orig?.ssids.filter((s) => !s.disabled).length ?? 0);
  const error = bandSsidProblem(r, orig) || txpowerProblem(r) || (more ? apLimitProblem(r) : '');
  if (error || skipPrompt) return { error, warnings: [] };
  const [macs, extWarn] = await Promise.all([
    deps.getAssociatedMacsByIfname(),
    deps.getExternalConflictWarning(['wireless'])
  ]);
  const risk = assessWirelessRisk({
    bandLabel: r.bandLabel,
    radioDisabled: r.disabled,
    prevRadioDisabled: Boolean(orig?.disabled),
    ssids: riskSsids(r, orig, Object.fromEntries(Object.entries(macs).map(([i, list]) => [i, list.length])))
  });
  return {
    error: '',
    warnings: [
      ...risk.warnings,
      ...ssidChangeWarnings(r, orig, radios, macs),
      ...countryChannelWarnings(r, orig, radios),
      ...(extWarn ? [extWarn] : [])
    ]
  };
}

/**
 * After a kept change: the quiet hours of a renamed network follow its new name (HW-99), here and on the Adopted APs.
 * Call it after the access points got the new name; the Wi-Fi change itself is saved whatever happens here.
 */
export async function followRenames(
  before: WifiRadio[],
  after: WifiRadio[],
  deps: Pick<WirelessDeps, 'moveSchedules' | 'mirrorToAdoptedAps' | 'toast'> = wirelessDeps
): Promise<void> {
  const nets = (list: WifiRadio[]) => list.flatMap((r) => r.ssids);
  const renamed = renamedNetworks(nets(before), nets(after));
  if (!renamed.size) return;
  try {
    if (!(await deps.moveSchedules(renamed))) return;
    await schedulesToAps(deps);
  } catch {
    deps.toast(notMoved(), 'error');
  }
}

async function schedulesToAps(deps: Pick<WirelessDeps, 'mirrorToAdoptedAps' | 'toast'>): Promise<void> {
  const aps = await deps.mirrorToAdoptedAps();
  if (aps.some((a) => !a.ok))
    deps.toast(
      tr('wirelessRun.schedulesNotOnAps', 'The Wi-Fi schedule follows the new name here, but not on every access point. Open Wi-Fi Schedule to update them.'),
      'warning'
    );
}

/**
 * After a kept change of one guest or IoT network: its quiet hours follow a new name; true when some did. Call it before
 * the access points are synced and hand the answer to `syncSharedNets`.
 */
export async function followRename(
  before: { ifaceId: string; ssid: string },
  deps: Pick<WirelessDeps, 'moveSchedules' | 'toast'> = wirelessDeps
): Promise<boolean> {
  try {
    const now = (await loadWireless()).flatMap((r) => r.ssids);
    return (await deps.moveSchedules(renamedNetworks([before], now))) > 0;
  } catch {
    deps.toast(notMoved(), 'error');
    return false;
  }
}
const notMoved = () =>
  tr('wirelessRun.scheduleNotMoved', 'The Wi-Fi schedule still has the old network name. Open Wi-Fi Schedule and add it again.');

/** What deleting the matching Wi-Fi networks costs right now, for the confirmation dialog (S-39). */
export async function deleteSsidWarnings(
  radios: WifiRadio[],
  goes: (s: WifiSsid) => boolean,
  deps: Pick<WirelessDeps, 'getAssociatedCountsByIfname' | 'getExternalConflictWarning'> = wirelessDeps
): Promise<string[]> {
  const [counts, foreign] = await Promise.all([
    deps.getAssociatedCountsByIfname(),
    deps.getExternalConflictWarning(['wireless'])
  ]);
  const all = radios.flatMap((r) => r.ssids.map((s) => ({ s, on: !r.disabled && !s.disabled })));
  const going = all.filter((x) => goes(x.s));
  const out: string[] = [];
  const n = going.reduce((sum, x) => sum + ((x.s.ifname && counts[x.s.ifname]) || 0), 0);
  if (n > 0) out.push(tr('wirelessRun.connectedNow', 'Connected to it now: {n}.', { n }));
  const reachesLan = (x: { s: WifiSsid; on: boolean }) => x.on && (x.s.network === 'lan' || !x.s.network);
  if (going.some(reachesLan) && !all.some((x) => !goes(x.s) && reachesLan(x))) {
    out.push(tr('wirelessRun.lastLanWifi', 'It is the last Wi-Fi network that reaches this router. Without a cable you cannot open Flux any more.'));
  }
  if (foreign) out.push(foreign);
  return out;
}

/** Report any radio on this router whose Wi-Fi networks did not come up after an apply. */
export function verifyBroadcast(
  radioIds: string[],
  deps: Pick<WirelessDeps, 'waitForRadiosHealthy' | 'toast'> = wirelessDeps
) {
  void deps.waitForRadiosHealthy(radioIds).then((warns) => {
    for (const w of warns) deps.toast(w, 'error');
  });
}

/**
 * After a kept change on the Guest or IoT page: syncs only when it changed something the access points have
 * (their revision is another one then), because a sync restarts their Wi-Fi.
 */
export async function syncSharedNets(
  /** Quiet hours moved to a new name (followRename). */
  schedulesMoved = false,
  deps: Pick<WirelessDeps, 'syncAdoptedBeacons' | 'checkBeaconRadios' | 'mirrorToAdoptedAps' | 'toast'> = wirelessDeps
): Promise<void> {
  try {
    const [gw, res] = await Promise.all([
      readGatewayMainWifiProfile(),
      callChecked(MeshNodes, 'flux.mesh', 'nodes', { refresh: false })
    ]);
    const behind = res.nodes.some(
      (n) => n.ip && !n.self && n.role !== 'controller' && n.mode !== 'monitor' && n.profile_rev !== gw.profileRev
    );
    if (gw.role !== 'controller') return;
    if (behind) await autoSyncGatewayMesh(deps);
    // An earlier sync may have taken the new name along before the quiet hours moved: they still have to go.
    else if (schedulesMoved) await schedulesToAps(deps);
  } catch {
    /* no mesh, or it did not answer: the Beacons page shows who is out of sync */
  }
}

/** Push the kept Wi-Fi to Adopted APs (Gateway only; silent without flux-mesh) and report the result. */
export async function autoSyncGatewayMesh(
  deps: Pick<WirelessDeps, 'syncAdoptedBeacons' | 'checkBeaconRadios' | 'toast'> = wirelessDeps
) {
  try {
    const res = await deps.syncAdoptedBeacons();
    if (res.attempted === 0) return;
    // "Synced" only means the Beacon accepted the profile; confirm its radios really broadcast.
    for (const ip of res.syncedIps) {
      void deps
        .checkBeaconRadios(ip)
        .then((warns) => {
          for (const w of warns) deps.toast(`Adopted AP ${ip}: ${w}`, 'error');
        })
        .catch(() => {});
    }
    if (res.outOfSyncIps.length > 0) {
      deps.toast(
        `${res.syncedIps.length}/${res.attempted} Adopted APs synced. ${res.outOfSyncIps.length} marked Out of sync (open Beacons to sync).${
          res.outOfSyncIps.some((ip) => get(missedSyncs).includes(ip))
            ? ` ${tr('wirelessRun.missedSync', 'One that did not answer is synced when it is back, while Flux stays open.')}`
            : ''
        }`,
        'info'
      );
    } else if (res.syncedIps.length > 0) {
      deps.toast(
        `Wi-Fi synced to ${res.syncedIps.length} Adopted AP${res.syncedIps.length === 1 ? '' : 's'}.`,
        'success'
      );
    }
  } catch {
    /* ignore when flux-mesh is not installed */
  }
}
