// Pure SHA-256, HMAC-SHA256, the FM5 join code and subnet conflict helpers.
// Same algorithm as `openwrt/files-mesh/usr/libexec/rpcd/flux.mesh` (ucode digest.sha256), so router, browser
// and mock read each other's codes, with zero external deps.
import { tr } from './i18n';
import { isMac } from './validate';
import { OLD_SHARED_CODE } from './roamCode';
import { AP_SUGGESTED_IP, AP_SUGGESTED_IP_ALT, DEFAULT_NETMASK } from './defaults';


export interface JoinV3Ssid {
  ssid: string;
  enc: string;
  key: string;
  band?: string;
  hidden?: boolean;
  isolate?: boolean;
  roaming?: boolean;
  /** Its roaming code on the Gateway; '' = OpenWrt makes it from the name (roamCode.ts). Missing = an older Flux. */
  mdomain?: string;
  /** The block or allow list of the network; both left out without one. */
  macfilter?: 'allow' | 'deny';
  maclist?: string[];
}

/** Block or allow list of a Wi-Fi network as it goes to the access points (same as `macList` in flux.mesh). */
export function macFilterOf(s: Record<string, unknown> | JoinV3Ssid): Pick<JoinV3Ssid, 'macfilter' | 'maclist'> {
  const mode = s.macfilter;
  if (mode !== 'allow' && mode !== 'deny') return {};
  const raw = Array.isArray(s.maclist) ? s.maclist.map(String) : String(s.maclist ?? '').split(/\s+/);
  const maclist = [...new Set(raw.map((m) => m.trim().toUpperCase()))].filter((m) => isMac(m)).sort();
  return maclist.length ? { macfilter: mode, maclist } : {};
}

/** Infer canonical OpenWrt band (`2g`/`5g`/`6g`) from UCI wifi-device fields + optional runtime wireless status config. */
export function inferMeshRadioBand(
  dev: Record<string, unknown> | null | undefined,
  statusCfg?: Record<string, unknown> | null
): string {
  const b = String(statusCfg?.band ?? dev?.band ?? '').toLowerCase();
  if (b.includes('6')) return '6g';
  if (b.includes('5')) return '5g';
  if (b.includes('2')) return '2g';
  const hw = String(dev?.hwmode ?? '').toLowerCase();
  if (hw.includes('a')) return '5g';
  if (hw.includes('g') || hw.includes('b')) return '2g';
  const ch = parseInt(String(statusCfg?.channel ?? dev?.channel ?? '0'), 10);
  if (ch >= 36) return '5g';
  if (ch > 0) return '2g';
  return '';
}

export interface JoinV3Payload {
  v: 5;
  mesh_id: string;
  main_ip: string;
  mask: string;
  gw_ip?: string;
  country?: string;
  zonename?: string;
  timezone?: string;
  ntp_server_ready?: boolean;
  profile_rev: string;
  used_ips: string[];
  ssids: JoinV3Ssid[];
  iat: number;
  nonce: string;
}

export interface JoinV3DecodeResult {
  ok: boolean;
  error?: 'empty' | 'format' | 'old' | 'key' | 'expired' | 'future';
  message?: string;
  payload?: JoinV3Payload;
}

const JOIN_CODE_TTL_SEC = 600;
const JOIN_FUTURE_SKEW_SEC = 120;

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function utf8Bytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

