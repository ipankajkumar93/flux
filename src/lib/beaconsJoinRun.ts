// Beacons → Join an existing mesh: the steps that talk to the router (preview, join, AP conversion).
// Lockout-capable: a LAN address change or the Wired-AP conversion always runs under apply-with-rollback.
import { applyWiredAp, finalizeApServices, type ApState } from './apMode';
import { startRollbackConfirm } from './confirm';
import { DEFAULT_NETMASK, OPENWRT_LAN_IP } from './defaults';
import { errorText } from './errors';
import { unwrapJoinCodeEnvelope } from './meshCrypto';
import { setPassword } from './system';
import { ensureRouterClockSynced, type ClockSyncResult } from './timeSync';
import { call } from './ubus';
import type { JoinPreview } from './beaconsView';

export interface JoinRunDeps {
  call: typeof call;
  setPassword: (password: string) => Promise<unknown>;
  applyWiredAp: typeof applyWiredAp;
  finalizeApServices: typeof finalizeApServices;
  startRollbackConfirm: typeof startRollbackConfirm;
  ensureRouterClockSynced: typeof ensureRouterClockSynced;
}

const defaultDeps: JoinRunDeps = {
  call,
  setPassword: (password) => setPassword(password),
  applyWiredAp: (opts) => applyWiredAp(opts),
  finalizeApServices: (disable) => finalizeApServices(disable),
  startRollbackConfirm,
  ensureRouterClockSynced
};

/** What the join steps need from the page. */
export interface JoinUi {
  toast: (message: string, kind: 'success' | 'error' | 'info') => void;
  /** Close the join dialog and clear the pasted code and secret. */
  closeAndClear: () => void;
  load: (forceRefresh?: boolean, silent?: boolean) => Promise<void>;
}

/** The unwrapped Join code and the secret flux.mesh expects with it. */
export interface JoinSecret {
  joinCode: string;
  pin: string;
}

/** The Join code unwrapped with the pasted secret (and any Gateway password it carries), or why not. */
export function unwrapJoinSecret(
  code: string,
  secret: string
): { ok: true; secret: JoinSecret; gwPassword: string } | { ok: false; message: string } {
  const unwrapped = unwrapJoinCodeEnvelope(code, secret);
  if (!unwrapped.ok) return { ok: false, message: unwrapped.message || "That join code or PIN isn't valid" };
  return {
    ok: true,
    secret: { joinCode: unwrapped.joinCode, pin: unwrapped.pin || secret },
    gwPassword: unwrapped.gwPassword || ''
  };
}

/** Copy the Gateway's root password to this router (only when the user kept the option on). */
export interface PasswordSync {
  enabled: boolean;
  password: string;
}

export type PreviewOutcome =
  | { kind: 'blocked'; clock: ClockSyncResult }
  | { kind: 'invalid'; clock: ClockSyncResult; message: string }
  | { kind: 'ok'; clock: ClockSyncResult; secret: JoinSecret; preview: JoinPreview | null; gwPassword: string };

/**
 * Before anything changes: check this router's clock (join codes expire), unwrap the code with the
 * secret, and ask flux.mesh what joining would do. `preview` is null on an older flux-mesh without
 * preview_join (the dialog then falls back to this router's own LAN settings).
 */
export async function previewJoin(
  code: string,
  secret: string,
  readOnly: boolean,
  deps: JoinRunDeps = defaultDeps
): Promise<PreviewOutcome> {
  // §0.B2 Mandatory first step: verify & correct router clock before decoding Join Code TTL or making edits
  const clock = await deps.ensureRouterClockSynced({ readOnly });
  if (clock.status === 'readonly_blocked' || clock.status === 'clock_suspect' || clock.status === 'mismatch') {
    return { kind: 'blocked', clock };
  }
  const unwrapped = unwrapJoinSecret(code, secret);
  if (!unwrapped.ok) return { kind: 'invalid', clock, message: unwrapped.message };
  const joinSecret = unwrapped.secret;
  const p = await deps
    .call<JoinPreview>('flux.mesh', 'preview_join', { code: joinSecret.joinCode, pin: joinSecret.pin }, { retries: 0 })
    .catch(() => null);
  if (p && !p.ok) return { kind: 'invalid', clock, message: p.message || "That join code or PIN isn't valid" };
  return {
    kind: 'ok',
    clock,
    secret: joinSecret,
    preview: p && p.ok ? p : null,
    gwPassword: unwrapped.gwPassword
  };
}

