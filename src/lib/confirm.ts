// Rollback-confirm flow for connectivity-risky config changes.
// A screen stages + applies with uciApplyRollback, then calls
// startRollbackConfirm(): verifies router reachability and calls uciConfirm,
// or the router auto-reverts if the browser cannot reach it in time.
import { writable } from 'svelte/store';
import { defaultUbusClient, type UbusClient } from './ubus';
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
let activeClient: UbusClient = defaultUbusClient;
let activeConfigs: string[] = [];
let activeRunId = 0;
let curSeconds = 0;
/** Epoch ms at which the UI countdown ends. Wall-clock based: background tabs throttle timers. */
let deadline = 0;
let lastProbeAt = 0;
/** A Keep request is in flight; the countdown must not roll back underneath it. */
let confirming = false;

async function verifyReachable(client: UbusClient = activeClient): Promise<boolean> {
  try {
    await client.call('session', 'access', {}, { timeoutMs: 4000, retries: 0 });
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
  opts: { timeout?: number; warnings?: string[]; newIp?: string; confirmQuery?: Record<string, string>; client?: UbusClient; configs?: string[]; onKeep?: () => void; onRevert?: () => void } = {}
) {
  // If a previous confirmation was still open, finish confirming it in the background
  // without clobbering the newly registered confirmation callbacks/state.
  if (onKeepCb || onRevertCb) {
    const prevKeep = onKeepCb;
    const prevClient = activeClient;
    onKeepCb = null;
    onRevertCb = null;
    void (async () => {
      // Only report "kept" if the router actually confirmed it.
      try { await prevClient.uciConfirm(); } catch { return; }
      prevKeep?.();
    })();
  }

  stopTimer();
  const runId = ++activeRunId;
  const timeout = Math.max(5, Math.trunc(opts.timeout ?? 90));
  curSeconds = timeout;
  deadline = Date.now() + timeout * 1000;
  lastProbeAt = Date.now();
  confirming = false;
  activeClient = opts.client ?? defaultUbusClient;
  activeConfigs = opts.configs ? [...opts.configs] : [];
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
    // Derive remaining time from the clock, not from counting ticks: a throttled background
    // tab fires late, and tick counting would show time left after the router already reverted.
    curSeconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    if (curSeconds <= 0) {
      if (confirming) return; // let the in-flight Keep settle first
      void doRevert(runId);
      return;
    }
    confirmState.update((s) => (s.active ? { ...s, seconds: curSeconds } : s));

    // Probe reachability every ~5 seconds unless router moved to a different origin IP.
    if (!newUrl && Date.now() - lastProbeAt >= 5000) {
      lastProbeAt = Date.now();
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
  confirming = false;
  confirmState.set({ ...IDLE_STATE, lifecycle });
}

export async function keepChanges() {
  if (confirming) return;
  const runId = activeRunId;
  const client = activeClient;
  confirmState.update((s) => ({ ...s, probing: true }));
  const ok = await verifyReachable(client);
  if (runId !== activeRunId) return;
  if (!ok) {
    confirmState.update((s) => ({ ...s, probing: false, reachable: false }));
    return;
  }

  // Confirm with the router BEFORE declaring anything. Previously the UI reset to
  // "confirmed" first and swallowed NOT_FOUND, so it reported success after the router
  // had already rolled back.
  confirming = true;
  try {
    await client.uciConfirm();
  } catch (e: any) {
    confirming = false;
    if (runId !== activeRunId) return;
    if (e?.code === 4 || e?.code === 5) {
      await settleWithoutPendingApply(runId, client);
      return;
    }
    // Could not reach the confirm endpoint (timeout, transport, ACL). The router's own
    // timer is still running, so keep the countdown going and let the user retry.
    confirmState.update((s) => ({ ...s, probing: false }));
    toast(
      (e?.message || 'Could not confirm the changes with the router.') +
      ' The router will undo them when the timer ends. Try Keep again.',
      'error',
      8000
    );
    return;
  }
  confirming = false;
  if (runId !== activeRunId) return; // superseded; the background path confirmed and called onKeep
  const cb = onKeepCb;
  onKeepCb = null;
  onRevertCb = null;
  resetToIdle('confirmed');
  cb?.();
}

/**
 * `uci confirm` answered NOT_FOUND / NO_DATA: the router holds no pending apply. It has most
 * likely already rolled back (its timer fired first), so do NOT report success and do not run
 * onKeep (which would mark the screen's state as saved). Reload from the router instead.
 */
async function settleWithoutPendingApply(runId: number, client: UbusClient) {
  if (runId !== activeRunId) return;
  const configs = activeConfigs;
  const cb = onRevertCb;
  activeConfigs = [];
  onKeepCb = null;
  onRevertCb = null;
  resetToIdle('rolled-back');
  toast(
    'The router has no pending change left to confirm, so it has probably already undone these changes. ' +
    'Showing the settings the router currently has.',
    'error',
    10000
  );
  await dropRestoredStaging(client, configs);
  cb?.();
}

/** Drop the staging rpcd re-populates after a rollback, for the configs this flow applied only. */
async function dropRestoredStaging(client: UbusClient, configs: string[]) {
  const targets = configs.length ? configs : (client.lastAppliedConfigs?.() ?? []);
  try {
    if (targets.length) {
      for (const cfg of targets) await client.uciRevert(cfg).catch(() => {});
    } else {
      // Scope unknown (caller passed no configs and the client could not say): legacy behaviour.
      await client.uciRevert();
    }
  } catch {
    /* ignore */
  }
}

export async function revertChanges() {
  await doRevert(activeRunId);
}

async function doRevert(runId = activeRunId) {
  if (runId !== activeRunId) return;
  const client = activeClient;
  const configs = activeConfigs;
  const cb = onRevertCb;
  activeConfigs = [];
  onKeepCb = null;
  onRevertCb = null;
  resetToIdle('rolled-back');
  try {
    await client.uciRollback();
  } catch {
    /* router auto-reverts on its own timer */
  }
  // rpcd rollback restores config files AND re-populates session staging; clear the restored
  // staged edits before reloading UI state so they don't re-apply on the next save. Only the
  // configs this flow applied are reverted, never edits another session (e.g. LuCI) staged.
  await dropRestoredStaging(client, configs);
  cb?.();
}
