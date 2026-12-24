// HIL HW-22: bring a stuck Wi-Fi uplink back after an apply or a rollback.
//
// On 25.12.7 (VERIFIED on hardware, plain `uci set network.wwan.mtu` + `reload_config` and the revert,
// no Flux), netifd leaves an interface that rides on a Wi-Fi client SSID (e.g. `wwan` on phy1-sta0)
// "disabled": `up:false, available:false, autostart:true, errors:[NO_DEVICE]`, although the STA is
// still associated and `network.wireless status` still lists its ifname. The router stays offline
// until `ifup` or a reboot. `network.interface.<iface> up` alone does nothing in that state;
// `down` then `up` brings it back (VERIFIED, without `network reload`).
//
// Reads/writes (all in the flux ACL): `network.interface dump`, `network.wireless status`
// (net.ts wirelessStatus), `network.interface.*` up/down.
import { TIMEOUT_MS } from './defaults';
import { defaultUbusClient, type UbusClient } from './ubus';
import { callChecked, InterfaceDump, type InterfaceStatus, type WirelessRadio } from './schemas';
import { wirelessStatus } from './net';
import { MOCK_ENABLED } from './mockUbus';

const UPLINK_TIMING = MOCK_ENABLED
  ? { stuckMs: 300, watchMs: 2_000, intervalMs: 300 }
  : { stuckMs: TIMEOUT_MS.uplinkStuck, watchMs: TIMEOUT_MS.uplinkWatch, intervalMs: 3_000 };

/** Test/demo hook: shrink the timings (never used by production screens). */
export function setUplinkTiming(t: Partial<typeof UPLINK_TIMING>): void {
  Object.assign(UPLINK_TIMING, t);
}

/** Interfaces that an enabled Wi-Fi client (STA) with a running ifname attaches to. */
export function staNetworks(radios: Record<string, WirelessRadio>): Set<string> {
  const nets = new Set<string>();
  for (const r of Object.values(radios)) {
    for (const i of r.interfaces ?? []) {
      if (i.config?.mode !== 'sta' || !i.ifname) continue;
      for (const n of i.config.network ?? []) nets.add(n);
    }
  }
  return nets;
}

/** Pure: Wi-Fi uplinks in the HW-22 state (optionally only among `only`). */
export function stuckWifiUplinks(
  dump: readonly InterfaceStatus[],
  radios: Record<string, WirelessRadio>,
  only?: readonly string[]
): string[] {
  const sta = staNetworks(radios);
  return dump
    .filter(
      (i) =>
        i.interface &&
        sta.has(i.interface) &&
        (!only || only.includes(i.interface)) &&
        i.autostart === true &&
        i.up !== true &&
        i.available === false
    )
    .map((i) => i.interface!);
}

const readOpts = { timeoutMs: TIMEOUT_MS.healthRead, retries: 0 };

/** Read the router and list its stuck Wi-Fi uplinks; [] when there is no Wi-Fi client or a read fails. */
export async function findStuckUplinks(client: UbusClient, only?: readonly string[]): Promise<string[]> {
  try {
    const radios = await wirelessStatus(client);
    if (!staNetworks(radios).size) return [];
    const d = await callChecked(InterfaceDump, 'network.interface', 'dump', {}, readOpts, client);
    return stuckWifiUplinks(d.interface ?? [], radios, only);
  } catch {
    return [];
  }
}

/** `down` + `up` for each interface (plain `up` does not leave NO_DEVICE). Never throws. */
export async function reviveUplinks(client: UbusClient, names: readonly string[]): Promise<string[]> {
  const done: string[] = [];
  for (const n of names) {
    try {
      await client.call(`network.interface.${n}`, 'down', {}, readOpts);
      await client.call(`network.interface.${n}`, 'up', {}, readOpts);
      done.push(n);
    } catch {
      /* the health check / rollback still decides */
    }
  }
  return done;
}

/**
 * Stateful helper for a probe loop: an uplink is brought back once, and only after it was seen stuck
 * for at least stuckMs (a normal Wi-Fi restart passes through NO_DEVICE for a moment).
 */
export function createUplinkReviver(client: UbusClient, now: () => number = Date.now) {
  const firstSeen = new Map<string, number>();
  const revived = new Set<string>();
  return {
    revived,
    /** Check (among `only`), bring back what has been stuck long enough; true when something was. */
    async tick(only?: readonly string[]): Promise<boolean> {
      const stuck = (await findStuckUplinks(client, only)).filter((n) => !revived.has(n));
      for (const n of [...firstSeen.keys()]) if (!stuck.includes(n)) firstSeen.delete(n);
      const t = now();
      const due = stuck.filter((n) => {
        if (!firstSeen.has(n)) firstSeen.set(n, t);
        return t - firstSeen.get(n)! >= UPLINK_TIMING.stuckMs;
      });
      if (!due.length) return false;
      for (const n of due) revived.add(n);
      return (await reviveUplinks(client, due)).length > 0;
    }
  };
}

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * After a rollback of network/wireless: watch the Wi-Fi uplinks for watchMs and bring back any that
 * the reload left stuck. Returns the interfaces brought back. Returns at once when the router has no
 * Wi-Fi client, or the rollback did not cover network or wireless.
 */
export async function reviveAfterRollback(
  client: UbusClient = defaultUbusClient,
  configs: readonly string[] = []
): Promise<string[]> {
  if (configs.length && !configs.some((c) => c === 'network' || c === 'wireless')) return [];
  try {
    if (!staNetworks(await wirelessStatus(client)).size) return [];
  } catch {
    return [];
  }
  const reviver = createUplinkReviver(client);
  const until = Date.now() + UPLINK_TIMING.watchMs;
  while (Date.now() < until) {
    await reviver.tick();
    await sleep(Math.min(UPLINK_TIMING.intervalMs, until - Date.now()));
  }
  return [...reviver.revived];
}
