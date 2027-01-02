// Mandatory router clock verification, browser clock sanity guard, and Gateway NTP/timezone alignment.
import { tr } from './i18n';
import { call, callBatch, defaultUbusClient, uciCommit, uciSet, type UbusClient, type UbusError } from './ubus';
import { applyWithVerifiedConfirm } from './confirm';
import { BoardInfo, ClockReply, UciChanges, UciConfigReply, callChecked, getUciConfig, parseOrNull, type UciSection } from './schemas';
import type * as v from 'valibot';
import { errorText } from './errors';

export interface RouterTimeState {
  routerEpochSec: number;
  browserEpochSec: number;
  buildDateSec: number;
  driftSec: number;
  beforeBuildDate: boolean;
  needsSync: boolean;
  zonename: string;
  timezone: string;
}

export interface ClockSyncResult {
  status: 'ok' | 'corrected' | 'needs_sync' | 'clock_suspect' | 'readonly_blocked' | 'mismatch' | 'error';
  state?: RouterTimeState;
  previousEpochSec?: number;
  currentEpochSec?: number | undefined;
  driftSec?: number;
  message: string;
}

export function formatClockOffset(diffSec: number): string {
  const s = Math.max(0, Math.round(Math.abs(diffSec)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const rh = h % 24;
    return rh ? `${d}d ${rh}h` : `${d}d`;
  }
  if (h > 0) return m ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return `${m}m`;
  return `${rem}s`;
}

export function classifyJoinTimeError(iatSec: number, routerEpochSec: number): string {
  if (!iatSec || !routerEpochSec) return 'Join code timestamp could not be verified.';
  if (routerEpochSec - iatSec > 600) {
    return 'Code expired (valid for 10 minutes). Copy a fresh Join code from the Gateway.';
  }
  if (iatSec - routerEpochSec > 120) {
    return "Code is from the future — check the Gateway's clock.";
  }
  return '';
}

type Clock = v.InferOutput<typeof ClockReply>;
function parseUnixtime(res: Clock | null, sysInfo: Clock | null): number {
  // procd `system info`.localtime is epoch + the router's UTC offset (procd system.c:
  // `now + tm->tm_gmtoff`), so it is only a last resort; `unixtime` is the true epoch.
  const n = res?.unixtime ?? res?.result ?? sysInfo?.unixtime ?? res?.localtime ?? sysInfo?.localtime ?? 0;
  return n > 0 ? Math.floor(n) : 0;
}

type CallFn = <T = unknown>(obj: string, method: string, args?: Record<string, unknown>, opts?: Parameters<typeof call>[3]) => Promise<T>;

export async function readRouterTimeState(callFn: CallFn = call): Promise<RouterTimeState> {
  const [unixRes, localRes, sysRes, boardRes, sysUciRes] = await Promise.all([
    callFn<unknown>('luci', 'getUnixtime', {}, { retries: 0 }).catch(() => null),
    callFn<unknown>('luci', 'getLocaltime', {}, { retries: 0 }).catch(() => null),
    callFn<unknown>('system', 'info', {}, { retries: 0 }).catch(() => null),
    callFn<unknown>('system', 'board', {}, { retries: 0 }).catch(() => null),
    callFn<unknown>('uci', 'get', { config: 'system' }, { retries: 0 }).catch(() => null)
  ]);
  // A failed call or a reply with the wrong shape reads as "no data" (null), as before.
  const clock = (x: unknown) => (x == null ? null : parseOrNull(ClockReply, x));

  const routerEpochSec = parseUnixtime(clock(unixRes) ?? clock(localRes), clock(sysRes));
  const browserEpochSec = Math.floor(Date.now() / 1000);
  const buildDateRaw = (boardRes == null ? null : parseOrNull(BoardInfo, boardRes))?.release.builddate ?? 0;
  const buildDateSec = buildDateRaw > 1_500_000_000 ? buildDateRaw : 0;
  const driftSec = routerEpochSec > 0 ? Math.abs(browserEpochSec - routerEpochSec) : browserEpochSec;
  const beforeBuildDate = Boolean(buildDateSec > 0 && routerEpochSec > 0 && routerEpochSec < buildDateSec);
  const needsSync = routerEpochSec === 0 || beforeBuildDate || driftSec > 60;

  let zonename = 'UTC';
  let timezone = 'UTC';
  const vals = (sysUciRes == null ? null : parseOrNull(UciConfigReply, sysUciRes))?.values ?? {};
  for (const s of Object.values(vals)) {
    if (s['.type'] === 'system') {
      if (s.zonename) zonename = String(s.zonename);
      if (s.timezone) timezone = String(s.timezone);
      break;
    }
  }

  return { routerEpochSec, browserEpochSec, buildDateSec, driftSec, beforeBuildDate, needsSync, zonename, timezone };
}

export interface EnsureClockOptions {
  readOnly?: boolean;
  referenceEpochSec?: number;
  callFn?: CallFn;
  /** Only report drift (status 'needs_sync'); never write the router clock. Used on login. */
  detectOnly?: boolean;
}

/**
 * Mandatory first step of Login / Beacons / Join: verify router clock via `luci.getUnixtime` / `system.info`,
 * check browser clock sanity against firmware build date and optional Gateway/IAT reference, sync via
 * `luci.setLocaltime`, and verify by reading the time back.
 */
export async function ensureRouterClockSynced(opts: EnsureClockOptions = {}): Promise<ClockSyncResult> {
  const callFn = opts.callFn ?? call;
  let state: RouterTimeState;
  try {
    state = await readRouterTimeState(callFn);
  } catch (e) {
    return { status: 'error', message: errorText(e, tr('timeSync.couldNotReadRouterClock', 'Could not read router clock.')) };
  }

  if (!state.needsSync && !opts.referenceEpochSec) {
    return { status: 'ok', state, driftSec: state.driftSec, message: 'Router clock is in sync.' };
  }

  // Sanity guard against a wrong browser clock before pushing browser time to the router.
  if (state.buildDateSec > 0 && state.browserEpochSec < state.buildDateSec) {
    return {
      status: 'clock_suspect',
      state,
      driftSec: state.driftSec,
      message: "This computer's clock looks wrong (earlier than firmware build date). Confirm which time to use."
    };
  }
  if (opts.referenceEpochSec && Math.abs(state.browserEpochSec - opts.referenceEpochSec) > 300) {
    return {
      status: 'clock_suspect',
      state,
      driftSec: Math.abs(state.browserEpochSec - opts.referenceEpochSec),
      message: "This computer's clock disagrees with the Gateway by more than 5 minutes. Choose which clock to trust."
    };
  }

  if (!state.needsSync) {
    return { status: 'ok', state, driftSec: state.driftSec, message: 'Router clock is in sync.' };
  }
  if (opts.detectOnly) {
    return {
      status: 'needs_sync',
      state,
      driftSec: state.driftSec,
      message: `Router clock is off by ${formatClockOffset(state.driftSec)}. Fix it in System & Admin › Administration with “Sync with browser”.`
    };
  }
  if (opts.readOnly) {
    return {
      status: 'readonly_blocked',
      state,
      driftSec: state.driftSec,
      message: `Router clock is off by ${formatClockOffset(state.driftSec)} (read-only session cannot adjust time).`
    };
  }

  const prev = state.routerEpochSec;
  const target = opts.referenceEpochSec || Math.floor(Date.now() / 1000);
  try {
    await callFn('luci', 'setLocaltime', { localtime: target }, { retries: 0 });
  } catch (e) {
    return {
      status: 'error',
      state,
      message: (e as UbusError)?.message || 'Failed to update router clock. Run `date -s` over SSH if needed.'
    };
  }

  const after = await readRouterTimeState(callFn).catch(() => null);
  if (!after || Math.abs(after.routerEpochSec - target) > 30) {
    return {
      status: 'mismatch',
      state: after ?? state,
      previousEpochSec: prev,
      currentEpochSec: after?.routerEpochSec,
      message: 'Router clock read-back did not match after sync. Run `date -s YYYY-MM-DD\\ HH:MM:SS` over SSH.'
    };
  }

  const diffLabel = prev > 0 ? formatClockOffset(target - prev) : 'unset';
  return {
    status: 'corrected',
    state: after,
    previousEpochSec: prev,
    currentEpochSec: after.routerEpochSec,
    driftSec: state.driftSec,
    message: `Router clock corrected (was off by ${diffLabel}).`
  };
}

/** Enable Gateway's built-in sysntpd LAN server (`system.ntp.enable_server='1'`) safely with rollback. */
export async function enableGatewayNtpServer(readOnly = false): Promise<void> {
  if (readOnly) throw new Error(tr('timeSync.readOnlySessionCannotChange', 'Read-only session cannot change NTP settings.'));
  const ch = await callChecked(UciChanges, 'uci', 'changes', {}, { retries: 0 }).catch(() => ({ changes: {} as Record<string, unknown[]> }));
  if (ch.changes.system?.length) {
    throw new Error(tr('timeSync.pendingEditsExistInSystem', 'Pending edits exist in System settings (e.g. from LuCI). Apply or revert them first.'));
  }
  await uciSet('system', 'ntp', { enabled: '1', enable_server: '1' });
  await uciCommit('system');
  await callBatch([{ object: 'rc', method: 'init', params: { name: 'sysntpd', action: 'restart' } }]).catch(() => {});
}

export async function configureBeaconTimeAndCountry(opts: {
  gatewayIp: string;
  zonename?: string;
  timezone?: string;
  country?: string;
  applyTimezone: boolean;
  applyCountry: boolean;
  /** True when updating the Gateway itself: do not prepend its own IP as its upstream NTP server (CFG-01). */
  isGateway?: boolean;
}, client: UbusClient = defaultUbusClient): Promise<void> {
  const ch = await callChecked(UciChanges, 'uci', 'changes', {}, { retries: 0 }, client).catch(() => ({ changes: {} as Record<string, unknown[]> }));
  for (const cfg of ['system', 'wireless']) {
    if (ch.changes[cfg]?.length) {
      throw new Error(tr('timeSync.uncommittedChangesExistInE', 'Uncommitted changes exist in {cfg} (e.g. from LuCI). Commit or discard them first.', { cfg }));
    }
  }
  // A failed read must abort: treating it as "no servers" would overwrite the beacon's own NTP list.
  const sysVals = await getUciConfig('system', client).catch((e: unknown) => {
    throw new Error(tr('timeSync.couldNotReadTheSystem', 'Could not read the system settings on the beacon{v}. Nothing was changed.', { v: e instanceof Error && e.message ? `: ${e.message}` : '' }));
  });
  const sysSec = Object.entries(sysVals).find(([, s]) => s['.type'] === 'system')?.[0] || '@system[0]';
  const ntpSec = sysVals.ntp ? 'ntp' : (Object.entries(sysVals).find(([, s]) => s['.type'] === 'timeserver')?.[0] || 'ntp');
  const existingServers: string[] = Array.isArray(sysVals?.[ntpSec]?.server) ? (sysVals[ntpSec]!.server as unknown[]).map(String) : [];
  const nextServers = opts.isGateway
    ? existingServers.filter((s) => s && s !== opts.gatewayIp)
    : [opts.gatewayIp, ...existingServers.filter((s) => s !== opts.gatewayIp)].filter(Boolean);
  if (nextServers.length === 0 || (!opts.isGateway && nextServers.length <= 1)) {
    nextServers.push('0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org');
  }
  // Read everything first so a failed read leaves nothing staged.
  let wUci: Record<string, UciSection> = {};
  if (opts.applyCountry) {
    wUci = await getUciConfig('wireless', client).catch((e: unknown) => {
      throw new Error(tr('timeSync.couldNotReadTheWi', 'Could not read the Wi-Fi settings on the beacon{v}. Nothing was changed.', { v: e instanceof Error && e.message ? `: ${e.message}` : '' }));
    });
  }
  await client.uciSet('system', ntpSec, { enabled: '1', server: nextServers });

  if (opts.applyTimezone && (opts.zonename || opts.timezone)) {
    const patch: Record<string, string> = {};
    if (opts.zonename) patch.zonename = opts.zonename;
    if (opts.timezone) patch.timezone = opts.timezone;
    await client.uciSet('system', sysSec, patch);
  }

  let wifiChanged = false;
  if (opts.applyCountry) {
    const wantCountry = (opts.country || '').trim().toUpperCase();
    for (const [sec, val] of Object.entries(wUci)) {
      if (val['.type'] !== 'wifi-device') continue;
      const curCountry = String(val.country || '').trim().toUpperCase();
      if (wantCountry && curCountry !== wantCountry) {
        await client.uciSet('wireless', sec, { country: wantCountry });
        wifiChanged = true;
      } else if (!wantCountry && curCountry) {
        await client.uciDelete('wireless', sec, 'country').catch(() => {});
        wifiChanged = true;
      }
    }
  }

  // Apply with rollback and confirm only once the router keeps answering (a wireless country
  // change reloads radios by itself, so nothing is reloaded after the confirm: S-37). Without the confirm rpcd would silently revert this after its timer.
  await applyWithVerifiedConfirm({ client, configs: wifiChanged ? ['system', 'wireless'] : ['system'], timeout: 90 });
  await client.call('rc', 'init', { name: 'sysntpd', action: 'restart' }, { retries: 0 }).catch(() => {});
}