export function sha256Bytes(data: Uint8Array | string): Uint8Array {
  const src = typeof data === 'string' ? utf8Bytes(data) : data;
  const bitLen = src.length * 8;
  const padLen = ((src.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(src);
  buf[src.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    // i - 16..i - 2 >= 0 and i < 64 = w.length: in range
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^ ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^ (w[i - 15]! >>> 3);
      const s1 = ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^ ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      // i < 64 = K.length = w.length: in range
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, h0, false); ov.setUint32(4, h1, false); ov.setUint32(8, h2, false); ov.setUint32(12, h3, false);
  ov.setUint32(16, h4, false); ov.setUint32(20, h5, false); ov.setUint32(24, h6, false); ov.setUint32(28, h7, false);
  return out;
}

export function sha256Hex(data: Uint8Array | string): string {
  const bytes = sha256Bytes(data);
  let hex = '';
  // i < bytes.length: in range
  for (let i = 0; i < bytes.length; i++) hex += bytes[i]!.toString(16).padStart(2, '0');
  return hex;
}

export function hmacSha256Hex(keyStr: string, msg: string): string {
  let k = utf8Bytes(keyStr);
  if (k.length > 64) k = sha256Bytes(k);
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    // i < k.length checked in the ternary: in range
    const kb = i < k.length ? k[i]! : 0;
    ipad[i] = kb ^ 0x36;
    opad[i] = kb ^ 0x5c;
  }
  const msgBytes = utf8Bytes(msg);
  const inner = new Uint8Array(64 + msgBytes.length);
  inner.set(ipad);
  inner.set(msgBytes, 64);
  const ih = sha256Bytes(inner);
  const outer = new Uint8Array(64 + 32);
  outer.set(opad);
  outer.set(ih, 64);
  return sha256Hex(outer);
}

function b64EncBytes(bytes: Uint8Array): string {
  let bin = '';
  // i < bytes.length: in range
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function b64DecBytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64.replace(/\s+/g, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function xorStream(bytes: Uint8Array, kEnc: string, salt: string): Uint8Array {
  const out = new Uint8Array(bytes.length);
  let blkIdx = 0;
  let block: Uint8Array = new Uint8Array(0);
  for (let i = 0; i < bytes.length; i++) {
    const off = i & 31;
    if (off === 0) {
      block = sha256Bytes(`${kEnc}:${salt}:${blkIdx}`);
      blkIdx++;
    }
    // i < bytes.length, off < 32 = block length: in range
    out[i] = bytes[i]! ^ block[off]!;
  }
  return out;
}

/** Deterministic 12-hex revision hash over Gateway country and active Main LAN AP SSIDs. */
/**
 * Gateway roaming/steering carried with the Wi-Fi profile (HIL HW-5), normalised like the Mesh page.
 * Same shape and key order as flux.mesh `_main_wifi_json` so both sides hash it identically.
 */
export interface MeshSteering {
  band_steering: boolean;
  /** 'off' or the exact level in dBm (e.g. '-75'; any saved value, never rounded once `tune` exists). */
  roam_assist: string;
  /**
   * The roaming tuning (U-MESH-ROAM): present once the Gateway's usteer has `aggressiveness` set, which Flux
   * writes on every save. Absent on older setups, so their profile revision stays exactly as before.
   */
  tune?: MeshTune;
}

export interface MeshTune {
  /** signal_diff_threshold in dB (0 = Seamless roaming off). */
  diff: number;
  /** band_steering_min_snr in dBm. */
  band_min: number;
  /** usteer aggressiveness 0..4. */
  aggr: number;
}

const wholeNum = (v: unknown): number | null => {
  const s = String(v ?? '').trim();
  return /^-?\d{1,4}$/.test(s) ? Number(s) : null;
};

/** Roaming assistant level: 5 below roam_trigger_snr, or min_snr as Flux wrote it before (HW-163); 0 = off. */
function assistLevelOf(sec: Record<string, unknown>): number {
  const min = wholeNum(sec.min_snr) ?? 0;
  const trigger = wholeNum(sec.roam_trigger_snr) ?? 0;
  return min < 0 ? min : trigger < 0 ? trigger - 5 : 0;
}

/** usteer section -> MeshSteering (same rules as flux.mesh `_main_wifi_json` and the Mesh page). */
export function steeringFromUsteer(sec: Record<string, unknown>): MeshSteering {
  const num = (v: unknown) => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) ? n : 0;
  };
  const n = assistLevelOf(sec);
  const aggr = wholeNum(sec.aggressiveness);
  const bandOn = num(sec.load_balancing_threshold) > 0 && num(sec.band_steering_threshold) > 0;
  if (aggr == null) {
    return { band_steering: bandOn, roam_assist: n < 0 ? (n <= -78 ? '-80' : n <= -73 ? '-75' : '-70') : 'off' };
  }
  return {
    band_steering: bandOn && wholeNum(sec.band_steering_interval) !== 0,
    roam_assist: n < 0 ? String(n) : 'off',
    tune: {
      diff: Math.max(0, wholeNum(sec.signal_diff_threshold) ?? 0),
      band_min: wholeNum(sec.band_steering_min_snr) ?? -65,
      aggr
    }
  };
}

export function computeProfileRev(country: string, ssids: JoinV3Ssid[], steering?: MeshSteering, nets?: unknown[]): string {
  const norm = ssids
    .map((s) => ({
      band: String(s.band || ''),
      ssid: String(s.ssid || ''),
      enc: String(s.enc || 'none'),
      keyHash: sha256Hex(String(s.key || '')).slice(0, 16),
      hidden: Boolean(s.hidden),
      isolate: Boolean(s.isolate),
      roaming: s.roaming !== false && s.enc !== 'none' && s.enc !== 'owe',
      ...(s.macfilter ? { macs: `${s.macfilter}:${(s.maclist ?? []).join(',')}` } : {}),
      // The old code for all networks keeps the revision it had.
      ...(s.roaming && s.mdomain !== undefined && s.mdomain !== OLD_SHARED_CODE ? { md: s.mdomain } : {})
    }))
    .sort((a, b) => (a.band + a.ssid + a.enc).localeCompare(b.band + b.ssid + b.enc));
  const src: Record<string, unknown> = { country: String(country || '').toUpperCase(), ssids: norm };
  if (steering) {
    const st: Record<string, unknown> = { band_steering: steering.band_steering, roam_assist: steering.roam_assist };
    if (steering.tune) st.tune = { diff: steering.tune.diff, band_min: steering.tune.band_min, aggr: steering.tune.aggr };
    src.steering = st;
  }
  if (nets?.length) src.nets = nets; // hashed only, never sent or kept
  return sha256Hex(JSON.stringify(src)).slice(0, 12);
}

/** Secrets are never made without a real random source (S-17). */
function requireRandom(): void {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error(tr('meshCrypto.thisBrowserHasNoSecure', 'This browser has no secure random generator, so it cannot lock the join code.'));
  }
}

