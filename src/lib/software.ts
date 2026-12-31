// Package + firmware + storage space + install/remove/upgrade via apk (OpenWrt 25.12+).
import { defaultUbusClient, UbusError, type UbusClient } from './ubus';
import { isPkgName } from './validate';
import { execFile, execOk } from './exec';
import { BoardInfo, SystemInfo, callChecked } from './schemas';
import { t, tr } from './i18n';
import { GATEWAY_ONLY_PAGES } from './nav';
import { errorText } from './errors';
import { PACKAGE_SERVER, TIMEOUT_MS } from './defaults';
import { statExists } from './capabilities';

export interface FwInfo { firmware: string; kernel: string; target: string; }
export interface Pkg { name: string; version: string; installed: boolean; notable?: NotableApp | undefined; }
export interface NotableApp { id: string; label: string; screen?: string; hint: string; pkg: string; }

export interface SoftwareList {
  available: boolean;
  managed: boolean;
  pm: 'apk' | null;
  packages: Pkg[];
  message?: string;
}

export const FEATURE_APPS: NotableApp[] = [
  { id: 'sqm', pkg: 'sqm-scripts', label: 'SQM (Smart Queue)', screen: 'sqm', hint: 'Eliminate bufferbloat & lag during downloads.' },
  { id: 'ddns', pkg: 'ddns-scripts', label: 'Dynamic DNS', screen: 'dynamic-dns', hint: 'Reach your home by hostname when IP changes.' },
  { id: 'upnp', pkg: 'miniupnpd-nftables', label: 'UPnP', screen: 'upnp', hint: 'Automatic port mapping for consoles & apps.' },
  { id: 'dualwan', pkg: 'mwan3', label: 'Dual WAN', screen: 'dual-wan', hint: 'Failover or load balancing across two ISPs.' },
  { id: 'tailscale', pkg: 'tailscale', label: 'Tailscale VPN', screen: 'tailscale', hint: 'Zero-config mesh VPN from anywhere.' },
  { id: 'wireguard', pkg: 'wireguard-tools', label: 'WireGuard VPN', screen: 'wireguard-openvpn', hint: 'Fast modern VPN server & client.' },
  { id: 'adblock', pkg: 'adblock', label: 'Ad & Tracker Blocking', screen: 'protection-adblock', hint: 'Network-wide DNS ad blocking.' },
  { id: 'banip', pkg: 'banip', label: 'Threat IP Blocking', screen: 'protection-adblock', hint: 'Block known malicious & abuse IPs.' },
  { id: 'adguardhome', pkg: 'adguardhome', label: 'AdGuard Home', screen: 'protection-adblock', hint: 'DNS ad blocking with its own dashboard (port 3000).' },
  { id: 'vnstat', pkg: 'vnstat2', label: 'Usage History (vnStat)', screen: 'usage-history', hint: 'Track daily/monthly internet data totals.' },
  { id: 'nlbwmon', pkg: 'nlbwmon', label: 'Per-Device Usage', screen: 'usage-history', hint: 'See data used by each household device.' },
  { id: 'speedtest', pkg: 'curl', label: 'Internet Speed Test (Cloudflare)', screen: 'speed-uptime', hint: 'Recommended: reliable Cloudflare HTTPS download, upload & ping test.' },
  { id: 'netperf', pkg: 'speedtest-netperf', label: 'Bufferbloat Test (netperf)', screen: 'speed-uptime', hint: 'Measure loaded latency on netperf servers (when available).' },
  { id: 'iperf3', pkg: 'iperf3', label: 'Throughput Benchmark (iperf3)', screen: 'speed-uptime', hint: 'Test raw bandwidth to your own LAN or public iperf3 server.' },
  { id: 'ksmbd', pkg: 'ksmbd-server', label: 'USB File Sharing (SMB)', screen: 'usb-storage', hint: 'Share USB drives over the LAN.' },
  { id: 'minidlna', pkg: 'minidlna', label: 'Media Server (DLNA)', screen: 'usb-storage', hint: 'Stream USB media to smart TVs.' },
  { id: 'pbr', pkg: 'pbr', label: 'VPN Policy Routing', screen: 'wireguard-openvpn', hint: 'Route specific devices through VPN or ISP.' }
];

