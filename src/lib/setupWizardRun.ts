// Setup Wizard finish (U-R5w). Stages every step, then applies ONCE with rollback and asks for one
// Keep. Separate applies per step cannot work: rpcd allows a single pending rollback, so the Wi-Fi
// apply was refused after the WAN one. Re-running the wizard with unchanged settings is "nothing to
// change", not an error. Router calls are injectable.
import { startRollbackConfirm } from './confirm';
import { go } from './stores';
import { loadSystem, setPassword, stageSystem } from './system';
import { failText, toast } from './toast';
import { UbusError, uciApplyRollback, uciRevert } from './ubus';
import type { WizardScope } from './setupWizardView';
import type { WanCfg } from './wan';
import { stageWan } from './wan';
import { stagePrimarySsidAcrossRadios, stageRadiosCountry, stageRadiosOn, type WifiRadio } from './wireless';
import { autoSyncGatewayMesh, verifyBroadcast } from './wirelessRun';

export const setupWizardDeps = {
  loadSystem,
  stageSystem,
  stageWan,
  stagePrimarySsidAcrossRadios,
  stageRadiosCountry,
  stageRadiosOn,
  verifyBroadcast: (radioIds: string[]): void => verifyBroadcast(radioIds),
  uciApplyRollback,
  uciRevert,
  setPassword,
  startRollbackConfirm,
  // HW-19: the shared push + report ("… marked Out of sync (open Beacons to sync)"), not a silent sync.
  syncAdoptedBeacons: (): Promise<void> => autoSyncGatewayMesh(),
  go,
  toast
};
export type SetupWizardDeps = typeof setupWizardDeps;

export interface WizardChoices {
  hostname: string;
  zonename: string;
  timezone: string;
  wan: WanCfg;
  radios: WifiRadio[];
  selected: WifiRadio[];
  ssid: string;
  wifiEnc: string;
  wifiKey: string;
  country: string;
  newPass: string;
  /** What this router's mode lets the wizard set (HW-16); absent = everything (a router). */
  scope?: WizardScope;
  /** Wi-Fi was off and the user chose to turn it on: the selected radios and their main network. */
  turnOn?: boolean;
}

export async function finishWizardRun(c: WizardChoices, deps: SetupWizardDeps = setupWizardDeps): Promise<void> {
  try {
    const sys = await deps.loadSystem();
    try {
      await deps.stageSystem({
        ...sys,
        hostname: c.hostname.trim() || 'OpenWrt',
        zonename: c.zonename,
        timezone: c.timezone
      });
      const scope = c.scope ?? { internet: true, wifi: 'own' };
      // An access point gets its internet through the LAN: its (disabled) WAN is not the wizard's.
      if (scope.internet) await deps.stageWan(c.wan);
      // Adopted AP: Wi-Fi and country are the Gateway's profile. Wi-Fi off: only the country.
      if (scope.wifi === 'own' && c.selected.length) {
        await deps.stagePrimarySsidAcrossRadios(c.selected, c.ssid.trim(), c.wifiEnc, c.wifiKey, c.country, c.radios);
        if (c.turnOn) await deps.stageRadiosOn(c.selected);
      } else if (scope.wifi !== 'gateway' && c.radios.length) await deps.stageRadiosCountry(c.radios, c.country);
    } catch (e) {
      await deps.uciRevert().catch(() => {});
      throw e;
    }
    let applied = true;
    try {
      await deps.uciApplyRollback();
    } catch (e) {
      if (!(e instanceof UbusError && e.code === 5)) throw e;
      applied = false;
    }
    // The password is not part of the rollback, so change it only once the rest went through.
    if (c.newPass) await deps.setPassword(c.newPass);
    if (!applied) {
      deps.toast(
        c.newPass
          ? 'Password changed. Everything else already matched your choices.'
          : 'Nothing to change: your router already has these settings.',
        'info'
      );
      deps.go('overview');
      return;
    }
    // A band can stay silent although the apply went through: name it while the user can still go back.
    if (c.turnOn) deps.verifyBroadcast(c.selected.map((r) => r.id));
    deps.startRollbackConfirm('Setup Wizard settings', {
      onKeep: () => {
        deps.toast('Router setup complete!');
        void deps.syncAdoptedBeacons().catch(() => {});
        deps.go('overview');
      },
      onRevert: () => deps.toast('Settings reverted', 'warning')
    });
  } catch (e) {
    deps.toast(failText('Could not finish setup', e), 'error');
  }
}
