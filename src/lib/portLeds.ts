// Overview → Physical Ports: per-port LED animation parameters (purely cosmetic).
//
// Amber "link" LED: one fixed pattern (2 blinks, 4 blinks, 3 blinks, repeat — keyframes in
// app.css `pled-amber`). Each port gets a random phase and a ±10 % cycle length so ports drift
// apart instead of blinking in lock-step.
//
// Green "activity" LED: one of four patterns. A port with recent traffic uses a busy pattern,
// an idle port a calm one; which of the two in each pool is picked at random per port.
//
// Seeds are made once per port name and kept, so a 5 s refresh never restarts or reshuffles
// an animation mid-cycle.

export type GreenPattern = 'g-heart' | 'g-double' | 'g-chatter' | 'g-burst';

export const IDLE_PATTERNS: readonly GreenPattern[] = ['g-heart', 'g-double'];
export const BUSY_PATTERNS: readonly GreenPattern[] = ['g-chatter', 'g-burst'];

/** Base cycle length (s) of each keyframe set in app.css. */
export const GREEN_BASE_S: Record<GreenPattern, number> = {
  'g-heart': 3.8,
  'g-double': 3.4,
  'g-chatter': 1.3,
  'g-burst': 1.9
};
export const AMBER_BASE_S = 6;

export interface LedAnim {
  cls: string;
  dur: number;   // seconds
  delay: number; // seconds, always <= 0 (negative = start part-way through the cycle)
}

export interface PortLedSeed {
  amber: LedAnim;
  idle: LedAnim;
  busy: LedAnim;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function anim(cls: string, base: number, rand: () => number): LedAnim {
  const dur = round2(base * (0.9 + rand() * 0.2));
  return { cls, dur, delay: -round2(rand() * dur) };
}

export function makePortLedSeed(rand: () => number = Math.random): PortLedSeed {
  // index clamped to 0..pool.length-1 and pools are non-empty constants: in range
  const pick = (pool: readonly GreenPattern[]) => pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))]!;
  const idle = pick(IDLE_PATTERNS);
  const busy = pick(BUSY_PATTERNS);
  return {
    amber: anim('', AMBER_BASE_S, rand),
    idle: anim(idle, GREEN_BASE_S[idle], rand),
    busy: anim(busy, GREEN_BASE_S[busy], rand)
  };
}

/** Stable seed per port name for the lifetime of the store. */
export function createPortLedStore(rand: () => number = Math.random) {
  const seeds = new Map<string, PortLedSeed>();
  return (portName: string): PortLedSeed => {
    let s = seeds.get(portName);
    if (!s) {
      s = makePortLedSeed(rand);
      seeds.set(portName, s);
    }
    return s;
  };
}

/** Inline CSS custom properties for one LED. */
export function ledStyle(prefix: 'amber' | 'green', a: LedAnim): string {
  return `--${prefix}-dur:${a.dur}s;--${prefix}-delay:${a.delay}s`;
}
