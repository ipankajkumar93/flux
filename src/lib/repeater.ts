// Extend Wi-Fi: scan for upstream networks and join one as a client ("routed
// client"): the router connects to that Wi-Fi on a `wwan` network (DHCP) and
// shares it with everything behind it through NAT, exactly like a wired WAN.
import { call, uciGet, uciSet, uciAdd, uciDelete, uciApplyRollback } from './ubus';
import { loadWireless, keyProblem } from './wireless';
import { wirelessStatus } from './net';
import { stageWanZone } from './firewall';

export interface ScanResult {
  ssid: string;
  signal: number;
  locked: boolean;
  bssid: string;
  radio: string;       // wifi-device that heard it (the one that must join it)
  bandLabel: string;
  encryption: string;  // uci encryption value matching what the network announces
}

function dbmToBars(dbm: number): number {
  if (dbm >= -55) return 4;
  if (dbm >= -66) return 3;
  if (dbm >= -77) return 2;
  return dbm ? 1 : 0;
}

/** Map iwinfo's scan `encryption` object to the uci value a client needs. */
function uciEncryption(e: any): string {
  if (!e?.enabled) return 'none';
  const auth: string[] = (Array.isArray(e.authentication) ? e.authentication : []).map((a: unknown) => String(a).toLowerCase());
  const sae = auth.includes('sae'), psk = auth.includes('psk');
  if (sae && psk) return 'sae-mixed';
  if (sae) return 'sae';
  return 'psk2';
}

/** Scan on every radio, so a 5 GHz-only network is found and later joined on the 5 GHz radio. */
export async function scan(): Promise<ScanResult[]> {
  const radios = await loadWireless();
  const st = await wirelessStatus().catch(() => ({} as Record<string, any>));
  const map = new Map<string, ScanResult>();
  let answered = 0;
  let firstError: unknown = null;
  for (const radio of radios) {
    // iwinfo scans through a live interface name when the radio has one.
    const ifname = (st?.[radio.id]?.interfaces ?? []).map((i: any) => i?.ifname).find(Boolean);
    try {
      const r = await call<any>('iwinfo', 'scan', { device: ifname || radio.id });
      answered++;
      for (const x of r?.results ?? []) {
        const ssid = x.ssid || '(hidden)';
        const res: ScanResult = {
          ssid, signal: dbmToBars(x.signal ?? 0), locked: !!x?.encryption?.enabled, bssid: x.bssid || '',
          radio: radio.id, bandLabel: radio.bandLabel, encryption: uciEncryption(x.encryption)
        };
        const e = map.get(ssid);
        if (!e || res.signal > e.signal) map.set(ssid, res);
      }
    } catch (e) {
      firstError ??= e;
    }
  }
  if (!answered) throw firstError ?? new Error('No Wi-Fi radio available to scan');
  return [...map.values()].sort((a, b) => b.signal - a.signal);
}

/**
 * Join `n` as a client. Applied with a rollback window: on most radios the
 * access point follows the uplink's channel, so a wrong password or a network
 * out of range can take this router's own Wi-Fi down. If the user cannot
 * confirm, the router restores the previous settings by itself.
 */
export async function joinNetwork(n: ScanResult, key: string): Promise<{ warning: string }> {
  const bad = n.locked ? keyProblem(n.encryption, key, '?', false) : '';
  if (bad) throw new Error(bad);

  const net = ((await uciGet('network')) as any)?.values ?? {};
  if (!net.wwan) await uciAdd('network', 'interface', 'wwan', { proto: 'dhcp' });

  // Reuse only the uplink client on `wwan` (C-25): any other station (e.g. a mesh backhaul) is not ours.
  const wv = ((await uciGet('wireless')) as { values?: Record<string, Record<string, unknown>> })?.values ?? {};
  let staId: string | null = null;
  for (const [id, s] of Object.entries(wv)) {
    if (s?.['.type'] === 'wifi-iface' && s.mode === 'sta' && s.network === 'wwan') { staId = id; break; }
  }
  const cfg = {
    disabled: '0',
    device: n.radio,
    mode: 'sta',
    network: 'wwan',
    ssid: n.ssid,
    encryption: n.locked ? n.encryption : 'none',
    key: n.locked ? key : ''
  };
  if (staId) {
    await uciSet('wireless', staId, cfg);
    await uciDelete('wireless', staId, 'bssid'); // a stale BSSID would lock onto the old network
  } else {
    await uciAdd('wireless', 'wifi-iface', undefined, cfg);
  }

  // The uplink must sit in the masqueraded `wan` zone or nothing behind this
  // router can get out through it.
  await stageWanZone('wwan', true);
  await uciApplyRollback(120);
  // The rollback window is open now, so the caller MUST start the Keep/Revert prompt: a reload
  // failure is reported as a warning there instead of throwing past it (C-24).
  const warning = await call('file', 'exec', { command: '/etc/init.d/firewall', params: ['reload'] }).then(
    () => '',
    (e: unknown) => `Joined, but the firewall did not reload (${e instanceof Error ? e.message : String(e)}). Clients may not reach the internet until it does.`
  );
  return { warning };
}
