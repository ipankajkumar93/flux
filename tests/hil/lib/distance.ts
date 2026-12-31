// Distance without moving anything: the routers and this computer stand next to each other. On a walk from one router to
// the other the way weakens the signal by the same amount in both directions, so both are made:
// - what the computer hears: one router gets quieter, the other louder. Measured 2026-12-31 at one metre: 30 dBm is heard
//   with -22 dBm, 1 dBm with -53 (2.4 GHz) and -61 (5 GHz). `iw dev ... set txpower` changes nothing on these radios,
//   `iw phy` does (it is also what OpenWrt itself uses).
// - what the routers hear cannot be made quieter, so the limits of the roaming service move by the same number of dB
//   instead: "weak below -65" with 29 dB of way in between is the same as "weak below -36" without.
// Nothing is written into the settings. The computer itself still hears a good signal at the lowest power (it looks around
// by itself only below about -65), so it is the roaming service that has to notice and to move it.
import { execFileSync } from 'node:child_process';
import { bssid, macOf, ownMac, tryRun, wifiDevice, type Band } from './laptopWifi';
import { AP, GW, sh, trySh } from './router';

const PID = '/tmp/hil-power.pid';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Both radios as the settings of the router say. */
const AS_SET = `for i in 0 1; do p=$(uci -q get wireless.radio$i.txpower); iw phy phy$i set txpower \${p:+fixed }\${p:-auto}\${p:+00}; done`;

/** The power of the radio of this band, in dBm; not written into the settings. */
export function power(ip: string, band: Band, dbm: number): void {
  sh(ip, `iw phy phy${band === '5 GHz' ? 1 : 0} set txpower fixed ${Math.round(dbm * 100)}`);
}
/** Call first: whatever happens to the test, the routers go back to their own power after this time. */
export function powerTimer(minutes: number): void {
  for (const ip of [GW, AP])
    sh(
      ip,
      `[ -f ${PID} ] && kill $(cat ${PID}) 2>/dev/null; (sleep ${minutes * 60}; ${AS_SET}) >/dev/null 2>&1 </dev/null & echo $! > ${PID}`
    );
}
export function fullPower(): void {
  for (const ip of [GW, AP])
    trySh(ip, `${AS_SET}; [ -f ${PID} ] && kill $(cat ${PID}) 2>/dev/null; rm -f ${PID}; true`);
}
/** How loud this computer hears them now (dBm), after a fresh look around. */
export async function heard(at: Record<string, string>): Promise<Record<string, number>> {
  tryRun('nmcli', ['dev', 'wifi', 'rescan', 'ifname', wifiDevice()]);
  await wait(5000);
  const dump = execFileSync('iw', ['dev', wifiDevice(), 'scan', 'dump'], { encoding: 'utf8', maxBuffer: 2e7 });
  const out: Record<string, number> = {};
  for (const block of dump.split(/^BSS /m).slice(1)) {
    const ip = Object.keys(at).find((r) => block.toLowerCase().startsWith(at[r]!));
    if (ip) out[ip] = Number(/signal: (-?[\d.]+)/.exec(block)?.[1] ?? NaN);
  }
  return out;
}
/** The limits of the roaming service as Flux sets them. */
interface Limits {
  scan: number;
  trigger: number;
  min: number;
  diff: number;
}
const limits = (ip: string): Limits => {
  const n = (o: string) => Number(sh(ip, `uci -q get usteer.@usteer[0].${o}`));
  return {
    scan: n('roam_scan_snr'),
    trigger: n('roam_trigger_snr'),
    min: n('min_snr'),
    diff: n('signal_diff_threshold')
  };
};
const FULL = 30;
/** What the way costs, in dB: from next to the router to the far end of a house. */
export const WAY = [0, 10, 20, 30, 40, 50] as const;
export const FAR = WAY[WAY.length - 1]!;
/** This computer at a place from where the way to each router costs so many dB. `set`: from limitsOfBoth(). */
export function place(way: Record<string, number>, band: Band, set: Record<string, Limits>): void {
  for (const ip of [GW, AP]) {
    const here = way[ip]!;
    const there = way[ip === GW ? AP : GW]!;
    const l = set[ip]!;
    power(ip, band, Math.max(1, FULL - here));
    // 0 would switch the comparison off.
    const diff = l.diff + there - here || 1;
    const now = {
      roam_scan_snr: l.scan + here,
      roam_trigger_snr: l.trigger + there,
      min_snr: l.min + Math.min(here, there),
      signal_diff_threshold: diff
    };
    sh(ip, `ubus call usteer update_config '${JSON.stringify(now)}'`);
  }
}
export function limitsOfBoth(): Record<string, Limits> {
  const set = { [GW]: limits(GW), [AP]: limits(AP) };
  for (const l of Object.values(set))
    if (![l.scan, l.trigger, l.min, l.diff].every((n) => Number.isInteger(n) && n !== 0))
      throw new Error(`limits: ${JSON.stringify(set)}`);
  return set;
}
/**
 * The main Wi-Fi on one band only, on both routers: on a real walk the other band of the router one leaves gets weaker
 * too, here it would stay loud and always be the best place to go. Undone by putBoth().
 */
