// Tailscale: a mesh VPN that reaches your network from anywhere. Managed via
// the `tailscale` CLI over file.exec (needs the `tailscale` package). Status is
// read from `tailscale status --json`; up/down toggle the connection. Logging
// in is interactive (Tailscale prints an auth URL you open in a browser), so we
// surface that URL rather than trying to complete auth from the router.
import { tr } from './i18n';
import { execErrorText, execFile, execOk } from './exec';
import { isCidr4, isCidr6 } from './validate';
import { statExists } from './capabilities';

/** Where the tailscale package may put its CLI; the rpcd ACL grants exec on these absolute paths only. */
export const TAILSCALE_PATHS = ['/usr/sbin/tailscale', '/usr/bin/tailscale'] as const;

/** The absolute path of the tailscale CLI on the router, or null when it is not there. */
async function tailscaleBin(): Promise<string | null> {
  for (const p of TAILSCALE_PATHS) if (await statExists([p])) return p;
  return null;
}

const notInstalledText = (): string => tr('tailscale.notInstalled', 'Tailscale is not installed on this router.');

export interface TsPeer {
  name: string;
  ip: string;
  os: string;
  online: boolean;
  self: boolean;
}
export interface TsStatus {
  installed: boolean;
  /** Why we think it isn't usable (shown to the user when !installed). */
  reason: string;
  state: 'running' | 'stopped' | 'needslogin' | 'unknown';
  selfIp: string;
  selfName: string;
  tailnet: string;
  peers: TsPeer[];
  authUrl: string | null;
}

const EMPTY: TsStatus = {
  installed: false, reason: '', state: 'unknown', selfIp: '', selfName: '',
  tailnet: '', peers: [], authUrl: null
};

interface ExecResult { code: number; stdout: string; stderr: string; }
/** Runs the command; on a ubus-level failure returns a string explaining it instead. */
async function exec(command: string, params: string[]): Promise<ExecResult | string> {
  try {
    const r = await execFile(command, params);
    return { code: r.code ?? -1, stdout: r.stdout, stderr: r.stderr }; // no exit status is not success
  } catch (e) {
    return execErrorText(command, e);
  }
}

function firstIp(ips: unknown): string {
  if (Array.isArray(ips)) {
    // Prefer the 100.x.y.z IPv4 CGNAT address.
    const v4 = ips.find((x) => /^100\./.test(String(x)));
    return String(v4 ?? ips[0] ?? '');
  }
  return '';
}

/** The parts of `tailscale status --json` read here (untrusted: every field optional and unchecked). */
interface TsNodeJson {
  HostName?: unknown;
  DNSName?: unknown;
  TailscaleIPs?: unknown;
  OS?: unknown;
  Online?: unknown;
}
interface TsStatusJson {
  BackendState?: unknown;
  Self?: TsNodeJson | null;
  Peer?: Record<string, TsNodeJson | null> | null;
  CurrentTailnet?: { Name?: unknown } | null;
  MagicDNSSuffix?: unknown;
  AuthURL?: unknown;
}

/** The sign-in link as Tailscale reports it, or null unless it is Tailscale's own sign-in site (S-04). */
const loginUrl = (v: unknown): string | null =>
  String(v ?? '').match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0] ?? null;

