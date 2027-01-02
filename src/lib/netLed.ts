// LED Config > Internet status light. One light on the router shows whether the internet works. The router does
// it by itself (/usr/libexec/flux/net-led.uc, service flux-netled); this finds the lights a router has, writes
// the choice to flux.netled and reads what the light shows. The service follows the setting (config.change).
// On by default. An Adopted AP takes on/off, style and colours from its Gateway and only has its own choice of light.
import { errorCode, isDenied } from './errors';
import { execOk } from './exec';
import { tr } from './i18n';
import { pollUntil } from './poll';
import { getUciConfig, noUciIfMissing, readFileText, type UciSection } from './schemas';
import type { SysfsLedInfo } from './system';
import { autoAuthenticateBeacons, getBeaconClient, mayReceive } from './beaconSession';
import { meshTargets } from './meshTargets';
import { findExternalUciChanges, uciAdd, uciApply, uciDelete, uciRevert, uciSet } from './ubus';

export type NetLedState = 'online' | 'nonet' | 'down';
/** The colour of a state blinks slowly ('colour') or stays on ('steady'). A light with one colour always tells by blinking. */
export type NetLedStyle = 'colour' | 'steady';
export const NET_LED_STATES: readonly NetLedState[] = ['online', 'nonet', 'down'];

/** A colour and the LEDs that make it together, unless the light has an LED of that very colour (OWN). */
const COLOUR = {
  green: ['green'],
  yellow: ['red', 'green'],
  red: ['red'],
  blue: ['blue'],
  purple: ['red', 'blue'],
  cyan: ['green', 'blue'],
  white: ['red', 'green', 'blue']
} as const;
export type NetLedColour = keyof typeof COLOUR;
const NET_LED_COLOURS = Object.keys(COLOUR) as NetLedColour[];
export type NetLedColours = Record<NetLedState, NetLedColour>;

const HELPER = '/usr/libexec/flux/net-led.uc';
const STATE_PATH = '/tmp/flux-netled.json';
const NOT_FOUND = 4;
/** How long the router shows each state after "Show each state" (net-led.uc TEST_S). */
export const TEST_STEP_MS = 4_000;
/** The service reacts about 2 s after the setting is saved. */
const FOLLOW = { budgetMs: 15_000, stepMs: 1_000 };

/** One light on the case: one LED, or several colours behind one lens. */
export interface StatusLight {
  /** What it is called, without the colour: 'status', 'wan', … */
  id: string;
  leds: string[];
  /** It can show at least green, yellow and red. */
  colour: boolean;
  /** The LED of a light with one colour, or the one that stands for this light. */
  main: string;
  /** The colours it can show; empty when it has only one. */
  can: NetLedColour[];
}

export interface NetLedSetting {
  on: boolean;
  /** "Turn all LEDs off" is active. */
  dark: boolean;
  style: NetLedStyle;
  /** The LED that names the chosen light; '' = the router picks one. */
  main: string;
  /** Chosen by hand; a state that is missing has the colour that suits the light. */
  colours: Partial<NetLedColours>;
}

const COLOURS = new Set([
  'red',
  'green',
  'blue',
  'amber',
  'yellow',
  'orange',
  'white',
  'cyan',
  'purple',
  'violet',
  'pink',
  'lime'
]);
const AMBER = ['amber', 'yellow', 'orange'];
const OWN: Partial<Record<NetLedColour, string[]>> = { yellow: AMBER, purple: ['purple', 'violet'] };
const MULTI = new Set(['rgb', 'multicolor']);
/** Which LED blinks when there is a choice: the calm colours first, red last. */
const MAIN_ORDER = ['green', 'white', 'blue', 'cyan', 'lime'];
/** Lights that suit this best, by name. */
const PREFERRED = ['internet', 'status', 'system', 'power', 'indicator'];
/** Keyboard, card and radio activity LEDs: not on the case, or driven by their own hardware. */
const NOT_A_LIGHT = /^(input\d+|mmc\d+|nvme\d+)|phy\d/;

