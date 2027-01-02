// Phase 7 HIL: backend probes over SSH (root, key or empty password; lab only).
// Every check reads the router itself, never the Flux UI, so a row passes only when OpenWrt really changed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';

export const GW = process.env.HIL_GW ?? '192.168.1.1';
export const AP = process.env.HIL_AP ?? '192.168.1.2';

// The routers move between addresses (LAN IP rows, adoption): use a harness-only known_hosts with
// accept-new, so a new address is not refused and the user's ~/.ssh/known_hosts is left alone.
mkdirSync('tests/hil/.results', { recursive: true });
export const HIL_KEY = process.env.HIL_SSH_KEY ?? `${homedir()}/.ssh/flux_hil_ed25519`;
export const SSH_OPTS = [
  '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3',
  '-o', 'StrictHostKeyChecking=accept-new', '-o', 'UserKnownHostsFile=tests/hil/.results/known_hosts',
  // Lab key (rows that set a root password, e.g. J3, still need SSH): used when present.
  ...(existsSync(HIL_KEY) ? ['-i', HIL_KEY] : [])
];

/**
 * Never write an EMPTY config to a router. An afterAll also runs when its beforeAll failed, so its "before" copy
 * may still be '': on 2026-12-26 that emptied wireless + usteer on both lab routers. Every restore goes through
 * sh() / shIn(), so it is refused here, before anything is sent.
 */
export function assertNotEmptyConfig(cmd: string, input?: string) {
  const emptyHeredoc = /(?:uci (?:-\S+ )*import \S+|>\s*\/etc\/config\/\S+)\s*<<\s*'?EOF'?\n\s*EOF/.test(cmd);
  const emptyStdin = input !== undefined && !input.trim() && /uci (?:-\S+ )*import|>\s*\/etc\/config\//.test(cmd);
  if (emptyHeredoc || emptyStdin) throw new Error(`Refused: this would write an empty config to the router (no copy was taken): ${cmd.slice(0, 80)}`);
}

const wifiSections = new Map<string, string>();
/**
 * Rows say `wireless.default_radio0` / `default_radio1` for "the main Wi-Fi of that radio", the names of a fresh
 * install. A router set up by Flux or LuCI has others (wifinet0, flux_radio0): use the section it really has.
 */
function ownWifi(ip: string, cmd: string): string {
  return cmd.replace(/\bwireless\.default_(radio\d)\b/g, (_all, radio: string) => {
    const id = `${ip} ${radio}`;
    if (!wifiSections.has(id)) wifiSections.set(id, mainWifi(ip, radio));
    return wifiSections.get(id)!;
  });
}

/** Packages the owner installed on the Gateway. No test may remove them, their settings or what they collected. */
const OWNER_PACKAGES = ['sqm-scripts', 'vnstat2', 'nlbwmon', 'wpad-mbedtls', 'curl'];
const OWNER_DATA = /\brm\b[^;|&]*(\/etc\/config\/(sqm|vnstat|nlbwmon)\b|\/var\/lib\/(vnstat|nlbwmon)\b)/;

