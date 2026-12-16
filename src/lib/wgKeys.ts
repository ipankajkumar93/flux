// Pure-TS RFC 7748 X25519 keypair generator for WireGuard (ES2020 BigInt, zero deps).
const P = (1n << 255n) - 19n;
const A24 = 121665n;

function mod(a: bigint): bigint {
  const r = a % P;
  return r < 0n ? r + P : r;
}

function modPow(base: bigint, exp: bigint): bigint {
  let res = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) res = mod(res * b);
    b = mod(b * b);
    e >>= 1n;
  }
  return res;
}

function clampAndInt(priv: Uint8Array): bigint {
  const k = new Uint8Array(priv);
  // k is a 32-byte copy: in range
  k[0]! &= 248;
  k[31]! &= 127;
  k[31]! |= 64;
  let n = 0n;
  for (let i = 31; i >= 0; i--) n = (n << 8n) | BigInt(k[i]!);
  return n;
}

function scalarMultBase(priv: Uint8Array): Uint8Array {
  const k = clampAndInt(priv);
  const x1 = 9n;
  let x2 = 1n, z2 = 0n, x3 = 9n, z3 = 1n, swap = 0n;
  for (let t = 254n; t >= 0n; t--) {
    const kt = (k >> t) & 1n;
    swap ^= kt;
    if (swap) { [x2, x3] = [x3, x2]; [z2, z3] = [z3, z2]; }
    swap = kt;
    const A = mod(x2 + z2);
    const AA = mod(A * A);
    const B = mod(x2 - z2);
    const BB = mod(B * B);
    const E = mod(AA - BB);
    const C = mod(x3 + z3);
    const D = mod(x3 - z3);
    const DA = mod(D * A);
    const CB = mod(C * B);
    x3 = mod((DA + CB) * (DA + CB));
    z3 = mod(x1 * mod((DA - CB) * (DA - CB)));
    x2 = mod(AA * BB);
    z2 = mod(E * mod(AA + A24 * E));
  }
  // Final conditional swap: only (x2, z2) is read below.
  if (swap) { x2 = x3; z2 = z3; }
  let res = mod(x2 * modPow(z2, P - 2n));
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number(res & 0xffn);
    res >>= 8n;
  }
  return out;
}

function toB64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function generateWgKeypair(): { privateKey: string; publicKey: string } {
  const priv = crypto.getRandomValues(new Uint8Array(32));
  // priv is 32 bytes: in range
  priv[0]! &= 248;
  priv[31]! &= 127;
  priv[31]! |= 64;
  const pub = scalarMultBase(priv);
  return { privateKey: toB64(priv), publicKey: toB64(pub) };
}
