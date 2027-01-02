// Shared OpenWrt /ubus + cgi-io mock harness for unit, contract, and failure-path tests.
// Lives in tests/helpers/ so scripts/run-tests.mjs only executes top-level tests/*.test.ts.
import { resetRollbackGuard, setSession } from '../../src/lib/ubus';
import { setVerifiedConfirmTiming } from '../../src/lib/confirm';
import { setHealthTiming } from '../../src/lib/healthProbes';
import { setUplinkRangeTiming } from '../../src/lib/uplinkRange';
import { setUplinkTiming } from '../../src/lib/uplinkRevive';
import { RUN_HELPER, realCommand } from '../../src/lib/runHelper';
import { SECRET_UCI_OPTIONS, hideSecrets, isSecretConfig, maskSecretChanges } from '../../src/lib/secretOptions';

export interface RpcCall {
  object: string;
  method: string;
  params: Record<string, unknown>;
}

export type RpcHandler = (
  params: Record<string, unknown>,
  ctx: { session: string; uci: Record<string, Record<string, MockUciSection>>; calls: RpcCall[] }
) => unknown;

export interface FetchRoute {
  match: (url: string, init?: RequestInit) => boolean;
  respond: (url: string, init?: RequestInit) => Response | Promise<Response>;
}

export function ensureBrowserShims() {
  const mkStorage = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
      setItem: (k: string, v: string) => { map.set(k, String(v)); },
      removeItem: (k: string) => { map.delete(k); },
      clear: () => { map.clear(); }
    };
  };
  if (typeof globalThis.sessionStorage === 'undefined') {
    Object.assign(globalThis, { sessionStorage: mkStorage() });
  }
  if (typeof globalThis.localStorage === 'undefined') {
    Object.assign(globalThis, { localStorage: mkStorage() });
  }
  if (typeof globalThis.location === 'undefined') {
    Object.assign(globalThis, {
      location: { protocol: 'https:', hostname: '192.168.1.1', pathname: '/flux/', hash: '', search: '' }
    });
  }
  if (typeof globalThis.document === 'undefined') {
    Object.assign(globalThis, {
      document: {
        hidden: false,
        baseURI: 'https://192.168.1.1/flux/',
        documentElement: { setAttribute: () => {} },
        createElement: () => ({ click: () => {}, href: '', download: '' })
      }
    });
  }
}

/** A UCI section in a test fixture: `.type`/`.name` plus option values (a string, or a list). */
export type MockUciSection = Record<string, string | string[] | undefined>;

/** One JSON-RPC request as Flux posts it to /ubus. */
interface RpcReq {
  id?: unknown;
  method?: string;
  params?: unknown[];
}

/** The JSON-RPC request a `flux.ap.call` relays (`params.body`), read safely. */
export function apCallBody(p: Record<string, unknown>): { method: unknown; params: unknown[] } {
  const b = p.body as { method?: unknown; params?: unknown } | null | undefined;
  return { method: b?.method, params: Array.isArray(b?.params) ? b.params : [] };
}

export function ubusError(code: number): { __ubusStatus: number } {
  return { __ubusStatus: code };
}

export interface MockRouterOptions {
  /** Fixture configs; sections may come from app types (`UciSection`) or carry deliberately wrong values. */
  uci?: Record<string, Record<string, object>>;
  files?: Record<string, string>;
  stats?: Record<string, { type: string; size?: number }>;
  changes?: Record<string, unknown[][]>;
  objects?: Record<string, Record<string, unknown>>;
  handlers?: Record<string, RpcHandler>;
  /** This router has the command helper (Flux newer than 0.3.1). Off: Flux falls back to the plain command. */
  runHelper?: boolean;
  execHandlers?: Array<{
    match: (cmd: string, params: string[]) => boolean;
    reply: (cmd: string, params: string[]) => unknown;
  }>;
  fetchRoutes?: FetchRoute[];
  sessionId?: string;
  /** Enforce the client-side pending-rollback guard (off by default for legacy multi-apply tests). */
  rollbackGuard?: boolean;
}