export function assertOwnerPackagesStay(ip: string, cmd: string): void {
  if (ip !== GW) return;
  const dels = [...cmd.matchAll(/\bapk\s+del\b([^;|&\n]*)/g)].filter((m) => !m[1]!.includes('--simulate'));
  const hit = dels.flatMap((m) => m[1]!.split(/[\s'"]+/)).find((w) => OWNER_PACKAGES.includes(w));
  if (hit) throw new Error(`refused: ${hit} belongs to the owner of ${ip}`);
  if (OWNER_DATA.test(cmd)) throw new Error(`refused: this removes settings or data of the owner's packages on ${ip}`);
}

/** Run a shell command on the router; throws with stderr on a non-zero exit. */
export function sh(ip: string, cmd: string, timeoutMs = 60_000): string {
  assertNotEmptyConfig(cmd);
  assertOwnerPackagesStay(ip, cmd);
  return execFileSync('ssh', [...SSH_OPTS, `root@${ip}`, ownWifi(ip, cmd)], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32e6 }).trimEnd();
}

/** Run a shell command on the router with `input` on its stdin (e.g. a `uci import` snapshot). */
export function shIn(ip: string, cmd: string, input: string, timeoutMs = 60_000): string {
  assertNotEmptyConfig(cmd, input);
  assertOwnerPackagesStay(ip, cmd);
  return execFileSync('ssh', [...SSH_OPTS, `root@${ip}`, cmd], { encoding: 'utf8', timeout: timeoutMs, input, maxBuffer: 32e6 }).trimEnd();
}

/** Like sh() but returns null instead of throwing (unreachable router, non-zero exit). */
export function trySh(ip: string, cmd: string, timeoutMs = 20_000): string | null {
  try {
    return sh(ip, cmd, timeoutMs);
  } catch {
    return null;
  }
}

/** `uci -q get`; '' when the option is not set. */
export function uciGet(ip: string, path: string): string {
  return trySh(ip, `uci -q get '${path.replace(/'/g, '')}'`) ?? '';
}

/** Pending (staged, unapplied) UCI changes; '' when clean. */
/**
 * Everything staged on the router: the CLI's own deltas (`uci changes`, /tmp/.uci) AND each rpcd
 * session's (/var/run/rpcd/uci-<sid>/<config>), where Flux and LuCI stage. '' = nothing staged anywhere.
 */
export function uciChanges(ip: string): string {
  // Every non-empty rpcd staging folder counts. Per-session lookup (`session list`) cannot tell a
  // live browser session from an ended one here, and a folder left by an ended session usually
  // means rpcd rolled an unconfirmed apply back into it: a real finding, cleared by hand.
  return sh(ip, 'uci changes; for f in /var/run/rpcd/uci-*/*; do [ -s "$f" ] && sed "s|^|rpcd:${f##*/}: |" "$f"; done; true');
}

/** Every /etc/config file as name -> text (for before/after diffs of one action). */
export function configSnapshot(ip: string): Record<string, string> {
  const out: Record<string, string> = {};
  const blob = sh(ip, 'for f in /etc/config/*; do echo "@@@${f##*/}"; cat "$f"; done');
  for (const part of blob.split('@@@').slice(1)) {
    const nl = part.indexOf('\n');
    out[part.slice(0, nl)] = part.slice(nl + 1);
  }
  return out;
}

/** Names of the config files that differ between two snapshots. */
export function changedConfigs(a: Record<string, string>, b: Record<string, string>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
}

/** ubus call on the router, parsed. */
export function ubus<T = unknown>(ip: string, object: string, method: string, args: object = {}): T {
  return JSON.parse(sh(ip, `ubus call ${object} ${method} '${JSON.stringify(args).replace(/'/g, '')}'`) || '{}') as T;
}

/** True when the router answers SSH within the timeout. */
export function reachable(ip: string): boolean {
  return trySh(ip, 'true', 10_000) !== null;
}

/** Poll until fn() is truthy or the timeout passes; returns the last value. */
export async function waitFor<T>(fn: () => T, timeoutMs: number, stepMs = 2000): Promise<T> {
  const end = Date.now() + timeoutMs;
  let v = fn();
  while (!v && Date.now() < end) {
    await new Promise((r) => setTimeout(r, stepMs));
    v = fn();
  }
  return v;
}

/** "ifname ssid" for every AP vif hostapd runs right now. */
export const runningAps = (ip: string) =>
  sh(ip, `iw dev | awk '/Interface/{i=$2} /ssid/{s=$0; sub(/^[ \\t]*ssid /,"",s)} /type AP/{print i" "s}'`);

/** HW-11: where M1/J2 keep the AP's own NTP setup from before a Monitored join (M3 compares). */
export const NTP_BEFORE = 'tests/hil/.results/m1-ntp-before.json';
/** system NTP options only (timeserver section, enabled/server/enable_server), sorted "key=value" lines. */
export const ntpOf = (ip: string) =>
  sh(ip, `uci show system | grep -E "^system\\.[^.=]+(=timeserver|\\.(enabled|server|enable_server)=)" || true`).split('\n').filter(Boolean).sort();

/** Parsed `uci export`: each section (type + name, in order) → its options; a list keeps its order.
 * Two exports are equivalent when only the position of options within a section differs (uci gives
 * that position no meaning; LuCI and netifd ignore it). Used where Flux deletes an option on "off" and
 * sets it again on "on", so it comes back at the end of its section. */
export function uciParse(exp: string): string[] {
  const out: string[] = [];
  let head = '';
  let opts: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  const flush = () => {
    if (!head) return;
    const body = [...Object.entries(opts).map(([k, v]) => `option ${k}=${v}`), ...Object.entries(lists).map(([k, v]) => `list ${k}=${v.join('|')}`)].sort();
    out.push([head, ...body].join(' ; '));
  };
  for (const raw of exp.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('config ')) {
      flush();
      head = line;
      opts = {};
      for (const k of Object.keys(lists)) delete lists[k];
    } else if (line.startsWith('option ')) {
      const [, k, ...v] = line.split(/\s+/);
      opts[k!] = v.join(' ');
    } else if (line.startsWith('list ')) {
      const [, k, ...v] = line.split(/\s+/);
      (lists[k!] ??= []).push(v.join(' '));
    } else if (line.startsWith('package ')) out.push(line);
  }
  flush();
  return out;
}
export const uciEquivalent = (a: string, b: string): boolean => JSON.stringify(uciParse(a)) === JSON.stringify(uciParse(b));

/** The router's own main Wi-Fi on a radio (`wireless.<section>`): the first access point on network lan. */
export function mainWifi(ip: string, radio = 'radio0'): string {
  const script = `for s in $(uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p'); do
    [ "$(uci -q get wireless.$s.device)" = ${radio} ] && [ "$(uci -q get wireless.$s.mode)" = ap ] && [ "$(uci -q get wireless.$s.network)" = lan ] && { echo $s; break; }
  done; true`;
  const section = sh(ip, script).trim();
  if (!section) throw new Error(`${ip}: no main Wi-Fi on ${radio}`);
  return `wireless.${section}`;
}

/**
 * Takes a line out of the lease file in place. Never `sed -i`: it replaces the file, and dnsmasq then keeps writing to
 * the deleted one, so no new lease shows up any more until it restarts.
 */
export function dropLease(host: string, mac: string): void {
  if (!/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac)) throw new Error(`bad MAC ${mac}`);
  sh(host, `awk '$2 != "${mac}"' /tmp/dhcp.leases > /tmp/hil.leases && cat /tmp/hil.leases > /tmp/dhcp.leases; rm -f /tmp/hil.leases`);
}

/**
 * Puts back every config file that differs from `before` and makes the router run it. `reload_config` is not enough:
 * it compares with the files of its own last call, so after a Flux apply it sees nothing to do. This sends the event
 * rpcd's own apply sends. Returns what was put back.
 */
export function restoreConfigs(host: string, before: Record<string, string>): string[] {
  const left = changedConfigs(before, configSnapshot(host));
  for (const c of left) {
    shIn(
      host,
      `cat > /tmp/hil.cfg && [ -s /tmp/hil.cfg ] && cat /tmp/hil.cfg > /etc/config/${c}; rm -f /tmp/hil.cfg`,
      before[c]!
    );
  }
  for (const c of left) {
    trySh(host, `ubus call service event '{"type":"config.change","data":{"package":"${c}"}}'`);
  }
  if (left.length) sh(host, `sleep ${left.includes('wireless') || left.includes('network') ? 25 : 4}`, 60_000);
  return left;
}
