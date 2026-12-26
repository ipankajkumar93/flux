// Which Wi-Fi channel is clearest. One set of rules for the Channel Scanner and for the router's own
// check (/usr/libexec/flux/auto-channel.uc): both run the cases in tests/fixtures/channel-pick.json.

export type PickBand = '24' | '5' | '6';

export interface NearNetwork {
  ssid: string;
  channel: number;
  /** dBm */
  signal: number;
}

/** A better channel has at most this share of the neighbours' weight, or hardly any neighbours. */
const BETTER = 0.6;
const QUIET = 40;
/** And was measured this many points less busy while scanning. */
const LESS_BUSY = 20;

const span = (width: number): number => Math.max(1, Math.trunc(width / 20));

/** First channel of the block a radio of this width uses; -1 = not on the band's channel grid. */
export function blockStart(band: PickBand, ch: number, width: number): number {
  if (band === '24') return ch;
  const base = band === '6' ? 1 : ch >= 149 ? 149 : ch >= 100 ? 100 : 36;
  if (ch < base || (ch - base) % 4) return -1;
  const n = span(width) * 4;
  return base + Math.trunc((ch - base) / n) * n;
}

export function blockChannels(band: PickBand, ch: number, width: number): number[] {
  if (band === '24') return [ch];
  const from = blockStart(band, ch, width);
  return from < 0 ? [] : Array.from({ length: span(width) }, (_, i) => from + i * 4);
}

/** Do both channels mean the same airtime at this width? (36 and 44 are one 80 MHz block.) */
export function sameBlock(band: PickBand, a: number, b: number, width: number): boolean {
  return a === b || (blockStart(band, a, width) >= 0 && blockStart(band, a, width) === blockStart(band, b, width));
}

/** Channels worth moving to: 1/6/11, one per block on 5 GHz without radar channels, PSC on 6 GHz. */
export function candidateChannels(band: PickBand, width: number, legal: readonly number[], country: boolean): number[] {
  let want: number[] = [1, 6, 11];
  if (band === '5') want = country ? [36, 40, 44, 48, 149, 153, 157, 161] : [36, 40, 44, 48];
  if (band === '6') want = Array.from({ length: 15 }, (_, i) => 5 + i * 16);
  const seen = new Set<number>();
  return want.filter((c) => {
    const block = blockChannels(band, c, width);
    const first = block[0];
    const last = block[block.length - 1];
    if (first === undefined || last === undefined || seen.has(first)) return false;
    // Low 5 GHz blocks end at 48 (radar from 52), the upper one at 161.
    if (band === '5' && ((c <= 48 && last > 48) || (c >= 149 && last > 161))) return false;
    if (!block.every((b) => legal.includes(b))) return false;
    seen.add(first);
    return true;
  });
}

/** Does a neighbour on `other` disturb a radio on `ch`? 1 = fully, 0.5 = probably, 0 = no. */
export function overlapShare(band: PickBand, ch: number, other: number, width: number): number {
  if (!other) return 0;
  if (band === '24') return Math.abs(other - ch) * 5 <= (width > 20 ? 10 + (width - 20) / 2 : 10) ? 1 : 0;
  if (blockChannels(band, ch, width).includes(other)) return 1;
  // Neighbours are usually 80 MHz wide, so they reach a narrower radio in the same 80 MHz.
  const wide = blockStart(band, ch, 80);
  return width < 80 && wide === blockStart(band, other, 80) ? 0.5 : 0;
}

/** How much the neighbours weigh on a channel. Networks of the own mesh count twice: spread them out. */
export function channelWeight(
  band: PickBand,
  ch: number,
  width: number,
  near: readonly NearNetwork[],
  own: readonly string[] = []
): number {
  let sum = 0;
  for (const n of near) {
    const share = overlapShare(band, ch, n.channel, width);
    if (share) sum += share * Math.max(5, 100 + (n.signal < 0 ? n.signal : -90)) * (own.includes(n.ssid) ? 2 : 1);
  }
  return sum;
}

export interface PickInput {
  band: PickBand;
  width: number;
  current: number;
  legal: number[];
  country: boolean;
  near: NearNetwork[];
  own: string[];
  /** % of the time the current channel was taken by others. */
  load?: number;
  /** % busy per channel, measured while scanning. */
  sample?: Record<string, number>;
  avoid?: number[];
}

/** The channel to move to, or null when no other one is clearly better. */
export function pickChannel(q: PickInput): { ch: number; weight: number; now: number } | null {
  const now = channelWeight(q.band, q.current, q.width, q.near, q.own);
  let best: { ch: number; weight: number; now: number } | null = null;
  for (const c of candidateChannels(q.band, q.width, q.legal, q.country)) {
    if (sameBlock(q.band, c, q.current, q.width) || q.avoid?.includes(c)) continue;
    const weight = channelWeight(q.band, c, q.width, q.near, q.own);
    if (weight >= now || weight > Math.max(now * BETTER, QUIET)) continue;
    if (q.sample) {
      const hot = Math.max(0, ...blockChannels(q.band, c, q.width).map((b) => q.sample?.[b] ?? 0));
      if (hot > (q.load ?? 0) - LESS_BUSY) continue;
    }
    if (!best || weight < best.weight) best = { ch: c, weight, now };
  }
  return best;
}
