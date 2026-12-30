// Reads a QR code from the drawing on the page, as a scanner program does once it has found the squares: format, mask,
// order of the bits and blocks after ISO/IEC 18004 (level L, versions 1 to 12). Shares no code with the generator.
import type { Locator } from '@playwright/test';

/** Data code words of each block, level L. */
const BLOCKS: number[][] = [
  [19],
  [34],
  [55],
  [80],
  [108],
  [68, 68],
  [78, 78],
  [97, 97],
  [116, 116],
  [68, 68, 69, 69],
  [81, 81, 81, 81],
  [92, 92, 93, 93]
];
const ALIGN = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58]
];
const MASK: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
];

/** `d` is the drawing: one "Mx,y h1…" for each dark square. */
export function readQr(d: string, size: number): string {
  const version = (size - 17) / 4;
  const blocks = BLOCKS[version - 1];
  if (!blocks) throw new Error(`no QR code of ${size} squares`);
  const dark = new Set([...d.matchAll(/M(\d+),(\d+)h1/g)].map((m) => `${m[1]},${m[2]}`));
  const at = (x: number, y: number) => (dark.has(`${x},${y}`) ? 1 : 0);
  // Format: next to the top left corner, from bit 14 down to 10 (level and mask), behind a fixed pattern.
  let format = 0;
  for (let x = 0; x < 5; x++) format = format * 2 + at(x, 8);
  format ^= 0b10101;
  if (format >> 3 !== 1) throw new Error(`not level L (${format >> 3})`);
  const mask = MASK[format & 7]!;
  const align = ALIGN[version - 1]!;
  const last = align.at(-1) ?? 0;
  const fixed = (x: number, y: number) =>
    (x < 9 && y < 9) ||
    (x >= size - 8 && y < 9) ||
    (x < 9 && y >= size - 8) ||
    x === 6 ||
    y === 6 ||
    (version >= 7 && ((x >= size - 11 && y < 6) || (y >= size - 11 && x < 6))) ||
    align.some((cx) =>
      align.some(
        (cy) =>
          !((cx === 6 && cy === 6) || (cx === 6 && cy === last) || (cx === last && cy === 6)) &&
          Math.abs(x - cx) <= 2 &&
          Math.abs(y - cy) <= 2
      )
    );
  const bits: number[] = [];
  let up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const y = up ? size - 1 - i : i;
      for (const x of [right, right - 1]) if (!fixed(x, y)) bits.push(at(x, y) ^ (mask(x, y) ? 1 : 0));
    }
    up = !up;
  }
  const word = (i: number) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => a * 2 + b, 0);
  // The blocks are woven into each other, word by word; the short ones end first.
  const parts: number[][] = blocks.map(() => []);
  let n = 0;
  for (let i = 0; i < Math.max(...blocks); i++)
    blocks.forEach((len, b) => {
      if (i < len) parts[b]!.push(word(n++));
    });
  const data = parts.flat().flatMap((w) => [7, 6, 5, 4, 3, 2, 1, 0].map((s) => (w >> s) & 1));
  let pos = 0;
  const take = (len: number) => {
    let v = 0;
    for (let i = 0; i < len; i++) v = v * 2 + data[pos++]!;
    return v;
  };
  if (take(4) !== 4) throw new Error('not in byte mode');
  const length = take(version < 10 ? 8 : 16);
  return Buffer.from(Array.from({ length }, () => take(8))).toString('utf8');
}

/** The text of the code shown in `where`. */
export async function readShownQr(where: Locator): Promise<string> {
  const svg = where.locator('svg[role=img]');
  const view = (await svg.getAttribute('viewBox'))!.split(' ').map(Number);
  return readQr((await svg.locator('path').getAttribute('d'))!, view[2]! - 8);
}

/** The fields of a WIFI: text; a backslash takes the next character as it is. */
export function wifiFields(text: string): Record<string, string> {
  if (!text.startsWith('WIFI:')) throw new Error('no Wi-Fi code');
  const out: Record<string, string> = {};
  let cur = '';
  let name = '';
  for (let i = 5; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\') cur += text[++i] ?? '';
    else if (c === ':' && !name) [name, cur] = [cur, ''];
    else if (c === ';') {
      if (name) out[name] = cur;
      [name, cur] = ['', ''];
    } else cur += c;
  }
  return out;
}
