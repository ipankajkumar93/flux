// Extend Wi-Fi: scan for upstream networks and join one as a client ("routed
// client"): the router connects to that Wi-Fi on a `wwan` network (DHCP) and
// shares it with everything behind it through NAT, exactly like a wired WAN.
import { tr } from './i18n';
import { uciSet, uciAdd, uciDelete, uciApplyRollback, uciRevert, findExternalUciChanges } from './ubus';
import { execOk } from './exec';
import { loadWireless, keyProblem } from './wireless';
import { wirelessStatus } from './net';
import { stageWanZone } from './firewall';
import { isSsidValid } from './validate';
import { inNet, networksOf } from './addressRules';
import { InterfaceDump, InterfaceStatus, IwinfoScan, callChecked, getUciConfig, type UciSection, type WirelessRadio } from './schemas';

export interface ScanResult {
  ssid: string;
  signal: number;
  locked: boolean;
  bssid: string;
  radio: string;       // wifi-device that heard it (the one that must join it)
  bandLabel: string;
  encryption: string;  // uci encryption value matching what the network announces
  /** The network does not announce its name; the person must type it (C-27). */
  hidden?: boolean;
  /** Why this network cannot be joined from here (e.g. 802.1X/WEP), when it cannot (C-27). */
  unsupported?: string;
}

function dbmToBars(dbm: number): number {
  if (dbm >= -55) return 4;
  if (dbm >= -66) return 3;
  if (dbm >= -77) return 2;
  return dbm ? 1 : 0;
}

/**
 * Map iwinfo's scan `encryption` object to the uci value a client needs (C-27). `unsupported` is
 * set for networks this page cannot join (802.1X enterprise, WEP) instead of guessing psk2.
 */
export function uciEncryption(
  e: { enabled?: unknown; authentication?: unknown; wpa?: unknown } | null | undefined
): { encryption: string; unsupported?: string } {
  if (!e?.enabled) return { encryption: 'none' };
  const auth: string[] = (Array.isArray(e.authentication) ? e.authentication : []).map((a: unknown) => String(a).toLowerCase());
  const wpa: number[] = (Array.isArray(e.wpa) ? e.wpa : []).map(Number);
  const has = (a: string) => auth.includes(a);
  if (has('8021x') || has('802.1x') || has('eap')) return { encryption: 'psk2', unsupported: 'Enterprise (802.1X) networks cannot be joined from here.' };
  if (has('owe')) return { encryption: 'owe' };
  const sae = has('sae'), psk = has('psk');
  if (sae && psk) return { encryption: 'sae-mixed' };
  if (sae) return { encryption: 'sae' };
  if (psk) {
    if (wpa.includes(1) && wpa.includes(2)) return { encryption: 'psk-mixed' };
    if (wpa.includes(1) && !wpa.includes(2) && !wpa.includes(3)) return { encryption: 'psk' };
    return { encryption: 'psk2' };
  }
  return { encryption: 'psk2', unsupported: 'This network uses an encryption type that cannot be joined from here (for example WEP).' };
}

/** Scan on every radio, so a 5 GHz-only network is found and later joined on the 5 GHz radio. */
export async function scan(): Promise<ScanResult[]> {
  const radios = await loadWireless();
  const st = await wirelessStatus().catch(() => ({}) as Record<string, WirelessRadio>);
  const map = new Map<string, ScanResult>();
  let answered = 0;
  let firstError: unknown = null;
  for (const radio of radios) {
    // iwinfo scans through a live interface name when the radio has one.
    const ifname = (st[radio.id]?.interfaces ?? []).map((i) => i.ifname).find(Boolean);
    try {
      const r = await callChecked(IwinfoScan, 'iwinfo', 'scan', { device: ifname || radio.id });
      answered++;
      for (const x of r.results) {
        const ssid = x.ssid ?? '';
        const enc = uciEncryption(x.encryption);
        const res: ScanResult = {
          ssid, signal: dbmToBars(x.signal ?? 0), locked: !!x.encryption.enabled, bssid: x.bssid || '',
          radio: radio.id, bandLabel: radio.bandLabel, encryption: enc.encryption,
          ...(ssid ? {} : { hidden: true }),
          ...(enc.unsupported ? { unsupported: enc.unsupported } : {})
        };
        // One entry per network AND band (the same name on 2.4 and 5 GHz are different joins);
        // hidden networks have no name, so they are told apart by BSSID.
        const key = `${ssid || `hidden:${res.bssid}`}\u0000${radio.id}`;
        const e = map.get(key);
        if (!e || res.signal > e.signal) map.set(key, res);
      }
    } catch (e) {
      firstError ??= e;
    }
  }
  if (!answered) throw firstError ?? new Error(tr('repeater.noWiFiRadioAvailable', 'No Wi-Fi radio available to scan'));
  return [...map.values()].sort((a, b) => b.signal - a.signal);
}

