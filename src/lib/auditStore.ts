// The last Config Health report, for everything that only shows it (top bar, bell, Overview). The check itself
// (audit.ts) is large and runs later, so it is loaded when it runs: the first page does not wait for it.
import { writable } from 'svelte/store';
import type { AuditStoreState } from './audit';
import { registerLogoutHook } from './ubus';

export const fleetAuditState = writable<AuditStoreState>({ loading: false, lastRunAt: 0, report: null, lastError: '' });

let sessionsEnded = 0;
registerLogoutHook(() => {
  sessionsEnded++;
});

/** Loads the check and runs it; the result or the error is in `fleetAuditState`. Nothing runs after a logout. */
export async function startFleetAudit(): Promise<void> {
  const before = sessionsEnded;
  try {
    const { runFleetConfigAudit } = await import('./audit');
    if (before === sessionsEnded) await runFleetConfigAudit();
  } catch (e) {
    if (before !== sessionsEnded) return;
    const lastError = e instanceof Error ? e.message : String(e);
    fleetAuditState.update((s) => ({ ...s, loading: false, lastError: s.lastError || lastError }));
  }
}
