// Port Forwarding writes (U-R5x). Lockout path (firewall): every change is staged with rollback and
// confirmed within PF_ROLLBACK_SEC, reverting on its own otherwise. Router calls are injectable.
import { startRollbackConfirm } from './confirm';
import { addPortForward, deletePortForward, repairForwardOrder, savePortForward, type PortFwd } from './firewall';
import type { PfPayload } from './portForwardView';
import { failText, toast } from './toast';
import { defaultUbusClient } from './ubus';

export const portForwardDeps = {
  addPortForward,
  savePortForward,
  deletePortForward,
  repairForwardOrder,
  startRollbackConfirm,
  toast
};
export type PortForwardDeps = typeof portForwardDeps;

export const PF_ROLLBACK_SEC = 90;

function confirmChange(label: string, reload: () => unknown, deps: PortForwardDeps) {
  deps.startRollbackConfirm(label, {
    timeout: PF_ROLLBACK_SEC,
    configs: ['firewall'],
    onKeep: reload,
    onRevert: reload
  });
}

/** New rule (editRule null) or an edit keeping its enabled state. `afterWrite` closes the form. */
export async function savePfRun(
  payload: PfPayload,
  editRule: { id: string; enabled?: boolean } | null,
  destName: string,
  afterWrite: () => void,
  reload: () => Promise<void>,
  deps: PortForwardDeps = portForwardDeps
): Promise<boolean> {
  try {
    if (editRule) {
      await deps.savePortForward(
        { ...payload, id: editRule.id, enabled: editRule.enabled ?? true },
        defaultUbusClient,
        true
      );
      deps.toast('Port forward updated — confirm to keep');
    } else {
      await deps.addPortForward(payload, defaultUbusClient, true);
      deps.toast('Opened access to ' + destName + ' — confirm to keep');
    }
    afterWrite();
    confirmChange('Port Forwarding rules', reload, deps);
    await reload();
    return true;
  } catch (e) {
    deps.toast(failText('Could not save port forward', e), 'error');
    return false;
  }
}

/** `rule` already carries the wanted enabled state. */
export async function togglePfRun(
  rule: PortFwd,
  reload: () => Promise<void>,
  deps: PortForwardDeps = portForwardDeps
): Promise<boolean> {
  try {
    await deps.savePortForward(rule, defaultUbusClient, true);
    deps.toast(rule.enabled ? 'Access opened — confirm to keep' : 'Access paused — confirm to keep');
    confirmChange('Port Forwarding rules', reload, deps);
    return true;
  } catch (e) {
    deps.toast(failText('Could not change access', e), 'error');
    return false;
  }
}

export async function removePfRun(
  id: string,
  afterWrite: () => void,
  reload: () => Promise<void>,
  deps: PortForwardDeps = portForwardDeps
): Promise<void> {
  try {
    await deps.deletePortForward(id, defaultUbusClient, true);
    afterWrite();
    deps.toast('Access removed — confirm to keep', 'info');
    confirmChange('Remove Port Forward rule', reload, deps);
    await reload();
  } catch (e) {
    deps.toast(failText('Could not remove', e), 'error');
  }
}

/** Forwards behind the DMZ get their ports back. */
export async function repairPfOrderRun(
  reload: () => Promise<void>,
  deps: PortForwardDeps = portForwardDeps
): Promise<void> {
  try {
    await deps.repairForwardOrder(defaultUbusClient);
    confirmChange('Port Forwarding order', reload, deps);
    await reload();
  } catch (e) {
    deps.toast(failText('Could not change the order', e), 'error');
  }
}
