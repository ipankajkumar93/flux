// Apply Internet (WAN) settings (U-R5v). Lockout path: saveWan re-runs the lib checks (C-15) and stages
// network; the change then runs under the apply-with-rollback confirm. Router calls are injectable.
import { startRollbackConfirm } from './confirm';
import { toast } from './toast';
import { saveWan, wanProblem, type WanCfg } from './wan';

export const wanDeps = { saveWan, startRollbackConfirm, toast };
export type WanDeps = typeof wanDeps;

/** true when staged and the confirm started; false after a check or save failure (toast shown). */
export async function applyWanRun(
  cfg: WanCfg,
  hooks: { onStaged: () => void; onKeep: () => void; onRevert: () => void },
  deps: WanDeps = wanDeps
): Promise<boolean> {
  const bad = wanProblem(cfg);
  if (bad) {
    deps.toast(bad, 'error');
    return false;
  }
  try {
    await deps.saveWan(cfg);
    hooks.onStaged();
    deps.startRollbackConfirm('Internet settings', { onKeep: hooks.onKeep, onRevert: hooks.onRevert });
    return true;
  } catch (e) {
    deps.toast((e instanceof Error && e.message) || 'Could not apply changes', 'error');
    return false;
  }
}
