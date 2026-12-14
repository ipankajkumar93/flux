// Minimal zero-dependency QR Code SVG generator (Byte mode, ECC Level L, Versions 1..10).
// Covers Wi-Fi payloads (WIFI:T:WPA;S:...;P:...;;) and WireGuard client configs (~200 chars).

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  // i - 255 in 0..256: in range
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  // a, b in 1..255 so log sum < 510: in range
  return a && b ? GF_EXP[GF_LOG[a]! + GF_LOG[b]!]! : 0;
}

function rsGenerator(deg: number): Uint8Array {
  let g = new Uint8Array([1]);
  for (let i = 0; i < deg; i++) {
    const next = new Uint8Array(g.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < g.length; j++) {
      // j < g.length, i < deg: in range
      next[j]! ^= g[j]!;
      next[j + 1]! ^= gfMul(g[j]!, root!);
    }
    g = next;
  }
  return g;
}

function rsEncode(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const c = res[i];
    // i < data.length, j < gen.length: in range
    if (c) for (let j = 0; j < gen.length; j++) res[i + j]! ^= gfMul(gen[j]!, c);
  }
  return res.slice(data.length);
}

// Version 1..10 ECC-L specs: [totalDataCodewords, ecPerBlock, blocksG1, dataPerG1, blocksG2, dataPerG2, alignPos[]]
const VERSIONS: [number, number, number, number, number, number, number[]][] = [
  [19, 7, 1, 19, 0, 0, []],
  [34, 10, 1, 34, 0, 0, [6, 18]],
  [55, 15, 1, 55, 0, 0, [6, 22]],
  [80, 20, 1, 80, 0, 0, [6, 26]],
  [108, 26, 1, 108, 0, 0, [6, 30]],
  [136, 18, 2, 68, 0, 0, [6, 34]],
  [156, 20, 2, 78, 0, 0, [6, 22, 38]],
  [194, 24, 2, 97, 0, 0, [6, 24, 42]],
  [232, 30, 2, 116, 0, 0, [6, 26, 46]],
  [274, 18, 2, 68, 2, 69, [6, 28, 50]],
  [324, 20, 4, 81, 0, 0, [6, 30, 54]],
  [370, 24, 2, 92, 2, 93, [6, 32, 58]]
];

const VER_BITS: Record<number, number> = {
  7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3, 11: 0x0bbf6, 12: 0x0c762
};

