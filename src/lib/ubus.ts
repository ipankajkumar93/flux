// Minimal ubus JSON-RPC client for uhttpd-mod-ubus (the /ubus endpoint).
//
// Every call is: POST /ubus  { jsonrpc, id, method:"call", params:[session,obj,method,args] }
// and the reply's `result` is a tuple [status, data] where status 0 === OK.
// uhttpd-mod-ubus also accepts a JSON array of calls for single-round-trip batching.

export const UBUS_URL = '/ubus';
const NULL_SESSION = '00000000000000000000000000000000';

// Dev-only mock backend (tree-shaken from production builds).
import { tr } from './i18n';
import { POLL_MS, TIMEOUT_MS } from './defaults';
import { get } from 'svelte/store';
import { forgetPrivate, learnPrivate } from './privacy';
import { MOCK_ENABLED, activeMockFault, mockCall } from './mockUbus';
import { splitHandoff } from './handoff';
import { t } from './i18n';
import { session, reloginRequired, signInNotice, routerReachable, stagedCount, externalUciConfigs, rebootingState } from './stores';
import { errorText, errorName } from './errors';
import { hasControlChar } from './validate';
import { toast } from './toast';
import { SECRET_UCI_OPTIONS, hideSecrets, isSecretConfig, maskSecretChanges } from './secretOptions';

const SESSION_KEY = 'flux-session';
/** Set while this tab uses a session that arrived in the URL and the router has not vouched for it yet. */
const HANDOFF_PENDING_KEY = 'flux-handoff-pending';
const DEFAULT_TIMEOUT_MS: number = TIMEOUT_MS.call;

/**
 * One-time session hand-off after a move to a new origin (HTTP->HTTPS redirect, LAN IP change).
 * rpcd only accepts `uci confirm` from the session that applied, and sessionStorage is
 * per-origin, so confirm.ts puts the token in the URL fragment (see handoff.ts). It is removed from
 * the URL at once.
 *
 * S-22: anyone can write such a link, so the session is only taken on a Keep/Revert page
 * (`?confirm=1`) and stays provisional: settleHandoff() keeps it once the router accepts Keep or
 * Revert from it (rpcd does that only for the session that applied) and drops it otherwise.
 */
export function consumeHandoffSession(): string | null {
  try {
    if (typeof location === 'undefined' || !location.hash) return null;
    const { hash, sid } = splitHandoff(location.hash);
    if (hash === location.hash) return null; // no hand-off part present
    history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
    if (!sid || !isConfirmPage()) return null;
    sessionStorage.setItem(HANDOFF_PENDING_KEY, '1');
    sessionStorage.setItem(SESSION_KEY, sid);
    return sid;
  } catch {
    return null;
  }
}

function isConfirmPage(): boolean {
  return new URLSearchParams(location.search).get('confirm') === '1';
}

/** Is this tab using a handed-over session the router has not vouched for yet? */
export function isHandoffPending(): boolean {
  try {
    return sessionStorage.getItem(HANDOFF_PENDING_KEY) === '1';
  } catch {
    return false;
  }
}

function clearHandoffPending(): void {
  try {
    sessionStorage.removeItem(HANDOFF_PENDING_KEY);
  } catch { /* storage may be unavailable */ }
}

/** End the provisional state: `accepted` = the router took Keep or Revert from this session. */
export async function settleHandoff(accepted: boolean): Promise<void> {
  if (!isHandoffPending()) return;
  clearHandoffPending();
  if (accepted) return;
  signInNotice.set(tr('login.handoffNotConfirmed', 'The router did not confirm this sign-in link. Sign in to continue.'));
  await logout();
}

function loadSession(): string {
  if (!MOCK_ENABLED) consumeHandoffSession();
  try {
    // Reloaded without the Keep/Revert question: nothing can vouch for the session any more.
    if (isHandoffPending() && !isConfirmPage()) {
      sessionStorage.removeItem(SESSION_KEY);
      clearHandoffPending();
      return NULL_SESSION;
    }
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
  if (id && id !== NULL_SESSION) expiredSid = null;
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
  }, POLL_MS.sessionKeepAlive);
}

