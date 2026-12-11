// Minimal ubus JSON-RPC client for uhttpd-mod-ubus (the /ubus endpoint).
//
// Every call is: POST /ubus  { jsonrpc, id, method:"call", params:[session,obj,method,args] }
// and the reply's `result` is a tuple [status, data] where status 0 === OK.
// uhttpd-mod-ubus also accepts a JSON array of calls for single-round-trip batching.

export const UBUS_URL = '/ubus';
const NULL_SESSION = '00000000000000000000000000000000';

// Dev-only mock backend (tree-shaken from production builds).
import { get } from 'svelte/store';
import { MOCK_ENABLED, mockCall } from './mockUbus';
import { session, reloginRequired, routerReachable, stagedCount, externalUciConfigs, rebootingState } from './stores';

const SESSION_KEY = 'flux-session';
const DEFAULT_TIMEOUT_MS = 15_000;

function loadSession(): string {
  try {
    const id = sessionStorage.getItem(SESSION_KEY);
    if (id && /^[0-9a-f]{32}$/.test(id)) return id;
  } catch { /* storage may be unavailable */ }
  return NULL_SESSION;
}

let sessionId = MOCK_ENABLED ? NULL_SESSION : loadSession();
let rpcId = 1;
let hadActiveSession = false;
let keepAliveTimer: ReturnType<typeof setInterval> | undefined;

export function setSession(id: string) {
  sessionId = id;
  hadActiveSession = !!id && id !== NULL_SESSION;
  try {
    if (id && id !== NULL_SESSION) sessionStorage.setItem(SESSION_KEY, id);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch { /* storage may be unavailable */ }
  syncKeepAlive();
}
export function getSession() {
  return sessionId;
}

function syncKeepAlive() {
  if (keepAliveTimer) {
    clearInterval(keepAliveTimer);
    keepAliveTimer = undefined;
  }
  if (MOCK_ENABLED || sessionId === NULL_SESSION || typeof setInterval === 'undefined') return;
  // Refresh rpcd sliding session every 3 minutes when tab is visible.
  keepAliveTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (sessionId === NULL_SESSION) return;
    void call('session', 'access', {}).catch(() => { /* handled inside denied() */ });
  }, 180_000);
}

function detectReadOnly(acls: Record<string, any> | undefined): boolean {
  if (!acls || typeof acls !== 'object') return false;
  const groups = acls['access-group'];
  if (groups && typeof groups === 'object') {
    const hasAdminWrite = Array.isArray(groups.flux) && groups.flux.includes('write');
    if (hasAdminWrite) return false;
    if (groups['flux-readonly'] || Object.keys(groups).length > 0) {
      const hasAnyWrite = Object.values(groups).some((v) => Array.isArray(v) && v.includes('write'));
      if (!hasAnyWrite) return true;
    }
  }
  const ubusAcl = acls.ubus;
  if (ubusAcl && typeof ubusAcl === 'object' && Object.keys(ubusAcl).length > 0) {
    const uciMethods = ubusAcl.uci;
    if (Array.isArray(uciMethods) && !uciMethods.includes('apply') && !uciMethods.includes('set')) {
      return true;
    }
  }
  return false;
}

/**
 * Restore a persisted session on app boot. Returns the username if a token was
 * stored AND is still valid server-side, otherwise null (and clears the token).
 */
export async function restoreSession(): Promise<string | null> {
  if (MOCK_ENABLED || sessionId === NULL_SESSION) return null;
  try {
    await call('session', 'access', {});
    try {
      const info = await call<{ values?: { username?: string }; acls?: Record<string, any> }>('session', 'get', {});
      const readOnly = detectReadOnly(info?.acls);
      const username = info?.values?.username ?? 'root';
      session.set({ username, readOnly });
      hadActiveSession = true;
      syncKeepAlive();
      return username;
    } catch {
      hadActiveSession = true;
      syncKeepAlive();
      return 'root';
    }
  } catch {
    setSession(NULL_SESSION);
    return null;
  }
}

// ubus status codes (ubus_msg_status)
const STATUS = [
  'OK', 'INVALID_COMMAND', 'INVALID_ARGUMENT', 'METHOD_NOT_FOUND', 'NOT_FOUND',
  'NO_DATA', 'PERMISSION_DENIED', 'TIMEOUT', 'NOT_SUPPORTED', 'UNKNOWN', 'CONNECTION_FAILED'
];

export class UbusError extends Error {
  constructor(public code: number, message: string) {
    super(message);
    this.name = 'UbusError';
  }
}

