// Small input checks shared by the screens. Each returns true/false; the screen
// decides the wording. The router accepts almost anything into UCI and only
// fails later (or silently skips the rule), so check before saving.
import { DEFAULT_NETMASK } from './defaults';

const OCTET = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'; // no leading zeros (192.168.01.1 is ambiguous: octal in some tools)
const IPV4_RE = new RegExp(`^(${OCTET}\\.){3}${OCTET}$`);
const CIDR4_RE = new RegExp(`^(${OCTET}\\.){3}${OCTET}/(3[0-2]|[12]?\\d)$`);
const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
const HOST_RE = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*\.?$/;
const PKG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,95}$/;

export function isIpv4(s: string): boolean {
  return IPV4_RE.test(s.trim());
}

export function isCidr4(s: string): boolean {
  return CIDR4_RE.test(s.trim());
}

/** A contiguous IPv4 netmask such as 255.255.255.0 (not 0.0.0.0, not 255.0.255.0). */
export function isNetmask(s: string): boolean {
  if (!isIpv4(s)) return false;
  const n = s.trim().split('.').reduce((a, o) => (a << 8) | +o, 0) >>> 0;
  if (n === 0) return false;
  const inv = ~n >>> 0;
  return (inv & (inv + 1)) === 0;
}

export function ip4ToInt(ip: string): number {
  return ip.trim().split('.').reduce((a, o) => (a << 8) | +o, 0) >>> 0;
}

export function maskToPrefix(mask: string): number {
  if (!isNetmask(mask)) return 24;
  let n = ip4ToInt(mask);
  let p = 0;
  while (n & 0x80000000) {
    p++;
    n = (n << 1) >>> 0;
  }
  return p;
}

export function prefixToMask(p: number): string {
  const n = Math.min(32, Math.max(0, Math.trunc(p) || 0));
  const m = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
  return [24, 16, 8, 0].map((s) => (m >>> s) & 255).join('.');
}

