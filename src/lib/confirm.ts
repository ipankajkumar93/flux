// Rollback-confirm flow for connectivity-risky config changes.
// A screen stages + applies with uciApplyRollback, then calls
// startRollbackConfirm(): verifies router reachability and calls uciConfirm,
// or the router auto-reverts if the browser cannot reach it in time.
import { writable } from 'svelte/store';
import { call, uciConfirm, uciRevert, uciRollback } from './ubus';
import { isIpv4 } from './validate';
import { toast } from './toast';

export type ConfirmLifecycle =
  | 'idle'
  | 'staged'
  | 'applied-pending-confirm'
  | 'confirmed'
  | 'rolled-back'
  | 'failed';

export interface ConfirmState {
  active: boolean;
  seconds: number;
  totalSeconds: number;
  label: string;
  probing: boolean;
  reachable: boolean;
  lifecycle: ConfirmLifecycle;
  warnings: string[];
  newIp?: string;
  newUrl?: string;
}

const IDLE_STATE: ConfirmState = {
  active: false,
  seconds: 0,
  totalSeconds: 60,
  label: '',
  probing: false,
  reachable: true,
  lifecycle: 'idle',
  warnings: []
};

export const confirmState = writable<ConfirmState>({ ...IDLE_STATE });

let timer: ReturnType<typeof setInterval> | undefined;
let onKeepCb: (() => void) | null = null;
let onRevertCb: (() => void) | null = null;
let activeRunId = 0;
let curSeconds = 0;

async function verifyReachable(): Promise<boolean> {
  try {
    await call('session', 'access', {}, { timeoutMs: 4000, retries: 0 });
    return true;
  } catch {
    return false;
  }
}

function stopTimer() {
  if (timer) {
    clearInterval(timer);
    timer = undefined;
  }
}

export function startRollbackConfirm(
  label: string,
  opts: { timeout?: number; warnings?: string[]; newIp?: string; confirmQuery?: Record<string, string>; onKeep?: () => void; onRevert?: () => void } = {}
) {
  // If a previous confirmation was still open, finish confirming it in the background
  // without clobbering the newly registered confirmation callbacks/state.
  if (onKeepCb || onRevertCb) {
    const prevKeep = onKeepCb;
    onKeepCb = null;
    onRevertCb = null;
    void (async () => {
      try { await uciConfirm(); } catch { /* ignore */ }
      prevKeep?.();
    })();
  }

  stopTimer();
  const runId = ++activeRunId;
  const timeout = Math.max(5, Math.trunc(opts.timeout ?? 90));
  curSeconds = timeout;
  onKeepCb = opts.onKeep ?? null;
  onRevertCb = opts.onRevert ?? null;

  const trimmedIp = opts.newIp?.trim() || '';
  const hasNewHost =
    Boolean(trimmedIp) &&
    isIpv4(trimmedIp) &&
    typeof location !== 'undefined' &&
    Boolean(location.hostname) &&
    trimmedIp !== location.hostname;
  const qp = new URLSearchParams({ confirm: '1', ...(opts.confirmQuery ?? {}) });
  const newUrl = hasNewHost
    ? `${location.protocol}//${trimmedIp}${location.port ? `:${location.port}` : ''}${location.pathname}?${qp.toString()}${location.hash}`
    : undefined;

  confirmState.set({
    active: true,
    seconds: timeout,
    totalSeconds: timeout,
    label,
    probing: false,
    reachable: !hasNewHost,
    lifecycle: 'applied-pending-confirm',
    warnings: opts.warnings ?? [],
    newIp: hasNewHost ? trimmedIp : undefined,
    newUrl
  });

  timer = setInterval(() => {
    if (runId !== activeRunId) return;
    curSeconds = Math.max(0, curSeconds - 1);
    if (curSeconds <= 0) {
      void doRevert(runId);
      return;
    }
    confirmState.update((s) => (s.active ? { ...s, seconds: curSeconds } : s));

    // Probe reachability every 5 seconds unless router moved to a different origin IP.
    if (!newUrl && curSeconds % 5 === 0) {
      void verifyReachable().then((ok) => {
        if (runId !== activeRunId) return;
        confirmState.update((s) => (s.active ? { ...s, reachable: ok } : s));
      });
    }
  }, 1000);
}

function resetToIdle(lifecycle: ConfirmLifecycle = 'idle') {
  stopTimer();
  activeRunId++;
  curSeconds = 0;
  confirmState.set({ ...IDLE_STATE, lifecycle });
}

export async function keepChanges() {
  const runId = activeRunId;
  confirmState.update((s) => ({ ...s, probing: true }));
  const ok = await verifyReachable();
  if (runId !== activeRunId) return;
  if (!ok) {
    confirmState.update((s) => ({ ...s, probing: false, reachable: false }));
    return;
  }
  const cb = onKeepCb;
  onKeepCb = null;
  onRevertCb = null;
  resetToIdle('confirmed');
  try {
    await uciConfirm();
  } catch (e: any) {
    if (e?.code !== 4 && e?.code !== 5) {
      confirmState.update((s) => ({ ...s, lifecycle: 'failed' }));
      toast.error(e?.message || 'Could not confirm configuration changes with the router.');
    }
  }
  cb?.();
}

export async function revertChanges() {
  await doRevert(activeRunId);
}

async function doRevert(runId = activeRunId) {
  if (runId !== activeRunId) return;
  const cb = onRevertCb;
  onKeepCb = null;
  onRevertCb = null;
  resetToIdle('rolled-back');
  try {
    await uciRollback();
  } catch {
    /* router auto-reverts on its own timer */
  }
  // rpcd's rollback restores the old config files AND puts the rolled-back edits
  // back into this session's staging area (as LuCI's "unsaved changes"). Flux
  // already applied everything it had staged, so whatever is staged now is exactly
  // what was just reverted: drop it, or the screen re-reads the reverted values
  // and the next Apply silently re-applies them.
  // VERIFY: ubus call uci changes '{"ubus_rpc_session":"SID"}'  -> {} after revert
  await discardRolledBackChanges();
  cb?.();
}

async function discardRolledBackChanges(): Promise<void> {
  try {
    await uciRevert();
  } catch {
    /* Router unreachable (e.g. LAN IP moved): its own timer still restores the files.
       Any leftovers stay staged and the pre-apply check reports them before the next
       Apply commits anything. */
  }
}
