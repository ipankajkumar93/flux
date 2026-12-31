// Firewall page changes (U-R5q). Zone, forwarding and rule changes are handed to the rollback confirm
// (default window) so a rule that cuts off the browser reverts itself; a high-risk rule passes its
// warnings to the confirm. Failures are shown with the router's reason. Router calls are injectable.
import { startRollbackConfirm } from './confirm';
import {
  addForwarding,
  addRule,
  assessFirewallRuleRisk,
  deleteForwarding,
  deleteRule,
  reorderRules,
  saveDefaults,
  saveRule,
  saveZone,
  type FwDefaults,
  type FwRule,
  type FwZone
} from './firewall';
import { orderLockout, ruleLockout, zoneLockout } from './firewallLockout';
import { movedRuleIds, type RuleDraft } from './firewallView';
import { failText, toast } from './toast';

export const firewallDeps = {
  zoneLockout,
  ruleLockout,
  orderLockout,
  saveZone,
  saveDefaults,
  addForwarding,
  deleteForwarding,
  addRule,
  saveRule,
  deleteRule,
  reorderRules,
  startRollbackConfirm,
  toast
};
export type FirewallDeps = typeof firewallDeps;

type Reload = () => Promise<void>;

async function attempt(fallback: string, deps: FirewallDeps, fn: () => Promise<void>): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (e) {
    deps.toast(failText(fallback, e), 'error');
    return false;
  }
}

/** Zone policies. On keep the page's saved copy stays as written; a revert reloads. */
export const applyZoneRun = (z: FwZone, onKeep: () => void, reload: Reload, deps: FirewallDeps = firewallDeps) =>
  attempt('Could not apply changes', deps, async () => {
    const locked = await deps.zoneLockout(z);
    if (locked) throw new Error(locked);
    await deps.saveZone(z);
    deps.startRollbackConfirm('Firewall zone "' + z.name + '"', { onKeep, onRevert: reload });
  });

export const applyDefaultsRun = (d: FwDefaults, deps: FirewallDeps = firewallDeps) =>
  attempt('Could not update firewall defaults', deps, async () => {
    await deps.saveDefaults(d);
    deps.toast('Firewall performance & hardening updated');
  });

export async function addForwardRun(src: string, dest: string, reload: Reload, deps: FirewallDeps = firewallDeps) {
  if (src === dest) {
    deps.toast('Source and destination zone must differ', 'error');
    return false;
  }
  return attempt('Could not add zone forwarding', deps, async () => {
    await deps.addForwarding(src, dest);
    deps.startRollbackConfirm(`Zone forwarding ${src} → ${dest}`, { onKeep: reload, onRevert: reload });
  });
}

export const deleteForwardRun = (id: string, reload: Reload, deps: FirewallDeps = firewallDeps) =>
  attempt('Could not remove forwarding', deps, async () => {
    await deps.deleteForwarding(id);
    deps.startRollbackConfirm('Removed zone forwarding', { onKeep: reload, onRevert: reload });
  });

/** Save a new or edited rule, close the editor (`afterWrite`), reload, then confirm with its risk warnings. */
export const saveRuleDraftRun = (
  draft: RuleDraft,
  editId: string | null,
  warnings: string[],
  afterWrite: () => void,
  reload: Reload,
  deps: FirewallDeps = firewallDeps
) =>
  attempt('Could not save the rule', deps, async () => {
    const locked = await deps.ruleLockout(draft, editId);
    if (locked) throw new Error(locked);
    const label = draft.name.trim() || 'Traffic rule';
    if (editId) await deps.saveRule({ ...draft, id: editId });
    else await deps.addRule(draft);
    afterWrite();
    await reload();
    deps.startRollbackConfirm(`Firewall rule "${label}"`, { warnings, onKeep: reload, onRevert: reload });
  });

export const toggleRuleRun = (r: FwRule, reload: Reload, deps: FirewallDeps = firewallDeps) =>
  attempt('Could not update rule', deps, async () => {
    const next = { ...r, enabled: !r.enabled };
    const locked = await deps.ruleLockout(next, r.id);
    if (locked) throw new Error(locked);
    const warns = assessFirewallRuleRisk(next);
    await deps.saveRule(next);
    await reload();
    deps.startRollbackConfirm(`Firewall rule "${r.name || 'Unnamed'}"`, {
      warnings: warns,
      onKeep: reload,
      onRevert: reload
    });
  });

export const removeRuleRun = (r: FwRule, afterWrite: () => void, reload: Reload, deps: FirewallDeps = firewallDeps) =>
  attempt('Could not remove rule', deps, async () => {
    const locked = await deps.ruleLockout(null, r.id);
    if (locked) throw new Error(locked);
    await deps.deleteRule(r.id);
    afterWrite();
    await reload();
    deps.startRollbackConfirm(`Removed rule "${r.name || 'Unnamed'}"`, { onKeep: reload, onRevert: reload });
  });

export async function moveRuleRun(
  rules: FwRule[],
  idx: number,
  dir: -1 | 1,
  reload: Reload,
  deps: FirewallDeps = firewallDeps
): Promise<boolean> {
  const ids = movedRuleIds(rules, idx, dir);
  if (!ids) return false;
  return attempt('Could not reorder rules', deps, async () => {
    const locked = await deps.orderLockout(ids);
    if (locked) throw new Error(locked);
    await deps.reorderRules(ids);
    await reload();
    deps.startRollbackConfirm('Traffic rule order', { onKeep: reload, onRevert: reload });
  });
}
