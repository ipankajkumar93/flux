// Pure SHA-256, HMAC-SHA256, and authenticated FM3 Join Code v3 codec + subnet conflict helpers.
// Mirrors the exact crypto algorithm in `openwrt/files-mesh/usr/libexec/rpcd/flux.mesh` (ucode digest.sha256)
// so router-side encryption and mock/test environments interoperate identically with zero external deps.
import { tr } from './i18n';
import { AP_SUGGESTED_IP, AP_SUGGESTED_IP_ALT, DEFAULT_NETMASK } from './defaults';


export interface JoinV3Ssid {
  ssid: string;
  enc: string;
  key: string;
  band?: string;
  hidden?: boolean;
  isolate?: boolean;
  roaming?: boolean;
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
  v: 3;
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
  error?: 'empty' | 'format' | 'pin' | 'expired' | 'future';
  message?: string;
  payload?: JoinV3Payload;
}

const JOIN_CODE_TTL_SEC = 600;
const JOIN_FUTURE_SKEW_SEC = 120;
const KDF_ROUNDS = 1000;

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

function deriveKeys(pin: string, salt: string): { kEnc: string; kMac: string } {
  let master = sha256Hex(`${pin}:${salt}`);
  for (let i = 1; i < KDF_ROUNDS; i++) master = sha256Hex(master);
  return {
    kEnc: sha256Hex(`enc:${master}`),
    kMac: sha256Hex(`mac:${master}`)
  };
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

export function isValidPairingPin(pin: string): boolean {
  return /^\d{8}$/.test(pin.trim());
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

/** usteer section -> MeshSteering (same rules as flux.mesh `_main_wifi_json` and the Mesh page). */
export function steeringFromUsteer(sec: Record<string, unknown>): MeshSteering {
  const num = (v: unknown) => {
    const n = Number(v ?? 0);
    return Number.isFinite(n) ? n : 0;
  };
  const n = num(sec.min_snr ?? sec.roam_trigger_snr ?? 0);
  const aggr = wholeNum(sec.aggressiveness);
  const bandOn = num(sec.load_balancing_threshold) > 0 && num(sec.band_steering_threshold) > 0;
  if (aggr == null) {
    return { band_steering: bandOn, roam_assist: n < 0 ? (n <= -78 ? '-80' : n <= -73 ? '-75' : '-70') : 'off' };
  }
  const exact = wholeNum(sec.min_snr ?? sec.roam_trigger_snr);
  return {
    band_steering: bandOn && wholeNum(sec.band_steering_interval) !== 0,
    roam_assist: exact != null && exact < 0 ? String(exact) : 'off',
    tune: {
      diff: Math.max(0, wholeNum(sec.signal_diff_threshold) ?? 0),
      band_min: wholeNum(sec.band_steering_min_snr) ?? -65,
      aggr
    }
  };
}

export function computeProfileRev(country: string, ssids: JoinV3Ssid[], steering?: MeshSteering): string {
  const norm = ssids
    .map((s) => ({
      band: String(s.band || ''),
      ssid: String(s.ssid || ''),
      enc: String(s.enc || 'none'),
      keyHash: sha256Hex(String(s.key || '')).slice(0, 16),
      hidden: Boolean(s.hidden),
      isolate: Boolean(s.isolate),
      roaming: s.roaming !== false && s.enc !== 'none' && s.enc !== 'owe'
    }))
    .sort((a, b) => (a.band + a.ssid + a.enc).localeCompare(b.band + b.ssid + b.enc));
  const src: Record<string, unknown> = { country: String(country || '').toUpperCase(), ssids: norm };
  if (steering) {
    const st: Record<string, unknown> = { band_steering: steering.band_steering, roam_assist: steering.roam_assist };
    if (steering.tune) st.tune = { diff: steering.tune.diff, band_min: steering.tune.band_min, aggr: steering.tune.aggr };
    src.steering = st;
  }
  return sha256Hex(JSON.stringify(src)).slice(0, 12);
}

export function randomHex(byteCount = 16): string {
  const arr = new Uint8Array(byteCount);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < byteCount; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  let hex = '';
  // i < arr.length: in range
  for (let i = 0; i < arr.length; i++) hex += arr[i]!.toString(16).padStart(2, '0');
  return hex;
}

/** Encrypt Join v3 payload with 8-digit PIN into an `FM3.<b64>` envelope. */
export function encryptJoinV3(payload: JoinV3Payload, pin: string, saltHex = randomHex(16)): string {
  const cleanPin = pin.trim();
  if (!isValidPairingPin(cleanPin)) throw new Error(tr('meshCrypto.pairingPinMustBe8', 'Pairing PIN must be 8 digits.'));
  const { kEnc, kMac } = deriveKeys(cleanPin, saltHex);
  const plainBytes = utf8Bytes(JSON.stringify(payload));
  const ctB64 = b64EncBytes(xorStream(plainBytes, kEnc, saltHex));
  const tag = hmacSha256Hex(kMac, `FM3:${saltHex}:${ctB64}`);
  const envB64 = b64EncBytes(utf8Bytes(JSON.stringify({ salt: saltHex, ct: ctB64, tag })));
  return `FM3.${envB64}`;
}

/** Decrypt & authenticate `FM3.<b64>` envelope using the 8-digit PIN and verify 10-min TTL. */
export function decryptJoinV3(rawCode: string, pin: string, nowSec: number): JoinV3DecodeResult {
  const cleaned = String(rawCode || '').replace(/\s+/g, '');
  if (!cleaned) return { ok: false, error: 'empty', message: 'Paste the join code first.' };
  const cleanPin = String(pin || '').trim();
  if (!isValidPairingPin(cleanPin)) {
    return { ok: false, error: 'pin', message: 'Enter the 8-digit pairing PIN from the Gateway.' };
  }
  if (!cleaned.startsWith('FM3.')) {
    return { ok: false, error: 'format', message: 'Join code must be an encrypted v3 code (starts with FM3.).' };
  }
  const envBytes = b64DecBytes(cleaned.slice(4));
  if (!envBytes) return { ok: false, error: 'format', message: 'Join code is malformed.' };
  let env: { salt?: string; ct?: string; tag?: string };
  try {
    env = JSON.parse(new TextDecoder().decode(envBytes));
  } catch {
    return { ok: false, error: 'format', message: 'Join code is malformed.' };
  }
  if (!env?.salt || !env?.ct || !env?.tag) {
    return { ok: false, error: 'format', message: 'Join code is incomplete.' };
  }
  const { kEnc, kMac } = deriveKeys(cleanPin, env.salt);
  const expectTag = hmacSha256Hex(kMac, `FM3:${env.salt}:${env.ct}`);
  let diff = expectTag.length ^ env.tag.length;
  const len = Math.min(expectTag.length, env.tag.length);
  for (let i = 0; i < len; i++) diff |= expectTag.charCodeAt(i) ^ env.tag.charCodeAt(i);
  if (diff !== 0) {
    return { ok: false, error: 'pin', message: 'Wrong 8-digit pairing PIN or tampered join code.' };
  }
  const ctBytes = b64DecBytes(env.ct);
  if (!ctBytes) return { ok: false, error: 'format', message: 'Join code ciphertext is invalid.' };
  let payload: JoinV3Payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(xorStream(ctBytes, kEnc, env.salt)));
  } catch {
    return { ok: false, error: 'format', message: 'Could not read decoded join payload.' };
  }
  if (!payload || payload.v !== 3 || !payload.main_ip || !Array.isArray(payload.ssids)) {
    return { ok: false, error: 'format', message: 'Join payload is missing required mesh fields.' };
  }
  const iat = Number(payload.iat || 0);
  if (nowSec - iat > JOIN_CODE_TTL_SEC) {
    return { ok: false, error: 'expired', message: 'Code expired (valid for 10 minutes). Copy the latest code from the Gateway.' };
  }
  if (iat - nowSec > JOIN_FUTURE_SKEW_SEC) {
    return { ok: false, error: 'future', message: "Code is from the future — check the Gateway's clock." };
  }
  return { ok: true, payload };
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

// ---- FM4P: join code + PIN + Gateway password, locked with a high-entropy sync key ----------
// The legacy FM3P envelope was keyed by the 8-digit PIN (~26.6 bits), so anyone holding the code
// could brute-force the PIN offline and recover the Gateway root password. FM4P is keyed by a
// random 20-character sync key (~99 bits) that is generated in browser memory, shown only on the
// Gateway screen, and never stored or embedded. The PIN travels INSIDE the envelope, so joining
// needs just the code + sync key. Browser-only: router-side flux.mesh still receives FM3 + PIN.

/** Sync-key alphabet: no 0/O/1/I/L to avoid transcription mistakes (31 symbols ≈ 4.95 bits each). */
export const SYNC_KEY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const SYNC_KEY_LENGTH = 20;

/** Generate a fresh sync key, formatted `XXXX-XXXX-XXXX-XXXX-XXXX`. Requires crypto.getRandomValues. */
export function generateSyncKey(): string {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error(tr('meshCrypto.thisBrowserHasNoSecure', 'This browser has no secure random generator; cannot create a sync key.'));
  }
  const n = SYNC_KEY_ALPHABET.length;
  const limit = 256 - (256 % n); // rejection sampling: no modulo bias
  let out = '';
  const buf = new Uint8Array(32);
  while (out.length < SYNC_KEY_LENGTH) {
    crypto.getRandomValues(buf);
    // i < buf.length: in range
    for (let i = 0; i < buf.length && out.length < SYNC_KEY_LENGTH; i++) {
      if (buf[i]! < limit) out += SYNC_KEY_ALPHABET[buf[i]! % n];
    }
  }
  return out.match(/.{1,4}/g)!.join('-');
}