export async function loadTailscale(): Promise<TsStatus> {
  const bin = await tailscaleBin();
  if (!bin) return { ...EMPTY, reason: notInstalledText() };
  const r = await exec(bin, ['status', '--json']);
  if (typeof r === 'string') return { ...EMPTY, reason: r };
  // Binary present but no JSON: tailscaled not running, or it printed an error.
  if (!r.stdout.trim()) {
    if (/not found|No such file/i.test(r.stderr)) return { ...EMPTY, reason: r.stderr.trim() };
    return { ...EMPTY, installed: /tailscale/i.test(r.stderr), reason: r.stderr.trim() || `tailscale exited with code ${r.code}` };
  }

  let j: TsStatusJson | null;
  try { j = JSON.parse(r.stdout) as TsStatusJson | null; } catch { return { ...EMPTY, installed: true }; }

  const backend = String(j?.BackendState ?? '').toLowerCase();
  const state: TsStatus['state'] =
    backend === 'running' ? 'running'
    : backend === 'needslogin' ? 'needslogin'
    : backend === 'stopped' ? 'stopped'
    : 'unknown';

  const self = j?.Self ?? {};
  const peers: TsPeer[] = [];
  if (self?.HostName || self?.TailscaleIPs) {
    peers.push({
      name: String(self.HostName ?? 'this router'),
      ip: firstIp(self.TailscaleIPs),
      os: String(self.OS ?? ''),
      online: !!self.Online,
      self: true
    });
  }
  for (const p of Object.values<TsNodeJson | null>(j?.Peer ?? {})) {
    peers.push({
      name: String(p?.HostName ?? p?.DNSName ?? '').replace(/\.$/, '') || '(peer)',
      ip: firstIp(p?.TailscaleIPs),
      os: String(p?.OS ?? ''),
      online: !!p?.Online,
      self: false
    });
  }

  const magicDns = j?.CurrentTailnet?.Name ?? j?.MagicDNSSuffix ?? '';

  return {
    installed: true,
    reason: '',
    state,
    selfIp: firstIp(self?.TailscaleIPs),
    selfName: String(self?.HostName ?? ''),
    tailnet: String(magicDns ?? ''),
    peers,
    authUrl: loginUrl(j?.AuthURL)
  };
}

/** Bring Tailscale up. Returns an auth URL if the node needs to be logged in.
 *  --timeout keeps the call from blocking: on a node that needs login,
 *  `tailscale up` would otherwise sit in the foreground until authenticated
 *  and hang the rpcd exec. It still prints the login URL before returning. */
export async function tailscaleUp(): Promise<{ authUrl: string | null }> {
  const bin = await tailscaleBin();
  if (!bin) throw new Error(notInstalledText());
  const r = await exec(bin, ['up', '--accept-routes', '--timeout=5s']);
  if (typeof r === 'string') throw new Error(r);
  if (!r) throw new Error(tr('tailscale.tailscaleCommandUnavailable', 'tailscale command unavailable'));
  const text = r.stdout + '\n' + r.stderr;
  const authUrl = loginUrl(text);
  if (authUrl) return { authUrl };          // needs login — not an error
  if (r.code !== 0) throw new Error(r.stderr || `exit ${r.code}`);
  return { authUrl: null };
}

export async function tailscaleDown(): Promise<void> {
  const bin = await tailscaleBin();
  if (!bin) throw new Error(notInstalledText());
  const r = await exec(bin, ['down']);
  if (typeof r === 'string') throw new Error(r);
  if (!r) throw new Error(tr('tailscale.tailscaleCommandUnavailable', 'tailscale command unavailable'));
  if (r.code !== 0) throw new Error(r.stderr || `exit ${r.code}`);
}

/**
 * Subnet routes this router offers to the tailnet (comma-separated CIDR; blank leaves them as they are) and
 * whether it offers itself as an exit node. Throws in plain language.
 */
export async function setTailscaleOptions(routes: string, exitNode: boolean): Promise<void> {
  const list = routes.split(',').map((r) => r.trim()).filter(Boolean);
  const bad = list.find((r) => !isCidr4(r) && !isCidr6(r));
  if (bad) {
    throw new Error(
      tr('tailscale.badSubnet', '"{value}" is not a subnet. Use the form 192.168.1.0/24, with commas between several.', { value: bad })
    );
  }
  const bin = await tailscaleBin();
  if (!bin) throw new Error(notInstalledText());
  const params = ['set', '--accept-routes'];
  if (list.length) params.push(`--advertise-routes=${list.join(',')}`);
  params.push(exitNode ? '--advertise-exit-node' : '--advertise-exit-node=false');
  await execOk(bin, params, { retries: 0 }); // a non-zero exit is a failure too
}