const suits = (l: StatusLight): number => {
  const i = PREFERRED.findIndex((p) => l.id.toLowerCase().includes(p));
  return i < 0 ? 50 : i;
};
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The LEDs of a light that make a colour, or null (ledsFor in net-led.uc). */
function ledsFor(leds: string[], colour: NetLedColour): string[] | null {
  const named = (list: readonly string[]) =>
    list.map((c) => leds.find((n) => n.split(':').includes(c))).find((n) => n !== undefined);
  const own = named(OWN[colour] ?? [colour]);
  if (own) return [own];
  const parts = COLOUR[colour].map((c) => named([c])).filter((n) => n !== undefined);
  return parts.length > 1 && parts.length === COLOUR[colour].length ? parts : null;
}

/** An LED that is yellow by itself, not red and green together: its name says which kind. */
export const ownYellow = (l: StatusLight): string | undefined =>
  AMBER.find((c) => l.leds.some((n) => n.split(':').includes(c)));

/** The colour of each state: the chosen one, or what suits this light (stateColours in net-led.uc). */
export function stateColours(l: StatusLight, chosen: Partial<NetLedColours> = {}): NetLedColours {
  const pick = (s: NetLedState, auto: NetLedColour) => {
    const c = chosen[s];
    return c && l.can.includes(c) ? c : auto;
  };
  return {
    online: pick('online', 'green'),
    nonet: pick('nonet', ownYellow(l) || !l.can.includes('blue') ? 'yellow' : 'blue'),
    down: pick('down', 'red')
  };
}

/** Another colour for one state. Two states never share one: the state that had it gets the old one. */
export function pickColour(cur: NetLedColours, state: NetLedState, colour: NetLedColour): NetLedColours {
  const other = NET_LED_STATES.find((s) => s !== state && cur[s] === colour);
  return { ...cur, ...(other ? { [other]: cur[state] } : {}), [state]: colour };
}

const readColours = (get: (s: NetLedState) => unknown): Partial<NetLedColours> =>
  Object.fromEntries(
    NET_LED_STATES.map((s) => [s, NET_LED_COLOURS.find((c) => c === get(s))]).filter(([, c]) => c !== undefined)
  ) as Partial<NetLedColours>;

/** The lights of this router, the best one first (keep equal to lightsOf in net-led.uc). `green:status`, `red:status` and `blue:status` are one light with three colours. */
export function statusLights(hw: SysfsLedInfo[]): StatusLight[] {
  const groups = new Map<string, Map<string, SysfsLedInfo>>();
  for (const led of [...hw].sort((a, b) => byText(a.sysfs, b.sysfs))) {
    if (NOT_A_LIGHT.test(led.sysfs)) continue;
    const parts = led.sysfs.split(':').filter(Boolean);
    const at = parts.findIndex((p) => COLOURS.has(p) || MULTI.has(p));
    const id = parts.filter((_, i) => i !== at).join(':') || led.sysfs;
    const group = groups.get(id) ?? new Map<string, SysfsLedInfo>();
    group.set(at < 0 ? '' : parts[at]!, led);
    groups.set(id, group);
  }
  const lights: StatusLight[] = [];
  for (const [id, g] of groups) {
    const name = (...colours: string[]) => colours.map((c) => g.get(c)?.sysfs).find(Boolean);
    const multi = name(...MULTI);
    const first = [...g.values()][0]!;
    const main = multi ?? name(...MAIN_ORDER) ?? first.sysfs;
    const colour = Boolean(multi || (name('red') && name('green')));
    const canBlink = [...g.values()].some((l) => l.sysfs === main && l.triggers.some((t) => t.value === 'timer'));
    if (!colour && !canBlink) continue;
    const leds = [...g.values()].map((l) => l.sysfs);
    const can = colour ? NET_LED_COLOURS.filter((c) => multi || ledsFor(leds, c)) : [];
    lights.push({ id, leds, colour, main, can });
  }
  const rank = (l: StatusLight) => (l.colour ? 0 : 100) + suits(l);
  return lights.sort((a, b) => rank(a) - rank(b) || byText(a.id, b.id));
}

