// "Ready to adopt" (TO_DO 13, U-TD13): the Gateway lists standalone Flux routers on its LAN and
// adopts one with that router's root password, router-side (`flux.mesh ready_nodes` / `adopt`).
// The password goes to the Gateway once over the existing session and is never stored.
import { call } from './ubus';
import { tr } from './i18n';
import { TIMEOUT_MS } from './defaults';

export interface ReadyNode {
  ip: string;
  mac: string;
  name: string;
  version: string;
}

export type AdoptMode = 'adopt' | 'monitor';

/** Error codes `flux.mesh adopt` returns (openwrt/files-mesh/usr/libexec/rpcd/flux.mesh). */
export type AdoptError =
  | 'not_gateway'
  | 'invalid_lan_ip'
  | 'unreachable'
  | 'https_unavailable'
  | 'not_standalone'
  | 'auth_failed'
  | 'ip_conflict'
  | 'not_prepared'
  | 'needs_update'
  | 'join_failed';

export type AdoptResult =
  { ok: true; mode: AdoptMode } | { ok: false; error: AdoptError | 'unknown'; suggestedIp: string };

const KNOWN: readonly string[] = [
  'not_gateway',
  'invalid_lan_ip',
  'unreachable',
  'https_unavailable',
  'not_standalone',
  'auth_failed',
  'ip_conflict',
  'not_prepared',
  'needs_update',
  'join_failed'
];
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** Keep only well-formed entries of a `ready_nodes` reply (router data is untrusted). */
export function parseReadyNodes(reply: unknown): ReadyNode[] {
  const list = (reply as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(list)) return [];
  const out: ReadyNode[] = [];
  for (const n of list) {
    if (!n || typeof n !== 'object') continue;
    const r = n as Record<string, unknown>;
    if (typeof r.ip !== 'string' || !IPV4.test(r.ip)) continue;
    out.push({
      ip: r.ip,
      mac: typeof r.mac === 'string' ? r.mac : '',
      name: typeof r.name === 'string' ? r.name : '',
      version: typeof r.version === 'string' ? r.version : ''
    });
  }
  return out;
}

/** Map an `adopt` reply to a result; anything malformed counts as an unknown failure. */
export function parseAdoptReply(reply: unknown): AdoptResult {
  const r = (reply ?? {}) as Record<string, unknown>;
  if (r.ok === true) return { ok: true, mode: r.mode === 'monitor' ? 'monitor' : 'adopt' };
  const code = typeof r.error === 'string' && KNOWN.includes(r.error) ? (r.error as AdoptError) : 'unknown';
  const suggestedIp = typeof r.suggested_ip === 'string' && IPV4.test(r.suggested_ip) ? r.suggested_ip : '';
  return { ok: false, error: code, suggestedIp };
}

/** Plain-language text for a failed adoption (what happened and what to do next). */
export function adoptErrorText(error: AdoptError | 'unknown', suggestedIp = ''): string {
  switch (error) {
    case 'not_gateway':
      return tr('readyAdopt.errNotGateway', 'Only the mesh Gateway can adopt routers.');
    case 'invalid_lan_ip':
      return tr('readyAdopt.invalidIp', 'Only routers on this LAN can be adopted.');
    case 'unreachable':
      return tr('readyAdopt.errUnreachable', "That router didn't answer. Check it is on and connected, then refresh.");
    case 'https_unavailable':
      return tr('readyAdopt.errHttps', "That router doesn't offer HTTPS.");
    case 'not_standalone':
      return tr('readyAdopt.errNotStandalone', 'That router already belongs to a mesh.');
    case 'auth_failed':
      return tr('readyAdopt.authFailed', "Sign-in failed. Check that router's root password.");
    case 'ip_conflict':
      return suggestedIp
        ? tr(
            'readyAdopt.errIpConflictSuggest',
            'That router uses an address another mesh router already has. Use a join code on it instead; Flux will suggest {ip}.',
            { ip: suggestedIp }
          )
        : tr(
            'readyAdopt.errIpConflict',
            'That router uses an address another mesh router already has. Use a join code on it instead.'
          );
    case 'not_prepared':
      return tr(
        'readyAdopt.errNotPrepared',
        'That router still works as a router. Open its Flux and choose "Prepare as access point" first, or add it as a Monitored AP.'
      );
    case 'needs_update':
      return tr('readyAdopt.errNeedsUpdate', 'That router runs an older Flux version. Update Flux on it first, then adopt it.');
    case 'join_failed':
      return tr(
        'readyAdopt.errJoin',
        "That router didn't finish joining. Refresh in a minute; if it is still listed, try again."
      );
    default:
      return tr('readyAdopt.failed', 'Could not adopt this router.');
  }
}

export async function scanReadyNodes(): Promise<ReadyNode[]> {
  const res = await call<unknown>('flux.mesh', 'ready_nodes', {}, { retries: 0, timeoutMs: TIMEOUT_MS.meshReadyScan });
  const r = res as { ok?: unknown } | null;
  if (r?.ok !== true) throw new Error(tr('readyAdopt.scanFailed', 'Could not look for routers.'));
  return parseReadyNodes(res);
}

/** Adopt one router. `allowHttp` only after the user agreed to send the password unencrypted. */
export async function adoptReadyNode(
  ip: string,
  password: string,
  mode: AdoptMode,
  allowHttp: boolean
): Promise<AdoptResult> {
  const res = await call<unknown>(
    'flux.mesh',
    'adopt',
    { ip, password, mode, allow_http: allowHttp },
    { retries: 0, timeoutMs: TIMEOUT_MS.meshAdopt }
  );
  return parseAdoptReply(res);
}
