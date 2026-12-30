// Rollback-confirm flow for connectivity-risky config changes.
// A screen stages + applies with uciApplyRollback, then calls
// startRollbackConfirm(): verifies router reachability and calls uciConfirm,
// or the router auto-reverts if the browser cannot reach it in time.
import { tr } from './i18n';
import { TIMEOUT_MS } from './defaults';
import { writable } from 'svelte/store';
import { defaultUbusClient, ROLLBACK_MARGIN_S, settleHandoff, type UbusClient } from './ubus';
import { isIpv4 } from './validate';
import { toast } from './toast';
import { MOCK_ENABLED } from './mockUbus';
import { splitHandoff, withHandoff } from './handoff';
import { t } from './i18n';
import { errorText, errorCode } from './errors';
import {
  checkingLabel,
  healthFailureText,
  healthUnknownText,
  installHealthHook,
  takeBefore,
  waitForHealth
} from './healthProbes';
import { historyRecord, installHistoryHooks } from './changeHistory';
import { reviveAfterRollback } from './uplinkRevive';
import { reviveDarkAps } from './apRevive';
import {
  dropStaged,
  dropStagedWhenBack,
  forgetKeepWindow,
  rememberKeepWindow,
  rememberedKeepWindow
} from './undoneChange';

// U-TD1: snapshot the probed services before every apply with rollback (both this router and Beacons).
installHealthHook();
installHistoryHooks();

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
  /** While Keep waits for the changed services to come back: what is being checked (U-TD1). */
  checking?: string | undefined;
  reachable: boolean;
  lifecycle: ConfirmLifecycle;
  warnings: string[];
  newIp?: string | undefined;
  newUrl?: string | undefined;
  /** Human-readable target origin of a hand-off, e.g. https://192.168.1.1 */
  newOrigin?: string | undefined;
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
/** When the current rollback window was armed (Keep must not confirm before services settle). */
let activeStartedAt = 0;
let curSeconds = 0;
let deadlineAt = 0;
/** A Keep is talking to the router: the countdown must not roll back underneath it. */
let keepInFlight = false;
let currentLabel = '';
/** Counts changes with a rollback: cleaning up after an old one stops when a new one begins. */
let startedChanges = 0;
/** When the router's own timer has undone the current change for sure (ms). */
let undoneBy = 0;

interface PendingConfirm {
  client: UbusClient;
  configs: string[];
  keep: (() => void) | null;
  revert: (() => void) | null;
  label: string;
}

/**
 * rpcd's rollback restores the config files AND re-populates the session's staged deltas; clear them so the reverted
 * edits are not re-applied by the next save. When the router does not answer now, go on until it does (HW-104).
 */
async function clearRestoredStaging(
  client: UbusClient,
  configs: string[],
  opts: { undone?: boolean; undoneBy?: number } = {}
): Promise<void> {
  const started = startedChanges;
  const own = client === defaultUbusClient;
  const cleared = await dropStaged(client, configs);
  if (cleared && opts.undone !== false) {
    if (own) forgetKeepWindow();
    return;
  }
  void dropStagedWhenBack(client, configs, opts.undone === false ? (opts.undoneBy ?? 0) : 0, () => started === startedChanges).then((done) => {
    if (done && own) forgetKeepWindow();
  });
}

/**
 * `uci confirm` found nothing pending, i.e. the router's rollback timer already restored the old
 * config. 25.12.6 answers NO_DATA (5), verified on hardware; NOT_FOUND (4) is accepted too.
 */
export function isAlreadyRolledBack(e: unknown): boolean {
  return errorCode(e) === 5 || errorCode(e) === 4;
}

/** Configs a rollback window covers: the caller's list, else what the client last applied. */
export function rollbackScope(client: UbusClient, explicit?: string[]): string[] {
  return explicit?.length ? [...explicit] : (client.lastAppliedConfigs?.() ?? []);
}

/** Whole seconds left before `deadlineMs`, from the wall clock (a throttled tab skips ticks). */
export function secondsLeft(deadlineMs: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((deadlineMs - now) / 1000));
}