export interface CallOptions {
  timeoutMs?: number;
  retries?: number;
}

const IDEMPOTENT_OBJECTS = new Set([
  'system', 'network.interface', 'network.device', 'network.wireless',
  'luci-rpc', 'iwinfo', 'log', 'rc'
]);

function isIdempotentRead(object: string, method: string): boolean {
  if (object === 'uci' && (method === 'get' || method === 'state' || method === 'changes')) return true;
  if (object === 'file' && (method === 'read' || method === 'stat' || method === 'list')) return true;
  if (object === 'luci' && method.startsWith('get')) return true;
  if (object.startsWith('hostapd.') && method === 'get_clients') return true;
  if (object === 'session' && (method === 'access' || method === 'get' || method === 'list')) return true;
  if (IDEMPOTENT_OBJECTS.has(object) && method !== 'reboot' && method !== 'init' && method !== 'up' && method !== 'down') {
    return true;
  }
  return false;
}

async function fetchJson(payload: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<any> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(UBUS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctl?.signal
    });
    routerReachable.set(true);
    if (!res.ok) throw new UbusError(-1, `HTTP ${res.status}`);
    try {
      return await res.json();
    } catch (parseErr: any) {
      if (parseErr?.name === 'AbortError') throw parseErr;
      // The router answered, but not with JSON (captive portal, proxy error page, uhttpd
      // serving HTML for /ubus). It is reachable, so don't flip routerReachable to false.
      throw new UbusError(-1, 'The router returned an unexpected (non-JSON) response.');
    }
  } catch (e: any) {
    if (e instanceof UbusError) throw e;
    const isAbort = e?.name === 'AbortError';
    if (!isAbort) routerReachable.set(false);
    throw new UbusError(isAbort ? 7 : -1, isAbort ? 'Request timed out' : (e?.message || 'Router unreachable'));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function unwrapRpcReply(json: any): unknown {
  if (json?.error) {
    throw new UbusError(json.error.code ?? -1, json.error.message ?? 'RPC error');
  }
  const result = json?.result;
  if (Array.isArray(result)) {
    const [status, data] = result;
    if (status !== 0) throw new UbusError(status, STATUS[status] ?? `ubus status ${status}`);
    return data;
  }
  return result;
}

export async function call<T = unknown>(
  object: string,
  method: string,
  params: Record<string, unknown> = {},
  opts: CallOptions = {}
): Promise<T> {
  if (MOCK_ENABLED) {
    await new Promise((r) => setTimeout(r, 80));
    return mockCall(object, method, params) as T;
  }

  const maxRetries = opts.retries ?? (isIdempotentRead(object, method) ? 1 : 0);
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const body = {
      jsonrpc: '2.0',
      id: rpcId++,
      method: 'call',
      params: [sessionId, object, method, params]
    };
    try {
      const json = await fetchJson(body, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      try {
        return unwrapRpcReply(json) as T;
      } catch (err) {
        if (err instanceof UbusError) throw await denied(err, object);
        throw err;
      }
    } catch (err) {
      lastErr = err;
      const retryable = err instanceof UbusError && (err.code === -1 || err.code === 7);
      if (!retryable || attempt >= maxRetries) throw err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw lastErr;
}

export interface BatchReq {
  object: string;
  method: string;
  params?: Record<string, unknown>;
}
export type BatchResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: UbusError };

/**
 * Execute multiple ubus calls in a single HTTP POST JSON-RPC batch array.
 * uhttpd-mod-ubus processes the array in one round-trip and returns matching responses.
 */
export async function callBatch(reqs: BatchReq[], timeoutMs = DEFAULT_TIMEOUT_MS): Promise<BatchResult[]> {
  if (!reqs.length) return [];
  if (MOCK_ENABLED) {
    await new Promise((r) => setTimeout(r, 80));
    return reqs.map((r) => {
      try {
        return { ok: true, data: mockCall(r.object, r.method, r.params ?? {}) };
      } catch (e: any) {
        return { ok: false, error: e instanceof UbusError ? e : new UbusError(-1, String(e?.message || e)) };
      }
    });
  }

  const ids = reqs.map(() => rpcId++);
  const payload = reqs.map((r, i) => ({
    jsonrpc: '2.0',
    id: ids[i],
    method: 'call',
    params: [sessionId, r.object, r.method, r.params ?? {}]
  }));

  const raw = await fetchJson(payload, timeoutMs);
  const arr = Array.isArray(raw) ? raw : [raw];
  const byId = new Map<number, any>();
  for (const item of arr) {
    if (item && typeof item.id === 'number') byId.set(item.id, item);
  }
  // A non-array reply carrying `error` (e.g. "Parse error") answers the whole batch.
  const batchError = !Array.isArray(raw) && raw?.error ? raw : null;

  const out: BatchResult[] = [];
  for (let i = 0; i < reqs.length; i++) {
    // Correlate strictly by id. Positional matching is only allowed for a reply that
    // carries no numeric id at all; otherwise a missing reply would silently be given
    // another call's data.
    let item = byId.get(ids[i]);
    if (item === undefined && Array.isArray(raw) && raw.length === reqs.length) {
      const positional = raw[i];
      if (positional && typeof positional.id !== 'number') item = positional;
    }
    try {
      if (item === undefined) {
        if (batchError) unwrapRpcReply(batchError); // throws the router's error
        throw new UbusError(-1, 'The router sent no reply for this request.');
      }
      out.push({ ok: true, data: unwrapRpcReply(item) });
    } catch (err) {
      const uerr = err instanceof UbusError ? await denied(err, reqs[i].object) : new UbusError(-1, String(err));
      out.push({ ok: false, error: uerr });
    }
  }
  return out;
}

/**
 * Distinguish ACL denial from expired session via `session access`.
 * When expired while signed in, keep Shell mounted and open Re-Login Modal
 * so unsaved form edits are never lost.
 */
const SESSION_EXPIRED_MSG = 'Your session expired. Please sign in again.';

/**
 * One in-flight `session access` probe shared by every concurrent denial. Polling screens
 * routinely have several requests in flight when a session expires; each used to probe and
 * handle expiry on its own, and the second handler saw `hadActiveSession` already cleared
 * by the first and logged the user out (unmounting the Shell and losing unsaved edits).
 */
let sessionProbe: Promise<boolean> | null = null;

function sessionStillValid(): Promise<boolean> {
  if (!sessionProbe) {
    sessionProbe = (async () => {
      try {
        await call('session', 'access', {}, { retries: 0 });
        return true;
      } catch {
        return false;
      }
    })().finally(() => { sessionProbe = null; });
  }
  return sessionProbe;
}

async function denied(err: UbusError, object: string): Promise<UbusError> {
  const isDenial = err.code === 6 || err.code === -32002;
  if (!isDenial || object === 'session') return err;
  if (sessionId === NULL_SESSION) {
    // A sibling request already handled the expiry; report it the same way.
    return get(reloginRequired) ? new UbusError(err.code, SESSION_EXPIRED_MSG) : err;
  }
  if (get(rebootingState).active) return err;

  const sidAtDenial = sessionId;
  if (await sessionStillValid()) return err; // session is fine: a real ACL denial

  // Expired. Exactly one continuation (the first to resume) clears the session and picks
  // relogin-vs-login; the rest find the session already changed and only report the error.
  if (sessionId === sidAtDenial) {
    const wasActive = hadActiveSession;
    setSession(NULL_SESSION);
    if (wasActive) {
      reloginRequired.set(true);
    } else {
      session.set({ username: null, readOnly: false });
    }
  }
  return new UbusError(err.code, SESSION_EXPIRED_MSG);
}

/** `ubus list <pattern>` over JSON-RPC: object name -> its methods. */
export async function listObjects(pattern = '*'): Promise<Record<string, Record<string, unknown>>> {
  if (MOCK_ENABLED) return mockCall('__list__', pattern, {}) as Record<string, Record<string, unknown>>;
  const json = await fetchJson({
    jsonrpc: '2.0',
    id: rpcId++,
    method: 'list',
    params: [sessionId, pattern]
  });
  if (json?.error) throw new UbusError(json.error.code ?? -1, json.error.message ?? 'RPC error');
  return (json?.result && typeof json.result === 'object' ? json.result : {}) as Record<string, Record<string, unknown>>;
}

export interface LoginResult {
  ubus_rpc_session: string;
  timeout: number;
  expires: number;
  acls: Record<string, unknown>;
  data: { username: string };
}

let volatileCreds: { username: string; password: string } | null = null;
const logoutHooks: (() => void)[] = [];

/** Volatile JS-memory-only login credentials (never persisted to storage or flash) for Option A multi-AP auto-auth. */
export function getVolatileAuthCreds(): { username: string; password: string } | null {
  return volatileCreds ? { ...volatileCreds } : null;
}

export function setVolatileGatewayPassword(password: string): void {
  if (volatileCreds) volatileCreds = { ...volatileCreds, password };
}

export function registerLogoutHook(fn: () => void): void {
  if (!logoutHooks.includes(fn)) logoutHooks.push(fn);
}

export async function login(username: string, password: string): Promise<LoginResult> {
  const prev = sessionId;
  sessionId = NULL_SESSION;
  try {
    const data = await call<LoginResult>('session', 'login', { username, password, timeout: 1800 }, { retries: 0 });
    setSession(data.ubus_rpc_session);
    volatileCreds = { username: data.data?.username ?? username, password };
    reloginRequired.set(false);
    rebootingState.set({ active: false, startedAt: 0, reason: '' });
    const readOnly = detectReadOnly(data.acls as Record<string, any>);
    session.set({ username: data.data?.username ?? username, readOnly });
    return data;
  } catch (e) {
    setSession(prev);
    throw e;
  }
}

export async function logout(): Promise<void> {
  hadActiveSession = false;
  volatileCreds = null;
  for (const fn of logoutHooks) {
    try { fn(); } catch { /* ignore */ }
  }
  reloginRequired.set(false);
  rebootingState.set({ active: false, startedAt: 0, reason: '' });
  try {
    await call('session', 'destroy', {}, { retries: 0 });
  } catch {
    /* already expired or unreachable: local sign-out still applies */
  } finally {
    setSession(NULL_SESSION);
    session.set({ username: null, readOnly: false });
  }
}

// ---- Convenience wrappers over UCI (used across screens) -------------------

export function uciGet(config: string, section?: string, option?: string) {
  const args: Record<string, unknown> = { config };
  if (section) args.section = section;
  if (option) args.option = option;
  return call<Record<string, unknown>>('uci', 'get', args);
}

const staged = new Set<string>();
let mutationOps = 0;

function updateStagedStore() {
  stagedCount.set(staged.size ? Math.max(mutationOps, staged.size) : 0);
}

export function getStagedConfigs(): string[] {
  return [...staged];
}

/**
 * Inspect `uci changes` for uncommitted edits staged outside Flux's active session
 * (e.g. pending LuCI or SSH edits) so we never silently commit another user's work.
 */
export async function findExternalUciChanges(targetConfigs?: string[]): Promise<Record<string, unknown[][]>> {
  // Throws when `uci changes` cannot be read. Callers must treat that as "unknown" and refuse
  // or warn; returning {} here used to make an unreadable router look like "nothing pending".
  const r = await uciChanges();
  const all = r?.changes ?? {};
  const external: Record<string, unknown[][]> = {};
  for (const [cfg, ops] of Object.entries(all)) {
    if (targetConfigs && !targetConfigs.includes(cfg)) continue;
    if (!staged.has(cfg) && Array.isArray(ops) && ops.length) {
      external[cfg] = ops;
    }
  }
  if (!targetConfigs) {
    externalUciConfigs.set(Object.keys(external));
  }
  return external;
}

/** Configs Flux staged and has not yet applied/discarded in the current burst of edits. */
let flowConfigs = new Set<string>();
let lastStageSettledAt = 0;
/** Staged edits that follow each other within this gap belong to one logical flow. */
const FLOW_GAP_MS = 10_000;
/** Configs included in the most recent successful apply (used to scope a later rollback). */
let lastApplied: string[] = [];

export function getLastAppliedConfigs(): string[] {
  return [...lastApplied];
}

async function discardStaged(only?: string[]): Promise<void> {
  const configs = only ? [...new Set(only)].filter((c) => staged.has(c)) : [...staged];
  for (const c of configs) staged.delete(c);
  for (const c of configs) flowConfigs.delete(c);
  if (!staged.size) mutationOps = 0;
  updateStagedStore();
  for (const config of configs) {
    try { await call('uci', 'revert', { config }); } catch { /* best effort */ }
  }
}

function errorCode(e: unknown): number | null {
  if (e instanceof UbusError) return e.code;
  const code = (e as any)?.code;
  return typeof code === 'number' ? code : null;
}

async function stage<T>(
  config: string,
  op: Promise<T>,
  opts: { ignoreMissing?: boolean } = {}
): Promise<T> {
  // A new flow starts when the previous staging settled long ago; edits left pending since
  // then (e.g. Segments awaiting review in the ChangesBar) must survive this flow failing.
  if (Date.now() - lastStageSettledAt > FLOW_GAP_MS) flowConfigs = new Set();
  const hadConfig = staged.has(config);
  staged.add(config);
  flowConfigs.add(config);
  mutationOps++;
  updateStagedStore();
  try {
    return await op;
  } catch (e) {
    const code = errorCode(e);
    // OpenWrt rpcd returns NOT_FOUND (4) or NO_DATA (5) when deleting an absent UCI option;
    // treat optional option deletion as a no-op so prior staged edits in the tx are not reverted.
    if (opts.ignoreMissing && (code === 4 || code === 5)) {
      if (!hadConfig) { staged.delete(config); flowConfigs.delete(config); }
      mutationOps = Math.max(0, mutationOps - 1);
      updateStagedStore();
      return undefined as T;
    }
    // Revert only what this flow staged, not unrelated edits another screen left pending.
    await discardStaged([...flowConfigs, config]);
    throw e;
  } finally {
    lastStageSettledAt = Date.now();
  }
}

async function applyStaged<T>(op: Promise<T>, skipDiscardOnNetErr = false): Promise<T> {
  const appliedNow = [...staged];
  try {
    const r = await op;
    lastApplied = appliedNow;
    staged.clear();
    flowConfigs.clear();
    mutationOps = 0;
    updateStagedStore();
    return r;
  } catch (e) {
    if (skipDiscardOnNetErr && (errorCode(e) === -1 || errorCode(e) === 7)) {
      lastApplied = appliedNow;
      staged.clear();
      flowConfigs.clear();
      mutationOps = 0;
      updateStagedStore();
      return undefined as T;
    }
    await discardStaged();
    if (errorCode(e) === 5) {
      throw new UbusError(5, 'No pending configuration changes to apply.');
    }
    throw e;
  }
}

export function uciSet(config: string, section: string, values: Record<string, unknown>) {
  return stage(config, call('uci', 'set', { config, section, values }));
}
export function uciAdd(config: string, type: string, name: string | undefined, values: Record<string, unknown> = {}) {
  return stage(config, call<{ section: string }>('uci', 'add', name ? { config, type, name, values } : { config, type, values }));
}
export function uciDelete(config: string, section: string, option?: string) {
  return stage(
    config,
    call('uci', 'delete', option ? { config, section, option } : { config, section }),
    { ignoreMissing: option !== undefined }
  );
}
export function uciRename(config: string, section: string, name: string) {
  return stage(config, call('uci', 'rename', { config, section, name }));
}
export function uciOrder(config: string, sections: string[]) {
  return stage(config, call('uci', 'order', { config, sections }));
}
export function uciChanges(config?: string) {
  return call<{ changes?: Record<string, unknown[][]> }>('uci', 'changes', config ? { config } : {});
}
export async function uciRevert(config?: string) {
  if (config) {
    await call('uci', 'revert', { config });
    staged.delete(config);
    if (!staged.size) mutationOps = 0;
    updateStagedStore();
    return;
  }
  await discardStaged();
  // Also revert any session-staged changes we didn't track locally.
  try {
    const r = await uciChanges();
    const keys = Object.keys(r?.changes ?? {});
    for (const c of keys) await call('uci', 'revert', { config: c }).catch(() => {});
  } catch { /* ignore */ }
}
export function uciCommit(config: string) {
  return applyStaged(call('uci', 'commit', { config }));
}
/** Commit staged changes and reload affected services (no rollback window). */
export function uciApply() {
  return applyStaged(call('uci', 'apply', { rollback: false }));
}
/**
 * Extra seconds the router waits beyond the countdown the UI shows. The UI countdown and the
 * router's rollback timer start at slightly different moments and a "Keep" click needs a few
 * seconds to arrive, so equal values let the router revert just before a valid confirm lands.
 */
export const ROLLBACK_MARGIN_S = 20;

/** `timeout` is the time the user is given to confirm; the router timer is `timeout` + margin. */
export function routerRollbackTimeout(timeout: number): number {
  return Math.max(1, Math.trunc(timeout)) + ROLLBACK_MARGIN_S;
}

/**
 * A transport failure or timeout on `uci apply` leaves the outcome unknown: the router may
 * have applied the change and started its rollback timer. Say so, rather than a bare
 * "timed out", so the user does not retry blindly or assume nothing happened.
 */
export function explainUnknownApply(e: unknown, routerTimeoutS: number): unknown {
  const code = errorCode(e);
  if (code !== -1 && code !== 7) return e;
  return new UbusError(
    code,
    `The router did not answer in time, so it is unclear whether the change was applied. ` +
    `If it was, the router undoes it by itself in about ${routerTimeoutS} seconds. Check the router, then try again.`
  );
}

/** Apply with a rollback timer. The router waits `timeout` + ROLLBACK_MARGIN_S before reverting. */
export async function uciApplyRollback(timeout = 120, expectIpChange = false) {
  const routerTimeout = routerRollbackTimeout(timeout);
  try {
    return await applyStaged(
      call('uci', 'apply', { rollback: true, timeout: routerTimeout }, expectIpChange ? { timeoutMs: 8000 } : {}),
      expectIpChange
    );
  } catch (e) {
    throw explainUnknownApply(e, routerTimeout);
  }
}
export function uciConfirm() {
  return call('uci', 'confirm', {});
}
export function uciRollback() {
  return call('uci', 'rollback', {});
}

export interface UbusClient {
  targetIp: string;
  getSession: () => string;
  setSession: (id: string) => void;
  getTransportScheme: () => 'https' | 'http' | '';
  isReadOnly: () => boolean;
  call: <T = unknown>(object: string, method: string, params?: Record<string, unknown>, opts?: CallOptions) => Promise<T>;
  callBatch: (reqs: BatchReq[], timeoutMs?: number) => Promise<BatchResult[]>;
  listObjects: (pattern?: string) => Promise<Record<string, Record<string, unknown>>>;
  login: (username: string, password: string) => Promise<LoginResult>;
  logout: () => Promise<void>;
  uciGet: (config: string, section?: string, option?: string) => Promise<Record<string, unknown>>;
  uciSet: (config: string, section: string, values: Record<string, unknown>) => Promise<unknown>;
  uciAdd: (config: string, type: string, name: string | undefined, values?: Record<string, unknown>) => Promise<{ section: string }>;
  uciDelete: (config: string, section: string, option?: string) => Promise<unknown>;
  uciRename: (config: string, section: string, name: string) => Promise<unknown>;
  uciOrder: (config: string, sections: string[]) => Promise<unknown>;
  uciChanges: (config?: string) => Promise<{ changes?: Record<string, unknown[][]> }>;
  uciRevert: (config?: string) => Promise<void>;
  uciCommit: (config: string) => Promise<unknown>;
  uciApply: () => Promise<unknown>;
  uciApplyRollback: (timeout?: number, expectIpChange?: boolean) => Promise<unknown>;
  uciConfirm: () => Promise<unknown>;
  uciRollback: () => Promise<unknown>;
  findExternalUciChanges: (targetConfigs?: string[]) => Promise<Record<string, unknown[][]>>;
  /** Configs included in this client's most recent apply, so a rollback can revert just those. */
  lastAppliedConfigs?: () => string[];
}

export const defaultUbusClient: UbusClient = {
  targetIp: '',
  getSession,
  setSession,
  getTransportScheme: () => (typeof location !== 'undefined' && location.protocol === 'https:' ? 'https' : 'http'),
  isReadOnly: () => Boolean(get(session).readOnly),
  call,
  callBatch,
  listObjects,
  login,
  logout,
  uciGet,
  uciSet,
  uciAdd,
  uciDelete,
  uciRename,
  uciOrder,
  uciChanges,
  uciRevert,
  uciCommit,
  uciApply,
  uciApplyRollback,
  uciConfirm,
  uciRollback,
  findExternalUciChanges,
  lastAppliedConfigs: getLastAppliedConfigs
};

export interface CreateUbusClientOptions {
  targetIp?: string;
  preferredScheme?: 'https' | 'http' | '';
  initialSession?: {
    token: string;
    readOnly?: boolean;
    scheme?: 'https' | 'http' | '';
  };
  onSessionExpired?: (ip: string) => void;
}

/**
 * Create a scoped UbusClient targeting either the local Gateway (`targetIp` empty)
 * or a remote LAN beacon proxied strictly via the hardened `flux.ap` rpcd relay.
 * Passwords stay strictly in volatile JS memory (never written to web storage).
 */
export function createUbusClient(options: CreateUbusClientOptions = {}): UbusClient {
  const targetIp = (options.targetIp || '').trim();
  if (!targetIp) return defaultUbusClient;

  const initTok = options.initialSession?.token && /^[0-9a-f]{32}$/.test(options.initialSession.token)
    ? options.initialSession.token
    : NULL_SESSION;
  let remoteSession = initTok;
  let remoteReadOnly = initTok !== NULL_SESSION && Boolean(options.initialSession?.readOnly);
  let remoteScheme: 'https' | 'http' | '' = options.initialSession?.scheme ?? options.preferredScheme ?? '';
  let remoteRpcId = 1;
  const remoteStaged = new Set<string>();

  async function relayRpc(payload: unknown, timeoutMs = 10_000): Promise<any> {
    const res = await call<{
      ok?: boolean;
      scheme?: 'https' | 'http';
      error?: string;
      response?: any;
    }>(
      'flux.ap',
      'call',
      {
        ip: targetIp,
        body: payload,
        ...(remoteScheme ? { scheme: remoteScheme } : {}),
        timeout_ms: timeoutMs
      },
      { retries: 0, timeoutMs: timeoutMs + 2500 }
    );
    if (!res?.ok) {
      throw new UbusError(-1, res?.error || `Beacon ${targetIp} unreachable`);
    }
    if (res.scheme === 'https' || res.scheme === 'http') {
      remoteScheme = res.scheme;
    }
    return res.response;
  }

  async function rCall<T = unknown>(
    object: string,
    method: string,
    params: Record<string, unknown> = {},
    opts: CallOptions = {}
  ): Promise<T> {
    const body = {
      jsonrpc: '2.0',
      id: remoteRpcId++,
      method: 'call',
      params: [remoteSession, object, method, params]
    };
    const raw = await relayRpc(body, opts.timeoutMs ?? 10_000);
    try {
      return unwrapRpcReply(raw) as T;
    } catch (err) {
      if (err instanceof UbusError && (err.code === 6 || err.code === -32002) && object !== 'session' && remoteSession !== NULL_SESSION) {
        try {
          await rCall('session', 'access', {}, { retries: 0 });
          throw err;
        } catch (accErr) {
          if (accErr === err) throw err;
          remoteSession = NULL_SESSION;
          options.onSessionExpired?.(targetIp);
          throw new UbusError(err.code, `Beacon ${targetIp} session expired. Sign in again.`);
        }
      }
      throw err;
    }
  }

  async function rBatch(reqs: BatchReq[], timeoutMs = 10_000): Promise<BatchResult[]> {
    if (!reqs.length) return [];
    const ids = reqs.map(() => remoteRpcId++);
    const payload = reqs.map((r, i) => ({
      jsonrpc: '2.0',
      id: ids[i],
      method: 'call',
      params: [remoteSession, r.object, r.method, r.params ?? {}]
    }));
    const raw = await relayRpc(payload, timeoutMs);
    const arr = Array.isArray(raw) ? raw : [raw];
    const byId = new Map<number, any>();
    for (const item of arr) {
      if (item && typeof item.id === 'number') byId.set(item.id, item);
    }
    return reqs.map((req, i) => {
      const item = byId.get(ids[i]) ?? arr[i];
      try {
        return { ok: true, data: unwrapRpcReply(item) };
      } catch (e: any) {
        const uerr = e instanceof UbusError ? e : new UbusError(-1, String(e?.message || e));
        if ((uerr.code === 6 || uerr.code === -32002) && req.object !== 'session' && remoteSession !== NULL_SESSION) {
          remoteSession = NULL_SESSION;
          options.onSessionExpired?.(targetIp);
        }
        return { ok: false, error: uerr };
      }
    });
  }

  async function rDiscardStaged() {
    const cfgs = [...remoteStaged];
    remoteStaged.clear();
    for (const cfg of cfgs) {
      await rCall('uci', 'revert', { config: cfg }).catch(() => {});
    }
  }

  async function rStage<T>(config: string, op: Promise<T>, ignoreMissing = false): Promise<T> {
    remoteStaged.add(config);
    try {
      return await op;
    } catch (e) {
      const code = errorCode(e);
      if (ignoreMissing && (code === 4 || code === 5)) return undefined as T;
      await rDiscardStaged();
      throw e;
    }
  }

  let remoteLastApplied: string[] = [];

  async function rApply<T>(op: Promise<T>, skipDiscardOnNetErr = false): Promise<T> {
    const appliedNow = [...remoteStaged];
    try {
      const res = await op;
      remoteLastApplied = appliedNow;
      remoteStaged.clear();
      return res;
    } catch (e) {
      if (skipDiscardOnNetErr && (errorCode(e) === -1 || errorCode(e) === 7)) {
        remoteLastApplied = appliedNow;
        remoteStaged.clear();
        return undefined as T;
      }
      await rDiscardStaged();
      throw e;
    }
  }

  return {
    targetIp,
    getSession: () => remoteSession,
    setSession: (id: string) => { remoteSession = id || NULL_SESSION; },
    getTransportScheme: () => remoteScheme,
    isReadOnly: () => remoteReadOnly,
    call: rCall,
    callBatch: rBatch,
    listObjects: async (pattern = '*') => {
      const json = await relayRpc({ jsonrpc: '2.0', id: remoteRpcId++, method: 'list', params: [remoteSession, pattern] });
      if (json?.error) throw new UbusError(json.error.code ?? -1, json.error.message ?? 'RPC error');
      return (json?.result && typeof json.result === 'object' ? json.result : {}) as Record<string, Record<string, unknown>>;
    },
    login: async (username: string, password: string) => {
      const prev = remoteSession;
      remoteSession = NULL_SESSION;
      try {
        const data = await rCall<LoginResult>('session', 'login', { username, password, timeout: 1800 }, { retries: 0 });
        remoteSession = data.ubus_rpc_session;
        remoteReadOnly = detectReadOnly(data.acls as Record<string, any>);
        return data;
      } catch (e) {
        remoteSession = prev;
        throw e;
      }
    },
    logout: async () => {
      try { await rCall('session', 'destroy', {}, { retries: 0 }); } catch { /* ignore */ }
      finally { remoteSession = NULL_SESSION; remoteReadOnly = false; }
    },
    uciGet: (config: string, section?: string, option?: string) => {
      const args: Record<string, unknown> = { config };
      if (section) args.section = section;
      if (option) args.option = option;
      return rCall<Record<string, unknown>>('uci', 'get', args);
    },
    uciSet: (config: string, section: string, values: Record<string, unknown>) =>
      rStage(config, rCall('uci', 'set', { config, section, values })),
    uciAdd: (config: string, type: string, name: string | undefined, values: Record<string, unknown> = {}) =>
      rStage(config, rCall<{ section: string }>('uci', 'add', name ? { config, type, name, values } : { config, type, values })),
    uciDelete: (config: string, section: string, option?: string) =>
      rStage(config, rCall('uci', 'delete', option ? { config, section, option } : { config, section }), option !== undefined),
    uciRename: (config: string, section: string, name: string) =>
      rStage(config, rCall('uci', 'rename', { config, section, name })),
    uciOrder: (config: string, sections: string[]) =>
      rStage(config, rCall('uci', 'order', { config, sections })),
    uciChanges: (config?: string) => rCall<{ changes?: Record<string, unknown[][]> }>('uci', 'changes', config ? { config } : {}),
    uciRevert: async (config?: string) => {
      if (config) {
        await rCall('uci', 'revert', { config });
        remoteStaged.delete(config);
        return;
      }
      await rDiscardStaged();
    },
    uciCommit: (config: string) => rApply(rCall('uci', 'commit', { config })),
    uciApply: () => rApply(rCall('uci', 'apply', { rollback: false })),
    uciApplyRollback: async (timeout = 90, expectIpChange = false) => {
      const routerTimeout = routerRollbackTimeout(timeout);
      try {
        return await rApply(rCall('uci', 'apply', { rollback: true, timeout: routerTimeout }, expectIpChange ? { timeoutMs: 8000 } : {}), expectIpChange);
      } catch (e) {
        throw explainUnknownApply(e, routerTimeout);
      }
    },
    lastAppliedConfigs: () => [...remoteLastApplied],
    uciConfirm: () => rCall('uci', 'confirm', {}),
    uciRollback: () => rCall('uci', 'rollback', {}),
    findExternalUciChanges: async (targetConfigs?: string[]) => {
      // Throws when `uci changes` cannot be read (fail closed; see the local version).
      const r = await rCall<{ changes?: Record<string, unknown[][]> }>('uci', 'changes', {});
      const all = r?.changes ?? {};
      const external: Record<string, unknown[][]> = {};
      for (const [cfg, ops] of Object.entries(all)) {
        if (targetConfigs && !targetConfigs.includes(cfg)) continue;
        if (!remoteStaged.has(cfg) && Array.isArray(ops) && ops.length) external[cfg] = ops;
      }
      return external;
    }
  };
}

export async function firewallApply(rollback = false, timeout = 120, client: UbusClient = defaultUbusClient) {
  await (rollback ? client.uciApplyRollback(timeout) : client.uciApply());
  try {
    await client.call('file', 'exec', { command: '/etc/init.d/firewall', params: ['reload'] });
  } catch (e) {
    throw new Error(`Settings saved, but the firewall service did not reload: ${(e as Error).message}`);
  }
}