/**
 * Join `n` as a client. Applied with a rollback window: on most radios the
 * access point follows the uplink's channel, so a wrong password or a network
 * out of range can take this router's own Wi-Fi down. If the user cannot
 * confirm, the router restores the previous settings by itself.
 */
export async function joinNetwork(n: ScanResult, key: string): Promise<{ warning: string }> {
  if (n.unsupported) throw new Error(n.unsupported);
  if (!isSsidValid(n.ssid)) throw new Error(n.hidden ? 'Enter the name of the hidden network.' : 'Wi-Fi name must be 1–32 bytes.');
  const bad = n.locked ? keyProblem(n.encryption, key, '?', false) : '';
  if (bad) throw new Error(bad);

  // Same guard as the other Wi-Fi writers (C-28): never stack on, or revert, someone else's pending edits.
  const external = await findExternalUciChanges(['wireless', 'network', 'firewall']);
  const dirty = Object.keys(external);
  if (dirty.length) {
    throw new Error(tr('repeater.pendingUncommittedChangesExistOutside', 'Pending uncommitted changes exist outside Flux ({v}). Review or revert them in LuCI before joining a network.', { v: dirty.join(', ') }));
  }
  try {
    await stageAndApplyJoin(n, key);
  } catch (e) {
    for (const c of ['wireless', 'network', 'firewall']) await uciRevert(c).catch(() => {});
    throw e;
  }
  // The rollback window is open now, so the caller MUST start the Keep/Revert prompt: a reload
  // failure is reported as a warning there instead of throwing past it (C-24).
  const warning = await execOk('/etc/init.d/firewall', ['reload']).then(
    () => '',
    (e: unknown) => `Joined, but the firewall did not reload (${e instanceof Error ? e.message : String(e)}). Clients may not reach the internet until it does.`
  );
  return { warning };
}

/** Behind every wired uplink (Two internet lines uses 10 and 20). */
const WWAN_METRIC = '100';

async function stageAndApplyJoin(n: ScanResult, key: string): Promise<void> {

  const net = await getUciConfig('network');
  // The metric: with a cable in the WAN port as well, the cable carries the internet (netifd's default is 0).
  if (!net.wwan) await uciAdd('network', 'interface', 'wwan', { proto: 'dhcp', metric: WWAN_METRIC });
  else if (!net.wwan.metric) await uciSet('network', 'wwan', { metric: WWAN_METRIC });

  // Reuse only the uplink client on `wwan` (C-25): any other station (e.g. a mesh backhaul) is not ours.
  const wv = await getUciConfig('wireless');
  let staId: string | null = null;
  for (const [id, s] of Object.entries(wv)) {
    if (s['.type'] === 'wifi-iface' && s.mode === 'sta' && s.network === 'wwan') { staId = id; break; }
  }
  const cfg = {
    disabled: '0',
    device: n.radio,
    mode: 'sta',
    network: 'wwan',
    ssid: n.ssid,
    encryption: n.locked ? n.encryption : 'none',
    key: n.locked && n.encryption !== 'owe' ? key : ''
  };
  if (staId) {
    await uciSet('wireless', staId, cfg);
    await uciDelete('wireless', staId, 'bssid'); // a stale BSSID would lock onto the old network
  } else {
    // HW-55: a new station is on without disabled='0' (kept above: it turns an existing one back on).
    const { disabled: _on, ...newSta } = cfg;
    await uciAdd('wireless', 'wifi-iface', undefined, newSta);
  }

  // The uplink must sit in the masqueraded `wan` zone or nothing behind this
  // router can get out through it.
  await stageWanZone('wwan', true);
  await uciApplyRollback(120);
}

