// HIL HW-30 (approved 2026-12-23): bring back an access point that OpenWrt leaves off the air.
//
// On 25.12.7 (VERIFIED on hardware with plain `uci set wireless.<5 GHz ap>.ieee80211r=0; wifi reload`,
// no Flux): when a radio runs a Wi-Fi client (STA, e.g. the Gateway's uplink) and an AP, a change that
// only touches the AP's SSID-level options makes hostapd "Reload config for bss" in place, and the AP
// stays NO-CARRIER for good. hostapd `get_status` still says ENABLED, so nothing else notices.
// `network.wireless down` then `up` for that radio brings it back (VERIFIED: AP up in ~6 s, the uplink
// stays online). `up` alone does nothing in that state (VERIFIED). The browser cannot call those (over
// /ubus every network.wireless method answers INVALID_ARGUMENT, VERIFIED): the router does it through
// `flux.monitor revive_ap` (openwrt/files/usr/libexec/flux/ap-revive.uc), which checks again itself.
//
// Only an AP that netifd reports `up: true, carrier: false` counts: an AP taken down on purpose
// (Wi-Fi schedule: `ip link set down`) is `up: false` and is never touched. Radios without a STA are
// never touched either (the bug needs AP + STA on one radio).
//
// Reads/writes (all in the flux ACL): wireless status (net.ts wirelessStatus, with its luci-rpc
// fallback), `network.device status`, `flux.monitor revive_ap`.
import { TIMEOUT_MS } from './defaults';
import { tr } from './i18n';
import { MOCK_ENABLED } from './mockUbus';
import { wirelessStatus } from './net';
import { callChecked, DeviceStatusMap, type WirelessRadio } from './schemas';
import { toast } from './toast';
import { defaultUbusClient, type UbusClient } from './ubus';

type DeviceMap = Record<string, { up?: boolean; carrier?: boolean } | undefined>;

const AP_TIMING = MOCK_ENABLED
  ? { stuckMs: 300, watchMs: 2_000, intervalMs: 300, quietMs: 1_000 }
  : { stuckMs: TIMEOUT_MS.apDarkStuck, watchMs: TIMEOUT_MS.apDarkWatch, intervalMs: 3_000, quietMs: TIMEOUT_MS.apReviveQuiet };

/** Test/demo hook: shrink the timings (never used by production screens). */
export function setApReviveTiming(t: Partial<typeof AP_TIMING>): void {
  Object.assign(AP_TIMING, t);
}

const isSta = (i: { config?: { mode?: string | undefined } }) => i.config?.mode === 'sta';
const isAp = (i: { config?: { mode?: string | undefined } }) => (i.config?.mode ?? 'ap') === 'ap';

/** Pure: radios that run a STA next to an AP (the only ones the bug hits). */
export function staApRadios(radios: Record<string, WirelessRadio>): string[] {
  return Object.entries(radios)
    .filter(([, r]) => r.disabled !== true && (r.interfaces ?? []).some((i) => isSta(i) && i.ifname) && (r.interfaces ?? []).some((i) => isAp(i) && i.ifname))
    .map(([name]) => name);
}

/** Pure: of those radios, the ones with an AP that is up but has no carrier (off the air). */
export function darkApRadios(radios: Record<string, WirelessRadio>, devs: DeviceMap): string[] {
  return staApRadios(radios).filter((name) =>
    (radios[name]!.interfaces ?? []).some((i) => isAp(i) && i.ifname && devs[i.ifname]?.up === true && devs[i.ifname]?.carrier === false)
  );
}

const readOpts = { timeoutMs: TIMEOUT_MS.healthRead, retries: 0 };

/** Read the router: radios with an AP off the air next to a STA; [] when there is none or a read fails. */
export async function findDarkApRadios(client: UbusClient): Promise<{ dark: string[]; radios: Record<string, WirelessRadio> }> {
  try {
    const radios = await wirelessStatus(client);
    if (!staApRadios(radios).length) return { dark: [], radios };
    const devs = (await callChecked(DeviceStatusMap, 'network.device', 'status', {}, readOpts, client)) as DeviceMap;
    return { dark: darkApRadios(radios, devs), radios };
  } catch {
    return { dark: [], radios: {} };
  }
}

const BAND: Record<string, string> = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' };
const label = (radios: Record<string, WirelessRadio>, name: string) => BAND[String(radios[name]?.config?.band ?? '')] ?? name;

/** Per router: when each radio was last brought back, so two watchers never restart it twice. */
const lastRevive = new WeakMap<UbusClient, Map<string, number>>();

/**
 * Stateful helper for a check loop: a radio is brought back once, only after its AP was seen off the
 * air for stuckMs (a normal reload passes through no-carrier for a moment), and not again within
 * quietMs on the same router. Tells the user what it did. Never throws.
 */
export function createApReviver(client: UbusClient = defaultUbusClient, now: () => number = Date.now) {
  const firstSeen = new Map<string, number>();
  const revived = new Set<string>();
  return {
    revived,
    /** One check; true when a radio was brought back. */
    async tick(): Promise<boolean> {
      const { dark, radios } = await findDarkApRadios(client);
      for (const n of [...firstSeen.keys()]) if (!dark.includes(n)) firstSeen.delete(n);
      const t = now();
      const recent = lastRevive.get(client) ?? new Map<string, number>();
      const due = dark.filter((n) => {
        if (revived.has(n) || t - (recent.get(n) ?? -Infinity) < AP_TIMING.quietMs) return false;
        if (!firstSeen.has(n)) firstSeen.set(n, t);
        return t - firstSeen.get(n)! >= AP_TIMING.stuckMs;
      });
      let any = false;
      for (const n of due) {
        revived.add(n);
        recent.set(n, t);
        lastRevive.set(client, recent);
        try {
          // Over /ubus every network.wireless method answers INVALID_ARGUMENT (VERIFIED), so the router
          // does it (flux.monitor revive_ap → ap-revive.uc), re-checking the radio is still dark.
          const res = (await client.call('flux.monitor', 'revive_ap', {}, { timeoutMs: TIMEOUT_MS.apRevive, retries: 0 })) as { revived?: unknown };
          if (!Array.isArray(res?.revived) || !res.revived.includes(n)) continue;
          any = true;
          toast(
            tr(
              'apRevive.restarted',
              '{band} Wi-Fi was restarted: OpenWrt left it off the air after the change (its Wi-Fi uplink shares the radio). The uplink reconnects in a few seconds.',
              { band: label(radios, n) }
            ),
            'info',
            8000
          );
        } catch {
          /* the broadcast check still reports it */
        }
      }
      return any;
    }
  };
}

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

/** `network` too: moving a network to other addresses rebuilds its bridge with the same result (HW-74). */
const REVIVE_CONFIGS = ['wireless', 'network'];

/**
 * After a kept or rolled-back change that touched `wireless` or `network`: watch for watchMs and bring back any AP
 * the reload left off the air. Returns the radios brought back; returns at once when no radio runs a
 * STA next to an AP, or the change covered neither.
 */
export async function reviveDarkAps(client: UbusClient = defaultUbusClient, configs: readonly string[] = []): Promise<string[]> {
  if (configs.length && !configs.some((c) => REVIVE_CONFIGS.includes(c))) return [];
  try {
    if (!staApRadios(await wirelessStatus(client)).length) return [];
  } catch {
    return [];
  }
  const reviver = createApReviver(client);
  const until = Date.now() + AP_TIMING.watchMs;
  while (Date.now() < until) {
    await reviver.tick();
    await sleep(Math.min(AP_TIMING.intervalMs, until - Date.now()));
  }
  return [...reviver.revived];
}