/** Upper-case and drop separators/spaces; returns '' unless it is a well-formed sync key. */
export function normalizeSyncKey(raw: string): string {
  const k = String(raw || '').toUpperCase().replace(/[\s-]+/g, '');
  if (k.length !== SYNC_KEY_LENGTH) return '';
  for (const ch of k) if (!SYNC_KEY_ALPHABET.includes(ch)) return '';
  return k;
}

export function isValidSyncKey(raw: string): boolean {
  return normalizeSyncKey(raw) !== '';
}

function deriveSyncKeys(normKey: string, salt: string): { kEnc: string; kMac: string } {
  // The key already carries ~99 bits of entropy, so an HMAC-based derivation is sufficient.
  const master = hmacSha256Hex(normKey, `FM4P:${salt}`);
  return { kEnc: sha256Hex(`enc:${master}`), kMac: sha256Hex(`mac:${master}`) };
}

function constTimeEq(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Wrap FM3 code + 8-digit PIN + Gateway password into `FM4P.<b64>`, locked with `syncKey`. */
export function wrapJoinCodeFm4(
  joinCode: string,
  pin: string,
  gwPassword: string,
  syncKey: string,
  nowSec = Math.floor(Date.now() / 1000),
  saltHex = randomHex(16)
): string {
  const cleanCode = String(joinCode || '').replace(/\s+/g, '');
  const cleanPin = String(pin || '').trim();
  const normKey = normalizeSyncKey(syncKey);
  if (!cleanCode || !gwPassword || !normKey || !isValidPairingPin(cleanPin)) {
    throw new Error(tr('meshCrypto.cannotBuildAPasswordSync', 'Cannot build a password-sync join code: missing code, PIN, password, or sync key.'));
  }
  const { kEnc, kMac } = deriveSyncKeys(normKey, saltHex);
  const plainBytes = utf8Bytes(JSON.stringify({ v: 4, code: cleanCode, pin: cleanPin, gw_pw: gwPassword, iat: nowSec }));
  const ctB64 = b64EncBytes(xorStream(plainBytes, kEnc, saltHex));
  const tag = hmacSha256Hex(kMac, `FM4P:${saltHex}:${ctB64}`);
  const envB64 = b64EncBytes(utf8Bytes(JSON.stringify({ salt: saltHex, ct: ctB64, tag })));
  return `FM4P.${envB64}`;
}

/** What the joining router must type: FM4P codes need the sync key; FM3/FM3P codes need the PIN. */
export function joinSecretKind(rawCode: string): 'sync_key' | 'pin' {
  return String(rawCode || '').replace(/\s+/g, '').startsWith('FM4P.') ? 'sync_key' : 'pin';
}

/**
 * @deprecated Legacy FM3P envelope keyed by the 8-digit PIN (offline brute-forceable).
 * No longer produced by the UI; kept only so tests/old fixtures can build FM3P codes.
 */
export function wrapJoinCodeWithGatewayPw(
  joinCode: string,
  pin: string,
  gwPassword: string,
  saltHex = randomHex(16)
): string {
  const cleanCode = String(joinCode || '').replace(/\s+/g, '');
  const cleanPin = String(pin || '').trim();
  if (!cleanCode || !gwPassword || !isValidPairingPin(cleanPin)) return cleanCode;
  const { kEnc, kMac } = deriveKeys(cleanPin, saltHex);
  const plainBytes = utf8Bytes(JSON.stringify({ code: cleanCode, gw_pw: gwPassword }));
  const ctB64 = b64EncBytes(xorStream(plainBytes, kEnc, saltHex));
  const tag = hmacSha256Hex(kMac, `FM3P:${saltHex}:${ctB64}`);
  const envB64 = b64EncBytes(utf8Bytes(JSON.stringify({ salt: saltHex, ct: ctB64, tag })));
  return `FM3P.${envB64}`;
}

export interface UnwrapJoinEnvelopeResult {
  ok: boolean;
  joinCode: string;
  /** The 8-digit PIN to send to flux.mesh (from inside FM4P, else the value the user typed). */
  pin?: string;
  gwPassword?: string | undefined;
  message?: string;
}

function decodeEnvelope(b64: string): { salt: string; ct: string; tag: string } | null {
  const envBytes = b64DecBytes(b64);
  if (!envBytes) return null;
  try {
    const env = JSON.parse(new TextDecoder().decode(envBytes));
    if (!env?.salt || !env?.ct || !env?.tag) return null;
    return { salt: String(env.salt), ct: String(env.ct), tag: String(env.tag) };
  } catch {
    return null;
  }
}

/**
 * Unwrap a join code for the joining router.
 *  - `FM4P.` : `secret` is the sync key; returns inner FM3 code + PIN + Gateway password.
 *  - `FM3P.` : legacy, `secret` is the 8-digit PIN.
 *  - `FM3.`  : passed through; `secret` is the PIN.
 */
export function unwrapJoinCodeEnvelope(
  rawCode: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000)
): UnwrapJoinEnvelopeResult {
  const cleaned = String(rawCode || '').replace(/\s+/g, '');
  if (!cleaned) return { ok: false, joinCode: '', message: 'Paste the join code first.' };

  if (cleaned.startsWith('FM4P.')) {
    const normKey = normalizeSyncKey(secret);
    if (!normKey) {
      return { ok: false, joinCode: '', message: 'Enter the 20-character sync key shown on the Gateway (e.g. K7QM-2XPA-9RTD-4WNB-HC3E).' };
    }
    const env = decodeEnvelope(cleaned.slice(5));
    if (!env) return { ok: false, joinCode: '', message: 'Join code is malformed.' };
    const { kEnc, kMac } = deriveSyncKeys(normKey, env.salt);
    if (!constTimeEq(hmacSha256Hex(kMac, `FM4P:${env.salt}:${env.ct}`), env.tag)) {
      return { ok: false, joinCode: '', message: 'Wrong sync key or tampered join code.' };
    }
    const ctBytes = b64DecBytes(env.ct);
    if (!ctBytes) return { ok: false, joinCode: '', message: 'Join code is malformed.' };
    let plain: { v?: unknown; code?: unknown; pin?: unknown; iat?: unknown; gw_pw?: unknown } | null;
    try {
      plain = JSON.parse(new TextDecoder().decode(xorStream(ctBytes, kEnc, env.salt)));
    } catch {
      return { ok: false, joinCode: '', message: 'Wrong sync key or corrupted join code.' };
    }
    if (plain?.v !== 4 || !plain?.code || !isValidPairingPin(String(plain.pin ?? ''))) {
      return { ok: false, joinCode: '', message: 'Join code is incomplete.' };
    }
    const iat = Number(plain.iat) || 0;
    if (nowSec - iat > JOIN_CODE_TTL_SEC) {
      return { ok: false, joinCode: '', message: 'Code expired (valid for 10 minutes). Copy a fresh join code and sync key from the Gateway.' };
    }
    if (iat - nowSec > JOIN_FUTURE_SKEW_SEC) {
      return { ok: false, joinCode: '', message: "Code is from the future — check this computer's clock and the Gateway's." };
    }
    return {
      ok: true,
      joinCode: String(plain.code),
      pin: String(plain.pin),
      gwPassword: typeof plain.gw_pw === 'string' ? plain.gw_pw : undefined
    };
  }

  const cleanPin = String(secret || '').trim();
  if (!cleaned.startsWith('FM3P.')) return { ok: true, joinCode: cleaned, pin: cleanPin };
  if (!isValidPairingPin(cleanPin)) {
    return { ok: false, joinCode: '', message: 'Enter the 8-digit pairing PIN from the Gateway.' };
  }
  const env = decodeEnvelope(cleaned.slice(5));
  if (!env) return { ok: false, joinCode: '', message: 'Join code is malformed.' };
  const { kEnc, kMac } = deriveKeys(cleanPin, env.salt);
  if (!constTimeEq(hmacSha256Hex(kMac, `FM3P:${env.salt}:${env.ct}`), env.tag)) {
    return { ok: false, joinCode: '', message: 'Wrong 8-digit pairing PIN or tampered join code.' };
  }
  const ctBytes = b64DecBytes(env.ct);
  if (!ctBytes) return { ok: false, joinCode: '', message: 'Join code is malformed.' };
  try {
    const plain = JSON.parse(new TextDecoder().decode(xorStream(ctBytes, kEnc, env.salt)));
    if (!plain?.code) return { ok: false, joinCode: '', message: 'Join code is incomplete.' };
    return {
      ok: true,
      joinCode: String(plain.code),
      pin: cleanPin,
      gwPassword: typeof plain.gw_pw === 'string' ? plain.gw_pw : undefined
    };
  } catch {
    return { ok: false, joinCode: '', message: 'Wrong 8-digit pairing PIN or corrupted join code.' };
  }
}
