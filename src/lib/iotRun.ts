// IoT Wi-Fi changes (U-R5p). Each one writes through the IoT lib and is handed to the rollback confirm
// (default window) with a reload on keep and on revert; failures are shown. Router calls are injectable.
import { startRollbackConfirm } from './confirm';
import { followRename, syncSharedNets } from './wirelessRun';
import {
  addOptional5gIot,
  createIot,
  renumberIotSubnet,
  saveIotPolicy,
  saveIotWifi,
  setAllIotEnabled,
  type IotNet,
  type IotPolicy
} from './iot';
import { iotRemoveLabel, iotWifiProblem } from './iotView';
import { toast } from './toast';
import { isIpv4 } from './validate';
import { removeIsolatedWifiNetwork } from './wifiNetTx';

export const iotDeps = {
  saveIotWifi,
  saveIotPolicy,
  setAllIotEnabled,
  createIot,
  addOptional5gIot,
  renumberIotSubnet,
  removeIsolatedWifiNetwork,
  startRollbackConfirm,
  followRename,
  syncSharedNets,
  toast
};
export type IotDeps = typeof iotDeps;

type Reload = () => Promise<void>;

const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message) || fallback;

/** Write, then confirm with rollback; false (and a toast) on failure. */
async function guarded(
  label: () => string,
  write: () => Promise<unknown>,
  fallback: string,
  reload: Reload,
  deps: IotDeps,
  /** Runs after Keep, before the access points are synced. */
  first?: () => Promise<boolean>
): Promise<boolean> {
  try {
    await write();
    deps.startRollbackConfirm(label(), {
      onKeep: () => {
        reload();
        void (first?.() ?? Promise.resolve(false)).then((moved) => deps.syncSharedNets(moved));
      },
      onRevert: reload
    });
    return true;
  } catch (e) {
    deps.toast(errText(e, fallback), 'error');
    return false;
  }
}

/** One band's SSID / security / key / isolation. Checked before any write. */
export async function applyIotWifi(
  n: IotNet,
  orig: IotNet | undefined,
  reload: Reload,
  deps: IotDeps = iotDeps
): Promise<boolean> {
  const bad = iotWifiProblem(n, orig);
  if (bad) {
    deps.toast(bad, 'error');
    return false;
  }
  return guarded(
    () => 'IoT Wi-Fi ' + n.bandLabel,
    () => deps.saveIotWifi(n),
    'Could not apply IoT Wi-Fi changes',
    reload,
    deps,
    orig && orig.ssid !== n.ssid ? () => deps.followRename(orig) : undefined
  );
}

export const applyIotPolicy = (p: IotPolicy, reload: Reload, deps: IotDeps = iotDeps): Promise<boolean> =>
  guarded(
    () => 'IoT firewall restrictions',
    () => deps.saveIotPolicy(p),
    'Could not update IoT restrictions',
    reload,
    deps
  );

/** Master switch. A failure reloads too, so the switch shows the router's real state. */
export async function toggleIotMaster(
  nets: IotNet[],
  enabled: boolean,
  reload: Reload,
  deps: IotDeps = iotDeps
): Promise<void> {
  const ok = await guarded(
    () => (enabled ? 'Enabled IoT Wi-Fi (2.4 GHz)' : 'Disabled IoT Wi-Fi'),
    () => deps.setAllIotEnabled(nets, enabled),
    'Could not toggle IoT Wi-Fi',
    reload,
    deps
  );
  if (!ok) await reload();
}

export async function setupIot(
  opts: { subnetIp: string; allowLanToIot: boolean; allowWan: boolean },
  reload: Reload,
  deps: IotDeps = iotDeps
): Promise<boolean> {
  const customIp = opts.subnetIp.trim();
  if (customIp && !isIpv4(customIp)) {
    deps.toast('Enter a valid IPv4 gateway address (e.g. 10.10.20.1)', 'error');
    return false;
  }
  return guarded(
    () => 'IoT Wi-Fi setup',
    () =>
      deps.createIot({
        enable5g: false,
        ...(customIp ? { subnetIp: customIp } : {}),
        allowLanToIot: opts.allowLanToIot,
        allowWan: opts.allowWan
      }),
    'Could not create the IoT Wi-Fi network',
    reload,
    deps
  );
}

export const addIot5g = (reference: IotNet, deviceId: string, reload: Reload, deps: IotDeps = iotDeps) =>
  guarded(
    () => 'Add optional 5 GHz IoT Wi-Fi',
    () => deps.addOptional5gIot(reference, deviceId),
    'Could not add optional 5 GHz IoT Wi-Fi',
    reload,
    deps
  );

export async function moveIotSubnet(target: string, reload: Reload, deps: IotDeps = iotDeps): Promise<boolean> {
  let nextIp = '';
  return guarded(
    () => `Move IoT Wi-Fi to ${nextIp}/24`,
    async () => {
      nextIp = await deps.renumberIotSubnet(target);
    },
    'Could not renumber IoT subnet',
    reload,
    deps
  );
}

export async function removeIot(removeAll: boolean, reload: Reload, deps: IotDeps = iotDeps): Promise<boolean> {
  let removed = 0;
  return guarded(
    () => iotRemoveLabel(removeAll, removed),
    async () => {
      removed = (await deps.removeIsolatedWifiNetwork('IoT Wi-Fi', 'iot', { alsoNetwork: removeAll })).ssidsRemoved;
    },
    'Could not remove the IoT network',
    reload,
    deps
  );
}