/** The light the router uses when nobody chose one: it suits, and no LED rule uses it (net-led.uc autoLight). */
export function autoLight(lights: StatusLight[], ruled: string[]): StatusLight | undefined {
  return lights.find((l) => (l.colour || suits(l) < 50) && !l.leds.some((n) => ruled.includes(n)));
}

/** "status" → "Status (green, red, blue)": the name on the router plus the LEDs behind it. */
export function lightLabel(l: StatusLight): string {
  const name = l.id.charAt(0).toUpperCase() + l.id.slice(1);
  return l.leds.length > 1
    ? `${name} (${l.leds.map((s) => s.split(':').find((p) => COLOURS.has(p)) ?? s).join(', ')})`
    : name;
}

export const lightOf = (lights: StatusLight[], main: string): StatusLight | undefined =>
  lights.find((l) => l.leds.includes(main));

/** Anything else is from Flux up to 0.4.2, which also had 'blink' (one colour on every light). */
const readStyle = (v: unknown): NetLedStyle => (v === 'steady' ? 'steady' : 'colour');

const readSetting = (s: UciSection | undefined): NetLedSetting => ({
  on: s?.enabled !== '0',
  dark: s?.dark === '1',
  style: readStyle(s?.style),
  main: typeof s?.main === 'string' ? s.main : '',
  colours: readColours((c) => s?.[`colour_${c}`])
});

/** The saved choice, or null when this user may not read it (the card stays hidden). */
export async function loadNetLed(): Promise<NetLedSetting | null> {
  try {
    return readSetting((await getUciConfig('flux').catch(noUciIfMissing)).netled);
  } catch (e) {
    if (isDenied(e)) return null;
    throw e;
  }
}

export interface NetLedNow {
  /** 'checking' until the first result; 'off' on an Adopted AP whose Gateway has it off. */
  state: NetLedState | 'checking' | 'off';
  /** There is a light it can use. */
  works: boolean;
  /** The Gateway this Adopted AP follows; '' anywhere else. */
  gateway: string;
  style: NetLedStyle;
  main: string;
  /** What the router uses for each state, and the colours its light can really show. */
  colours: Partial<NetLedColours>;
  can: NetLedColour[];
}

/** What the light shows now; null while the service does not run. */
export async function readNetLedNow(): Promise<NetLedNow | null> {
  let raw: string;
  try {
    raw = await readFileText(STATE_PATH, undefined, { retries: 0 });
  } catch (e) {
    if (errorCode(e) === NOT_FOUND) return null;
    throw e;
  }
  let j: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    j = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const state = NET_LED_STATES.find((s) => s === j.state) ?? 'checking';
  const colours = (typeof j.colours === 'object' ? j.colours : null) as Record<string, unknown> | null;
  const can = Array.isArray(j.can) ? (j.can as unknown[]) : [];
  return {
    state: j.shows === 'off' ? 'off' : state,
    works: j.shows !== '',
    gateway: typeof j.gateway === 'string' ? j.gateway : '',
    style: readStyle(j.style),
    main: typeof j.main === 'string' ? j.main : '',
    colours: readColours((s) => colours?.[s]),
    can: NET_LED_COLOURS.filter((c) => can.includes(c))
  };
}

async function assertNoForeignChanges(): Promise<void> {
  if (Object.keys(await findExternalUciChanges(['flux'])).length > 0) {
    throw new Error(
      tr('usageSave.pendingChanges', 'Pending LuCI changes exist in /etc/config/flux. Review or discard them first.')
    );
  }
}

