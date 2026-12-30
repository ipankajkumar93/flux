// Reads the QR code the page draws, as a phone's camera would: from the black squares alone, by the rules of
// ISO/IEC 18004 (error level L, versions 1 to 12, byte mode). Error correction is not needed on a drawn picture.
import type { Locator } from '@playwright/test';

/** Per version: blocks × data bytes (then a second group), and the centres of the alignment patterns. */
const SPEC: [number[], number[]][] = [
  [[1, 19], []],
  [
    [1, 34],
    [6, 18]
  ],
  [
    [1, 55],
    [6, 22]
  ],
  [
    [1, 80],
    [6, 26]
  ],
  [
    [1, 108],
    [6, 30]
  ],
  [
    [2, 68],
    [6, 34]
  ],
  [
    [2, 78],
    [6, 22, 38]
  ],
  [
    [2, 97],
    [6, 24, 42]
  ],
  [
    [2, 116],
    [6, 26, 46]
  ],
  [
    [2, 68, 2, 69],
    [6, 28, 50]
  ]
];
const MASKS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

export function decodeQr(size: number, black: (row: number, col: number) => boolean): string {
  const version = (size - 17) / 4;
  const spec = SPEC[version - 1];
  if (!spec) throw new Error(`no QR version for ${size} squares`);
  const [groups, centres] = spec;
  const last = size - 1;
  let format = 0;
  for (const c of [0, 1, 2, 3, 4, 5, 7, 8]) format = (format << 1) | (black(8, c) ? 1 : 0);
  for (const r of [7, 5, 4, 3, 2, 1, 0]) format = (format << 1) | (black(r, 8) ? 1 : 0);
  format ^= 0b101010000010010;
  if (format >> 13 !== 1) throw new Error('the code is not of error level L');
  const mask = MASKS[(format >> 10) & 7]!;
  const fixed = (r: number, c: number): boolean =>
    r === 6 ||
    c === 6 ||
    (r < 9 && (c < 9 || c > last - 8)) ||
    (r > last - 8 && c < 9) ||
    (version >= 7 && ((r < 6 && c > last - 11) || (c < 6 && r > last - 11))) ||
    centres.some((y) =>
      centres.some(
        (x) =>
          Math.abs(r - y) <= 2 &&
          Math.abs(c - x) <= 2 &&
          !(y === 6 && x === 6) &&
          !(y === 6 && x === centres.at(-1)) &&
          !(x === 6 && y === centres.at(-1))
      )
    );
  const bits: number[] = [];
  let up = true;
  for (let right = last; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const r = up ? last - i : i;
      for (const c of [right, right - 1]) if (!fixed(r, c)) bits.push(black(r, c) !== mask(r, c) ? 1 : 0);
    }
    up = !up;
  }
  const words: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  const lengths = [
    ...Array<number>(groups[0]!).fill(groups[1]!),
    ...Array<number>(groups[2] ?? 0).fill(groups[3] ?? 0)
  ];
  const blocks: number[][] = lengths.map(() => []);
  let at = 0;
  for (let i = 0; i < Math.max(...lengths); i++)
    lengths.forEach((n, b) => {
      if (i < n) blocks[b]!.push(words[at++]!);
    });
  const data = blocks
    .flat()
    .map((w) => w.toString(2).padStart(8, '0'))
    .join('');
  if (data.slice(0, 4) !== '0100') throw new Error('not in byte mode');
  const wide = version > 9 ? 16 : 8;
  const count = parseInt(data.slice(4, 4 + wide), 2);
  const bytes = Array.from({ length: count }, (_, i) => parseInt(data.slice(4 + wide + i * 8, 12 + wide + i * 8), 2));
  return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
}

/** `frame` = the element that holds the SVG of components/QrCode.svelte. */
export async function readQr(frame: Locator): Promise<string> {
  const svg = frame.locator('svg');
  const size = Number(((await svg.getAttribute('viewBox')) ?? '').split(' ')[2]) - 8;
  const path = (await svg.locator('path').getAttribute('d')) ?? '';
  const on = new Set([...path.matchAll(/M(\d+),(\d+)h1v1h-1z/g)].map((m) => `${m[2]},${m[1]}`));
  return decodeQr(size, (r, c) => on.has(`${r},${c}`));
}