export interface CurrentUplink {
  ssid: string;
  up: boolean;
  ip: string;
  uptime?: number;
}

/** Current wwan STA uplink configured on this router, or null when none (EXT-01). */
export async function loadCurrentUplink(): Promise<CurrentUplink | null> {
  const [wv, st] = await Promise.all([
    getUciConfig('wireless').catch(() => ({} as Record<string, UciSection>)),
    callChecked(InterfaceStatus, 'network.interface.wwan', 'status', {}, { retries: 0 }).catch(() => null)
  ]);
  const sta = Object.values(wv).find((s) => s?.['.type'] === 'wifi-iface' && s.mode === 'sta' && s.network === 'wwan' && s.disabled !== '1');
  const ssid = typeof sta?.ssid === 'string' ? sta.ssid : '';
  if (!ssid) return null;
  const ip = st?.['ipv4-address']?.[0]?.address ?? '';
  const uptime = typeof st?.uptime === 'number' ? st.uptime : undefined;
  return { ssid, up: Boolean(st?.up && ip), ip, ...(uptime !== undefined ? { uptime } : {}) };
}

/**
 * Did the uplink really come up? Polls the `wwan` interface for an address (C-26): a wrong password
 * leaves the interface down, and "Connected" must not be shown for that. When `prevUptime` is given
 * (re-joining over an active uplink, EXT-02), ignore the pre-apply session until it drops or resets. Joining the same
 * network with the same password changes nothing, so it never drops: still up at the end means connected.
 */
export async function waitForUplink(timeoutMs = 45_000, intervalMs = 2_000, prevUptime?: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let sawReset = prevUptime === undefined;
  let upNow = false;
  if (!sawReset) await new Promise((r) => setTimeout(r, Math.min(4_000, timeoutMs / 4)));
  for (;;) {
    try {
      const st = await callChecked(InterfaceStatus, 'network.interface.wwan', 'status', {}, { retries: 0 });
      const up = Boolean(st.up && st['ipv4-address'].length);
      upNow = up;
      if (!up) {
        sawReset = true;
      } else if (sawReset || (typeof st.uptime === 'number' && prevUptime !== undefined && st.uptime < prevUptime)) {
        return true;
      }
    } catch {
      sawReset = true; /* the router may be mid-reload; treat as dropped */
    }
    if (Date.now() + intervalMs > deadline) return upNow && !sawReset;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** The LAN (or another network here) that uses the same addresses as the joined network, '' when none. */
async function sameRangeAs(): Promise<string> {
  const dump = await callChecked(InterfaceDump, 'network.interface', 'dump', {}, { retries: 0 }).catch(() => null);
  const nets = dump ? networksOf({}, dump).filter((n) => n.name !== 'loopback') : [];
  const up = nets.find((n) => n.name === 'wwan');
  const own = up && nets.find((n) => n.name !== 'wwan' && !n.name.startsWith('wan') && (inNet(n.ip, up) || inNet(up.ip, n)));
  return own ? `${own.ip}/${own.prefix}` : '';
}

/** After a join: is the uplink there, and what must the user know before Keep? */
export async function checkJoin(warning: string, timeoutMs?: number, prevUptime?: number): Promise<{ up: boolean; warnings: string[] }> {
  const up = await waitForUplink(timeoutMs, 2_000, prevUptime);
  const warnings = warning ? [warning] : [];
  if (!up) {
    warnings.push(tr('extend.notConnected', 'The router has not got an address from that network yet. The password may be wrong. Choose Revert to restore the previous settings.'));
    return { up, warnings };
  }
  const range = await sameRangeAs();
  if (range) {
    warnings.push(tr('extend.sameRange', 'That network uses the same addresses as this router ({range}), so there is no internet through it. Choose Revert, give this router another address under LAN, then join again.', { range }));
  }
  return { up, warnings };
}
