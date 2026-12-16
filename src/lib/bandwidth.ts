// Per-device bandwidth limiting via native OpenWrt fw4 (/etc/nftables.d/flux-bw.nft)
// and /etc/config/flux (`config bw_limit` sections) on the router that forwards the device's
// traffic (lib/controlPlacement.ts). Requires no extra packages.
import { tr } from './i18n';
import { defaultUbusClient, firewallApply, type UbusClient } from './ubus';
import { getUciConfig, noUci } from './schemas';
import { execOk } from './exec';
import { isIpv4, isMac } from './validate';

export const BANDWIDTH_NFT_PATH = '/etc/nftables.d/flux-bw.nft';

export interface BandwidthLimit {
  id: string;
  mac: string;
  ip: string;
  name: string;
  enabled: boolean;
  downMbps: number | null;
  upMbps: number | null;
}

export interface BandwidthState {
  limits: Record<string, BandwidthLimit>;
  flowOffloading: boolean;
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

function parseMbps(v: unknown): number | null {
  const s = text(v).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null;
}

export function bandwidthSectionId(mac: string): string {
  const hex = mac.replace(/[^a-fA-F0-9]/g, '').toLowerCase();
  return `bw_${hex}`;
}

export function validateBandwidthRate(raw: unknown, label: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: true, value: null };
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0.1 || n > 10_000) {
    return { ok: false, error: `${label} limit must be between 0.1 and 10000 Mbps (or blank for no limit).` };
  }
  return { ok: true, value: Math.round(n * 10) / 10 };
}

/** Convert Mbps to nftables kbytes/second + 100ms burst window (min 16 kbytes). */
export function mbpsToNftLimit(mbps: number): { kbytesPerSec: number; burstKbytes: number } {
  const kbytesPerSec = Math.max(1, Math.round(mbps * 125));
  const burstKbytes = Math.max(16, Math.round(kbytesPerSec * 0.1));
  return { kbytesPerSec, burstKbytes };
}

/** Generate valid inet/fw4 rules included inside `table inet fw4` from /etc/nftables.d/*.nft. */
export function renderBandwidthNft(limits: BandwidthLimit[]): string {
  const rules: string[] = [];
  const sorted = [...limits].sort((a, b) => a.mac.localeCompare(b.mac));

  for (const r of sorted) {
    if (!r.enabled) continue;
    const macLower = r.mac.trim().toLowerCase();
    if (!isMac(macLower)) continue;

    if (r.downMbps != null && r.downMbps > 0 && isIpv4(r.ip)) {
      const { kbytesPerSec, burstKbytes } = mbpsToNftLimit(r.downMbps);
      rules.push(`\tip daddr ${r.ip.trim()} limit rate over ${kbytesPerSec} kbytes/second burst ${burstKbytes} kbytes drop`);
    }
    if (r.upMbps != null && r.upMbps > 0) {
      const { kbytesPerSec, burstKbytes } = mbpsToNftLimit(r.upMbps);
      rules.push(`\tether saddr ${macLower} limit rate over ${kbytesPerSec} kbytes/second burst ${burstKbytes} kbytes drop`);
    }
  }

  if (!rules.length) {
    return '# Managed by Flux — no active per-device bandwidth limits.\n';
  }
  return [
    '# Managed by Flux — per-device bandwidth limits. Do not edit manually.',
    'chain flux_bw_forward {',
    '\ttype filter hook forward priority 1; policy accept;',
    ...rules,
    '}',
    ''
  ].join('\n');
}