function buildMatrix(text: string): { size: number; grid: Uint8Array } | null {
  const bytes = new TextEncoder().encode(text);
  let ver = -1;
  for (let i = 0; i < VERSIONS.length; i++) {
    // i < VERSIONS.length: in range
    const cap = VERSIONS[i]![0];
    const headerBytes = i + 1 >= 10 ? 3 : 2;
    if (bytes.length + headerBytes <= cap) { ver = i + 1; break; }
  }
  if (ver < 1) return null;

  // ver in 1..VERSIONS.length: in range
  const [dataCap, ecPerBlock, b1, d1, b2, d2, align] = VERSIONS[ver - 1]!;
  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  push(0b0100, 4); // byte mode
  push(bytes.length, ver >= 10 ? 16 : 8);
  for (const b of bytes) push(b, 8);
  for (let i = 0; i < 4 && bits.length < dataCap * 8; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);

  const cw = new Uint8Array(dataCap);
  for (let i = 0; i < bits.length / 8; i++) {
    let v = 0;
    // i * 8 + j < bits.length: in range
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i * 8 + j]!;
    cw[i] = v;
  }
  const pads = [0xec, 0x11];
  // p & 1 is 0 or 1: in range
  for (let i = bits.length / 8, p = 0; i < dataCap; i++, p++) cw[i] = pads[p & 1]!;

  const blocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let off = 0;
  for (let i = 0; i < b1; i++) {
    const b = cw.slice(off, off + d1);
    off += d1;
    blocks.push(b);
    ecBlocks.push(rsEncode(b, ecPerBlock));
  }
  for (let i = 0; i < b2; i++) {
    const b = cw.slice(off, off + d2);
    off += d2;
    blocks.push(b);
    ecBlocks.push(rsEncode(b, ecPerBlock));
  }

  const finalBytes: number[] = [];
  const maxD = Math.max(d1, d2);
  // i < every block length / ecPerBlock: in range
  for (let i = 0; i < maxD; i++) for (const b of blocks) if (i < b.length) finalBytes.push(b[i]!);
  for (let i = 0; i < ecPerBlock; i++) for (const e of ecBlocks) finalBytes.push(e[i]!);

  const size = ver * 4 + 17;
  const grid = new Uint8Array(size * size);
  const fixed = new Uint8Array(size * size);
  const set = (x: number, y: number, val: number) => {
    grid[y * size + x] = val ? 1 : 0;
    fixed[y * size + x] = 1;
  };

  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const m = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, m === 4 ? 0 : m === 3 || m <= 1 ? 1 : 0);
      }
    }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);

  for (let i = 8; i < size - 8; i++) {
    set(i, 6, (i & 1) === 0 ? 1 : 0);
    set(6, i, (i & 1) === 0 ? 1 : 0);
  }
  set(8, size - 8, 1);

  // Skip only the three alignment positions that overlap a finder pattern. From version 7 some
  // positions sit on the timing line (row/column 6): checking "already fixed" wrongly skipped them
  // and every QR code of version 7+ (> ~134 bytes, e.g. WireGuard configs) failed to scan.
  const last = align[align.length - 1];
  const onFinder = (ax: number, ay: number) => (ax === 6 && (ay === 6 || ay === last)) || (ay === 6 && ax === last);
  for (const ay of align) {
    for (const ax of align) {
      if (onFinder(ax, ay)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const m = Math.max(Math.abs(dx), Math.abs(dy));
          set(ax + dx, ay + dy, m === 2 || m === 0 ? 1 : 0);
        }
      }
    }
  }

  for (let i = 0; i < 9; i++) {
    if (i !== 6) { fixed[8 * size + i] = 1; fixed[i * size + 8] = 1; }
  }
  for (let i = 0; i < 8; i++) {
    fixed[8 * size + (size - 1 - i)] = 1;
    fixed[(size - 1 - i) * size + 8] = 1;
  }
  if (ver >= 7) {
    const vb = VER_BITS[ver] ?? 0;
    for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) {
      const bit = (vb >> (i * 3 + j)) & 1;
      set(i, size - 11 + j, bit);
      set(size - 11 + j, i, bit);
    }
  }

  // Place data bits (mask 0: (r + c) % 2 === 0 for simplicity + format 0x77c4)
  let bitIdx = 0;
  const totalBits = finalBytes.length * 8;
  let dir = -1;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let rowStep = 0; rowStep < size; rowStep++) {
      const y = dir < 0 ? size - 1 - rowStep : rowStep;
      for (const x of [right, right - 1]) {
        if (fixed[y * size + x]) continue;
        let b = 0;
        // bitIdx < totalBits guard above: in range
        if (bitIdx < totalBits) b = (finalBytes[bitIdx >> 3]! >> (7 - (bitIdx & 7))) & 1;
        bitIdx++;
        if ((x + y) % 2 === 0) b ^= 1; // mask 0
        grid[y * size + x] = b;
      }
    }
    dir = -dir;
  }

  // Format bits for ECC L (01) + Mask 0 (000) -> 0x77c4
  const fmt = 0x77c4;
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> i) & 1;
    if (i < 6) grid[i * size + 8] = bit;
    else if (i < 8) grid[(i + 1) * size + 8] = bit;
    else grid[(size - 15 + i) * size + 8] = bit;

    if (i < 8) grid[8 * size + (size - 1 - i)] = bit;
    else if (i < 9) grid[8 * size + 7] = bit;
    else grid[8 * size + (14 - i)] = bit;
  }

  return { size, grid };
}

export function qrSvgData(text: string): { size: number; path: string } | null {
  const m = buildMatrix(text);
  if (!m) return null;
  let d = '';
  for (let y = 0; y < m.size; y++) {
    for (let x = 0; x < m.size; x++) {
      if (m.grid[y * m.size + x]) d += `M${x},${y}h1v1h-1z`;
    }
  }
  return { size: m.size, path: d };
}

export function wifiQrPayload(ssid: string, password: string, encryption: string, hidden = false): string {
  const esc = (v: string) => v.replace(/([\\;,:"])/g, '\\$1');
  const open = encryption === 'none' || encryption === 'owe';
  const t = open ? 'nopass' : 'WPA';
  return `WIFI:T:${t};S:${esc(ssid)};P:${open ? '' : esc(password)};H:${hidden ? 'true' : 'false'};;`;
}
