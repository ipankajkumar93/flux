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
      try { await prevClient.uciConfirm(); } catch { /* ignore */ }
      prevKeep?.();
    })();
  }

  stopTimer();
  const runId = ++activeRunId;
  const timeout = Math.max(5, Math.trunc(opts.timeout ?? 90));
  curSeconds = timeout;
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
  const client = activeClient;
  confirmState.update((s) => ({ ...s, probing: true }));
  const ok = await verifyReachable(client);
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
    await client.uciConfirm();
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
  // rpcd rollback restores config files AND re-populates session staging; clear restored
  // staged edits before reloading UI state so they don't re-apply on the next save.
  try {
    if (configs.length) {
      for (const cfg of configs) await client.uciRevert(cfg).catch(() => {});
    } else {
      await client.uciRevert();
    }
  } catch {
    /* ignore */
  }
  cb?.();
}