function detectReadOnly(acls: Record<string, unknown> | undefined): boolean {
  if (!acls || typeof acls !== 'object') return false;
  const groups = acls['access-group'] as Record<string, unknown> | null | undefined;
  if (groups && typeof groups === 'object') {
    const hasAdminWrite = Array.isArray(groups.flux) && groups.flux.includes('write');
    if (hasAdminWrite) return false;
    if (groups['flux-readonly'] || Object.keys(groups).length > 0) {
      const hasAnyWrite = Object.values(groups).some((v) => Array.isArray(v) && v.includes('write'));
      if (!hasAnyWrite) return true;
    }
  }
  const ubusAcl = acls.ubus as Record<string, unknown> | null | undefined;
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
      const info = await call<{ values?: { username?: string }; acls?: Record<string, unknown> }>('session', 'get', {});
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

/** Flux-side code (not a ubus status): the reply arrived but had the wrong shape (see schemas.ts). -1 = transport. */
export const UBUS_MALFORMED = -2;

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

/** Reads that can be repeated or shared between callers without changing anything on the router. */
export function isIdempotentRead(object: string, method: string): boolean {
  if ((object === 'uci' || object === 'flux.config') && (method === 'get' || method === 'state' || method === 'changes')) return true;
  if (object === 'file' && (method === 'read' || method === 'stat' || method === 'list')) return true;
  if (object === 'luci' && method.startsWith('get')) return true;
  if (object.startsWith('hostapd.') && method === 'get_clients') return true;
  if (object === 'session' && (method === 'access' || method === 'get' || method === 'list')) return true;
  if (IDEMPOTENT_OBJECTS.has(object) && method !== 'reboot' && method !== 'init' && method !== 'up' && method !== 'down') {
    return true;
  }
  return false;
}

async function fetchJson(payload: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<unknown> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(UBUS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctl?.signal ?? null
    });
    routerReachable.set(true);
    if (!res.ok) throw new UbusError(-1, `HTTP ${res.status}`);
    const body = await res.text();
    try {
      return JSON.parse(body);
    } catch {
      // Something answered, just not rpcd (captive portal, proxy login page): not "unreachable".
      throw new UbusError(-1, 'Unexpected (non-JSON) response from the router. A captive portal or proxy may be in the way.');
    }
  } catch (e) {
    if (e instanceof UbusError) throw e;
    const isAbort = errorName(e) === 'AbortError';
    if (!isAbort) routerReachable.set(false);
    throw new UbusError(isAbort ? 7 : -1, isAbort ? 'Request timed out' : (errorText(e, tr('ubus.routerUnreachable', 'Router unreachable'))));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A JSON-RPC reply from /ubus (untrusted: fields unchecked). */
type RpcEnvelope = { error?: { code?: number; message?: string } | null; result?: unknown } | null | undefined;

function unwrapRpcReply(reply: unknown): unknown {
  const json = reply as RpcEnvelope;
  if (json?.error) {
    throw new UbusError(json.error.code ?? -1, json.error.message ?? 'RPC error');
  }
  const result = json?.result;
  if (Array.isArray(result)) {
    const [status, data] = result;
    if (status !== 0) throw new UbusError(status, STATUS[status] ?? `ubus status ${status}`);
    return learnPrivate(data);
  }
  return result;
}

/**
 * While the "Session expired" window is open every request would be refused: do not send it (HW-87). `session` calls
 * still go out: signing in, and the check that a network change can be kept.
 */
const waitsForSignIn = (object: string) => object !== 'session' && sessionId === NULL_SESSION && get(reloginRequired);

export async function call<T = unknown>(
  object: string,
  method: string,
  params: Record<string, unknown> = {},
  opts: CallOptions = {}
): Promise<T> {
  if (MOCK_ENABLED) {
    await new Promise((r) => setTimeout(r, 80 + (activeMockFault(object, method)?.delayMs ?? 0)));
    try {
      return learnPrivate(mockCall(object, method, params)) as T;
    } catch (e) {
      throw e instanceof UbusError ? e : new UbusError(errorCode(e) ?? -1, errorText(e, String(e)));
    }
  }

  if (waitsForSignIn(object)) throw sessionExpiredError();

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
  const mapped = reqs.map(rewriteSecretBatchReq);
  if (MOCK_ENABLED) {
    const delay = Math.max(0, ...mapped.map((m) => activeMockFault(m.req.object, m.req.method)?.delayMs ?? 0));
    await new Promise((r) => setTimeout(r, 80 + delay));
    return mapped.map((m) => {
      try {
        const data = learnPrivate(mockCall(m.req.object, m.req.method, m.req.params ?? {}));
        return { ok: true, data: m.redacted ? unwrapFluxConfig(data) : data };
      } catch (e) {
        return { ok: false, error: e instanceof UbusError ? e : new UbusError(errorCode(e) ?? -1, errorText(e, String(e))) };
      }
    });
  }

  if (mapped.every((m) => waitsForSignIn(m.req.object))) return reqs.map(() => ({ ok: false, error: sessionExpiredError() }));

  const ids = mapped.map(() => rpcId++);
  const payload = mapped.map((m, i) => ({
    jsonrpc: '2.0',
    id: ids[i],
    method: 'call',
    params: [sessionId, m.req.object, m.req.method, m.req.params ?? {}]
  }));

  const raw = (await fetchJson(payload, timeoutMs)) as RpcEnvelope | RpcEnvelope[];
  const arr = Array.isArray(raw) ? raw : [raw];
  // A single error object for the whole batch (e.g. parse error) fails every call in it.
  if (!Array.isArray(raw) && raw?.error && reqs.length > 1) {
    const e = new UbusError(raw.error.code ?? -1, raw.error.message ?? 'RPC error');
    return reqs.map(() => ({ ok: false, error: e }));
  }
  const out: BatchResult[] = [];
  for (let i = 0; i < mapped.length; i++) { // ids and mapped have equal length; i < mapped.length
    const item = matchBatchReply(arr, ids[i]!, i);
    if (item === undefined) {
      out.push({ ok: false, error: new UbusError(-1, 'No reply from the router for this request') });
      continue;
    }
    try {
      const data = unwrapRpcReply(item);
      out.push({ ok: true, data: mapped[i]!.redacted ? unwrapFluxConfig(data) : data });
    } catch (err) {
      const uerr = err instanceof UbusError ? await denied(err, mapped[i]!.req.object) : new UbusError(-1, String(err));
      out.push({ ok: false, error: uerr });
    }
  }
  return askOldRouterAgain(mapped, out, call);
}

/**
 * Reply for request `id` (position `i`) in a JSON-RPC batch. Matched by id; a reply is taken by
 * position only when it carries no id at all, so a dropped reply can never hand one call another
 * call's data. Exported for tests.
 */
export function matchBatchReply(arr: unknown[], id: number, i: number): unknown {
  const hit = (arr as ({ id?: unknown } | null)[]).find((r) => r && typeof r.id === 'number' && r.id === id);
  if (hit) return hit;
  const pos = arr[i];
  return pos && typeof pos === 'object' && !('id' in pos && pos.id != null) ? pos : undefined;
}

/**
 * Distinguish ACL denial from expired session via `session access`.
 * When expired while signed in, keep Shell mounted and open Re-Login Modal
 * so unsaved form edits are never lost.
 */
async function denied(err: UbusError, object: string): Promise<UbusError> {
  const isDenial = err.code === 6 || err.code === -32002;
  if (!isDenial || object === 'session') return err;
  if (get(rebootingState).active) return err;
  const sid = sessionId;
  // A request that was in flight when the session expired lands after it was cleared.
  if (sid === NULL_SESSION) return expiredSid ? sessionExpiredError(err) : err;
  if (!(await sessionStillValid(sid))) {
    if (sessionId === sid) {
      // Exactly one expiry per session, however many requests were denied at once.
      expiredSid = sid;
      const wasActive = hadActiveSession;
      setSession(NULL_SESSION);
      if (wasActive) {
        reloginRequired.set(true);
      } else {
        session.set({ username: null, readOnly: false });
      }
    }
    return sessionExpiredError(err);
  }
  return err; // session is fine: a real ACL denial
}

/** Session that expired (cleared on the next sign-in), so late denials still read as "expired". */
let expiredSid: string | null = null;
let accessProbe: { sid: string; p: Promise<boolean> } | null = null;

const sessionExpiredError = (err: { code: number } = { code: -32002 }) =>
  new UbusError(err.code, 'Your session expired. Please sign in again.');

/** One `session access` probe shared by every request denied at the same moment. */
function sessionStillValid(sid: string): Promise<boolean> {
  if (accessProbe?.sid === sid) return accessProbe.p;
  const p = call('session', 'access', {}, { retries: 0 })
    .then(() => true, () => false)
    .finally(() => { if (accessProbe?.p === p) accessProbe = null; });
  accessProbe = { sid, p };
  return p;
}

/** `ubus list <pattern>` over JSON-RPC: object name -> its methods. */
export async function listObjects(pattern = '*'): Promise<Record<string, Record<string, unknown>>> {
  if (MOCK_ENABLED) return mockCall('__list__', pattern, {}) as Record<string, Record<string, unknown>>;
  const json = (await fetchJson({
    jsonrpc: '2.0',
    id: rpcId++,
    method: 'list',
    params: [sessionId, pattern]
  })) as RpcEnvelope;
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
const logoutHooks: (() => void | Promise<unknown>)[] = [];

/** Volatile JS-memory-only login credentials (never persisted to storage or flash) for Option A multi-AP auto-auth. */
export function getVolatileAuthCreds(): { username: string; password: string } | null {
  return volatileCreds ? { ...volatileCreds } : null;
}

export function setVolatileGatewayPassword(password: string): void {
  if (volatileCreds) volatileCreds = { ...volatileCreds, password };
}

/** A sign-in only to test a password: it uses no session of ours and the router drops it after 10 s. */
const PROBE_LOGIN_S = 10;
const probeLoginParams = (username: string, password: string) =>
  [NULL_SESSION, 'session', 'login', { username, password, timeout: PROBE_LOGIN_S }];

/**
 * Did that sign-in work? null = refused; any other failure throws. `own`: the session was made by this question and may
 * be ended. While a change waits for Keep, rpcd answers every sign-in with the session that holds its rollback timer
 * (VERIFIED 25.12.7): ours or the one of another tab. Its time is then not the 10 seconds asked for (HW-192, HW-201).
 */
function probeLogin(reply: unknown, current: string): { sid: string; own: boolean } | null {
  try {
    const r = unwrapRpcReply(reply) as (LoginResult & { timeout?: unknown }) | undefined;
    const sid = r?.ubus_rpc_session;
    if (typeof sid !== 'string' || !sid) return null;
    return { sid, own: sid !== current && (r?.timeout === undefined || r.timeout === PROBE_LOGIN_S) };
  } catch (e) {
    if (errorCode(e) === 6 || errorCode(e) === -32002) return null;
    throw e;
  }
}

/** Does this router accept the password? Ends only the session made by asking. Throws when it cannot be asked. */
async function checkPassword(username: string, password: string): Promise<boolean> {
  if (MOCK_ENABLED) return true;
  const probe = probeLogin(
    await fetchJson({ jsonrpc: '2.0', id: rpcId++, method: 'call', params: probeLoginParams(username, password) }),
    sessionId
  );
  if (probe?.own) {
    await fetchJson({ jsonrpc: '2.0', id: rpcId++, method: 'call', params: [probe.sid, 'session', 'destroy', {}] }).catch(() => {});
  }
  return probe !== null;
}

/**
 * Check the signed-in user's password WITHOUT touching the current session (a separate, short-lived
 * probe login), then keep it in memory like a fresh sign-in does. Used after a page reload, when
 * the session survives but the memory-only password does not (e.g. to build a password-sync join
 * code). Never stored anywhere else. An empty one is asked only with `allowEmpty` (a router with no password).
 */
export async function confirmAdminPassword(password: string, allowEmpty = false): Promise<boolean> {
  if (!password && !allowEmpty) return false;
  const username = get(session)?.username || volatileCreds?.username || 'root';
  if (MOCK_ENABLED) {
    volatileCreds = { username, password };
    return true;
  }
  const ok = await checkPassword(username, password).catch(() => false); // unreachable: not confirmed
  if (ok) volatileCreds = { username, password };
  return ok;
}

export function registerLogoutHook(fn: () => void | Promise<unknown>): void {
  if (!logoutHooks.includes(fn)) logoutHooks.push(fn);
}

export async function login(username: string, password: string): Promise<LoginResult> {
  const prev = sessionId;
  sessionId = NULL_SESSION;
  try {
    const data = await call<LoginResult>('session', 'login', { username, password, timeout: 1800 }, { retries: 0 });
    setSession(data.ubus_rpc_session);
    clearHandoffPending();
    signInNotice.set('');
    volatileCreds = { username: data.data?.username ?? username, password };
    reloginRequired.set(false);
    rebootingState.set({ active: false, startedAt: 0, reason: '' });
    const readOnly = detectReadOnly(data.acls as Record<string, unknown>);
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
  const pending: Promise<unknown>[] = [];
  for (const fn of logoutHooks) {
    try {
      const r = fn();
      if (r && typeof r.then === 'function') pending.push(r.catch(() => {}));
    } catch { /* ignore */ }
  }
  if (pending.length) {
    // Wait briefly so relayed beacon session.destroy calls finish before our Gateway session ends (HW-193).
    await Promise.race([Promise.allSettled(pending), new Promise<void>((r) => setTimeout(r, 2500))]);
  }
  reloginRequired.set(false);
  rebootingState.set({ active: false, startedAt: 0, reason: '' });
  try {
    await call('session', 'destroy', {}, { retries: 0 });
  } catch {
    /* already expired or unreachable: local sign-out still applies */
  } finally {
    forgetPrivate();
    setSession(NULL_SESSION);
    session.set({ username: null, readOnly: false });
  }
}

// ---- Convenience wrappers over UCI (used across screens) -------------------

type RawCall = (object: string, method: string, params: Record<string, unknown>) => Promise<unknown>;
type ChangesReply = { changes?: Record<string, unknown[][]> };

/** rpcd answers `changes` for one config with a bare list (VERIFIED 25.12.7): give it the same shape as the others. */
function byConfig(reply: unknown, config: string): ChangesReply {
  const changes = (reply as { changes?: unknown } | null | undefined)?.changes;
  if (!Array.isArray(changes)) return (reply ?? {}) as ChangesReply;
  const rows = changes.filter((e): e is unknown[] => Array.isArray(e));
  return { changes: rows.length ? { [config]: isSecretConfig(config) ? maskSecretChanges(config, rows) : rows } : {} };
}

/** uhttpd: no such ubus object. An access point can still run a Flux from before the `flux.config` helper. */
const OBJECT_NOT_FOUND = -32000;

// network and ddns are read through flux.config, which leaves out keys and passwords: they never cross /ubus (VPN-05).
function rewriteSecretBatchReq(r: BatchReq): { req: BatchReq; redacted: boolean } {
  const redacted = r.object === 'uci' && (r.method === 'get' || r.method === 'changes') && isSecretConfig(r.params?.config);
  return { req: redacted ? { ...r, object: 'flux.config' } : r, redacted };
}

/** Batched reads a router without flux.config could not answer: asked again one by one, the way it knows. */
async function askOldRouterAgain(
  asked: { req: BatchReq; redacted: boolean }[],
  results: BatchResult[],
  rawCall: RawCall
): Promise<BatchResult[]> {
  return Promise.all(
    results.map(async (r, i): Promise<BatchResult> => {
      const m = asked[i];
      if (r.ok || r.error.code !== OBJECT_NOT_FOUND || !m?.redacted) return r;
      const args = m.req.params as { config: string; section?: string; option?: string };
      try {
        return { ok: true, data: await (m.req.method === 'get' ? readUci(rawCall, args) : readUciChanges(rawCall, args.config)) };
      } catch (e) {
        return { ok: false, error: e instanceof UbusError ? e : new UbusError(-1, errorText(e, String(e))) };
      }
    })
  );
}

/** A refusal of flux.config arrives as a normal answer: make it the error `uci` would have given. */
function unwrapFluxConfig(data: unknown): unknown {
  const r = data as { ok?: unknown; error?: unknown } | null | undefined;
  if (r && typeof r === 'object' && r.ok === false) {
    if (r.error === 'not_found') throw new UbusError(4, 'Not found');
    if (r.error === 'forbidden') throw new UbusError(6, 'Permission denied');
    throw new UbusError(-1, tr('ubus.settingsNotRead', 'The router could not read these settings. Try again.'));
  }
  return data;
}

/** `uci get` on any router; the values of secret options are never in the answer, only their names (`hasHiddenOption`). */
export async function readUci(rawCall: RawCall, args: { config: string; section?: string; option?: string }): Promise<unknown> {
  const { config, option } = args;
  if (!isSecretConfig(config)) return rawCall('uci', 'get', args);
  let answer: unknown;
  try {
    answer = await rawCall('flux.config', 'get', args);
  } catch (e) {
    if (errorCode(e) !== OBJECT_NOT_FOUND) throw e;
    if (option && SECRET_UCI_OPTIONS[config]?.includes(option)) throw new UbusError(6, 'Permission denied');
    const raw = (await rawCall('uci', 'get', args)) as { values?: Record<string, unknown> } | undefined;
    const values = raw?.values;
    if (!values || typeof values !== 'object') return raw;
    if (args.section) return { ...raw, values: hideSecrets(config, values) };
    return {
      ...raw,
      values: Object.fromEntries(
        Object.entries(values).map(([id, s]) => [id, s && typeof s === 'object' ? hideSecrets(config, s as Record<string, unknown>) : s])
      )
    };
  }
  return unwrapFluxConfig(answer);
}

/**
 * `uci changes` on any router, secret values masked. Without LuCI a session may not read network and ddns directly, so
 * `uci` alone would leave their staged edits out; the two answers together are complete.
 */
async function readUciChanges(rawCall: RawCall, config?: string): Promise<ChangesReply> {
  if (config && !isSecretConfig(config)) return byConfig(await rawCall('uci', 'changes', { config }), config);
  const params = config ? { config } : {};
  const secret = async (): Promise<ChangesReply> => {
    try {
      return unwrapFluxConfig(await rawCall('flux.config', 'changes', params)) as ChangesReply;
    } catch (e) {
      const code = errorCode(e);
      if (code === OBJECT_NOT_FOUND) return config ? byConfig(await rawCall('uci', 'changes', params), config) : {};
      // A read-only account may not ask, and has nothing staged. Any other failure must not read as "nothing waits".
      if (!config && (code === 6 || code === -32002)) return {};
      throw e;
    }
  };
  if (config) return secret();
  const [plain, hidden] = await Promise.all([rawCall('uci', 'changes', {}) as Promise<ChangesReply>, secret()]);
  const changes = { ...(plain?.changes ?? {}) };
  for (const cfg of Object.keys(changes)) if (isSecretConfig(cfg)) changes[cfg] = maskSecretChanges(cfg, changes[cfg] ?? []);
  return { changes: { ...changes, ...(hidden?.changes ?? {}) } };
}

const uciArgs = (config: string, section?: string, option?: string) => ({
  config,
  ...(section ? { section } : {}),
  ...(option ? { option } : {})
});

export async function uciGet(config: string, section?: string, option?: string) {
  return (await readUci(call, uciArgs(config, section, option))) as Record<string, unknown>;
}

const staged = new Set<string>();
let mutationOps = 0;

// ---- Pending-rollback guard -------------------------------------------------
// rpcd keeps ONE rollback window per router. While it is open:
//   * a plain `uci apply` (no rollback) purges the rollback snapshot and applies nothing, so the
//     pending change (often network/firewall) can no longer roll back;
//   * a `uci commit` is silently overwritten when the rollback fires;
//   * another rollback-apply is refused with PERMISSION_DENIED.
// Each client therefore remembers the window it armed and refuses those writes until the
// window is confirmed, rolled back, or has expired. (Windows armed by LuCI or another browser
// session cannot be seen from here: rpcd has no read-only "is a rollback pending" query.)
export const ROLLBACK_PENDING_CODE = -2;

export function rollbackPendingError(remainingSec: number): UbusError {
  return new UbusError(
    ROLLBACK_PENDING_CODE,
    `Another change is still waiting for you to press Keep or Revert${remainingSec > 0 ? ` (about ${remainingSec}s left)` : ''}. ` +
      'Finish that first, then save again: saving now would cancel its automatic safety rollback.'
  );
}

interface RollbackTracker {
  arm(timeoutSec: number): void;
  clear(): void;
  remainingSec(): number;
  assertNone(): void;
}

function createRollbackTracker(storageKey?: string): RollbackTracker {
  let until = 0;
  const persist = () => {
    if (!storageKey) return;
    try {
      if (until) sessionStorage.setItem(storageKey, String(until));
      else sessionStorage.removeItem(storageKey);
    } catch { /* storage unavailable */ }
  };
  if (storageKey) {
    try {
      const v = Number(sessionStorage.getItem(storageKey));
      if (Number.isFinite(v) && v > Date.now()) until = v;
    } catch { /* storage unavailable */ }
  }
  const t: RollbackTracker = {
    // Small grace period: rpcd's timer starts when it receives the call, slightly after we send it.
    arm(timeoutSec) { until = Date.now() + Math.max(1, timeoutSec) * 1000 + 3000; persist(); },
    clear() { until = 0; persist(); },
    remainingSec() {
      if (until && Date.now() >= until) t.clear();
      return until ? Math.ceil((until - Date.now()) / 1000) : 0;
    },
    assertNone() {
      const left = t.remainingSec();
      if (left > 0) throw rollbackPendingError(left);
    }
  };
  return t;
}

const localRollback = createRollbackTracker(MOCK_ENABLED ? undefined : 'flux-rollback-pending');

/** Seconds left on a rollback window armed by this browser tab on the local router (0 = none). */
export function pendingRollbackSeconds(): number {
  return localRollback.remainingSec();
}

let rollbackGuardEnabled = true;

/**
 * Test hook: forget the local rollback window and optionally switch the guard off. Legacy unit
 * tests chain several rollback-applies without confirming (real rpcd would refuse that too);
 * the guard's own tests turn it back on.
 */
export function resetRollbackGuard(enabled = true): void {
  rollbackGuardEnabled = enabled;
  localRollback.clear();
}

/** Run `fn` only when no rollback window is open, inside the staged-transaction error handling. */
async function guarded<T>(tracker: RollbackTracker, fn: () => Promise<T>): Promise<T> {
  if (rollbackGuardEnabled) tracker.assertNone();
  return fn();
}

const OTHER_CHANGE_WAITS =
  'The router is still waiting for an earlier change to be kept or reverted (maybe in another tab). Try again in up to 2 minutes.';

/**
 * HW-120: while a change waits for Keep, rpcd refuses `uci revert` too, so a refused edit would stay staged in this
 * session and go along with the next save. It is taken away as soon as the router allows it, and before any new edit.
 */
function createLeftovers(revert: (config: string) => Promise<unknown>) {
  const left = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  const clean = async (): Promise<void> => {
    for (const config of [...left]) {
      try {
        await revert(config);
        left.delete(config);
      } catch (e) {
        if (errorCode(e) !== 6) left.delete(config); // best effort, as for any discarded edit
      }
    }
  };
  const later = () => {
    if (timer || !left.size || ++tries > LEFTOVER_TRIES) return;
    timer = setTimeout(() => {
      timer = undefined;
      void clean().then(later);
    }, POLL_MS.leftoverEdits);
    (timer as { unref?: () => void }).unref?.(); // Node (tests) only
  };
  return {
    async revert(config: string): Promise<void> {
      left.add(config);
      await clean();
      tries = 0;
      later();
    },
    /** Before an edit is staged. */
    async assertNone(): Promise<void> {
      if (left.size) await clean();
      if (left.size) throw new UbusError(6, OTHER_CHANGE_WAITS);
    }
  };
}
const LEFTOVER_TRIES = 30;
const leftovers = createLeftovers((config) => call('uci', 'revert', { config }));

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
  try {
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
  } catch (e) {
    // Fail closed: "could not check" must never read as "nothing pending".
    throw new ExternalChangesUnknownError(e);
  }
}

/** `uci changes` could not be read, so edits staged by LuCI or another session may exist. */
export class ExternalChangesUnknownError extends Error {
  constructor(cause?: unknown) {
    super(`Could not check for pending changes from LuCI or another session (${errorText(cause, tr('ubus.routerDidNotAnswer', 'router did not answer'))}). Try again.`);
    this.name = 'ExternalChangesUnknownError';
  }
}

/** When each Flux-staged config was last edited (for scoping a failed edit's cleanup). */
const stagedAt = new Map<string, number>();
const BURST_GAP_MS = 10_000;

/**
 * The configs edited in the same burst as the most recent edit: walking back from now, edits
 * no more than `gapMs` apart. A flow stages its configs back to back; edits another screen left
 * pending in the Changes bar are older and stay. Pure, exported for tests.
 */
export function burstConfigs(times: Map<string, number>, now: number, gapMs = BURST_GAP_MS): string[] {
  const out: string[] = [];
  let edge = now;
  for (const [cfg, t] of [...times].sort((a, b) => b[1] - a[1])) {
    if (edge - t > gapMs) break;
    out.push(cfg);
    edge = t;
  }
  return out;
}

/** A failed edit: revert only its own burst, not unrelated edits waiting in the Changes bar. */
async function discardBurst(): Promise<void> {
  const configs = burstConfigs(stagedAt, Date.now());
  for (const config of configs) {
    staged.delete(config);
    stagedAt.delete(config);
    await leftovers.revert(config);
  }
  if (!staged.size) mutationOps = 0;
  updateStagedStore();
}

async function discardStaged(): Promise<void> {
  const configs = [...staged];
  staged.clear();
  stagedAt.clear();
  mutationOps = 0;
  updateStagedStore();
  for (const config of configs) {
    await leftovers.revert(config);
  }
}

function errorCode(e: unknown): number | null {
  if (e instanceof UbusError) return e.code;
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'number' ? code : null;
}

async function stage<T>(
  config: string,
  write: () => Promise<T>,
  opts: { ignoreMissing?: boolean } = {}
): Promise<T> {
  if (rollbackGuardEnabled) localRollback.assertNone(); // nothing may be staged that could not be saved or taken back
  await leftovers.assertNone();
  const hadConfig = staged.has(config);
  staged.add(config);
  stagedAt.set(config, Date.now());
  mutationOps++;
  updateStagedStore();
  try {
    return await write();
  } catch (e) {
    const code = errorCode(e);
    // OpenWrt rpcd returns NOT_FOUND (4) or NO_DATA (5) when deleting an absent UCI option;
    // treat optional option deletion as a no-op so prior staged edits in the tx are not reverted.
    if (opts.ignoreMissing && (code === 4 || code === 5)) {
      if (!hadConfig) { staged.delete(config); stagedAt.delete(config); }
      mutationOps = Math.max(0, mutationOps - 1);
      updateStagedStore();
      return undefined as T;
    }
    await discardBurst();
    throw e;
  }
}

/** Configs the last successful apply on the local router covered (what a rollback restores). */
let lastApplied: string[] = [];
export function getLastAppliedConfigs(): string[] {
  return [...lastApplied];
}

async function applyStaged<T>(op: Promise<T>, skipDiscardOnNetErr = false): Promise<T> {
  const applying = [...staged];
  try {
    const r = await op;
    lastApplied = applying;
    staged.clear();
    stagedAt.clear();
    mutationOps = 0;
    updateStagedStore();
    return r;
  } catch (e) {
    if (skipDiscardOnNetErr && (errorCode(e) === -1 || errorCode(e) === 7)) {
      lastApplied = applying;
      staged.clear();
      stagedAt.clear();
      mutationOps = 0;
      updateStagedStore();
      return undefined as T;
    }
    await discardStaged();
    if (errorCode(e) === 5) {
      throw new UbusError(5, 'No pending configuration changes to apply.');
    }
    if (errorCode(e) === 6) {
      // rpcd allows one rollback-protected apply at a time per router; another session's change
      // (another tab, LuCI) still waiting for Keep/Revert refuses ours (seen on hardware, 25.12.6).
      throw new UbusError(6, OTHER_CHANGE_WAITS);
    }
    throw e;
  }
}

/**
 * The last check before a value reaches UCI (S-32): nothing Flux stores has line breaks or control characters,
 * but names typed or pasted by the user can. The option is named, never its value (it may be a password).
 */
export function assertUciValues(section: string | undefined, values: Record<string, unknown>): void {
  const bad = (v: unknown) => typeof v === 'string' && hasControlChar(v);
  if (bad(section)) throw new Error(tr('ubus.unsafeSectionName', 'A settings name contains a line break or control character. Nothing was changed.'));
  for (const [option, v] of Object.entries(values)) {
    if (bad(option) || (Array.isArray(v) ? v.some(bad) : bad(v))) {
      throw new Error(tr('ubus.unsafeUciValue', 'The value for "{option}" contains a line break or control character. Nothing was changed.', { option }));
    }
  }
}
/** Runs the check first; a refused value is treated like a write the router refused. */
async function checkedWrite<T>(section: string | undefined, values: Record<string, unknown>, write: () => Promise<T>): Promise<T> {
  assertUciValues(section, values);
  return write();
}
/**
 * `uci set` with an empty list is refused as a whole with "Invalid argument" (VERIFIED 25.12.7). UCI has no empty
 * lists: "none" is an option that is not there, so those are deleted after the rest was written.
 */
async function setValues(
  values: Record<string, unknown>,
  set: (values: Record<string, unknown>) => Promise<unknown>,
  unset: (option: string) => Promise<unknown>
): Promise<unknown> {
  const empty = Object.keys(values).filter((k) => Array.isArray(values[k]) && !values[k].length);
  if (!empty.length) return set(values);
  const rest = Object.fromEntries(Object.entries(values).filter(([k]) => !empty.includes(k)));
  const reply = Object.keys(rest).length ? await set(rest) : undefined;
  for (const option of empty) await unset(option);
  return reply;
}

export function uciSet(config: string, section: string, values: Record<string, unknown>) {
  return setValues(
    values,
    (v) => stage(config, () => checkedWrite(section, v, () => call('uci', 'set', { config, section, values: v }))),
    (option) => uciDelete(config, section, option)
  );
}
export function uciAdd(config: string, type: string, name: string | undefined, values: Record<string, unknown> = {}) {
  return stage(config, () => checkedWrite(name, values, () =>
    call<{ section: string }>('uci', 'add', name ? { config, type, name, values } : { config, type, values })));
}
export function uciDelete(config: string, section: string, option?: string) {
  return stage(
    config,
    () => call('uci', 'delete', option ? { config, section, option } : { config, section }),
    { ignoreMissing: option !== undefined }
  );
}
export function uciRename(config: string, section: string, name: string) {
  return stage(config, () => call('uci', 'rename', { config, section, name }));
}
export function uciOrder(config: string, sections: string[]) {
  return stage(config, () => call('uci', 'order', { config, sections }));
}
export function uciChanges(config?: string): Promise<ChangesReply> {
  return readUciChanges(call, config);
}
export async function uciRevert(config?: string) {
  if (config) {
    await call('uci', 'revert', { config });
    staged.delete(config);
    stagedAt.delete(config);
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
  return applyStaged(guarded(localRollback, () => call('uci', 'commit', { config })));
}
/** Configs whose apply can cut the management path (AGENTS.md §4): applied with rollback. */
export const RISKY_CONFIGS = new Set(['network', 'wireless', 'firewall', 'dhcp', 'uhttpd', 'rpcd']);

/** Staged configs that a plain (no-rollback) apply must not commit (S-26). */
export function riskyStagedConfigs(changes: Record<string, unknown> | undefined): string[] {
  return Object.keys(changes ?? {}).filter((c) => RISKY_CONFIGS.has(c));
}

// `uci apply {rollback:false}` commits what is staged in the session, so a plain apply (hostname,
// LEDs, monitor…) could also commit leftover network/firewall/wireless/dhcp edits with no rollback.
// Refuse instead and keep them staged. If `uci changes` can't be read, behave as before.
function refusePlainApplyOverRisky(changes: Record<string, unknown> | undefined): void {
  const risky = riskyStagedConfigs(changes);
  if (risky.length) throw new Error(t('uci.plainApplyRisky', { configs: risky.join(', ') }));
}

/** Commit staged changes and reload affected services (no rollback window). */
export async function uciApply() {
  refusePlainApplyOverRisky((await uciChanges().catch(() => null))?.changes);
  await runBeforeApply(defaultUbusClient, [...staged], false);
  const r = await applyStaged(guarded(localRollback, () => call('uci', 'apply', { rollback: false })));
  await runAfterPlainApply(defaultUbusClient);
  return r;
}
/** Apply with a rollback timer (keep timeout > UI countdown so "Keep" beats router revert). */
/**
 * Extra seconds the router's own rollback timer runs past the countdown the UI shows, so a Keep
 * pressed in the last second (or delayed by a slow link) still reaches the router in time.
 */
export const ROLLBACK_MARGIN_S = 20;

/**
 * A rollback-protected apply whose reply never arrived (timeout / dropped link): the router may or
 * may not have applied it. If it did, its own timer undoes it, because nothing will confirm it.
 */
export function explainUnknownApply(e: unknown, routerTimeoutS: number): unknown {
  const code = errorCode(e);
  if (code !== 7 && code !== -1) return e;
  return new UbusError(code, `No answer from the router while applying, so it is unclear whether the change was applied. If it was, the router undoes it by itself within ${routerTimeoutS} seconds; reload this page after that and check.`);
}

/**
 * Hooks around applies (registered by healthProbes.ts and changeHistory.ts, so this module imports
 * neither). `before` runs with the configs about to be applied (rollback = apply with a rollback timer);
 * `afterPlain` runs after a plain apply succeeded (a rollback apply is settled in confirm.ts instead).
 * A hook failure never blocks or fails the apply.
 */
export interface ApplyHooks {
  before?: (client: UbusClient, configs: string[], rollback: boolean) => Promise<void>;
  afterPlain?: (client: UbusClient) => Promise<void>;
}
const applyHooks = new Map<string, ApplyHooks>();
export function registerApplyHooks(name: string, hooks: ApplyHooks | null): void {
  if (hooks) applyHooks.set(name, hooks);
  else applyHooks.delete(name);
}
async function runBeforeApply(client: UbusClient, configs: string[], rollback: boolean): Promise<void> {
  if (!configs.length) return;
  await Promise.all([...applyHooks.values()].map((h) => h.before?.(client, configs, rollback).catch(() => {})));
}
async function runAfterPlainApply(client: UbusClient): Promise<void> {
  await Promise.all([...applyHooks.values()].map((h) => h.afterPlain?.(client).catch(() => {})));
}

export async function uciApplyRollback(timeout = 120, expectIpChange = false) {
  const routerTimeout = timeout + ROLLBACK_MARGIN_S;
  await runBeforeApply(defaultUbusClient, [...staged], true);
  let r;
  try {
    r = await applyStaged(
      guarded(localRollback, () =>
        call('uci', 'apply', { rollback: true, timeout: routerTimeout }, expectIpChange ? { timeoutMs: TIMEOUT_MS.applyIpChange } : {})
      ),
      expectIpChange
    );
  } catch (e) {
    throw explainUnknownApply(e, routerTimeout);
  }
  localRollback.arm(routerTimeout);
  return r;
}
/** Settle the rollback window bookkeeping after `uci confirm` / `uci rollback`. */
function settleRollback<T>(tracker: RollbackTracker, op: Promise<T>): Promise<T> {
  return op.then(
    (r) => { tracker.clear(); return r; },
    (e) => {
      // NO_DATA (5) / NOT_FOUND (4): nothing pending any more. PERMISSION_DENIED: still pending (other session).
      if (errorCode(e) === 5 || errorCode(e) === 4) tracker.clear();
      throw e;
    }
  );
}
export function uciConfirm() {
  return settleRollback(localRollback, call('uci', 'confirm', {}));
}
export function uciRollback() {
  return settleRollback(localRollback, call('uci', 'rollback', {}));
}

export interface UbusClient {
  targetIp: string;
  /**
   * An applied, not yet confirmed change moved this router to `ip`: talk to it there with the same session.
   * A confirm makes the new address the lasting one, a rollback returns to the old one. AP clients only.
   */
  followTo?: (ip: string) => void;
  getSession: () => string;
  setSession: (id: string) => void;
  getTransportScheme: () => 'https' | 'http' | '';
  isReadOnly: () => boolean;
  call: <T = unknown>(object: string, method: string, params?: Record<string, unknown>, opts?: CallOptions) => Promise<T>;
  callBatch: (reqs: BatchReq[], timeoutMs?: number) => Promise<BatchResult[]>;
  listObjects: (pattern?: string) => Promise<Record<string, Record<string, unknown>>>;
  login: (username: string, password: string) => Promise<LoginResult>;
  logout: () => Promise<void>;
  /** Does this router accept the password? Leaves the current session alone. Throws when it cannot be asked. */
  checkPassword: (username: string, password: string) => Promise<boolean>;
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
  /** Configs the last successful apply through this client covered (what a rollback restores). */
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
  checkPassword,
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
  /** Per-beacon opt-in: may the flux.ap relay fall back to plain HTTP (credentials in clear text)? */
  allowHttp?: () => boolean;
  /** The person signed in to a router that has not proved it is one of this Gateway's access points. */
  allowUnproven?: () => boolean;
}

/** Thrown by a beacon client when flux.ap refuses plain HTTP without the per-beacon opt-in. */
export class HttpsRequiredError extends UbusError {
  readonly httpsRequired = true;
  constructor(message: string) {
    super(-1, message);
    this.name = 'HttpsRequiredError';
  }
}

/**
 * Create a scoped UbusClient targeting either the local Gateway (`targetIp` empty)
 * or a remote LAN beacon proxied strictly via the hardened `flux.ap` rpcd relay.
 * Passwords stay strictly in volatile JS memory (never written to web storage).
 */
export function createUbusClient(options: CreateUbusClientOptions = {}): UbusClient {
  let targetIp = (options.targetIp || '').trim();
  if (!targetIp) return defaultUbusClient;
  /** Where the router answers while nothing is pending; differs from targetIp only in an address change. */
  let homeIp = targetIp;
  const goTo = (ip: string) => {
    targetIp = ip;
    client.targetIp = ip;
  };

  const initTok = options.initialSession?.token && /^[0-9a-f]{32}$/.test(options.initialSession.token)
    ? options.initialSession.token
    : NULL_SESSION;
  let remoteSession = initTok;
  let remoteReadOnly = initTok !== NULL_SESSION && Boolean(options.initialSession?.readOnly);
  let remoteScheme: 'https' | 'http' | '' = options.initialSession?.scheme ?? options.preferredScheme ?? '';
  let remoteRpcId = 1;
  const remoteStaged = new Set<string>();
  const remoteRollback = createRollbackTracker();
  const remoteLeftovers = createLeftovers((config) => rCall('uci', 'revert', { config }));

  async function relayRpc(payload: unknown, timeoutMs = 10_000): Promise<unknown> {
    const res = await call<{
      ok?: boolean;
      scheme?: 'https' | 'http';
      error?: string;
      https_required?: boolean;
      response?: unknown;
    }>(
      'flux.ap',
      'call',
      {
        ip: targetIp,
        body: payload,
        ...(remoteScheme ? { scheme: remoteScheme } : {}),
        timeout_ms: timeoutMs,
        allow_http: Boolean(options.allowHttp?.()),
        allow_unproven: options.allowUnproven?.() || undefined // JSON leaves it out
      },
      { retries: 0, timeoutMs: timeoutMs + 2500 }
    );
    if (!res?.ok) {
      if (res?.https_required) {
        throw new HttpsRequiredError(res.error || `Beacon ${targetIp} is not reachable over HTTPS.`);
      }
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
        if (await remoteSessionValid()) throw err; // the account may not do this; the session is fine
        throw new UbusError(err.code, `Beacon ${targetIp} session expired. Sign in again.`);
      }
      throw err;
    }
  }

  /**
   * After a denied call: is the beacon session itself still good? Only an answer that says "no"
   * ends it (once); a beacon that does not answer the check keeps its session.
   */
  async function remoteSessionValid(): Promise<boolean> {
    const sid = remoteSession;
    if (sid === NULL_SESSION) return false;
    try {
      await rCall('session', 'access', {}, { retries: 0 });
      return true;
    } catch (e) {
      const code = errorCode(e);
      if (code !== 6 && code !== -32002) return true;
      if (remoteSession === sid) {
        remoteSession = NULL_SESSION;
        options.onSessionExpired?.(targetIp);
      }
      return false;
    }
  }

  async function rBatch(reqs: BatchReq[], timeoutMs = 10_000): Promise<BatchResult[]> {
    if (!reqs.length) return [];
    const mapped = reqs.map(rewriteSecretBatchReq);
    const ids = mapped.map(() => remoteRpcId++);
    const payload = mapped.map((m, i) => ({
      jsonrpc: '2.0',
      id: ids[i],
      method: 'call',
      params: [remoteSession, m.req.object, m.req.method, m.req.params ?? {}]
    }));
    const raw = (await relayRpc(payload, timeoutMs)) as RpcEnvelope | RpcEnvelope[];
    const arr = Array.isArray(raw) ? raw : [raw];
    if (!Array.isArray(raw) && raw?.error && reqs.length > 1) {
      const e = new UbusError(raw.error.code ?? -1, raw.error.message ?? 'RPC error');
      return reqs.map(() => ({ ok: false, error: e }));
    }
    let wasDenied = false;
    const results = mapped.map((m, i): BatchResult => { // ids and mapped have equal length
      const item = matchBatchReply(arr, ids[i]!, i);
      if (item === undefined) return { ok: false, error: new UbusError(-1, 'No reply from the router for this request') };
      try {
        const data = unwrapRpcReply(item);
        return { ok: true, data: m.redacted ? unwrapFluxConfig(data) : data };
      } catch (e) {
        const uerr = e instanceof UbusError ? e : new UbusError(-1, errorText(e, String(e)));
        if ((uerr.code === 6 || uerr.code === -32002) && m.req.object !== 'session') wasDenied = true;
        return { ok: false, error: uerr };
      }
    });
    // One denied item is often just a missing permission (older Flux, read-only account): check once.
    if (wasDenied) await remoteSessionValid();
    return askOldRouterAgain(mapped, results, rCall);
  }

  async function rDiscardStaged() {
    const cfgs = [...remoteStaged];
    remoteStaged.clear();
    for (const cfg of cfgs) {
      await remoteLeftovers.revert(cfg);
    }
  }

  async function rStage<T>(config: string, write: () => Promise<T>, ignoreMissing = false): Promise<T> {
    if (rollbackGuardEnabled) remoteRollback.assertNone();
    await remoteLeftovers.assertNone();
    remoteStaged.add(config);
    try {
      return await write();
    } catch (e) {
      const code = errorCode(e);
      if (ignoreMissing && (code === 4 || code === 5)) return undefined as T;
      await rDiscardStaged();
      throw e;
    }
  }

  let remoteLastApplied: string[] = [];
  async function rApply<T>(op: Promise<T>, skipDiscardOnNetErr = false): Promise<T> {
    const applying = [...remoteStaged];
    try {
      const res = await op;
      remoteLastApplied = applying;
      remoteStaged.clear();
      return res;
    } catch (e) {
      if (skipDiscardOnNetErr && (errorCode(e) === -1 || errorCode(e) === 7)) {
        remoteLastApplied = applying;
        remoteStaged.clear();
        return undefined as T;
      }
      await rDiscardStaged();
      throw e;
    }
  }

  const client: UbusClient = {
    targetIp,
    getSession: () => remoteSession,
    setSession: (id: string) => { remoteSession = id || NULL_SESSION; },
    getTransportScheme: () => remoteScheme,
    isReadOnly: () => remoteReadOnly,
    call: rCall,
    callBatch: rBatch,
    listObjects: async (pattern = '*') => {
      const json = (await relayRpc({ jsonrpc: '2.0', id: remoteRpcId++, method: 'list', params: [remoteSession, pattern] })) as RpcEnvelope;
      if (json?.error) throw new UbusError(json.error.code ?? -1, json.error.message ?? 'RPC error');
      return (json?.result && typeof json.result === 'object' ? json.result : {}) as Record<string, Record<string, unknown>>;
    },
    login: async (username: string, password: string) => {
      const prev = remoteSession;
      remoteSession = NULL_SESSION;
      try {
        const data = await rCall<LoginResult>('session', 'login', { username, password, timeout: 1800 }, { retries: 0 });
        remoteSession = data.ubus_rpc_session;
        remoteReadOnly = detectReadOnly(data.acls as Record<string, unknown>);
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
    checkPassword: async (username: string, password: string) => {
      const probe = probeLogin(
        await relayRpc({ jsonrpc: '2.0', id: remoteRpcId++, method: 'call', params: probeLoginParams(username, password) }),
        remoteSession
      );
      if (probe?.own) {
        await relayRpc({ jsonrpc: '2.0', id: remoteRpcId++, method: 'call', params: [probe.sid, 'session', 'destroy', {}] }).catch(() => {});
      }
      return probe !== null;
    },
    uciGet: async (config: string, section?: string, option?: string) =>
      (await readUci(rCall, uciArgs(config, section, option))) as Record<string, unknown>,
    uciSet: (config: string, section: string, values: Record<string, unknown>) =>
      setValues(
        values,
        (v) => rStage(config, () => checkedWrite(section, v, () => rCall('uci', 'set', { config, section, values: v }))),
        (option) => rStage(config, () => rCall('uci', 'delete', { config, section, option }), true)
      ),
    uciAdd: (config: string, type: string, name: string | undefined, values: Record<string, unknown> = {}) =>
      rStage(config, () => checkedWrite(name, values, () =>
        rCall<{ section: string }>('uci', 'add', name ? { config, type, name, values } : { config, type, values }))),
    uciDelete: (config: string, section: string, option?: string) =>
      rStage(config, () => rCall('uci', 'delete', option ? { config, section, option } : { config, section }), option !== undefined),
    uciRename: (config: string, section: string, name: string) =>
      rStage(config, () => rCall('uci', 'rename', { config, section, name })),
    uciOrder: (config: string, sections: string[]) =>
      rStage(config, () => rCall('uci', 'order', { config, sections })),
    uciChanges: (config?: string) => readUciChanges(rCall, config),
    uciRevert: async (config?: string) => {
      if (config) {
        await rCall('uci', 'revert', { config });
        remoteStaged.delete(config);
        return;
      }
      await rDiscardStaged();
    },
    uciCommit: (config: string) => rApply(guarded(remoteRollback, () => rCall('uci', 'commit', { config }))),
    uciApply: async () => {
      const pending = await readUciChanges(rCall).catch(() => null);
      refusePlainApplyOverRisky(pending?.changes);
      await runBeforeApply(client, [...remoteStaged], false);
      const r = await rApply(guarded(remoteRollback, () => rCall('uci', 'apply', { rollback: false })));
      await runAfterPlainApply(client);
      return r;
    },
    uciApplyRollback: async (timeout = 90, expectIpChange = false) => {
      const routerTimeout = timeout + ROLLBACK_MARGIN_S;
      await runBeforeApply(client, [...remoteStaged], true);
      let r;
      try {
        r = await rApply(
          guarded(remoteRollback, () =>
            rCall('uci', 'apply', { rollback: true, timeout: routerTimeout }, expectIpChange ? { timeoutMs: TIMEOUT_MS.applyIpChange } : {})
          ),
          expectIpChange
        );
      } catch (e) {
        throw explainUnknownApply(e, routerTimeout);
      }
      remoteRollback.arm(routerTimeout);
      return r;
    },
    lastAppliedConfigs: () => [...remoteLastApplied],
    followTo: (ip: string) => goTo(ip.trim()),
    uciConfirm: async () => {
      const r = await settleRollback(remoteRollback, rCall('uci', 'confirm', {}));
      homeIp = targetIp;
      return r;
    },
    uciRollback: async () => {
      try {
        return await settleRollback(remoteRollback, rCall('uci', 'rollback', {}));
      } finally {
        goTo(homeIp); // rolled back now, or by the router's own timer: it is at its old address again
      }
    },
    findExternalUciChanges: async (targetConfigs?: string[]) => {
      try {
        const r = await readUciChanges(rCall);
        const all = r?.changes ?? {};
        const external: Record<string, unknown[][]> = {};
        for (const [cfg, ops] of Object.entries(all)) {
          if (targetConfigs && !targetConfigs.includes(cfg)) continue;
          if (!remoteStaged.has(cfg) && Array.isArray(ops) && ops.length) external[cfg] = ops;
        }
        return external;
      } catch (e) {
        throw new ExternalChangesUnknownError(e);
      }
    }
  };
  return client;
}

/**
 * Apply staged firewall changes. `rollback: true` arms the rollback timer and leaves the
 * interactive Keep/Revert confirm to the caller; otherwise the change is still applied with a
 * rollback timer but confirmed automatically once the router keeps answering (AGENTS.md §4).
 */
export async function firewallApply(
  rollback = false,
  timeout = 120,
  client: UbusClient = defaultUbusClient,
  extraConfigs: string[] = []
) {
  const reload = async () => {
    // Lazy import (exec.ts depends on this module). A non-zero exit is a failed reload too.
    const { execOk } = await import('./exec');
    await execOk('/etc/init.d/firewall', ['reload'], {}, client);
  };
  if (rollback) {
    await client.uciApplyRollback(timeout);
    // The change is on trial, not saved: the caller must still get to its Keep/Revert dialog, so a
    // failed reload is a warning there, never an error that hides the dialog.
    await reload().catch((e) => {
      toast(tr('ubus.firewallDidNotReloadOnTrial', 'The firewall service did not reload: {v}. The change may not be active yet; choose Revert if you are not sure.', { v: errorText(e, '') }), 'warning', 12_000);
    });
    return;
  }
  // Lazy import: confirm.ts depends on this module at load time.
  const { applyWithVerifiedConfirm } = await import('./confirm');
  const configs = [...new Set(['firewall', 'network', 'dhcp', ...extraConfigs])];
  let reloadError: unknown = null;
  await applyWithVerifiedConfirm({
    client,
    configs,
    timeout: Math.min(timeout, 90),
    // Inside the rollback window (S-37): rules that cut the browser off are then undone by the router.
    beforeVerify: () => reload().catch((e) => { reloadError = e; })
  });
  if (reloadError) {
    throw Object.assign(new Error(tr('ubus.settingsSavedButTheFirewall', 'Settings saved, but the firewall service did not reload: {v}', { v: errorText(reloadError, '') })), { cause: reloadError });
  }
}
