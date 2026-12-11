// Pure SHA-256, HMAC-SHA256, and authenticated FM3 Join Code v3 codec + subnet conflict helpers.
// Mirrors the exact crypto algorithm in `openwrt/files-mesh/usr/libexec/rpcd/flux.mesh` (ucode digest.sha256)
// so router-side encryption and mock/test environments interoperate identically with zero external deps.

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
export function inferMeshRadioBand(dev: any, statusCfg?: any): string {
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
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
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
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

export function hmacSha256Hex(keyStr: string, msg: string): string {
  let k = utf8Bytes(keyStr);
  if (k.length > 64) k = sha256Bytes(k);
  const ipad = new Uint8Array(64);
  const opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    const kb = i < k.length ? k[i] : 0;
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
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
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
    out[i] = bytes[i] ^ block[off];
  }
  return out;
}

export function isValidPairingPin(pin: string): boolean {
  return /^\d{8}$/.test(pin.trim());
}

/** Deterministic 12-hex revision hash over Gateway country and active Main LAN AP SSIDs. */
export function computeProfileRev(country: string, ssids: JoinV3Ssid[]): string {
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
  return sha256Hex(JSON.stringify({ country: String(country || '').toUpperCase(), ssids: norm })).slice(0, 12);
}

export function randomHex(byteCount = 16): string {
  const arr = new Uint8Array(byteCount);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < byteCount; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  let hex = '';
  for (let i = 0; i < arr.length; i++) hex += arr[i].toString(16).padStart(2, '0');
  return hex;
}

/** Encrypt Join v3 payload with 8-digit PIN into an `FM3.<b64>` envelope. */
export function encryptJoinV3(payload: JoinV3Payload, pin: string, saltHex = randomHex(16)): string {
  const cleanPin = pin.trim();
  if (!isValidPairingPin(cleanPin)) throw new Error('Pairing PIN must be 8 digits.');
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
  return (((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0);
}

export function numToIpv4(n: number): string {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export function isIpInNetmask(ip: string, netIp: string, mask: string): boolean {
  const a = ipv4ToNum(ip);
  const b = ipv4ToNum(netIp);
  const m = ipv4ToNum(mask || '255.255.255.0');
  if (!a || !b || !m) return false;
  return (a & m) === (b & m);
}

/** Pick next unused host IP inside `mainIp/mask`, avoiding `mainIp` and all `usedIps`. */
export function pickNextFreeMeshIp(mainIp: string, mask: string, usedIps: string[]): string {
  const m = ipv4ToNum(mask || '255.255.255.0') || 0xffffff00;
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
  return mainIp === '192.168.1.2' ? '192.168.1.3' : '192.168.1.2';
}

export type IpConflictKind = 'ok' | 'gateway' | 'peer' | 'outside_subnet';

export function checkBeaconIpConflict(ip: string, mainIp: string, mask: string, usedIps: string[]): IpConflictKind {
  if (!isIpInNetmask(ip, mainIp, mask)) return 'outside_subnet';
  if (ip.trim() === mainIp.trim()) return 'gateway';
  if (usedIps.some((u) => u.trim() === ip.trim())) return 'peer';
  return 'ok';
}

/**
 * Wrap an `FM3.` join code plus Gateway's volatile login password (never stored on flash/UCI)
 * inside a PIN-authenticated `FM3P.<b64>` envelope so the child router pre-fills password sync.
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
  gwPassword?: string;
  message?: string;
}

/** Unwrap `FM3P.<b64>` (extracting `FM3.` code + Gateway password) or pass plain `FM3.` codes through. */
export function unwrapJoinCodeEnvelope(rawCode: string, pin: string): UnwrapJoinEnvelopeResult {
  const cleaned = String(rawCode || '').replace(/\s+/g, '');
  if (!cleaned) return { ok: false, joinCode: '', message: 'Paste the join code first.' };
  if (!cleaned.startsWith('FM3P.')) return { ok: true, joinCode: cleaned };
  const cleanPin = String(pin || '').trim();
  if (!isValidPairingPin(cleanPin)) {
    return { ok: false, joinCode: '', message: 'Enter the 8-digit pairing PIN from the Gateway.' };
  }
  const envBytes = b64DecBytes(cleaned.slice(5));
  if (!envBytes) return { ok: false, joinCode: '', message: 'Join code is malformed.' };
  let env: { salt?: string; ct?: string; tag?: string };
  try {
    env = JSON.parse(new TextDecoder().decode(envBytes));
  } catch {
    return { ok: false, joinCode: '', message: 'Join code is malformed.' };
  }
  if (!env?.salt || !env?.ct || !env?.tag) {
    return { ok: false, joinCode: '', message: 'Join code is incomplete.' };
  }
  const { kEnc, kMac } = deriveKeys(cleanPin, env.salt);
  const expectTag = hmacSha256Hex(kMac, `FM3P:${env.salt}:${env.ct}`);
  let diff = expectTag.length ^ env.tag.length;
  const len = Math.min(expectTag.length, env.tag.length);
  for (let i = 0; i < len; i++) diff |= expectTag.charCodeAt(i) ^ env.tag.charCodeAt(i);
  if (diff !== 0) {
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
      gwPassword: typeof plain.gw_pw === 'string' ? plain.gw_pw : undefined
    };
  } catch {
    return { ok: false, joinCode: '', message: 'Wrong 8-digit pairing PIN or corrupted join code.' };
  }
}
