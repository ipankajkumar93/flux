// Wireless screen flows with injectable deps (tested in tests/wireless-view.test.ts): checks before
// Apply, the broadcast check after it, and the Gateway → Adopted AP sync after a kept change.
import { assessWirelessRisk, getAssociatedCountsByIfname } from './mgmtGuard';
import { checkBeaconRadios, syncAdoptedBeacons } from './meshSync';
import { toast } from './toast';
import { getExternalConflictWarning } from './uciTx';
import { waitForRadiosHealthy, type WifiRadio } from './wireless';
import { bandSsidProblem, riskSsids, txpowerProblem } from './wirelessView';

export const wirelessDeps = {
  getAssociatedCountsByIfname,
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
  deps: Pick<WirelessDeps, 'getAssociatedCountsByIfname' | 'getExternalConflictWarning'> = wirelessDeps
): Promise<{ error: string; warnings: string[] }> {
  const error = bandSsidProblem(r, orig) || txpowerProblem(r);
  if (error || skipPrompt) return { error, warnings: [] };
  const [counts, extWarn] = await Promise.all([
    deps.getAssociatedCountsByIfname(),
    deps.getExternalConflictWarning(['wireless'])
  ]);
  const risk = assessWirelessRisk({
    bandLabel: r.bandLabel,
    radioDisabled: r.disabled,
    prevRadioDisabled: Boolean(orig?.disabled),
    ssids: riskSsids(r, orig, counts)
  });
  return { error: '', warnings: [...risk.warnings, ...(extWarn ? [extWarn] : [])] };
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
        `${res.syncedIps.length}/${res.attempted} Adopted APs synced. ${res.outOfSyncIps.length} marked Out of sync (open Beacons to sync).`,
        'info'
      );
    } else if (res.syncedIps.length > 0) {
      deps.toast(
        `Main Wi-Fi synced to ${res.syncedIps.length} Adopted AP${res.syncedIps.length === 1 ? '' : 's'}.`,
        'success'
      );
    }
  } catch {
    /* ignore when flux-mesh is not installed */
  }
}
