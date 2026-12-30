// Per-device bandwidth limiting via native OpenWrt fw4 include (/usr/share/flux/fw-include.sh ->
// /usr/libexec/flux/fw-rules.uc building `table inet flux`) and /etc/config/flux (`config bw_limit`
// sections) on the router that forwards the device's traffic (lib/controlPlacement.ts).
// Requires no extra packages; survives reboots, firewall reloads, and firmware updates (U-TD7bw).
import { tr } from './i18n';
import { defaultUbusClient, firewallApply, type UbusClient } from './ubus';
import { applyWithVerifiedConfirm } from './confirm';
import { getUciConfig, noUci, readFileText, type UciSection } from './schemas';
import { errorText } from './errors';
import { execOk } from './exec';
import { isIpv4, isMac } from './validate';

export const FLUX_FW_INCLUDE_SECTION = 'flux_fw';
export const FLUX_FW_INCLUDE_PATH = '/usr/share/flux/fw-include.sh';
/** Legacy path removed in U-TD7bw (kept exported only for migration/cleanup references). */
/** Written by fw-rules.uc --apply when nft rejects the rules; removed after a good run. */
export const FW_RULES_ERR_PATH = '/tmp/flux-fw-rules.err';
/** How long the router waits for the confirmation of a change before it restores the old settings (s). */
const ROLLBACK_S = 90;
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

export function validateBandwidthRate(
  raw: unknown,
  label: string
): { ok: true; value: number | null } | { ok: false; error: string } {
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

/** True when firewall.flux_fw already points to Flux's fw4 include script and is enabled. */
export function hasFluxFwInclude(fwVals: Record<string, UciSection>): boolean {
  const s = fwVals[FLUX_FW_INCLUDE_SECTION];
  return (
    s?.['.type'] === 'include' &&
    text(s.type) === 'script' &&
    text(s.path) === FLUX_FW_INCLUDE_PATH &&
    text(s.fw4_compatible) !== '0' &&
    text(s.enabled) !== '0'
  );
}

/** Stages Flux's fw4 include when it is not registered: without it `table inet flux` is never built. */
export async function stageFluxFwInclude(fwVals: Record<string, UciSection>, client: UbusClient): Promise<void> {
  if (!hasFluxFwInclude(fwVals)) {
    const incValues = {
      type: 'script',
      path: FLUX_FW_INCLUDE_PATH,
      fw4_compatible: '1',
      enabled: '1'
    };
    if (fwVals[FLUX_FW_INCLUDE_SECTION]) {
      await client.uciSet('firewall', FLUX_FW_INCLUDE_SECTION, incValues);
    } else {
      await client.uciAdd('firewall', 'include', FLUX_FW_INCLUDE_SECTION, incValues);
    }
  }
}

/** fw4 only logs a failing include; fw-rules.uc leaves its reason in a file (absent after a good run). */
async function checkFluxRulesLoaded(client: UbusClient): Promise<void> {
  const why = await readFileText(FW_RULES_ERR_PATH, client, { retries: 0 }).catch(() => '');
  if (why.trim()) {
    throw new Error(
      tr('bandwidth.rulesRejected', 'Saved, but the router could not load the Flux rules: {v}', { v: why.trim() })
    );
  }
}

/**
 * Applies a Block / Pause / Schedule staged in /etc/config/firewall. fw4's own rule only stops new connections;
 * the include cuts the open ones too (HW-75), so it has to be registered and its rules have to load.
 */
export async function applyDeviceCut(client: UbusClient): Promise<void> {
  await stageFluxFwInclude(await getUciConfig('firewall', client), client);
  await firewallApply(false, 120, client);
  await checkFluxRulesLoaded(client);
}

export async function ensureFirewallIncludeAndReload(
  fwVals: Record<string, UciSection>,
  client: UbusClient
): Promise<void> {
  await stageFluxFwInclude(fwVals, client);
  // fw4 does not watch /etc/config/flux: reload it as soon as the change is on the router, so a person's pause
  // works at once and not only after the change was verified and kept (about 7 s, HW-75).
  const reload = () => execOk('/etc/init.d/firewall', ['reload'], {}, client);
  let reloadError: unknown = null;
  try {
    await applyWithVerifiedConfirm({
      client,
      configs: ['flux', 'firewall'],
      timeout: ROLLBACK_S,
      beforeVerify: async () => {
        await reload().catch((e: unknown) => (reloadError = e));
      }
    });
  } catch (e) {
    // Not kept: the old settings are back, or come back when the router's own timer ends. The rules follow them.
    await reload().catch(() => {});
    const later = setTimeout(() => void reload().catch(() => {}), (ROLLBACK_S + 5) * 1000);
    if (typeof later === 'object') (later as { unref?: () => void }).unref?.(); // Node (tests): do not wait for it
    throw e;
  }
  if (reloadError) {
    throw Object.assign(
      new Error(
        tr('bandwidth.limitSavedButTheFirewall', 'Limit saved, but the firewall service did not reload: {v}', {
          v: errorText(reloadError, '')
        })
      ),
      { cause: reloadError }
    );
  }
  await checkFluxRulesLoaded(client);
}

/** After a change to a bedtime or schedule. Loaded when needed: the crontab code is not part of the start-up bundle. */
export async function updateScheduleWatch(client: UbusClient): Promise<void> {
  const { syncScheduleWatch } = await import('./scheduleWatch');
  await syncScheduleWatch(client);
}

async function applyBandwidthFirewall(fwVals: Record<string, UciSection>, client: UbusClient): Promise<void> {
  return ensureFirewallIncludeAndReload(fwVals, client);
}

export async function saveBandwidthLimit(
  opts: {
    mac: string;
    ip: string;
    name: string;
    enabled: boolean;
    downMbps: number | null;
    upMbps: number | null;
  },
  client: UbusClient = defaultUbusClient
): Promise<void> {
  const mac = opts.mac.trim().toUpperCase();
  if (!isMac(mac)) throw new Error(tr('bandwidth.invalidDeviceMacAddress', 'Invalid device MAC address.'));
  const ip = opts.ip.trim();
  if (opts.enabled && opts.downMbps != null && opts.downMbps > 0 && !isIpv4(ip)) {
    throw new Error(
      tr(
        'bandwidth.downloadLimitRequiresAKnown',
        'Download limit requires a known or Static IPv4 address for this device.'
      )
    );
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

  const fwVals = await getUciConfig('firewall', client).catch(noUci);
  await applyBandwidthFirewall(fwVals, client);
}

export async function removeBandwidthLimit(mac: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const normMac = mac.trim().toUpperCase();
  if (!isMac(normMac)) throw new Error(tr('bandwidth.invalidDeviceMacAddress', 'Invalid device MAC address.'));
  const [state, fwVals] = await Promise.all([
    loadBandwidthState(client),
    getUciConfig('firewall', client).catch(noUci)
  ]);
  const existing = state.limits[normMac];
  if (existing) {
    await client.uciDelete('flux', existing.id);
    await applyBandwidthFirewall(fwVals, client);
  } else {
    try {
      await execOk('/etc/init.d/firewall', ['reload'], {}, client);
    } catch (e) {
      throw Object.assign(
        new Error(
          tr('bandwidth.limitSavedButTheFirewall', 'Limit saved, but the firewall service did not reload: {v}', {
            v: (e as Error).message
          })
        ),
        { cause: e }
      );
    }
  }
}