async function settlePreviousConfirm(prev: PendingConfirm): Promise<void> {
  const name = prev.label ? `"${prev.label}"` : 'The previous change';
  if (!(await verifyReachable(prev.client))) {
    toast(tr('confirm.couldNotBeVerifiedRouter', '{name} could not be verified (router not answering), so it was not kept. The router restores the previous settings automatically.', { name }), 'warning', 6000);
    return;
  }
  try {
    await prev.client.uciConfirm();
  } catch (e) {
    if (isAlreadyRolledBack(e)) {
      await clearRestoredStaging(prev.client, prev.configs);
      toast(tr('confirm.wasNotKeptItsConfirmation', '{name} was not kept: its confirmation window had already run out and the router restored the previous settings.', { name }), 'warning', 6000);
      prev.revert?.();
      return;
    }
    toast.error(`${name} could not be confirmed (${errorText(e, tr('confirm.routerError', 'router error'))}); the router will restore the previous settings.`);
    return;
  }
  void historyRecord(prev.client, prev.label || undefined);
  toast(tr('confirm.keptTheRouterWasStill', '{name} kept: the router was still reachable when you started another change.', { name }), 'info', 5000);
  prev.keep?.();
}

async function verifyReachable(client: UbusClient = activeClient): Promise<boolean> {
  try {
    await client.call('session', 'access', {}, { timeoutMs: TIMEOUT_MS.confirmProbe, retries: 0 });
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
  opts: {
    timeout?: number;
    warnings?: string[];
    newIp?: string;
    /** Force a scheme change on hand-off (e.g. 'https:' after enabling the uhttpd HTTPS redirect). */
    newProtocol?: 'https:' | 'http:';
    confirmQuery?: Record<string, string>;
    client?: UbusClient;
    configs?: string[];
    onKeep?: () => void;
    onRevert?: () => void;
  } = {}
) {
  // A previous confirmation is still open. rpcd refuses a second rollback-apply on the same
  // router while one is pending, so this happens when the new change targets ANOTHER router
  // (Gateway vs beacon) or the old window already ran out. Settle the old one in the background,
  // but only confirm it after its own router answers; otherwise leave it to roll back.
  if (timer) {
    const prev: PendingConfirm = {
      client: activeClient,
      configs: activeConfigs,
      keep: onKeepCb,
      revert: onRevertCb,
      label: currentLabel
    };
    onKeepCb = null;
    onRevertCb = null;
    void settlePreviousConfirm(prev);
  }

  stopTimer();
  const runId = ++activeRunId;
  activeStartedAt = Date.now();
  const timeout = Math.max(5, Math.trunc(opts.timeout ?? 90));
  curSeconds = timeout;
  deadlineAt = activeStartedAt + timeout * 1000;
  undoneBy = deadlineAt + (ROLLBACK_MARGIN_S + 2) * 1000;
  startedChanges++;
  keepInFlight = false;
  activeClient = opts.client ?? defaultUbusClient;
  activeConfigs = rollbackScope(activeClient, opts.configs);
  onKeepCb = opts.onKeep ?? null;
  onRevertCb = opts.onRevert ?? null;
  currentLabel = label;

  const trimmedIp = opts.newIp?.trim() || '';
  const hasLocation = typeof location !== 'undefined' && Boolean(location.hostname);
  const hasNewHost = Boolean(trimmedIp) && isIpv4(trimmedIp) && hasLocation && trimmedIp !== location.hostname;
  const hasNewScheme = Boolean(opts.newProtocol) && hasLocation && opts.newProtocol !== location.protocol;
  const newUrl = hasNewHost || hasNewScheme
    ? buildHandoffUrl({
        host: hasNewHost ? trimmedIp : location.hostname,
        protocol: hasNewScheme ? opts.newProtocol! : location.protocol,
        // A scheme change also changes the default port; only keep a custom port on same-scheme moves.
        port: hasNewScheme ? '' : location.port,
        query: { confirm: '1', ...(opts.confirmQuery ?? {}) },
        // rpcd only accepts `uci confirm` from the session that called `uci apply`, and
        // sessionStorage is per-origin, so the new origin must reuse this session token.
        handoffSession: activeClient === defaultUbusClient ? activeClient.getSession() : ''
      })
    : undefined;
  // The hand-off still happens over http:// (only the new page can press Keep), but say so plainly.
  const warnings = [...(opts.warnings ?? [])];
  if (newUrl?.startsWith('http:') && splitHandoff(new URL(newUrl).hash).sid) warnings.push(t('confirm.httpHandoff'));

  // After a hand-off the new address confirms; this one only cleans up.
  if (activeClient === defaultUbusClient && !newUrl)
    rememberKeepWindow({ label, configs: activeConfigs, deadline: deadlineAt, undoneBy });

  confirmState.set({
    active: true,
    seconds: timeout,
    totalSeconds: timeout,
    label,
    probing: false,
    reachable: !newUrl,
    lifecycle: 'applied-pending-confirm',
    warnings,
    newIp: newUrl ? (hasNewHost ? trimmedIp : location.hostname) : undefined,
    newUrl,
    newOrigin: newUrl ? newUrl.replace(/^(https?:\/\/[^/]+).*$/, '$1') : undefined
  });

  timer = setInterval(() => {
    if (runId !== activeRunId) return;
    const prevSeconds = curSeconds;
    curSeconds = secondsLeft(deadlineAt);
    if (curSeconds <= 0) {
      // A Keep in flight decides; the router's own timer runs ROLLBACK_MARGIN_S longer.
      if (!keepInFlight) void doRevert(runId);
      return;
    }
    confirmState.update((s) => (s.active ? { ...s, seconds: curSeconds } : s));

    // Probe reachability every 5 seconds unless router moved to a different origin IP.
    if (!newUrl && Math.floor(prevSeconds / 5) !== Math.floor(curSeconds / 5)) {
      void verifyReachable().then((ok) => {
        if (runId !== activeRunId) return;
        confirmState.update((s) => (s.active ? { ...s, reachable: ok } : s));
      });
    }
  }, 1000);
}

function resetToIdle(lifecycle: ConfirmLifecycle = 'idle') {
  stopTimer();
  keepInFlight = false;
  activeRunId++;
  curSeconds = 0;
  confirmState.set({ ...IDLE_STATE, lifecycle });
}

export async function keepChanges() {
  const runId = activeRunId;
  if (keepInFlight) return;
  keepInFlight = true;
  try {
    await keepRun(runId);
  } finally {
    if (runId === activeRunId) {
      keepInFlight = false;
      // The window ran out while Keep was failing: roll back now (the router does it anyway).
      if (secondsLeft(deadlineAt) <= 0) void doRevert(runId);
    }
  }
}

async function keepRun(runId: number) {
  const client = activeClient;
  confirmState.update((s) => ({ ...s, probing: true }));
  // rpcd reloads services asynchronously after `uci apply`: a Keep pressed right away probed the
  // router BEFORE the new network config took effect (seen on hardware: Keep 0.9 s after enabling
  // VLAN mode), which would confirm a change that later cuts access. Wait for the settle time,
  // then require the same consecutive successful probes as the automatic path.
  await sleep(VERIFY_TIMING.settleMs - (Date.now() - activeStartedAt));
  if (runId !== activeRunId) return;
  let ok = true;
  for (let i = 0; i < VERIFY_TIMING.requiredOk && ok; i++) {
    if (i > 0) await sleep(VERIFY_TIMING.intervalMs);
    if (runId !== activeRunId) return;
    ok = await verifyReachable(client);
  }
  if (runId !== activeRunId) return;
  if (!ok) {
    confirmState.update((s) => ({ ...s, probing: false, reachable: false }));
    return;
  }
  // U-TD1: the router answers; now wait for the services the change touched to run again.
  const before = takeBefore(client);
  if (before) {
    confirmState.update((s) => ({ ...s, checking: checkingLabel(before.scope) }));
    const results = await waitForHealth(client, before, {
      deadlineAt: deadlineAt - TIMEOUT_MS.healthMargin,
      isCancelled: () => runId !== activeRunId
    });
    if (runId !== activeRunId) return;
    confirmState.update((s) => ({ ...s, checking: undefined }));
    const failed = healthFailureText(results);
    if (failed) {
      toast.error(
        tr('confirm.serviceDidNotComeBack', '{failed}. The change was not kept; the previous settings are being restored.', { failed })
      );
      await doRevert(runId);
      return;
    }
    const unknown = healthUnknownText(results);
    if (unknown) toast(tr('confirm.keptUnchecked', '{unknown} The change is kept because the router answers.', { unknown }), 'warning', 6000);
  }
  const keep = onKeepCb;
  const revert = onRevertCb;
  const configs = activeConfigs;
  try {
    await client.uciConfirm();
  } catch (e) {
    if (runId !== activeRunId) return;
    if (isAlreadyRolledBack(e)) {
      // Never report "kept" for a change the router already reverted.
      onKeepCb = null;
      onRevertCb = null;
      activeConfigs = [];
      resetToIdle('rolled-back');
      await clearRestoredStaging(client, configs);
      toast(tr('confirm.yourChangesWereNotKept', 'Your changes were not kept: the confirmation window ran out and the router restored the previous settings.'), 'warning', 6000);
      revert?.();
      if (client === defaultUbusClient) void settleHandoff(false);
      return;
    }
    // Still pending on the router: keep the dialog (and its countdown) open so the user can
    // retry Keep or press Revert; the router auto-reverts if nothing else happens.
    confirmState.update((s) => ({ ...s, probing: false, lifecycle: 'failed' }));
    toast.error(errorText(e, tr('confirm.couldNotConfirmConfigurationChanges', 'Could not confirm configuration changes with the router. Try Keep again or Revert.')));
    return;
  }
  if (client === defaultUbusClient) {
    forgetKeepWindow();
    void settleHandoff(true);
  }
  void historyRecord(client, currentLabel || undefined);
  // HW-30: a kept Wi-Fi change can leave an AP next to a Wi-Fi uplink off the air; watch it.
  void reviveDarkAps(client, configs);
  if (runId !== activeRunId) return;
  onKeepCb = null;
  onRevertCb = null;
  activeConfigs = [];
  resetToIdle('confirmed');
  keep?.();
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
  const by = undoneBy;
  // When this fails, the router reverts on its own timer.
  const reverted = await client.uciRollback().then(
    () => true,
    (e: unknown) => isAlreadyRolledBack(e)
  );
  await clearRestoredStaging(client, configs, { undone: reverted, undoneBy: by });
  // HW-22: the restored config can leave a Wi-Fi uplink down; watch it in the background.
  void reviveAfterRollback(client, configs);
  // HW-30: … and an AP next to a Wi-Fi uplink off the air.
  void reviveDarkAps(client, configs);
  cb?.();
  if (client === defaultUbusClient) void settleHandoff(reverted);
}

/**
 * The page was reloaded while a change waited for Keep: show the countdown again, or, when the time is over, take away
 * what the rollback left staged. Call once after sign-in was restored.
 */
export function resumeKeepWindow(): void {
  const w = rememberedKeepWindow();
  if (!w || timer) return;
  const left = secondsLeft(w.deadline);
  if (left >= 5) startRollbackConfirm(w.label, { timeout: left, configs: w.configs });
  else void clearRestoredStaging(defaultUbusClient, w.configs, { undone: Date.now() > w.undoneBy, undoneBy: w.undoneBy });
}

/** URL of this page at a new origin; the session rides in the fragment (see handoff.ts), never the query. */
export function buildHandoffUrl(p: {
  host: string;
  protocol: string;
  port?: string;
  query?: Record<string, string>;
  handoffSession?: string;
}): string {
  const qs = new URLSearchParams(p.query ?? {}).toString();
  const path = typeof location !== 'undefined' ? location.pathname : '/flux/';
  const routeHash = splitHandoff(typeof location !== 'undefined' ? location.hash : '').hash;
  const hash = withHandoff(routeHash, p.handoffSession ?? '');
  return `${p.protocol}//${p.host}${p.port ? `:${p.port}` : ''}${path}${qs ? `?${qs}` : ''}${hash}`;
}

// ---- Non-interactive apply-with-rollback ------------------------------------
// For changes that keep the management path (DHCP leases, firewall rules, VPN
// peers, IPv6, mwan3, Config Health fixes, beacon clock/country sync): apply with
// a rollback timer, let services settle, then confirm ONLY after the router
// answers repeatedly over the same client. If it never answers, nothing is
// confirmed and rpcd restores the previous configuration on its own.

// The demo build (VITE_MOCK) has no real services to settle, so it waits only briefly.
const VERIFY_TIMING = MOCK_ENABLED
  ? { settleMs: 300, intervalMs: 200, budgetMs: 5_000, requiredOk: 2 }
  : { settleMs: 5000, intervalMs: 2000, budgetMs: 30_000, requiredOk: 2 };

/** Test/demo hook: shrink the settle/probe delays (never used by production screens). */
export function setVerifiedConfirmTiming(t: Partial<typeof VERIFY_TIMING>): void {
  Object.assign(VERIFY_TIMING, t);
}

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

export class RollbackPendingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RollbackPendingError';
  }
}