export function oneBand(band: Band): void {
  const off = band === '5 GHz' ? 'radio0' : 'radio1';
  for (const ip of [GW, AP]) {
    sh(
      ip,
      `for s in $(uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p"); do [ "$(uci -q get wireless.$s.device) $(uci -q get wireless.$s.mode) $(uci -q get wireless.$s.network)" = "${off} ap lan" ] && uci set wireless.$s.disabled=1; done; uci commit wireless; wifi reload`,
      60_000
    );
  }
}
/** The roaming service reads its own settings again. */
export function ownLimits(): void {
  for (const ip of [GW, AP]) trySh(ip, '/etc/init.d/usteer restart');
}
/** How the router the computer is on hears it, as its roaming service knows it. */
function uplink(ip: string, me: string): number {
  const all = JSON.parse(trySh(ip, 'ubus call usteer get_clients') || '{}') as Record<
    string,
    Record<string, { connected: boolean; signal: number }>
  >;
  const on = Object.entries(all[me] ?? {}).find(([node, v]) => node.startsWith('hostapd.') && v.connected);
  return on ? on[1].signal : NaN;
}
export interface Wander {
  /** On the other router. */
  there: boolean;
  /** Seconds from the first look at which the signal was below the limit of the roaming service. */
  waited: number;
}
/**
 * From one router to the other within a minute, then up to two and a half minutes at the other one. Nobody tells the
 * computer to move but the roaming service.
 */
export async function wander(
  at: Record<string, string>,
  to: string,
  band: Band,
  set: Record<string, Limits>
): Promise<Wander> {
  const from = to === GW ? AP : GW;
  const began = Date.now();
  let weak = 0;
  for (let i = 0; Date.now() - began < 210_000; i++) {
    const n = Math.min(i, WAY.length - 1);
    if (i < WAY.length) place({ [from]: WAY[n]!, [to]: WAY[WAY.length - 1 - n]! }, band, set);
    const h = await heard(at);
    const there = bssid() === at[to];
    const up = uplink(from, ownMac()) - WAY[n]!;
    if (!weak && up < set[from]!.scan) weak = Date.now();
    console.log(
      `  ${Math.round((Date.now() - began) / 1000)} s: hears ${from} ${h[from] ?? '-'}, ${to} ${h[to] ?? '-'} dBm; ${from} hears it with ${up} dBm (way included); on ${there ? to : from}`
    );
    if (there) {
      if (i < WAY.length - 1) place({ [from]: FAR, [to]: 0 }, band, set);
      return { there, waited: weak ? (Date.now() - weak) / 1000 : 0 };
    }
  }
  return { there: false, waited: weak ? (Date.now() - weak) / 1000 : 0 };
}
export const bothOf = (band: Band): Record<string, string> => ({ [GW]: macOf(GW, band), [AP]: macOf(AP, band) });
