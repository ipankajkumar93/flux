// Setup Wizard finish (U-R5w). Stages every step, then applies ONCE with rollback and asks for one
// Keep. Separate applies per step cannot work: rpcd allows a single pending rollback, so the Wi-Fi
// apply was refused after the WAN one. Re-running the wizard with unchanged settings is "nothing to
// change", not an error. Router calls are injectable.
import { startRollbackConfirm } from './confirm';
import { syncAdoptedBeacons } from './meshSync';
import { go } from './stores';
import { loadSystem, setPassword, stageSystem } from './system';
import { failText, toast } from './toast';
import { UbusError, uciApplyRollback, uciRevert } from './ubus';
import type { WanCfg } from './wan';
import { stageWan } from './wan';
import { stagePrimarySsidAcrossRadios, stageRadiosCountry, type WifiRadio } from './wireless';

export const setupWizardDeps = {
  loadSystem,
  stageSystem,
  stageWan,
  stagePrimarySsidAcrossRadios,
  stageRadiosCountry,
  uciApplyRollback,
  uciRevert,
  setPassword,
  startRollbackConfirm,
  syncAdoptedBeacons,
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
      await deps.stageWan(c.wan);
      if (c.selected.length)
        await deps.stagePrimarySsidAcrossRadios(c.selected, c.ssid.trim(), c.wifiEnc, c.wifiKey, c.country, c.radios);
      else if (c.radios.length) await deps.stageRadiosCountry(c.radios, c.country);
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
      deps.go('map');
      return;
    }
    deps.startRollbackConfirm('Setup Wizard settings', {
      onKeep: () => {
        deps.toast('Router setup complete!');
        void deps.syncAdoptedBeacons().catch(() => {});
        deps.go('map');
      },
      onRevert: () => deps.toast('Settings reverted', 'warning')
    });
  } catch (e) {
    deps.toast(failText('Could not finish setup', e), 'error');
  }
}