/**
 * Apps worth offering on this router: an Adopted AP leaves routing, DNS and the firewall to the
 * Gateway, so apps for those pages (nav.GATEWAY_ONLY_PAGES) are not offered there.
 */
export function featureAppsFor(adoptedAp: boolean): NotableApp[] {
  return adoptedAp ? FEATURE_APPS.filter((a) => !(a.screen && GATEWAY_ONLY_PAGES[a.screen])) : FEATURE_APPS;
}

/** Installed as a package, or already on the router in another way (feature id). */
export const isAppInstalled = (a: NotableApp, names: Set<string>, featureIds: Set<string>): boolean =>
  names.has(a.pkg) || featureIds.has(a.id);

const NOTABLE_MAP: Record<string, NotableApp | undefined> = Object.fromEntries(
  FEATURE_APPS.flatMap((a) => [[a.pkg, a], [a.id, a]])
);
NOTABLE_MAP.vnstat = NOTABLE_MAP.vnstat2;
NOTABLE_MAP.ksmbd = NOTABLE_MAP['ksmbd-server'];
NOTABLE_MAP['samba4-server'] = NOTABLE_MAP.ksmbd;
NOTABLE_MAP.samba4 = NOTABLE_MAP.ksmbd;
NOTABLE_MAP.miniupnpd = NOTABLE_MAP['miniupnpd-nftables'];
NOTABLE_MAP.wireguard = NOTABLE_MAP['wireguard-tools'];
NOTABLE_MAP.curl = NOTABLE_MAP.speedtest;
NOTABLE_MAP['speedtest-netperf'] = NOTABLE_MAP.netperf;

function notableFor(name: string): NotableApp | undefined {
  if (NOTABLE_MAP[name]) return NOTABLE_MAP[name];
  if (/^tailscale/.test(name)) return NOTABLE_MAP.tailscale;
  return undefined;
}

export async function getFirmware(client: UbusClient = defaultUbusClient): Promise<FwInfo> {
  const b = await callChecked(BoardInfo, 'system', 'board', {}, {}, client);
  const rel = b.release;
  return {
    firmware: rel.description || [rel.distribution, rel.version].filter(Boolean).join(' ') || 'OpenWrt',
    kernel: b.kernel ?? '',
    target: rel.target ?? ''
  };
}

/** Read free overlay/root space via system.info `root` (procd reports KiB) or `storage` fallback. */
export async function getFreeStorageKb(client: UbusClient = defaultUbusClient): Promise<number | null> {
  try {
    const info = await callChecked(SystemInfo, 'system', 'info', {}, {}, client);
    const avail = info.root.avail ?? info.root.free;
    if (avail != null) return Math.round(avail);
    if (info.storage.free != null) return Math.round(info.storage.free / 1024);
  } catch { /* ignore */ }
  return null;
}

type ExecResult = { ok: boolean; out: string; unknown?: boolean; denied?: boolean };

async function exec(command: string, params: string[], timeoutMs = 45_000, client: UbusClient = defaultUbusClient): Promise<ExecResult> {
  try {
    const r = await execFile(command, params, { timeoutMs, retries: 0 }, client);
    return { ok: r.ok, out: [r.stdout, r.stderr].filter(Boolean).join('\n').trim() };
  } catch (e) {
    // No answer / timeout: apk may still be running on the router, so the outcome is unknown, not failed.
    const unknown = e instanceof UbusError && (e.code === 7 || e.code === -1);
    // A package that ships an rpcd plugin restarts rpcd, which ends every session mid-install (HW-46).
    const denied = e instanceof UbusError && (e.code === 6 || e.code === -32002);
    return { ok: false, out: errorText(e, tr('software.executionFailed', 'Execution failed')), ...(unknown ? { unknown } : {}), ...(denied ? { denied } : {}) };
  }
}

function parseApk(out: string, installed = true): Pkg[] {
  const pkgs: Pkg[] = [];
  for (const line of out.split('\n')) {
    // apk versions have no hyphen except the "-rN" release, so "kmod-8021q-6.12.1-r1" splits as kmod-8021q + 6.12.1-r1.
    const m = line.trim().match(/^([a-z0-9][a-z0-9._+-]*?)-(\d[^\s-]*(?:-r\d+)?)(?:\s|$)/i);
    if (!m) continue; // both capture groups are mandatory
    pkgs.push({ name: m[1]!, version: m[2]!, installed, notable: notableFor(m[1]!) });
  }
  return pkgs;
}