export function randomHex(byteCount = 16): string {
  const arr = new Uint8Array(byteCount);
  requireRandom();
  crypto.getRandomValues(arr);
  let hex = '';
  // i < arr.length: in range
  for (let i = 0; i < arr.length; i++) hex += arr[i]!.toString(16).padStart(2, '0');
  return hex;
}

// ---- Join code FM5 -------------------------------------------------------------------------
// The Gateway makes a new 20-character key (about 99 random bits) for every code and stores neither, so a
// captured code reveals nothing without its key. `FM5P.` is the same code with the Gateway password added by
// the browser, locked with the same key. Older formats (FM3, FM3P, FM4P) relied on an 8-digit PIN: refused.

/** Key alphabet: no 0/O/1/I/L to avoid typing mistakes (31 symbols, about 4.95 bits each). */
export const JOIN_KEY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const JOIN_KEY_LENGTH = 20;
/** How a key looks, for the empty field. */
export const JOIN_KEY_SHAPE = 'XXXX-XXXX-XXXX-XXXX-XXXX';

const OLD_CODE = /^FM(3|3P|4P)\./;
const MSG = {
  empty: () => tr('meshCrypto.pasteCodeFirst', 'Paste the join code first.'),
  key: () => tr('meshCrypto.enterKey', 'Enter the 20-character one-time key shown with the join code on the Gateway.'),
  old: () =>
    tr('meshCrypto.oldCode', 'This join code comes from an older Flux version. Update Flux on the Gateway, then make a new join code there.'),
  format: () => tr('meshCrypto.notACode', 'That is not a complete Flux join code. Copy it again from the Gateway.'),
  wrong: () => tr('meshCrypto.wrongKey', 'Wrong one-time key, or the join code is damaged.'),
  expired: () => tr('meshCrypto.expired', 'This join code has expired (valid for 10 minutes). Make a new one on the Gateway.'),
  future: () => tr('meshCrypto.future', "This join code is from the future: check the Gateway's clock.")
};

/** A new one-time key, `XXXX-XXXX-XXXX-XXXX-XXXX` (the mock Gateway's; the real one makes its own). */
export function generateJoinKey(): string {
  requireRandom();
  const n = JOIN_KEY_ALPHABET.length;
  const limit = 256 - (256 % n); // rejection sampling: no modulo bias
  let out = '';
  const buf = new Uint8Array(32);
  while (out.length < JOIN_KEY_LENGTH) {
    crypto.getRandomValues(buf);
    for (const b of buf) if (b < limit && out.length < JOIN_KEY_LENGTH) out += JOIN_KEY_ALPHABET.charAt(b % n);
  }
  return out.replace(/(.{4})(?=.)/g, '$1-');
}

