// Access Point mode switches (U-R5o). Lockout path: every switch is checked before any router write,
// then applied and handed to the rollback confirm (90 s; 60 s for the routed repeater, which keeps
// this router's address) with the new address when it changes. Turning off DHCP and the firewall
// happens only after the user keeps the change (`ap_svc=off`), and its failures are shown (C-20).
// Router calls are injectable.
import {
  applyRouterMode,
  applyWiredAp,
  applyWirelessRepeater,
  applyWirelessWds,
  finalizeApServices,
  finalizeRouterServices,
  gatewayAnswers,
  revertRouterServices,
  servicesToEnable,
  wiredApAddressProblem,
  type ApState
} from './apMode';
import { tr } from './i18n';
import { apNewIp, validateStaticLan, type ApLanForm, type WirelessType } from './accessPointView';
import { startRollbackConfirm } from './confirm';
import type { ScanResult } from './repeater';
import { toast } from './toast';
import { isIpv4, isNetmask } from './validate';

export const accessPointDeps = {
  applyWiredAp,
  applyWirelessWds,
  applyWirelessRepeater,
  applyRouterMode,
  finalizeApServices,
  finalizeRouterServices,
  gatewayAnswers,
  revertRouterServices,
  startRollbackConfirm,
  toast
};
export type AccessPointDeps = typeof accessPointDeps;

/** Rollback window for a switch that can move this router's address. */
export const AP_ROLLBACK_SEC = 90;
/** The routed repeater keeps this router's address. */
export const REPEATER_ROLLBACK_SEC = 60;

const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message) || fallback;

function confirmBridged(
  label: string,
  st: ApState,
  f: ApLanForm,
  reload: () => Promise<void>,
  deps: AccessPointDeps,
  warnings: string[] = []
): void {
  const newIp = apNewIp(f.lanProto, f.lanIp, st.lanIp);
  const wantDisableSvc = f.disableServices;
  deps.startRollbackConfirm(label, {
    timeout: AP_ROLLBACK_SEC,
    ...(warnings.length ? { warnings } : {}),
    ...(newIp !== undefined ? { newIp } : {}),
    ...(wantDisableSvc ? { confirmQuery: { ap_svc: 'off' } } : {}),
    onKeep: () => {
      void deps.finalizeApServices(wantDisableSvc).then((w) => {
        w.forEach((m) => deps.toast(m, 'error'));
        return reload();
      });
    },
    onRevert: () => void reload()
  });
}

export async function submitWired(
  st: ApState,
  f: ApLanForm,
  reload: () => Promise<void>,
  deps: AccessPointDeps = accessPointDeps
): Promise<void> {
  const blocked = wiredApAddressProblem(f.lanProto);
  if (blocked) {
    deps.toast(blocked, 'error');
    return;
  }
  const bad = validateStaticLan(f);
  if (bad) {
    deps.toast(bad, 'error');
    return;
  }
  try {
    await deps.applyWiredAp({
      state: st,
      lanProto: f.lanProto,
      lanIp: f.lanIp,
      lanNetmask: f.lanNetmask,
      lanGateway: f.lanGateway,
      lanDns: f.lanDns,
      includeWanPort: f.includeWanPort,
      disableServices: f.disableServices,
      syncWifi: false,
      wifiSsid: '',
      wifiEncryption: 'sae-mixed',
      wifiKey: '',
      fastRoaming: false
    });
    confirmBridged('Wired Access Point mode', st, f, reload, deps);
  } catch (e) {
    deps.toast(errText(e, 'Could not apply Wired Access Point mode.'), 'error');
  }
}