async function listApkOrDenied(client: UbusClient): Promise<{ pm: 'apk'; pkgs: Pkg[] } | 'denied' | null> {
  for (const args of [['list', '--installed'], ['list', '-I']]) {
    const r = await exec('apk', args, 15_000, client);
    if (r.denied) return 'denied';
    if (r.ok && r.out) {
      const pkgs = parseApk(r.out, true);
      if (pkgs.length) return { pm: 'apk', pkgs };
    }
  }
  return null;
}

async function tryListApk(client: UbusClient = defaultUbusClient): Promise<{ pm: 'apk'; pkgs: Pkg[] } | null> {
  const l = await listApkOrDenied(client);
  return l === 'denied' ? null : l;
}

async function detectAndList(client: UbusClient = defaultUbusClient): Promise<{ pm: 'apk' | null; pkgs: Pkg[] }> {
  return (await tryListApk(client)) ?? { pm: null, pkgs: [] };
}

export async function listPackages(client: UbusClient = defaultUbusClient): Promise<SoftwareList> {
  const { pm, pkgs } = await detectAndList(client);
  if (pm) {
    pkgs.sort((a, b) => {
      if (!!a.notable !== !!b.notable) return a.notable ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return {
      available: true,
      managed: true,
      pm,
      packages: pkgs
    };
  }
  return {
    available: false,
    managed: false,
    pm: null,
    packages: [],
    message: 'Could not read the package list. Check that apk is permitted in the Flux ACL.'
  };
}

/**
 * apk's own words in plain ones, put above its output ('' = nothing known). VERIFIED on 25.12.7: the reasons stand
 * after "opening <feed>: " or "ERROR: <package>: ".
 */
export function plainApkReason(out: string): string {
  if (/UNTRUSTED|not trusted/i.test(out))
    return tr('software.reasonUntrusted', 'The signature of a package list or package is not trusted, so the router did not use it.');
  if (/format is invalid|inconsistent|BAD (?:archive|signature)/i.test(out))
    return tr('software.reasonDamaged', 'A package list or package is damaged, so the router did not use it. Try again later.');
  if (/unexpected end of file|wget: exited|Failed to send request|temporary error|network|DNS/i.test(out))
    return tr('software.reasonUnreachable', 'The package server could not be reached. Check the internet connection of this router, then try again.');
  return '';
}
const withReason = (out: string) => [plainApkReason(out), out].filter(Boolean).join('\n');
/** The router gave no answer in time and the package did not change either (never the bare word "TIMEOUT", HW-83). */
const noAnswer = () =>
  tr('software.reasonNoAnswer', 'The router did not finish this in time. The package server ({server}) may not be reachable: check the internet connection of this router, then try again.', { server: PACKAGE_SERVER });

/** apk ends with success although a feed failed and only warns (HW-82): that is not "refreshed". */
const FEED_FAILED = /^(?:WARNING|ERROR): (?:updating and )?opening (\S+): /gm;

export async function refreshPackageFeed(_pm: 'apk' = 'apk', client: UbusClient = defaultUbusClient): Promise<{ ok: boolean; log: string }> {
  const r = await exec('apk', ['update'], 45_000, client);
  if (r.unknown) return { ok: false, log: noAnswer() };
  const failed = [...r.out.matchAll(FEED_FAILED)].map((m) => m[1]!); // the group is not optional
  if (r.ok && !failed.length) return { ok: true, log: r.out };
  const which = failed.length
    ? tr('software.feedsFailed', 'Not refreshed: {feeds}. The other package lists are up to date.', { feeds: failed.join(', ') })
    : '';
  return { ok: false, log: [r.ok ? which : '', withReason(r.out)].filter(Boolean).join('\n') };
}

export async function searchAvailablePackages(_pm: 'apk' = 'apk', query: string, client: UbusClient = defaultUbusClient): Promise<Pkg[]> {
  const q = query.trim();
  if (!isPkgName(q)) throw new Error(tr('software.notAPackageName', '"{name}" is not a valid package name', { name: q }));
  const r = await exec('apk', ['search', q], 20_000, client);
  if (!r.out) return [];
  return parseApk(r.out, false);
}

export interface PollOpts { polls?: number; pollMs?: number; lockWaitMs?: number; lockRetryMs?: number }

// HW-32: apk takes an exclusive database lock; a background `apk update` (the Flux update check runs
// one when Software opens) makes a concurrent add/del fail at once with this message.
const APK_LOCKED = /Unable to lock database/i;

/** Runs an apk add/del; while another apk run holds the lock, waits and retries (HW-32). */
async function execApkChange(args: string[], timeoutMs: number, opts: PollOpts, client: UbusClient): Promise<ExecResult> {
  const waitMs = opts.lockWaitMs ?? TIMEOUT_MS.apkLockWait;
  const retryMs = opts.lockRetryMs ?? 2_000;
  const until = Date.now() + waitMs;
  for (;;) {
    const r = await exec('apk', args, timeoutMs, client);
    if (r.ok || !APK_LOCKED.test(r.out)) return r;
    if (Date.now() + retryMs > until) {
      return {
        ok: false,
        out: tr('software.apkBusy', 'The router is still busy with another package task (apk is locked). Wait a moment and try again.') + '\n' + r.out
      };
    }
    await new Promise((res) => setTimeout(res, retryMs));
  }
}

/** After an apk call that timed out, wait for the installed list to show the wanted state. */
async function settle(name: string, wantInstalled: boolean, opts: PollOpts, client: UbusClient): Promise<'yes' | 'no' | 'signedOut'> {
  const polls = opts.polls ?? 12;
  const pollMs = opts.pollMs ?? 5_000;
  for (let i = 0; i < polls; i++) {
    await new Promise((res) => setTimeout(res, pollMs));
    const l = await listApkOrDenied(client);
    if (l === 'denied') return 'signedOut';
    if (l && l.pkgs.some((p) => p.name === name) === wantInstalled) return 'yes';
  }
  return 'no';
}

/** What a package needs right after install, and what to tell the user (HW-46). */
export interface InstallResult {
  ok: boolean;
  log: string;
  notice?: { text: string; kind: 'info' | 'error' };
  /** rpcd restarted during the install (a package with an rpcd plugin) and ended the session. */
  signedOut?: boolean;
}

export const MWAN3_CONFIG = '/etc/config/mwan3';
/** Globals only: mwan3 runs with nothing to route, so it cannot take the internet away (HW-46). */
export const MWAN3_INERT_CONFIG = "config globals 'globals'\n\toption mmx_mask '0x3F00'\n";

/**
 * HW-46 (VERIFIED 25.12.7, mwan3 2.12.0): mwan3 starts at install with a stock config that only knows
 * wan/wanb; on a router whose uplink is named otherwise (e.g. a Wi-Fi uplink `wwan`) every packet is
 * then marked unreachable and the router's internet stops. Keep it stopped and off at boot until a
 * Dual WAN setup is saved (dualwan.ts enables it then).
 */
async function keepMwan3Off(client: UbusClient): Promise<NonNullable<InstallResult['notice']>> {
  try {
    await execOk('/etc/init.d/mwan3', ['stop'], {}, client);
    await execOk('/etc/init.d/mwan3', ['disable'], {}, client);
    return { kind: 'info', text: tr('software.mwan3KeptOff', 'mwan3 is installed but kept off until you set up Dual WAN, so your internet keeps working.') };
  } catch (e) {
    return { kind: 'error', text: tr('software.mwan3NotStopped', 'mwan3 was installed but could not be kept off ({e}). If your internet stopped, open Services and stop mwan3.', { e: errorText(e, '') }) };
  }
}

export async function installPackage(_pm: 'apk' = 'apk', name: string, client: UbusClient = defaultUbusClient, opts: PollOpts = {}): Promise<InstallResult> {
  const clean = name.trim();
  if (!isPkgName(clean)) throw new Error(tr('software.invalidPackageName', 'Invalid package name'));
  // HW-46 (VERIFIED on R1): with this file in place apk keeps it (its own goes to mwan3.apk-new), so the
  // install starts an mwan3 that routes nothing and the internet stays up even if Flux is signed out.
  if (clean === 'mwan3' && !(await statExists([MWAN3_CONFIG], client))) {
    await client.call('file', 'write', { path: MWAN3_CONFIG, data: MWAN3_INERT_CONFIG, mode: 0o644 });
  }
  const r = await execApkChange(['add', clean], 60_000, opts, client);
  const settled = r.ok ? 'yes' : r.unknown || r.denied ? (r.denied ? 'signedOut' : await settle(clean, true, opts, client)) : 'no';
  if (settled === 'signedOut') {
    const text = tr('software.installSignedOut', 'The router restarted its management service while installing {name}, which signed you out. Sign in again to see whether it installed.', { name: clean });
    const extra = clean === 'mwan3' ? ' ' + tr('software.mwan3SafeSignedOut', 'Your internet is not affected: mwan3 has nothing to route until you set up Dual WAN.') : '';
    return { ok: false, log: text, signedOut: true, notice: { kind: 'info', text: text + extra } };
  }
  const res: InstallResult = r.ok || settled !== 'yes' ? { ok: r.ok, log: r.ok ? r.out : r.unknown ? noAnswer() : withReason(r.out) } : { ok: true, log: `${clean} installed.` };
  if (settled === 'yes' && clean === 'mwan3') res.notice = await keepMwan3Off(client);
  return res;
}

// Removing any of these cuts off management (web UI/API, SSH, DHCP, firewall, the package manager), stops all
// Wi-Fi including a Wi-Fi uplink (HW-79: wpad or its two halves, hostapd and wpa-supplicant), or breaks the
// base system, so Flux refuses (S-27). LuCI can still remove them if really needed.
const ESSENTIAL_PACKAGE_RE =
  /^(?:base-files|busybox|procd|ubus|ubusd|uci|netifd|firewall4|dropbear|rpcd|rpcd-mod-.+|uhttpd|uhttpd-mod-.+|apk|apk-.+|dnsmasq|dnsmasq-.+|odhcpd|odhcpd-.+|wpad|wpad-.+|hostapd|hostapd-.+|wpa-supplicant|wpa-supplicant-.+|flux|flux-full|flux-mesh)$/;

export function isEssentialPackage(name: string): boolean {
  return ESSENTIAL_PACKAGE_RE.test(name.trim());
}

const KEPT_FOR_OTHERS = /packages are not removed due to/i;

export async function removePackage(_pm: 'apk' = 'apk', name: string, client: UbusClient = defaultUbusClient, opts: PollOpts = {}): Promise<InstallResult> {
  const clean = name.trim();
  if (!isPkgName(clean)) throw new Error(tr('software.invalidPackageName', 'Invalid package name'));
  if (isEssentialPackage(clean)) throw new Error(t('pkg.essential', { name: clean }));
  const r = await execApkChange(['del', clean], 45_000, opts, client);
  const settled = r.ok ? 'yes' : r.denied ? 'signedOut' : r.unknown ? await settle(clean, false, opts, client) : 'no';
  if (settled === 'signedOut') {
    // Removing a package with an rpcd plugin (e.g. mwan3) restarts rpcd too (HW-46, seen on R1).
    const text = tr('software.removeSignedOut', 'The router restarted its management service while removing {name}, which signed you out. Sign in again to see whether it was removed.', { name: clean });
    return { ok: false, log: text, signedOut: true, notice: { kind: 'info', text } };
  }
  if (settled === 'yes' && !r.ok) return { ok: true, log: `${clean} removed.` };
  // apk ends with success and keeps the package while others need it (HW-138).
  if (r.ok && KEPT_FOR_OTHERS.test(r.out)) {
    const why = tr('software.neededByOthers', '{name} was not removed: other packages need it.', { name: clean });
    return { ok: false, log: `${why}\n${r.out}` };
  }
  return { ok: r.ok, log: r.ok ? r.out : r.unknown ? noAnswer() : withReason(r.out) };
}

/** "mediatek/filogic · 6.12.63 · 41.2 MB free storage": only the parts the router reported. */
export function firmwareFacts(fw: { target?: string; kernel?: string } | null, freeKb: number | null): string {
  const free = freeKb === null ? '' : tr('software.freeStorage', '{mb} MB free storage', { mb: (freeKb / 1024).toFixed(1) });
  return [fw?.target, fw?.kernel, free].filter(Boolean).join(' · ');
}