export type MockRouter = ReturnType<typeof createMockRouter>;
export function createMockRouter(opts: MockRouterOptions = {}) {
  ensureBrowserShims();
  // Apply-with-verified-confirm waits for services to settle on a real router; not in unit tests.
  setVerifiedConfirmTiming({ settleMs: 0, intervalMs: 0, budgetMs: 50 });
  setHealthTiming({ budgetMs: 200, dfsBudgetMs: 200, intervalMs: 20 });
  setUplinkRangeTiming(60, 10);
  setUplinkTiming({ stuckMs: 30, watchMs: 200, intervalMs: 10 });
  resetRollbackGuard(opts.rollbackGuard ?? false);

  const uci = structuredClone(opts.uci ?? {}) as Record<string, Record<string, MockUciSection>>;
  const stagedChanges: Record<string, unknown[][]> = structuredClone(opts.changes ?? {});
  const files: Record<string, string> = { ...(opts.files ?? {}) };
  const stats: Record<string, { type: string; size?: number }> = { ...(opts.stats ?? {}) };
  const calls: RpcCall[] = [];
  const execHandlers = [...(opts.execHandlers ?? [])];
  const fetchRoutes = [...(opts.fetchRoutes ?? [])];
  const handlers: Record<string, RpcHandler> = { ...(opts.handlers ?? {}) };
  const sid = opts.sessionId ?? 'deadbeef000000000000000000000001';
  let addSeq = 1;

  const objects: Record<string, Record<string, unknown>> = {
    session: { login: {}, access: {}, get: {}, destroy: {} },
    uci: { get: {}, set: {}, add: {}, delete: {}, order: {}, changes: {}, revert: {}, commit: {}, apply: {}, confirm: {}, rollback: {} },
    system: { board: {}, info: {}, reboot: {} },
    file: { read: {}, write: {}, stat: {}, exec: {} },
    rc: { list: {}, init: {} },
    'network.interface': { dump: {} },
    'network.device': { status: {} },
    'network.wireless': { status: {} },
    'luci-rpc': { getBoardJSON: {}, getNetworkDevices: {}, getDHCPLeases: {}, getHostHints: {} },
    luci: { setPassword: {}, getTimezones: {}, getLocaltime: {}, setLocaltime: {} },
    log: { read: {} },
    ...(opts.objects ?? {})
  };

  function handleRpc(req: RpcReq) {
    if (req?.method === 'list') {
      const pattern = String(req?.params?.[1] ?? '*');
      if (pattern === '*') return { jsonrpc: '2.0', id: req.id, result: objects };
      const prefix = pattern.replace(/\*$/, '');
      const filtered: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(objects)) {
        if (pattern.endsWith('*') ? k.startsWith(prefix) : k === pattern) filtered[k] = v;
      }
      return { jsonrpc: '2.0', id: req.id, result: filtered };
    }

    const session = String(req?.params?.[0] ?? '');
    const object = String(req?.params?.[1] ?? '');
    const method = String(req?.params?.[2] ?? '');
    const params = (req?.params?.[3] ?? {}) as Record<string, unknown>;
    if (object === 'file' && method === 'exec' && params.command === RUN_HELPER && !opts.runHelper) {
      return { jsonrpc: '2.0', id: req.id, result: [4] }; // an older Flux: no helper, not recorded so tests see the command that ran
    }
    calls.push({ object, method, params });

    const key = `${object}.${method}`;
    let res: unknown;
    try {
      if (handlers[key]) {
        res = handlers[key](params, { session, uci, calls });
      } else {
        switch (key) {
          case 'session.login':
            res = {
              ubus_rpc_session: sid,
              timeout: 1800,
              expires: 1800,
              acls: { 'access-group': { flux: ['read', 'write'] } },
              data: { username: String(params.username ?? 'root') }
            };
            break;
          case 'luci.setPassword':
            res = { result: true };
            break;
          case 'session.access':
            res = { access: true };
            break;
          case 'session.get':
            res = { values: { username: 'root' }, acls: { 'access-group': { flux: ['read', 'write'] } } };
            break;
          case 'session.destroy':
          case 'uci.confirm':
          case 'uci.rollback':
          case 'uci.rename':
            res = {};
            break;
          case 'uci.order': {
            const all = uci[String(params.config ?? '')];
            const first = (Array.isArray(params.sections) ? params.sections.map(String) : []).filter((id) => all && id in all);
            if (all) {
              for (const id of [...first, ...Object.keys(all).filter((x) => !first.includes(x))]) {
                const s = all[id]!;
                delete all[id];
                all[id] = s;
              }
            }
            res = {};
            break;
          }
          case 'flux.config.get': {
            const cfg = String(params.config ?? '');
            if (!isSecretConfig(cfg)) {
              res = { ok: false, error: 'forbidden' };
              break;
            }
            // Existing unit tests that override handlers['uci.get'] keep testing the same error paths.
            if (handlers['uci.get']) {
              res = handlers['uci.get'](params, { session, uci, calls });
              break;
            }
            if (!(cfg in uci)) {
              res = { ok: false, error: 'not_found' };
              break;
            }
            const tbl = uci[cfg] ?? {};
            const strip = (s: MockUciSection) => hideSecrets(cfg, s);
            const sec = params.section ? String(params.section) : '';
            const opt = params.option ? String(params.option) : '';
            if (sec) {
              if (!tbl[sec]) res = { ok: false, error: 'not_found' };
              else if (opt) res = SECRET_UCI_OPTIONS[cfg]?.includes(opt) ? { ok: false, error: 'forbidden' } : { value: tbl[sec][opt] };
              else res = { values: strip(tbl[sec]) };
            } else {
              res = { values: Object.fromEntries(Object.entries(tbl).map(([k, s]) => [k, strip(s)])) };
            }
            break;
          }
          case 'flux.config.changes': {
            const cfg = params.config ? String(params.config) : '';
            const out: Record<string, unknown[][]> = {};
            for (const name of cfg ? [cfg] : Object.keys(SECRET_UCI_OPTIONS)) {
              if (!isSecretConfig(name)) {
                res = { ok: false, error: 'forbidden' };
                break;
              }
              const ops = stagedChanges[name] ?? [];
              if (ops.length) out[name] = maskSecretChanges(name, ops);
            }
            if (res === undefined) res = { changes: out };
            break;
          }
          case 'flux.ddns.status': {
            const services: Record<string, { state: string; lastIp: string; lastUpdate: string; error: string }> = {};
            for (const [id, s] of Object.entries(uci.ddns ?? {})) {
              if (s?.['.type'] !== 'service') continue;
              const on = String(s.enabled ?? '0') === '1';
              services[id] = on
                ? { state: 'ok', lastIp: '203.0.113.10', lastUpdate: String(Math.floor(Date.now() / 1000) - 120), error: '' }
                : { state: 'paused', lastIp: '', lastUpdate: '', error: '' };
            }
            res = { ok: true, services };
            break;
          }
          case 'uci.get': {
            const cfg = String(params.config ?? '');
            if (!(cfg in uci)) {
              res = ubusError(4);
              break;
            }
            const tbl = uci[cfg] ?? {};
            const sec = params.section ? String(params.section) : '';
            const opt = params.option ? String(params.option) : '';
            if (sec && opt) res = { value: tbl[sec]?.[opt] };
            else if (sec) res = { values: tbl[sec] };
            else res = { values: tbl };
            break;
          }
          case 'uci.set': {
            const cfg = String(params.config ?? '');
            const sec = String(params.section ?? '');
            const vals = (params.values ?? {}) as MockUciSection;
            // Real rpcd (verified 25.12.7): `uci set` refuses an empty list with Invalid argument.
            if (Object.values(vals).some((v) => Array.isArray(v) && !v.length)) {
              res = ubusError(2);
              break;
            }
            const tbl = (uci[cfg] ??= {});
            tbl[sec] = { ...(tbl[sec] ?? {}), ...vals };
            for (const [k, v] of Object.entries(vals)) {
              (stagedChanges[cfg] ??= []).push(['set', sec, k, v]);
            }
            res = {};
            break;
          }
          case 'uci.add': {
            const cfg = String(params.config ?? '');
            const type = String(params.type ?? '');
            const sec = params.name ? String(params.name) : `cfg_${addSeq++}`;
            const vals = (params.values ?? {}) as Record<string, unknown>;
            const tbl = (uci[cfg] ??= {});
            tbl[sec] = { '.type': type, '.name': sec, ...vals };
            (stagedChanges[cfg] ??= []).push(['add', sec, type]);
            res = { section: sec };
            break;
          }
          case 'uci.delete': {
            const cfg = String(params.config ?? '');
            const sec = String(params.section ?? '');
            const opt = params.option ? String(params.option) : '';
            const tbl = uci[cfg];
            // Real rpcd (verified 25.12.6): deleting a missing section/option -> UBUS_STATUS_NOT_FOUND.
            if (!tbl?.[sec] || (opt && tbl[sec][opt] === undefined)) {
              res = ubusError(4);
              break;
            }
            if (opt) delete tbl[sec][opt];
            else delete tbl[sec];
            (stagedChanges[cfg] ??= []).push(['remove', sec, ...(opt ? [opt] : [])]);
            res = {};
            break;
          }
          case 'uci.changes': {
            const cfg = params.config ? String(params.config) : '';
            if (cfg) res = { changes: stagedChanges[cfg] ? { [cfg]: stagedChanges[cfg] } : {} };
            else res = { changes: stagedChanges };
            break;
          }
          case 'uci.revert': {
            const cfg = params.config ? String(params.config) : '';
            if (cfg) delete stagedChanges[cfg];
            else for (const k of Object.keys(stagedChanges)) delete stagedChanges[k];
            res = {};
            break;
          }
          case 'uci.commit':
          case 'uci.apply': {
            for (const k of Object.keys(stagedChanges)) delete stagedChanges[k];
            res = {};
            break;
          }
          case 'file.read': {
            const p = String(params.path ?? '');
            if (p in files) res = { data: files[p] };
            else res = ubusError(4);
            break;
          }
          case 'file.write': {
            const p = String(params.path ?? '');
            files[p] = String(params.data ?? '');
            res = {};
            break;
          }
          case 'file.list': {
            // Entries = stats/files keys directly inside the directory; no such key → not found.
            const dir = String(params.path ?? '').replace(/\/+$/, '');
            const names = [...new Set([...Object.keys(stats), ...Object.keys(files)]
              .filter((k) => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes('/'))
              .map((k) => k.slice(dir.length + 1)))];
            res = names.length ? { entries: names.map((name) => ({ name, type: 'file' })) } : ubusError(4);
            break;
          }
          case 'file.stat': {
            const p = String(params.path ?? '');
            if (p in stats) res = { path: p, ...stats[p] };
            else res = ubusError(4);
            break;
          }
          // HW-34: netifd lists WireGuard once its handler (wireguard-tools) is there (as after a restart).
          case 'network.get_proto_handlers':
            res = { static: {}, dhcp: {}, ...('/lib/netifd/proto/wireguard.sh' in stats ? { wireguard: {} } : {}) };
            break;
          case 'file.exec': {
            const { command: cmd, params: args } = realCommand(
              String(params.command ?? ''),
              Array.isArray(params.params) ? params.params.map(String) : []
            );
            const hit = execHandlers.find((h) => h.match(cmd, args));
            res = hit ? hit.reply(cmd, args) : { code: 0, stdout: '', stderr: '' };
            break;
          }
          default:
            res = {};
        }
      }
    } catch (thrown: unknown) {
      const e = thrown as { code?: unknown; message?: unknown } | null | undefined;
      if (e && typeof e.code === 'number') {
        res = ubusError(e.code);
      } else {
        return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: String(e?.message || e) } };
      }
    }

    if (res && typeof res === 'object' && '__ubusStatus' in res) {
      return { jsonrpc: '2.0', id: req.id, result: [(res as { __ubusStatus: number }).__ubusStatus] };
    }
    return { jsonrpc: '2.0', id: req.id, result: [0, res] };
  }

  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    for (const r of fetchRoutes) {
      if (r.match(url, init)) return r.respond(url, init);
    }
    if (url.endsWith('/ubus')) {
      const payload = JSON.parse(String(init?.body ?? '{}'));
      const reply = Array.isArray(payload) ? payload.map(handleRpc) : handleRpc(payload);
      return new Response(JSON.stringify(reply), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  setSession(sid);

  return {
    uci,
    files,
    stats,
    stagedChanges,
    calls,
    handlers,
    execHandlers,
    fetchRoutes,
    restore() {
      setSession('00000000000000000000000000000000');
      globalThis.fetch = origFetch;
    }
  };
}