/** A wrong password leaves a bridge that answers here but has no way to the main router. */
async function bridgeWarnings(st: ApState, f: ApLanForm, deps: AccessPointDeps): Promise<string[]> {
  const gw = f.lanGateway.trim();
  // At a new address this page cannot ask the router any more: the user looks for themselves.
  if (!gw || apNewIp(f.lanProto, f.lanIp, st.lanIp) !== undefined) {
    return [tr('ap.checkBridge', 'Before you keep this, check that the internet works. With a wrong Wi-Fi password this router has no way to the main router.')];
  }
  if (await deps.gatewayAnswers(gw)) return [];
  return [tr('ap.noBridgeLink', 'The main router ({gw}) does not answer over Wi-Fi. The password may be wrong, or it does not support WDS. Choose Revert to restore the previous settings.', { gw })];
}

export async function submitWireless(
  st: ApState,
  chosen: ScanResult,
  uplinkKey: string,
  wirelessType: WirelessType,
  f: ApLanForm,
  reload: () => Promise<void>,
  deps: AccessPointDeps = accessPointDeps
): Promise<void> {
  try {
    if (wirelessType === 'wds') {
      const bad = wiredApAddressProblem(f.lanProto) || validateStaticLan(f);
      if (bad) {
        deps.toast(bad, 'error');
        return;
      }
      await deps.applyWirelessWds({
        state: st,
        uplink: chosen,
        uplinkKey,
        lanProto: f.lanProto,
        lanIp: f.lanIp,
        lanNetmask: f.lanNetmask,
        lanGateway: f.lanGateway,
        lanDns: f.lanDns,
        disableServices: f.disableServices
      });
      confirmBridged(`Wireless WDS Bridge to ${chosen.ssid}`, st, f, reload, deps, await bridgeWarnings(st, f, deps));
    } else {
      const warnings = await deps.applyWirelessRepeater(chosen, uplinkKey);
      deps.startRollbackConfirm(`Wireless Repeater to ${chosen.ssid}`, {
        timeout: REPEATER_ROLLBACK_SEC,
        ...(warnings.length ? { warnings } : {}),
        onKeep: () => void reload(),
        onRevert: () => void reload()
      });
    }
  } catch (e) {
    deps.toast(errText(e, 'Could not apply Wireless AP / Repeater mode.'), 'error');
  }
}

export async function submitRouter(
  st: ApState,
  restoreIp: string,
  restoreMask: string,
  reload: () => Promise<void>,
  deps: AccessPointDeps = accessPointDeps
): Promise<void> {
  if (!isIpv4(restoreIp) || !isNetmask(restoreMask)) {
    deps.toast('Enter a valid router address and subnet mask.', 'error');
    return;
  }
  try {
    const { warnings, prior } = await deps.applyRouterMode(st, restoreIp, restoreMask);
    warnings.forEach((m) => deps.toast(m, 'error'));
    const newIp = restoreIp.trim() !== st.lanIp ? restoreIp.trim() : undefined;
    // HW-54: boot state changes only on Keep (rpcd's rollback restores UCI, not `rc enable`).
    // On a new address only the new page can Keep, so it gets the list in the hand-off (Shell).
    const enable = servicesToEnable(prior);
    deps.startRollbackConfirm('Gateway mode', {
      timeout: AP_ROLLBACK_SEC,
      ...(newIp !== undefined ? { newIp } : {}),
      ...(enable.length ? { confirmQuery: { gw_svc: enable.join(',') } } : {}),
      ...(enable.length
        ? {
            warnings: [
              tr(
                'ap.gwSvcOnKeep',
                'DHCP and the firewall run now; they start at every boot only after you keep this change.'
              )
            ]
          }
        : {}),
      onKeep: () => {
        void deps.finalizeRouterServices(enable).then((w) => {
          w.forEach((m) => deps.toast(m, 'error'));
          return reload();
        });
      },
      onRevert: () => {
        void deps.revertRouterServices(st, prior).then((w) => {
          w.forEach((m) => deps.toast(m, 'warning'));
          return reload();
        });
      }
    });
  } catch (e) {
    deps.toast(errText(e, 'Could not restore Gateway mode.'), 'error');
  }
}