async function syncPassword(done: string, sync: PasswordSync, ui: JoinUi, deps: JoinRunDeps) {
  if (!sync.enabled || sync.password.length === 0) return;
  try {
    await deps.setPassword(sync.password);
  } catch (pwErr) {
    ui.toast(`${done}, but password sync failed: ${errorText(pwErr, 'error')}`, 'error');
  }
}

export interface MonitorJoinArgs {
  secret: JoinSecret;
  syncTimeAndCountry: boolean;
  password: PasswordSync;
  /** Also move this router's LAN to a conflict-free address (under rollback). */
  lanMove: { ip: string; mask: string } | null;
}

/** Join as a Monitored AP: routing, Wi-Fi and firewall stay as they are. Throws on ubus errors. */
export async function executeMonitorJoin(
  a: MonitorJoinArgs,
  ui: JoinUi,
  deps: JoinRunDeps = defaultDeps
): Promise<void> {
  const r = await deps.call<{ ok?: boolean; message?: string }>(
    'flux.mesh',
    'join',
    {
      code: a.secret.joinCode,
      pin: a.secret.pin,
      monitor: true,
      ntp_sync: a.syncTimeAndCountry,
      country_sync: a.syncTimeAndCountry
    },
    { retries: 0 }
  );
  if (!r || !r.ok) {
    ui.toast(r?.message || "That join code isn't valid", 'error');
    return;
  }
  await syncPassword('Joined', a.password, ui, deps);

  if (a.lanMove) {
    const { ip, mask } = a.lanMove;
    await deps.call('uci', 'set', { config: 'network', section: 'lan', values: { ipaddr: ip, netmask: mask } });
    await deps.call('uci', 'apply', { rollback: true, timeout: 90 });
    ui.closeAndClear();
    deps.startRollbackConfirm('Monitored AP LAN IP change', {
      timeout: 90,
      newIp: ip,
      onKeep: () => {
        void deps.call('flux.mesh', 'status', {}, { retries: 0 }).catch(() => {});
        void ui.load(true);
      },
      onRevert: ui.load
    });
    return;
  }

  ui.closeAndClear();
  ui.toast(r.message || 'Added as Monitored AP', 'success');
  await ui.load();
}

export interface AdoptJoinArgs {
  secret: JoinSecret;
  password: PasswordSync;
  apState: ApState | null;
  /** This router's network must be rewritten (see adoptChangesNetwork). */
  netChanged: boolean;
  proto: 'static' | 'dhcp';
  ip: string;
  gw: string;
  preview: JoinPreview | null;
}

/** Join as an Adopted AP, then convert this router to a Wired Access Point under rollback. Throws on ubus errors. */
export async function executeAdoptJoin(a: AdoptJoinArgs, ui: JoinUi, deps: JoinRunDeps = defaultDeps): Promise<void> {
  const r = await deps.call<{ ok?: boolean; ssid?: string; message?: string }>(
    'flux.mesh',
    'join',
    { code: a.secret.joinCode, pin: a.secret.pin, monitor: false, ntp_sync: true, country_sync: true },
    { retries: 0 }
  );
  if (!r || !r.ok) {
    ui.toast(r?.message || "That join code isn't valid", 'error');
    return;
  }
  await syncPassword('Adopted', a.password, ui, deps);
  ui.closeAndClear();
  ui.toast(r.message || 'Adopted into mesh', 'success');

  const ap = a.apState;
  if (ap && a.netChanged) {
    await deps.applyWiredAp({
      state: ap,
      lanProto: a.proto,
      lanIp: a.ip,
      lanNetmask: a.preview?.mask || ap.lanNetmask || DEFAULT_NETMASK,
      lanGateway: a.gw,
      lanDns: a.gw || a.preview?.main_ip || ap.lanDns || OPENWRT_LAN_IP,
      includeWanPort: Boolean(ap.canBridgeWanPort),
      disableServices: true,
      syncWifi: false,
      wifiSsid: r.ssid || '',
      wifiEncryption: 'sae-mixed',
      wifiKey: '',
      fastRoaming: true
    });
    const newIp = a.proto === 'static' && a.ip !== ap.lanIp ? a.ip : undefined;
    deps.startRollbackConfirm('Wired Access Point & Mesh Join', {
      timeout: 90,
      ...(newIp !== undefined ? { newIp } : {}),
      onKeep: async () => {
        await deps.finalizeApServices(true);
        await ui.load();
      },
      onRevert: ui.load
    });
    return;
  }

  await ui.load();
}