/**
 * Saves the choice and waits until the router follows it. Throws when it does not.
 * `on` null: an Adopted AP, where only the light is its own choice.
 * `colours`: chosen by hand; colours that are the light's own choice anyway are not written.
 */
export async function saveNetLed(
  on: boolean | null,
  light: StatusLight,
  style: NetLedStyle,
  colours: Partial<NetLedColours> = {},
  follow: { budgetMs: number; stepMs: number } = FOLLOW
): Promise<void> {
  await assertNoForeignChanges();
  const want = stateColours(light, colours);
  const auto = stateColours(light);
  const chosen = light.colour && NET_LED_STATES.some((s) => want[s] !== auto[s]);
  const cur = (await getUciConfig('flux').catch(noUciIfMissing)).netled;
  const values: Record<string, string | string[]> = {
    ...(on === null ? {} : { enabled: on ? '1' : '0', style }),
    main: light.main,
    leds: light.leds
  };
  if (on !== null && chosen) for (const s of NET_LED_STATES) values[`colour_${s}`] = want[s];
  // red, green and amber: written by Flux up to 0.4; the LED names say it.
  const drop = ['red', 'green', 'amber', 'dark', ...(on === null ? [] : NET_LED_STATES.map((s) => `colour_${s}`))];
  try {
    if (cur) {
      await uciSet('flux', 'netled', values);
      for (const c of drop) if (cur[c] && !values[c]) await uciDelete('flux', 'netled', c);
    } else {
      await uciAdd('flux', 'netled', 'netled', values);
    }
    await uciApply();
  } catch (e) {
    await uciRevert('flux').catch(() => {});
    throw e;
  }
  const followed = await pollUntil(
    async () => {
      const now = await readNetLedNow();
      if (on === false) return now === null;
      if (now?.main !== light.main || !now.works) return false;
      if (on === null) return true;
      const same = NET_LED_STATES.every((s) => now.colours[s] === want[s] || !now.can.includes(want[s]));
      return now.style === style && (!light.colour || same);
    },
    follow.budgetMs,
    follow.stepMs
  );
  if (!followed) {
    throw new Error(
      tr(
        'netLed.notFollowed',
        'Saved, but the router’s light service (flux-netled) did not respond. Restart the router, or check the System Log.'
      )
    );
  }
}

/** "Turn all LEDs off" / "Turn LEDs on" include this light. Only stages; true when there is something to apply. */
export async function stageNetLedDark(dark: boolean): Promise<boolean> {
  const cur = (await getUciConfig('flux').catch(noUciIfMissing)).netled;
  if ((cur?.dark === '1') === dark) return false;
  await assertNoForeignChanges();
  if (dark && !cur) await uciAdd('flux', 'netled', 'netled', { dark: '1' });
  else if (dark) await uciSet('flux', 'netled', { dark: '1' });
  else await uciDelete('flux', 'netled', 'dark');
  return true;
}

/** Shows the three states on the router, TEST_STEP_MS each. Returns as soon as it has started. */
export async function testNetLed(): Promise<void> {
  await execOk(HELPER, ['test'], { retries: 0 });
}

/**
 * Adopted APs ask the Gateway every 30 s (net-led.uc); this makes the ones this browser can sign in to ask now.
 * Returns how many Adopted APs there are. Never throws: the ones that miss it follow by themselves.
 */
export async function tellAccessPoints(): Promise<number> {
  const aps = (await meshTargets().catch(() => [])).filter((t) => t.kind === 'adopt');
  if (!aps.length) return 0;
  await autoAuthenticateBeacons(aps.map((t) => t.ip)).catch(() => {});
  await Promise.all(
    aps
      .filter((t) => mayReceive(t.ip))
      .map((t) =>
        getBeaconClient(t.ip)
          .call('rc', 'init', { name: 'flux-netled', action: 'restart' }, { retries: 0 })
          .catch(() => {})
      )
  );
  return aps.length;
}