export async function applyWithVerifiedConfirm(
  opts: {
    client?: UbusClient;
    configs?: string[];
    timeout?: number;
    /** Extra work or a check that belongs to the change, before it is confirmed; when it throws, the change is undone. */
    beforeVerify?: () => Promise<void>;
  } = {}
): Promise<void> {
  const client = opts.client ?? defaultUbusClient;
  const timeout = Math.max(30, Math.trunc(opts.timeout ?? 90));
  const appliedAt = Date.now();
  startedChanges++;
  await client.uciApplyRollback(timeout);
  const configs = rollbackScope(client, opts.configs);
  // A page reloaded in the middle only cleans up after the rollback: nobody is asked to keep this change.
  const own = client === defaultUbusClient;
  const undoneAt = appliedAt + (timeout + ROLLBACK_MARGIN_S + 2) * 1000;
  if (own && configs.length) rememberKeepWindow({ label: '', configs, deadline: 0, undoneBy: undoneAt });
  const undo = async () => {
    // Do not confirm: rpcd reverts automatically. Best-effort immediate rollback + clear restored staging.
    const undone = await client.uciRollback().then(
      () => true,
      (e: unknown) => isAlreadyRolledBack(e)
    );
    if (configs.length)
      await clearRestoredStaging(client, configs, { undone, undoneBy: undoneAt });
    void reviveAfterRollback(client, configs);
    void reviveDarkAps(client, configs);
  };

  try {
    await opts.beforeVerify?.();
  } catch (e) {
    await undo();
    throw e;
  }
  await sleep(VERIFY_TIMING.settleMs);
  const deadline = Date.now() + VERIFY_TIMING.budgetMs;
  let okStreak = 0;
  for (;;) {
    okStreak = (await verifyReachable(client)) ? okStreak + 1 : 0;
    if (okStreak >= VERIFY_TIMING.requiredOk) break;
    if (Date.now() >= deadline) {
      await undo();
      throw new RollbackPendingError(
        `The router stopped answering after the change, so it was not confirmed. It reverts automatically within ${timeout + ROLLBACK_MARGIN_S} seconds.`
      );
    }
    await sleep(VERIFY_TIMING.intervalMs);
  }

  // U-TD1: the router answers; confirm only once the services the change touched run again.
  const before = takeBefore(client);
  if (before) {
    const results = await waitForHealth(client, before, { deadlineAt: appliedAt + timeout * 1000 - TIMEOUT_MS.healthMargin });
    const failed = healthFailureText(results);
    if (failed) {
      await undo();
      throw new RollbackPendingError(
        tr('confirm.serviceDidNotComeBack', '{failed}. The change was not kept; the previous settings are being restored.', { failed })
      );
    }
    const unknown = healthUnknownText(results);
    if (unknown) toast(tr('confirm.keptUnchecked', '{unknown} The change is kept because the router answers.', { unknown }), 'warning', 6000);
  }

  try {
    await client.uciConfirm();
  } catch (e) {
    // NO_DATA (5): rollback already expired/was not armed. Anything else: surface it.
    if (isAlreadyRolledBack(e)) {
      throw new RollbackPendingError('The change could not be confirmed in time and was rolled back.');
    }
    throw e;
  }
  if (own) forgetKeepWindow();
  void historyRecord(client);
  // HW-30: see the kept path above.
  void reviveDarkAps(client, configs);
}