export async function loadBandwidthState(client: UbusClient = defaultUbusClient): Promise<BandwidthState> {
  const [fluxVals, fwVals] = await Promise.all([
    getUciConfig('flux', client).catch(noUci),
    getUciConfig('firewall', client).catch(noUci)
  ]);

  const limits: Record<string, BandwidthLimit> = {};
  for (const [id, s] of Object.entries(fluxVals)) {
    if (s?.['.type'] !== 'bw_limit') continue;
    const mac = text(s.mac).trim().toUpperCase();
    if (!isMac(mac)) continue;
    limits[mac] = {
      id,
      mac,
      ip: text(s.ip).trim(),
      name: text(s.name).trim(),
      enabled: text(s.enabled) !== '0',
      downMbps: parseMbps(s.down_mbps),
      upMbps: parseMbps(s.up_mbps)
    };
  }

  let flowOffloading = false;
  for (const s of Object.values(fwVals)) {
    if (s?.['.type'] !== 'defaults') continue;
    if (text(s.flow_offloading) === '1' || text(s.flow_offloading_hw) === '1') {
      flowOffloading = true;
    }
  }

  return { limits, flowOffloading };
}

async function syncNftAndFirewall(
  nextLimits: Record<string, BandwidthLimit>, hasUciChange: boolean, client: UbusClient
): Promise<void> {
  const nftData = renderBandwidthNft(Object.values(nextLimits));
  // The .nft file is written only after the UCI apply is confirmed: written first, it stayed active
  // after a rolled-back change (C-66). firewallApply reloads the firewall once; reload again after
  // the file is in place so fw4 picks it up.
  if (hasUciChange) await firewallApply(false, 120, client);
  await client.call('file', 'write', { path: BANDWIDTH_NFT_PATH, data: nftData });
  try {
    await execOk('/etc/init.d/firewall', ['reload'], {}, client);
  } catch (e) {
    throw Object.assign(new Error(tr('bandwidth.limitSavedButTheFirewall', 'Limit saved, but the firewall service did not reload: {v}', { v: (e as Error).message })), { cause: e });
  }
}

export async function saveBandwidthLimit(opts: {
  mac: string;
  ip: string;
  name: string;
  enabled: boolean;
  downMbps: number | null;
  upMbps: number | null;
}, client: UbusClient = defaultUbusClient): Promise<void> {
  const mac = opts.mac.trim().toUpperCase();
  if (!isMac(mac)) throw new Error(tr('bandwidth.invalidDeviceMacAddress', 'Invalid device MAC address.'));
  const ip = opts.ip.trim();
  if (opts.enabled && opts.downMbps != null && opts.downMbps > 0 && !isIpv4(ip)) {
    throw new Error(tr('bandwidth.downloadLimitRequiresAKnown', 'Download limit requires a known or Static IPv4 address for this device.'));
  }

  const state = await loadBandwidthState(client);
  const existing = state.limits[mac];
  const sectionId = existing?.id || bandwidthSectionId(mac);
  const cleanName = opts.name.trim().slice(0, 64);

  const values: Record<string, unknown> = {
    mac,
    ip: isIpv4(ip) ? ip : '',
    name: cleanName,
    enabled: opts.enabled ? '1' : '0',
    down_mbps: opts.downMbps != null && opts.downMbps > 0 ? String(opts.downMbps) : '',
    up_mbps: opts.upMbps != null && opts.upMbps > 0 ? String(opts.upMbps) : ''
  };

  if (existing) {
    await client.uciSet('flux', sectionId, values);
  } else {
    await client.uciAdd('flux', 'bw_limit', sectionId, values);
  }

  const nextLimits: Record<string, BandwidthLimit> = {
    ...state.limits,
    [mac]: {
      id: sectionId,
      mac,
      ip: isIpv4(ip) ? ip : '',
      name: cleanName,
      enabled: opts.enabled,
      downMbps: opts.downMbps,
      upMbps: opts.upMbps
    }
  };
  await syncNftAndFirewall(nextLimits, true, client);
}

export async function removeBandwidthLimit(mac: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const normMac = mac.trim().toUpperCase();
  if (!isMac(normMac)) throw new Error(tr('bandwidth.invalidDeviceMacAddress', 'Invalid device MAC address.'));
  const state = await loadBandwidthState(client);
  const existing = state.limits[normMac];
  if (existing) {
    await client.uciDelete('flux', existing.id);
    delete state.limits[normMac];
  }
  await syncNftAndFirewall(state.limits, Boolean(existing), client);
}