function intToIp4(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

function resolveMask(maskOrPrefix: string | number = DEFAULT_NETMASK): string {
  if (typeof maskOrPrefix === 'number') return prefixToMask(maskOrPrefix);
  const s = String(maskOrPrefix ?? '').trim();
  if (/^\d{1,2}$/.test(s)) return prefixToMask(Number(s));
  return isNetmask(s) ? s : DEFAULT_NETMASK;
}

/** Format an IPv4 CIDR & usable range (e.g. `10.0.3.0/24 (10.0.3.1 – 10.0.3.254)`). */
export function formatSubnetRange(ip: string, maskOrPrefix: string | number = DEFAULT_NETMASK): string {
  if (!isIpv4(ip)) return '';
  const mask = resolveMask(maskOrPrefix);
  const prefix = maskToPrefix(mask);
  const maskInt = ip4ToInt(mask);
  const net = (ip4ToInt(ip) & maskInt) >>> 0;
  const bcast = (net + (~maskInt >>> 0)) >>> 0;
  if (prefix >= 31) return `${intToIp4(net)}/${prefix} (${intToIp4(net)} – ${intToIp4(bcast)})`;
  return `${intToIp4(net)}/${prefix} (${intToIp4((net + 1) >>> 0)} – ${intToIp4((bcast - 1) >>> 0)})`;
}

/** formatSubnetRange as two texts: the network, and its first and last address ('' when unknown). */
export function subnetParts(ip: string | null | undefined, maskOrPrefix: string | number | undefined): { net: string; range: string } {
  const m = /^(\S+) \((.*)\)$/.exec(ip ? formatSubnetRange(ip, maskOrPrefix) : '');
  return { net: m?.[1] ?? '', range: m?.[2] ?? '' };
}

export function ipv4Prefix3(ip: string): string {
  if (!isIpv4(ip)) return '';
  return `${ip.trim().split('.').slice(0, 3).join('.')}.`;
}

/** dnsmasq start/limit: unset or not a number means the default; an explicit 0 is clamped to 1. */
function poolInt(v: string | number | null | undefined, dflt: number): number {
  const str = String(v ?? '').trim();
  const n = Math.trunc(Number(str));
  return str === '' || !Number.isFinite(n) ? dflt : Math.max(1, n);
}

/**
 * The /24 block ("a.b.c.") the From/To last-octet fields edit. On a /24 or narrower LAN that is
 * the router's own block; on a wider LAN (/16, /23 …) it is the block the pool starts in, as long
 * as that block is still inside the network (else the router's block).
 */
export function dhcpPoolBlock(gatewayIp: string, maskOrPrefix: string | number, preferredBlock = ''): string {
  if (!isIpv4(gatewayIp)) return '';
  const own = ipv4Prefix3(gatewayIp);
  if (!/^(\d{1,3}\.){3}$/.test(preferredBlock) || !isIpv4(`${preferredBlock}0`)) return own;
  const maskInt = ip4ToInt(resolveMask(maskOrPrefix));
  const net = (ip4ToInt(gatewayIp) & maskInt) >>> 0;
  return ((ip4ToInt(`${preferredBlock}0`) & maskInt) >>> 0) === net ? preferredBlock : own;
}

function computeDhcpPoolInts(
  gatewayIp: string,
  maskOrPrefix: string | number = DEFAULT_NETMASK,
  start: string | number = '100',
  limit: string | number = '150'
): { net: number; bcast: number; maxHost: number; poolStart: number; poolEnd: number } | null {
  if (!isIpv4(gatewayIp)) return null;
  const mask = resolveMask(maskOrPrefix);
  const maskInt = ip4ToInt(mask);
  const net = (ip4ToInt(gatewayIp) & maskInt) >>> 0;
  const bcast = (net + (~maskInt >>> 0)) >>> 0;
  const s = poolInt(start, 100);
  const l = poolInt(limit, 150);
  const maxHost = bcast > net ? bcast - 1 : bcast;
  const poolStart = Math.min(maxHost, (net + s) >>> 0);
  const poolEnd = Math.min(maxHost, (net + s + l - 1) >>> 0);
  if (poolStart > poolEnd) return null;
  return { net, bcast, maxHost, poolStart, poolEnd };
}

/** Format the active dnsmasq DHCP IPv4 pool (e.g. `10.0.3.100 – 10.0.3.249`). */
export function formatDhcpPoolRange(
  gatewayIp: string,
  maskOrPrefix: string | number = DEFAULT_NETMASK,
  start: string | number = '100',
  limit: string | number = '150'
): string {
  const pool = computeDhcpPoolInts(gatewayIp, maskOrPrefix, start, limit);
  if (!pool) return '';
  return `${intToIp4(pool.poolStart)} – ${intToIp4(pool.poolEnd)}`;
}

/** Derive read-only 3-octet prefix and From/To last-octet strings from UCI `start` & `limit`. */
export function dhcpPoolToOctets(
  gatewayIp: string,
  maskOrPrefix: string | number = DEFAULT_NETMASK,
  start: string | number = '100',
  limit: string | number = '150'
): { prefix: string; fromOctet: string; toOctet: string; startIp: string; endIp: string; crossesBlock: boolean } | null {
  const pool = computeDhcpPoolInts(gatewayIp, maskOrPrefix, start, limit);
  if (!pool) return null;
  return {
    // The block the pool sits in (not the router's own on a LAN wider than /24).
    prefix: ipv4Prefix3(intToIp4(pool.poolStart)),
    crossesBlock: (pool.poolStart >>> 8) !== (pool.poolEnd >>> 8),
    fromOctet: String(pool.poolStart & 255),
    toOctet: String(pool.poolEnd & 255),
    startIp: intToIp4(pool.poolStart),
    endIp: intToIp4(pool.poolEnd)
  };
}

/** Convert From/To last-octet inputs (with LAN IP prefix) back to UCI `start` offset and `limit` count. */
export function dhcpOctetsToStartLimit(
  gatewayIp: string,
  maskOrPrefix: string | number,
  fromOctet: string | number,
  toOctet: string | number,
  /** The /24 block the octets belong to (see dhcpPoolBlock); the router's own by default. */
  block = ''
): { ok: true; start: string; limit: string; fromIp: string; toIp: string } | { ok: false; error: string } {
  if (!isIpv4(gatewayIp)) return { ok: false, error: 'Enter a valid router address first' };
  if (typeof maskOrPrefix === 'string' && !/^\d{1,2}$/.test(maskOrPrefix.trim()) && !isNetmask(maskOrPrefix)) {
    return { ok: false, error: 'Enter a valid subnet mask first' };
  }
  const fromStr = String(fromOctet ?? '').trim();
  const toStr = String(toOctet ?? '').trim();
  if (!isIntIn(fromStr, 0, 255)) {
    return { ok: false, error: 'From address last part must be a number between 0 and 255' };
  }
  if (!isIntIn(toStr, 0, 255)) {
    return { ok: false, error: 'To address last part must be a number between 0 and 255' };
  }
  const prefix = dhcpPoolBlock(gatewayIp, maskOrPrefix, block);
  const fromIp = `${prefix}${Number(fromStr)}`;
  const toIp = `${prefix}${Number(toStr)}`;
  const mask = resolveMask(maskOrPrefix);
  const maskInt = ip4ToInt(mask);
  const net = (ip4ToInt(gatewayIp) & maskInt) >>> 0;
  const bcast = (net + (~maskInt >>> 0)) >>> 0;
  const minHost = bcast > net + 1 ? (net + 1) >>> 0 : net;
  const maxHost = bcast > net + 1 ? (bcast - 1) >>> 0 : bcast;
  const fromInt = ip4ToInt(fromIp);
  const toInt = ip4ToInt(toIp);
  if (fromInt < minHost || fromInt > maxHost) {
    return { ok: false, error: `From address (${fromIp}) must be between ${intToIp4(minHost)} and ${intToIp4(maxHost)}` };
  }
  if (toInt < minHost || toInt > maxHost) {
    return { ok: false, error: `To address (${toIp}) must be between ${intToIp4(minHost)} and ${intToIp4(maxHost)}` };
  }
  if (toInt < fromInt) {
    return { ok: false, error: 'To address must be the same as or higher than From address' };
  }
  // OpenWrt would quietly give out the address behind it instead, which may belong to another device.
  if (fromInt === toInt && fromInt === ip4ToInt(gatewayIp)) {
    return { ok: false, error: `The pool holds only ${gatewayIp}, the router's own address` };
  }
  return {
    ok: true,
    start: String((fromInt - net) >>> 0),
    limit: String((toInt - fromInt + 1) >>> 0),
    fromIp,
    toIp
  };
}

/** True when two IPv4/mask subnets overlap (e.g. LAN vs Guest vs WireGuard). */
export function subnetsOverlap(ipA: string, maskA: string, ipB: string, maskB: string): boolean {
  if (!isIpv4(ipA) || !isIpv4(ipB)) return false;
  const pA = isNetmask(maskA) ? maskToPrefix(maskA) : 24;
  const pB = isNetmask(maskB) ? maskToPrefix(maskB) : 24;
  const p = Math.min(pA, pB);
  const netMask = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
  return (ip4ToInt(ipA) & netMask) === (ip4ToInt(ipB) & netMask);
}

/** Strict IPv6 address validator (supports :: compression, optional %zone, rejects IPv4-only strings and >8 hextets). */
export function isIpv6(s: string): boolean {
  const v = s.trim();
  if (!v || v.length > 64 || !v.includes(':')) return false;
  const zoneIdx = v.indexOf('%');
  const addr = zoneIdx >= 0 ? v.slice(0, zoneIdx) : v;
  if (zoneIdx >= 0) {
    const zone = v.slice(zoneIdx + 1);
    if (!zone || !/^[0-9a-zA-Z._-]+$/.test(zone)) return false;
  }
  const doubleColons = addr.match(/::/g)?.length ?? 0;
  if (doubleColons > 1) return false;
  if (doubleColons === 1) {
    const [leftRaw, rightRaw] = addr.split('::');
    const left = leftRaw ? leftRaw.split(':') : [];
    const right = rightRaw ? rightRaw.split(':') : [];
    if (left.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return false;
    if (right.some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return false;
    return left.length + right.length <= 7;
  }
  const groups = addr.split(':');
  return groups.length === 8 && groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g));
}

/** IPv6 CIDR (address/0..128). */
export function isCidr6(s: string): boolean {
  const [addr = '', bits, ...rest] = s.trim().split('/');
  if (rest.length || bits === undefined || !/^\d{1,3}$/.test(bits) || Number(bits) > 128) return false;
  return isIpv6(addr);
}

/** Router hostname (RFC 1123 label): 1-63 letters, digits or hyphens, not starting/ending with '-'. '' when valid. */
/** A name as the router can keep it: ü becomes u, spaces and other signs become '-'. '' when nothing is left. */
export function asHostname(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[^A-Za-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** A private Wi-Fi address (locally administered): a phone made it up and may change it. */
export const isPrivateMac = (mac: string): boolean => /^[0-9a-f][26ae]/i.test(mac.trim());

export function hostnameProblem(name: string): string {
  const v = name.trim();
  if (!v) return 'Enter a name.';
  if (v.length > 63) return 'The name can be at most 63 characters.';
  if (!/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/.test(v)) {
    return 'Use only letters, numbers and hyphens (no spaces or underscores), not starting or ending with a hyphen.';
  }
  return '';
}

/** A domain whose names may point to private addresses (dnsmasq rebind_domain): `example.org`, or `/a.org/b.org/`. */
export function isRebindDomain(s: string): boolean {
  const parts = s.trim().replace(/^\/(.+)\/$/, '$1').split('/');
  return parts.every((d) => HOST_RE.test(d) && !isIpv4(d));
}

/**
 * One dnsmasq `server` entry: `IP`, `IP#port`, `/domain/` (local only) or `/domain/IP[#port]`
 * with IPv4 or IPv6. Rejects anything else (spaces, shell characters, newlines).
 */
export function isDnsmasqServer(s: string): boolean {
  const v = s.trim();
  if (!v || /[\s;'"`$\\]/.test(v)) return false;
  const target = (t: string) => {
    const [ip = '', port, ...rest] = t.split('#');
    if (rest.length) return false;
    if (port !== undefined && !(/^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) return false;
    return isIpv4(ip) || isIpv6(ip);
  };
  const dm = v.match(/^\/([^/]+)\/(.*)$/);
  if (dm) {
    const domains = (dm[1] ?? '').split('/');
    if (!domains.every((d) => HOST_RE.test(d))) return false;
    return dm[2] === '' || target(dm[2] ?? '');
  }
  return target(v);
}

/** A character that would break a line of a config file (line breaks, NUL, other control characters; not tab). */
export function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if ((c < 0x20 && c !== 0x09) || c === 0x7f) return true;
  }
  return false;
}

/** Free text safe to store in a UCI option: no control characters (newlines break the config), ≤255 chars. */
export function isSafeUciText(s: string): boolean {
  if (s.length > 255) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return true;
}

/** Valid UCI config/section identifier per AGENTS.md §3 ([a-z0-9_] only). */
export function isUciSectionName(s: string): boolean {
  return /^[a-z0-9_]+$/.test(s.trim());
}

/** Valid Linux interface/device name (max 15 chars per IFNAMSIZ, safe characters). Starts with a letter or digit, so
 *  it can never be read as an option where scripts pass it on (e.g. "-x"). */
export function isIfname(s: string): boolean {
  const v = s.trim();
  return v.length >= 1 && v.length <= 15 && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(v);
}

/** Valid IEEE 802.1Q VLAN ID (1..4094). */
export function isVlanId(v: string | number): boolean {
  return isIntIn(v, 1, 4094);
}

export function isMac(s: string): boolean {
  return MAC_RE.test(s.trim());
}

/** Valid unicast IEEE 802 MAC address (not multicast/group, all-zeros, or broadcast). */
export function isUnicastMac(s: string): boolean {
  const v = s.trim();
  if (!MAC_RE.test(v)) return false;
  const compact = v.replace(/[:-]/g, '').toLowerCase();
  if (compact === '000000000000' || compact === 'ffffffffffff') return false;
  const first = Number.parseInt(compact.slice(0, 2), 16);
  return (first & 1) === 0;
}

/** Safe target for ping/traceroute/nslookup argv arrays (never shell metacharacters). */
export function isHostnameOrIp(s: string): boolean {
  const v = s.trim();
  if (!v || v.length > 253) return false;
  return isIpv4(v) || isIpv6(v) || HOST_RE.test(v);
}

export function isPkgName(s: string): boolean {
  return PKG_RE.test(s.trim());
}

/** SSID must be 1..32 UTF-8 bytes per IEEE 802.11. */
export function isSsidValid(s: string): boolean {
  const bytes = new TextEncoder().encode(s).length;
  return bytes >= 1 && bytes <= 32;
}

/** One port (1-65535) or a range "a-b" / "a:b" with a <= b. */
export function isPortOrRange(s: string): boolean {
  const m = s.trim().match(/^(\d{1,5})(?:[-:](\d{1,5}))?$/);
  if (!m) return false;
  const a = +m[1]!, b = m[2] === undefined ? a : +m[2]; // group 1 is mandatory in the regex
  return a >= 1 && b <= 65535 && a <= b;
}

/** A whole number within [min, max]. */
export function isIntIn(s: string | number, min: number, max: number): boolean {
  const t = String(s).trim();
  return /^\d+$/.test(t) && +t >= min && +t <= max;
}

/** Servers typed for DHCP option 6. */
export const dhcpDnsList = (s: string): string[] => s.trim().split(/[\s,;]+/).filter(Boolean);
/**
 * HW-119: the first one dnsmasq cannot take, or undefined. IPv4 only: any other text, IPv6 too, stops dnsmasq from
 * starting (VERIFIED with `dnsmasq --test` on 25.12.7), and with it DHCP and DNS on every network.
 */
export const badDhcpDns = (s: string): string | undefined => dhcpDnsList(s).find((ip) => !isIpv4(ip));

/** A time of day as "HH:MM", 00:00 to 23:59. A time field gives '' when it is emptied, and any text when tampered with. */
export const isClockTime = (s: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

const LEASE_UNIT: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
/**
 * dnsmasq lease time: 12h, 30m, 7d, a number of seconds, or "infinite". At least two minutes, the shortest dnsmasq
 * gives, and small enough for the signed 32-bit number of seconds it is counted in.
 */
export function isLeaseTime(s: string): boolean {
  const v = s.trim();
  const m = /^(\d{1,10})([smhdw]?)$/.exec(v);
  if (!m) return v === 'infinite';
  const seconds = Number(m[1]) * (LEASE_UNIT[m[2] || 's'] ?? 1);
  return seconds >= 120 && seconds <= 0x7fffffff;
}

/**
 * Allowed special characters (7-bit printable ASCII only; excludes whitespace,
 * backslash, quotes, `,`, `.`, brackets, redirection/pipe/glob chars, and non-ASCII).
 */
export const ALLOWED_PASSWORD_SPECIALS = '@#$%&+-_:=!';
export const ALLOWED_PASSWORD_SPECIALS_DISPLAY = '@ # $ % & + - _ : = !';
const ALLOWED_SPECIAL_RE = /^[@#$%&+\-_:=!]$/;
const ALLOWED_PW_CHAR_RE = /^[A-Za-z0-9@#$%&+\-_:=!]$/;

export interface PasswordInspection {
  valid: boolean;
  /** Blocking error message when the password cannot be saved (empty when valid). */
  problem: string;
  /** Immediate warning when disallowed characters (unsafe symbols, spaces, backslash, non-ASCII) are present. */
  disallowedHint: string;
}

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_POLICY_MESSAGE =
  'Password requires at least 12 characters, 1 uppercase (A–Z), 1 lowercase (a-z), 1 number (0–9), 1 special char (@ # $ % & + - _ : = !).';

/**
 * Enforce unified router/Wi-Fi password rules:
 * - ASCII only; no spaces, backslashes, quotes, shell/config metacharacters, or non-ASCII chars
 * - 12 to `maxLen` characters
 * - At least 1 uppercase letter (A-Z), 1 lowercase letter (a-z), 1 number (0-9), and 1 allowed special character (@ # $ % & + - _ : = !)
 */
export function inspectPassword(pw: string, opts: { maxLen?: number; label?: string } = {}): PasswordInspection {
  const maxLen = opts.maxLen ?? 63;
  const label = opts.label ?? 'Password';
  const badChars: string[] = [];
  let hasNonAscii = false;
  let hasWhitespace = false;

  for (const ch of pw) {
    if (ALLOWED_PW_CHAR_RE.test(ch)) continue;
    const code = ch.codePointAt(0) ?? 0;
    if (code > 127) hasNonAscii = true;
    else if (/\s/.test(ch)) hasWhitespace = true;
    else if (!badChars.includes(ch)) badChars.push(ch);
  }

  const reasons: string[] = [];
  if (badChars.length) {
    reasons.push(`${badChars.join(' ')} not allowed (may break shell/config or require escaping)`);
  }
  if (hasWhitespace) reasons.push('spaces are not allowed');
  if (hasNonAscii) reasons.push('non-ASCII characters are not allowed');

  const disallowedHint = reasons.length
    ? `${reasons.join('; ')}. Choose special characters only from: ${ALLOWED_PASSWORD_SPECIALS_DISPLAY}`
    : '';

  if (disallowedHint) {
    return { valid: false, problem: `${label}: ${disallowedHint}`, disallowedHint };
  }

  const meetsPolicy =
    pw.length >= PASSWORD_MIN_LENGTH &&
    /[A-Z]/.test(pw) &&
    /[a-z]/.test(pw) &&
    /[0-9]/.test(pw) &&
    [...pw].some((c) => ALLOWED_SPECIAL_RE.test(c));

  if (!meetsPolicy) {
    return { valid: false, problem: PASSWORD_POLICY_MESSAGE, disallowedHint: '' };
  }
  if (pw.length > maxLen) {
    return { valid: false, problem: `${label} can be at most ${maxLen} characters.`, disallowedHint: '' };
  }
  return { valid: true, problem: '', disallowedHint: '' };
}

export function passwordProblem(pw: string, opts: { maxLen?: number; label?: string } = {}): string {
  return inspectPassword(pw, opts).problem;
}