/** Upper-case without separators; '' unless it is a well-formed key. */
export function normalizeJoinKey(raw: string): string {
  const k = String(raw || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
  if (k.length !== JOIN_KEY_LENGTH) return '';
  for (const ch of k) if (!JOIN_KEY_ALPHABET.includes(ch)) return '';
  return k;
}

export function isValidJoinKey(raw: string): boolean {
  return normalizeJoinKey(raw) !== '';
}

type CodeKind = 'FM5' | 'FM5P';

function codeKeys(kind: CodeKind, normKey: string, salt: string): { kEnc: string; kMac: string } {
  const master = hmacSha256Hex(normKey, `${kind}:${salt}`);
  return { kEnc: sha256Hex(`enc:${master}`), kMac: sha256Hex(`mac:${master}`) };
}

function constTimeEq(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function lock(kind: CodeKind, plain: unknown, key: string, saltHex: string): string {
  const normKey = normalizeJoinKey(key);
  if (!normKey) throw new Error(MSG.key());
  const { kEnc, kMac } = codeKeys(kind, normKey, saltHex);
  const ct = b64EncBytes(xorStream(utf8Bytes(JSON.stringify(plain)), kEnc, saltHex));
  const tag = hmacSha256Hex(kMac, `${kind}:${saltHex}:${ct}`);
  return `${kind}.${b64EncBytes(utf8Bytes(JSON.stringify({ salt: saltHex, ct, tag })))}`;
}

type Unlocked = { ok: true; plain: unknown } | { ok: false; error: 'format' | 'key'; message: string };

function unlock(kind: CodeKind, code: string, normKey: string): Unlocked {
  const malformed: Unlocked = { ok: false, error: 'format', message: MSG.format() };
  const envBytes = b64DecBytes(code.slice(kind.length + 1));
  if (!envBytes) return malformed;
  try {
    const env = JSON.parse(new TextDecoder().decode(envBytes)) as { salt?: unknown; ct?: unknown; tag?: unknown } | null;
    if (typeof env?.salt !== 'string' || typeof env.ct !== 'string' || typeof env.tag !== 'string') return malformed;
    const { kEnc, kMac } = codeKeys(kind, normKey, env.salt);
    if (!constTimeEq(hmacSha256Hex(kMac, `${kind}:${env.salt}:${env.ct}`), env.tag)) {
      return { ok: false, error: 'key', message: MSG.wrong() };
    }
    const ct = b64DecBytes(env.ct);
    return ct ? { ok: true, plain: JSON.parse(new TextDecoder().decode(xorStream(ct, kEnc, env.salt))) as unknown } : malformed;
  } catch {
    return malformed;
  }
}

function ageProblem(iat: unknown, nowSec: number): { error: 'expired' | 'future'; message: string } | null {
  const at = Number(iat) || 0;
  if (nowSec - at > JOIN_CODE_TTL_SEC) return { error: 'expired', message: MSG.expired() };
  if (at - nowSec > JOIN_FUTURE_SKEW_SEC) return { error: 'future', message: MSG.future() };
  return null;
}

/** Lock a join payload into an `FM5.` code. */
export function encryptJoinCode(payload: JoinV3Payload, key: string, saltHex = randomHex(16)): string {
  return lock('FM5', payload, key, saltHex);
}

/** Open an `FM5.` code: right key, unchanged, and not older than 10 minutes. */
export function decryptJoinCode(rawCode: string, key: string, nowSec: number): JoinV3DecodeResult {
  const code = String(rawCode || '').replace(/\s+/g, '');
  if (!code) return { ok: false, error: 'empty', message: MSG.empty() };
  if (OLD_CODE.test(code)) return { ok: false, error: 'old', message: MSG.old() };
  if (!code.startsWith('FM5.')) return { ok: false, error: 'format', message: MSG.format() };
  const normKey = normalizeJoinKey(key);
  if (!normKey) return { ok: false, error: 'key', message: MSG.key() };
  const u = unlock('FM5', code, normKey);
  if (!u.ok) return { ok: false, error: u.error, message: u.message };
  const payload = u.plain as JoinV3Payload | null;
  if (payload?.v !== 5 || !payload.main_ip || !Array.isArray(payload.ssids)) {
    return { ok: false, error: 'format', message: MSG.format() };
  }
  const age = ageProblem(payload.iat, nowSec);
  return age ? { ok: false, ...age } : { ok: true, payload };
}

/** Add the Gateway password to an `FM5.` code, locked with the code's own key. */
export function addPasswordToJoinCode(
  code: string,
  key: string,
  gwPassword: string,
  nowSec = Math.floor(Date.now() / 1000),
  saltHex = randomHex(16)
): string {
  if (!code.startsWith('FM5.') || !gwPassword) throw new Error(MSG.format());
  return lock('FM5P', { v: 5, code, gw_pw: gwPassword, iat: nowSec }, key, saltHex);
}

export interface UnwrapJoinCodeResult {
  ok: boolean;
  /** The `FM5.` code to send to flux.mesh. */
  joinCode: string;
  gwPassword?: string | undefined;
  message?: string;
}

/** What the joining router pasted: an `FM5P.` code gives the inner code + password, `FM5.` passes through. */
export function unwrapJoinCode(rawCode: string, key: string, nowSec = Math.floor(Date.now() / 1000)): UnwrapJoinCodeResult {
  const code = String(rawCode || '').replace(/\s+/g, '');
  const fail = (message: string): UnwrapJoinCodeResult => ({ ok: false, joinCode: '', message });
  if (!code) return fail(MSG.empty());
  if (OLD_CODE.test(code)) return fail(MSG.old());
  if (!/^FM5P?\./.test(code)) return fail(MSG.format());
  const normKey = normalizeJoinKey(key);
  if (!normKey) return fail(MSG.key());
  if (code.startsWith('FM5.')) return { ok: true, joinCode: code };
  const u = unlock('FM5P', code, normKey);
  if (!u.ok) return fail(u.message);
  const plain = u.plain as { v?: unknown; code?: unknown; gw_pw?: unknown; iat?: unknown } | null;
  if (plain?.v !== 5 || typeof plain.code !== 'string' || !plain.code.startsWith('FM5.')) return fail(MSG.format());
  const age = ageProblem(plain.iat, nowSec);
  if (age) return fail(age.message);
  return { ok: true, joinCode: plain.code, gwPassword: typeof plain.gw_pw === 'string' ? plain.gw_pw : undefined };
}

export function ipv4ToNum(ip: string): number {
  const p = String(ip || '').trim().split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return 0;
  // p.length === 4 checked above: in range
  return (((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0);
}

export function numToIpv4(n: number): string {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export function isIpInNetmask(ip: string, netIp: string, mask: string): boolean {
  const a = ipv4ToNum(ip);
  const b = ipv4ToNum(netIp);
  const m = ipv4ToNum(mask || DEFAULT_NETMASK);
  if (!a || !b || !m) return false;
  return (a & m) === (b & m);
}

/** Pick next unused host IP inside `mainIp/mask`, avoiding `mainIp` and all `usedIps`. */
export function pickNextFreeMeshIp(mainIp: string, mask: string, usedIps: string[]): string {
  const m = ipv4ToNum(mask || DEFAULT_NETMASK) || 0xffffff00;
  const net = (ipv4ToNum(mainIp) & m) >>> 0;
  const bcast = (net | (~m >>> 0)) >>> 0;
  const taken = new Set<number>([ipv4ToNum(mainIp), net, bcast]);
  for (const u of usedIps) {
    const un = ipv4ToNum(u);
    if (un) taken.add(un);
  }
  for (let cand = (net + 2) >>> 0; cand < bcast; cand = (cand + 1) >>> 0) {
    if (!taken.has(cand)) return numToIpv4(cand);
  }
  for (let cand = (net + 1) >>> 0; cand < bcast; cand = (cand + 1) >>> 0) {
    if (!taken.has(cand)) return numToIpv4(cand);
  }
  return mainIp === AP_SUGGESTED_IP ? AP_SUGGESTED_IP_ALT : AP_SUGGESTED_IP;
}

export type IpConflictKind = 'ok' | 'gateway' | 'peer' | 'outside_subnet';

export function checkBeaconIpConflict(ip: string, mainIp: string, mask: string, usedIps: string[]): IpConflictKind {
  if (!isIpInNetmask(ip, mainIp, mask)) return 'outside_subnet';
  if (ip.trim() === mainIp.trim()) return 'gateway';
  if (usedIps.some((u) => u.trim() === ip.trim())) return 'peer';
  return 'ok';
}
