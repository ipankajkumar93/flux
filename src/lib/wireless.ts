// Wireless config read/write via uci + iwinfo freqlist/countrylist.
import { stageRoamCodes } from './roamCode';
import { isMainWifi } from './wifiOwner';
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { wirelessStatus } from './net';
import { createApReviver } from './apRevive';
import { TIMEOUT_MS } from './defaults';
import {
  IwinfoCountrylist,
  IwinfoFreqlist,
  IwinfoHtmodes,
  IwinfoHwmodes,
  IwinfoInfo,
  MonitorCapabilities,
  DeviceStatusMap,
  IwinfoTxpowerList,
  callChecked,
  getUciConfig,
  type UciSection,
  type WirelessRadio
} from './schemas';
import { isSsidValid, passwordProblem, inspectPassword } from './validate';

export type WBand = '5' | '24' | '6' | '?';
export type WifiMode = 'Legacy' | 'N' | 'AC' | 'AX' | 'BE';

export interface ChannelOption {
  channel: string;
  mhz: number | null;
}

export interface TxPowerOption {
  dbm: number;
  mw: number;
  active: boolean;
}

export interface WifiSsid {
  ifaceId: string;
  ifname?: string | undefined;
  mode: string;
  network: string;
  ssid: string;
  encryption: string;
  key: string;
  disabled: boolean;
  hidden: boolean;
  roaming: boolean;
  wmm: boolean;
  isolate: boolean;
  macfilter: '' | 'allow' | 'deny';
  maclist: string[];
}

export interface WifiRadio {
  id: string;        // wifi-device section (e.g. radio0)
  band: WBand;
  bandLabel: string;
  disabled: boolean;
  channel: string;
  htmode: string;
  country: string;
  txpower: string;
  legalChannels: ChannelOption[];
  supportedHwmodes: string[];
  supportedHtmodes: string[];
  txpowerOptions: TxPowerOption[];
  activeTxPower: number | null;
  /** htmode the radio runs right now (iwinfo); empty when unknown (radio down / not read). */
  activeHtmode?: string;
  /** htmode as saved in UCI when loaded (the edited copy is `htmode`). */
  savedHtmode?: string;
  /** Channel the radio runs right now; 0 when unknown (radio off, or starting). */
  activeChannel?: number;
  /** Channel as saved in UCI when loaded (the edited copy is `channel`). */
  savedChannel?: string;
  /** The radio's kernel name, e.g. phy0; '' when unknown. */
  phy?: string;
  /** Networks this radio can run at once (loadApLimits); missing when the router does not say. */
  apLimit?: number;
  ssids: WifiSsid[];
  /** Wi-Fi client (sta) uplinks on this radio, e.g. the Gateway's internet over Wi-Fi. Any change
   *  that reloads this radio briefly drops them (verified on hardware: the WAN reconnects). */
  uplinks: string[];
  // Backwards-compatible primary AP fields (mirrors ssids[0])
  ifaceId: string;
  ssid: string;
  encryption: string;
  key: string;
  hidden: boolean;
  roaming: boolean;
  wmm: boolean;
  isolate: boolean;
}

const BAND_LABEL: Record<WBand, string> = { '5': '5 GHz', '24': '2.4 GHz', '6': '6 GHz', '?': 'Wi-Fi' };
const truthy = (v: unknown) => v === '1' || v === 1 || v === true;

function toArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

function normBand(dev: Record<string, unknown>, statusCfg?: Record<string, unknown>): WBand {
  const b = String(statusCfg?.band ?? dev.band ?? '').toLowerCase();
  if (b.includes('6')) return '6';
  if (b.includes('5')) return '5';
  if (b.includes('2')) return '24';
  const hw = String(dev.hwmode ?? '').toLowerCase();
  if (hw.includes('a')) return '5';
  if (hw.includes('g') || hw.includes('b')) return '24';
  const ch = parseInt(String(statusCfg?.channel ?? dev.channel ?? '0'), 10);
  if (ch >= 36) return '5';
  if (ch > 0) return '24';
  return '?';
}

const BAND_ORDER: Record<WBand, number> = { '24': 0, '5': 1, '6': 2, '?': 3 };

function guessChannelMhz(band: WBand, channel: string): number | null {
  const ch = Number(channel);
  if (!Number.isInteger(ch) || ch <= 0) return null;
  if (band === '24' || (band === '?' && ch <= 14)) return ch === 14 ? 2484 : 2407 + ch * 5;
  if (band === '6') return 5950 + ch * 5;
  if (ch >= 32 && ch <= 177) return 5000 + ch * 5;
  return null;
}

async function fetchFreqlist(ifnameOrDev: string, client: UbusClient = defaultUbusClient): Promise<ChannelOption[]> {
  try {
    // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","iwinfo","freqlist",{"device":"phy0-ap0"}]}'
    const r = await callChecked(IwinfoFreqlist, 'iwinfo', 'freqlist', { device: ifnameOrDev }, { retries: 0 }, client);
    const byChannel = new Map<string, ChannelOption>();
    for (const f of r.results) {
      if (f.restricted) continue;
      if (f.channel == null) continue;
      const channel = String(f.channel);
      const mhz = f.mhz != null && f.mhz > 0 ? Math.round(f.mhz) : null;
      const prev = byChannel.get(channel);
      if (!prev || (!prev.mhz && mhz)) byChannel.set(channel, { channel, mhz });
    }
    return [...byChannel.values()];
  } catch {
    return [];
  }
}

export function parseTxpowerList(results: unknown): TxPowerOption[] {
  if (!Array.isArray(results)) return [];
  const byDbm = new Map<number, TxPowerOption>();
  for (const row of results) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const dbm = Number(r.dbm);
    const mwRaw = Number(r.mw);
    // Filter out invalid / libiwinfo 255 dBm driver fallback sentinel values.
    if (!Number.isInteger(dbm) || dbm < 0 || dbm > 30) continue;
    const mw = Number.isFinite(mwRaw) && mwRaw >= 0 && mwRaw < 10_000 ? Math.round(mwRaw) : Math.round(Math.pow(10, dbm / 10));
    const active = Boolean(r.active);
    const prev = byDbm.get(dbm);
    if (!prev || active) byDbm.set(dbm, { dbm, mw, active: active || Boolean(prev?.active) });
  }
  return [...byDbm.values()].sort((a, b) => a.dbm - b.dbm);
}

async function fetchRadioCaps(ifnameOrDev: string, client: UbusClient = defaultUbusClient): Promise<{ options: TxPowerOption[]; activeDbm: number | null; hwmodes: string[]; htmodes: string[]; activeHtmode: string; activeChannel: number; phy: string }> {
  const [listRes, infoRes, htRes, hwRes] = await Promise.all([
    callChecked(IwinfoTxpowerList, 'iwinfo', 'txpowerlist', { device: ifnameOrDev }, { retries: 0 }, client).catch(() => null),
    callChecked(IwinfoInfo, 'iwinfo', 'info', { device: ifnameOrDev }, { retries: 0 }, client).catch(() => null),
    callChecked(IwinfoHtmodes, 'iwinfo', 'htmodes', { device: ifnameOrDev }, { retries: 0 }, client).catch(() => null),
    callChecked(IwinfoHwmodes, 'iwinfo', 'hwmodes', { device: ifnameOrDev }, { retries: 0 }, client).catch(() => null)
  ]);
  const options = parseTxpowerList(listRes?.results);
  const activeFromList = options.find((o) => o.active)?.dbm ?? null;
  const infoDbm = infoRes?.txpower;
  const validInfo = infoDbm != null && Number.isInteger(infoDbm) && infoDbm >= 0 && infoDbm <= 30 ? infoDbm : null;
  const rawHw = infoRes?.hwmodes.length ? infoRes.hwmodes : (hwRes?.hwmodes ?? []);
  const hwmodes = rawHw.map((m) => m.toLowerCase()).filter(Boolean);
  const rawHt = infoRes?.htmodes.length ? infoRes.htmodes : (htRes?.htmodes ?? []);
  const htmodes = rawHt.filter((m) => m && m !== 'NOHT');
  const activeHtmode = /^(HT|VHT|HE|EHT)\d+$/.test(infoRes?.htmode ?? '') ? String(infoRes?.htmode) : '';
  return { options, activeDbm: activeFromList ?? validInfo, hwmodes, htmodes, activeHtmode, activeChannel: infoRes?.channel ?? 0, phy: infoRes?.phy ?? '' };
}

export function txpowerRangeHint(radio: Pick<WifiRadio, 'txpowerOptions' | 'activeTxPower'>): string {
  if (radio.txpowerOptions.length) {
    const min = radio.txpowerOptions[0]!.dbm; // length checked above
    const max = radio.txpowerOptions[radio.txpowerOptions.length - 1]!.dbm;
    const activeNote = radio.activeTxPower != null ? ` · active: ${radio.activeTxPower} dBm` : '';
    return `Allowed by driver & region: ${min}–${max} dBm${activeNote}. Auto uses the maximum.`;
  }
  const activeNote = radio.activeTxPower != null ? ` (currently ${radio.activeTxPower} dBm)` : '';
  return `0–30 dBm (blank = Auto, the regulatory maximum${activeNote}). Common steps: 10 dBm (low), 15 dBm (medium), 20 dBm (high).`;
}

/** Countries the radio accepts; `device` is a radio or Wi-Fi interface name. With no radio, the built-in short list. */
export async function loadCountryList(device: string, client: UbusClient = defaultUbusClient): Promise<{ code: string; name: string }[]> {
  if (device) {
    try {
      // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","iwinfo","countrylist",{"device":"radio0"}]}'
      const r = await callChecked(IwinfoCountrylist, 'iwinfo', 'countrylist', { device }, { retries: 0 }, client);
      const list = r.results.flatMap((c) => (c.iso3166 && c.country ? [{ code: c.iso3166, name: c.country }] : []));
      if (list.length) return list;
    } catch { /* fallback below */ }
  }
  return [
    { code: 'US', name: 'United States' },
    { code: 'GB', name: 'United Kingdom' },
    { code: 'DE', name: 'Germany' },
    { code: 'FR', name: 'France' },
    { code: 'IN', name: 'India' },
    { code: 'SG', name: 'Singapore' },
    { code: 'JP', name: 'Japan' },
    { code: 'AU', name: 'Australia' },
    { code: 'CA', name: 'Canada' }
  ];
}

export async function loadWireless(client: UbusClient = defaultUbusClient): Promise<WifiRadio[]> {
  const [r, wst] = await Promise.all([
    getUciConfig('wireless', client),
    wirelessStatus(client).catch(() => ({}) as Record<string, WirelessRadio>)
  ]);
  type Named = UciSection & { __name: string };
  const devices: Named[] = [];
  const ifaces: Named[] = [];
  for (const [name, s] of Object.entries(r)) {
    if (s['.type'] === 'wifi-device') devices.push({ __name: name, ...s });
    else if (s['.type'] === 'wifi-iface') ifaces.push({ __name: name, ...s });
  }

  const list = await Promise.all(devices.map(async (dev) => {
    const runtimeIfs = wst[dev.__name]?.interfaces ?? [];
    const devIfaces = ifaces.filter((i) => i.device === dev.__name && (i.mode === 'ap' || !i.mode));
    const uplinks = ifaces
      .filter((i) => i.device === dev.__name && i.mode === 'sta' && !truthy(i.disabled))
      .map((i) => String(i.ssid ?? i.__name));
    const ssids: WifiSsid[] = devIfaces.map((ap) => {
      const rt = runtimeIfs.find((x) => x.section === ap.__name);
      return {
        ifaceId: ap.__name,
        ifname: rt?.ifname ? String(rt.ifname) : undefined,
        mode: String(ap.mode ?? 'ap'),
        network: String(ap.network ?? 'lan'),
        ssid: String(ap.ssid ?? ''),
        encryption: String(ap.encryption ?? 'none'),
        key: String(ap.key ?? ''),
        disabled: truthy(ap.disabled),
        hidden: truthy(ap.hidden),
        roaming: truthy(ap.ieee80211r),
        wmm: ap.wmm === undefined ? true : truthy(ap.wmm),
        isolate: truthy(ap.isolate),
        macfilter: (ap.macfilter === 'allow' || ap.macfilter === 'deny' ? ap.macfilter : '') as '' | 'allow' | 'deny',
        maclist: toArr(ap.maclist)
      };
    });

    const ap = ssids[0];
    const band = normBand(dev, wst[dev.__name]?.config);
    const liveIf = runtimeIfs.map((x) => x.ifname).find(Boolean);
    const targetDev = liveIf || dev.__name;
    const [legalChannels, caps] = await Promise.all([
      fetchFreqlist(targetDev, client),
      fetchRadioCaps(targetDev, client)
    ]);

    return {
      id: dev.__name,
      band,
      bandLabel: BAND_LABEL[band],
      disabled: truthy(dev.disabled),
      channel: String(dev.channel ?? 'auto'),
      htmode: String(dev.htmode ?? ''),
      country: String(dev.country ?? ''),
      txpower: String(dev.txpower ?? ''),
      legalChannels,
      supportedHwmodes: caps.hwmodes,
      supportedHtmodes: caps.htmodes,
      txpowerOptions: caps.options,
      activeTxPower: caps.activeDbm,
      activeHtmode: caps.activeHtmode,
      savedHtmode: String(dev.htmode ?? ''),
      activeChannel: liveIf && !truthy(dev.disabled) ? caps.activeChannel : 0,
      savedChannel: String(dev.channel ?? 'auto'),
      phy: caps.phy,
      ssids,
      uplinks,
      ifaceId: ap?.ifaceId ?? '',
      ssid: ap?.ssid ?? '',
      encryption: ap?.encryption ?? 'none',
      key: ap?.key ?? '',
      hidden: ap?.hidden ?? false,
      roaming: ap?.roaming ?? false,
      wmm: ap?.wmm ?? true,
      isolate: ap?.isolate ?? false
    };
  }));
  return list.sort((a, b) => BAND_ORDER[a.band] - BAND_ORDER[b.band]);
}

/** Networks each radio can run at once, by phy name. Empty when the router does not say. */
export async function loadApLimits(client: UbusClient = defaultUbusClient): Promise<Record<string, number>> {
  const caps = await callChecked(MonitorCapabilities, 'flux.monitor', 'capabilities', {}, { retries: 0 }, client).catch(() => null);
  return caps?.apLimits ?? {};
}

/** Why this radio cannot run `extra` more networks (the driver would leave one or all of them off), or ''. */
export function apLimitProblem(r: Pick<WifiRadio, 'bandLabel' | 'ssids' | 'apLimit'>, extra = 0): string {
  const on = r.ssids.filter((s) => !s.disabled).length + extra;
  return r.apLimit && on > r.apLimit
    ? tr('wireless.tooManyNetworks', '{band} can run {max} Wi-Fi networks at once. Turn off or delete one first.', { band: r.bandLabel, max: r.apLimit })
    : '';
}

/** Validate an SSID before staging any UCI writes. */
export function ssidProblem(s: WifiSsid, band: WBand, orig?: WifiSsid): string {
  if (!isSsidValid(s.ssid)) return `Wi-Fi name "${s.ssid || '(empty)'}" must be 1–32 bytes.`;
  const keyChanged = !orig || s.key !== orig.key || orig.encryption === 'none' || orig.encryption === 'owe';
  const bad = keyProblem(s.encryption, s.key, band, keyChanged);
  if (bad) return `${s.ssid}: ${bad}`;
  if (s.macfilter === 'allow' && !s.maclist.length) {
    return `${s.ssid}: Add at least one MAC address or turn MAC allow-filter off.`;
  }
  return '';
}

function validateSsidSection(s: WifiSsid, band: WBand, orig?: WifiSsid) {
  const err = ssidProblem(s, band, orig);
  if (err) throw new Error(err);
}

/** Run wireless UCI mutations atomically: revert partial staged edits if any step fails. */
async function runWirelessTx(fn: () => Promise<void>, client: UbusClient = defaultUbusClient): Promise<void> {
  // Never stage on top of (or revert) edits someone else left pending in LuCI/SSH (C-28). Checked
  // before the try so a refusal does not revert those foreign edits.
  const external = await client.findExternalUciChanges(['wireless']);
  if (Object.keys(external).length) {
    throw new Error(tr('wireless.pendingUncommittedWiFiChanges', 'Pending uncommitted Wi-Fi changes exist outside Flux. Review or revert them in LuCI before applying Wi-Fi settings.'));
  }
  try {
    await fn();
    await stageRoamCodes(client);
    await client.uciApplyRollback();
  } catch (e) {
    await client.uciRevert('wireless').catch(() => {});
    throw e;
  }
}

function bandEncryptionFor(band: WBand, encryption: string): string {
  if (band !== '6') return encryption;
  if (encryption === 'none' || encryption === 'owe') return 'owe';
  if (encryption !== 'sae') return 'sae';
  return encryption;
}

/** The 802.11r options Flux writes; "off" removes them all (HW-55 rule: the default is never written as '0'). */
export const FT_OPTION_KEYS = ['ieee80211r', 'mobility_domain', 'ft_over_ds', 'ft_psk_generate_local'] as const;

/** 802.11r options for encrypted Main LAN SSIDs ({} = off: remove FT_OPTION_KEYS). No roaming code: see roamCode.ts. */
/**
 * U-FT-KEYHOLDER (HIL roam test R1↔R2, 2026-12-24): never written. OpenWrt's netifd picks it per security type:
 * 1 for WPA2-PSK, 0 + shared R0KH/R1KH key holders (from mobility domain + key) for WPA3 / WPA2+WPA3 / Enterprise.
 * A written '1' on a WPA3 network breaks FT-SAE between routers (Invalid PMKID → full reconnect), so turning roaming
 * on removes an old '1'.
 */
export const FT_KEY_LOCAL = 'ft_psk_generate_local';

export function fastRoamingOptions(encryption: string, enable = true): Record<string, string> {
  if (enable && encryption !== 'none' && encryption !== 'owe') {
    return {
      ieee80211r: '1',
      ft_over_ds: '0'
    };
  }
  return {};
}

const sameList = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

function findWirelessConflicts(
  r: WifiRadio,
  origRadio: WifiRadio,
  fresh: Record<string, UciSection>,
  radioOnly: boolean
): string[] {
  const conflicts: string[] = [];
  const dev = fresh[r.id];
  if (!dev) return conflicts;
  const radioChecks: Array<['disabled' | 'channel' | 'htmode' | 'country' | 'txpower', string, string, string]> = [
    ['disabled', truthy(dev.disabled) ? '1' : '0', origRadio.disabled ? '1' : '0', truthy(dev.disabled) ? 'off' : 'on'],
    ['channel', String(dev.channel ?? 'auto').trim(), String(origRadio.channel).trim(), String(dev.channel ?? 'auto').trim()],
    ['htmode', String(dev.htmode ?? '').trim(), String(origRadio.htmode).trim(), String(dev.htmode ?? '').trim() || 'default'],
    ['country', String(dev.country ?? '').trim().toUpperCase(), String(origRadio.country).trim().toUpperCase(), String(dev.country ?? '').trim().toUpperCase() || 'driver default'],
    ['txpower', String(dev.txpower ?? '').trim(), String(origRadio.txpower).trim(), String(dev.txpower ?? '').trim() || 'auto']
  ];
  for (const [k, freshVal, origVal, shown] of radioChecks) {
    const edited = k === 'disabled' ? r.disabled !== origRadio.disabled : String(r[k]).trim().toUpperCase() !== origVal.toUpperCase();
    if (edited && freshVal !== origVal) conflicts.push(`${k} is now "${shown}"`);
  }
  if (radioOnly) return conflicts;
  for (const s of r.ssids) {
    if (!s.ifaceId) continue;
    const orig = origRadio.ssids.find((x) => x.ifaceId === s.ifaceId);
    if (!orig) continue;
    const sec = fresh[s.ifaceId];
    if (!sec || sec['.type'] !== 'wifi-iface') {
      conflicts.push(`Wi-Fi network "${orig.ssid || s.ifaceId}" was removed`);
      continue;
    }
    const label = orig.ssid || s.ifaceId;
    if (s.ssid !== orig.ssid && String(sec.ssid ?? '') !== orig.ssid) {
      conflicts.push(`Wi-Fi name is now "${String(sec.ssid ?? '')}"`);
    }
    if (s.encryption !== orig.encryption && String(sec.encryption ?? 'none') !== orig.encryption) {
      conflicts.push(`security on "${label}" is now "${String(sec.encryption ?? 'none')}"`);
    }
    const clearKey = s.encryption === 'none' || s.encryption === 'owe';
    if (!clearKey && s.key !== orig.key && String(sec.key ?? '') !== orig.key) {
      conflicts.push(`password on "${label}" was changed`);
    }
    for (const flag of ['disabled', 'hidden', 'isolate'] as const) {
      if (s[flag] !== orig[flag] && truthy(sec[flag]) !== orig[flag]) {
        conflicts.push(`${flag} on "${label}" is now ${truthy(sec[flag]) ? 'on' : 'off'}`);
      }
    }
    if (s.roaming !== orig.roaming && truthy(sec.ieee80211r) !== orig.roaming) {
      conflicts.push(`fast roaming on "${label}" is now ${truthy(sec.ieee80211r) ? 'on' : 'off'}`);
    }
    const freshFilter = sec.macfilter === 'allow' || sec.macfilter === 'deny' ? sec.macfilter : '';
    if (s.macfilter !== orig.macfilter && freshFilter !== orig.macfilter) {
      conflicts.push(`MAC filter on "${label}" is now "${freshFilter || 'off'}"`);
    }
    if (!sameList(s.maclist, orig.maclist) && !sameList(toArr(sec.maclist), orig.maclist)) {
      conflicts.push(`MAC list on "${label}" was changed`);
    }
  }
  return conflicts;
}

async function saveSsidSection(s: WifiSsid, orig: WifiSsid | undefined, client: UbusClient = defaultUbusClient) {
  const clearKey = s.encryption === 'none' || s.encryption === 'owe';
  // 802.11r options are written only when roaming (or open/encrypted) actually changed, so an SSID
  // the user didn't touch keeps its own values, e.g. a mobility_domain set in LuCI (C-29).
  const wasOpen = orig ? orig.encryption === 'none' || orig.encryption === 'owe' : undefined;
  const roamingChanged = !orig || orig.roaming !== s.roaming || wasOpen !== clearKey;
  const vals: Record<string, unknown> = {
    ...(roamingChanged ? fastRoamingOptions(s.encryption, s.roaming) : {})
  };
  if (!orig || s.ssid !== orig.ssid) vals.ssid = s.ssid;
  if (!orig || s.encryption !== orig.encryption) vals.encryption = s.encryption;
  // HW-27: no `wmm`: OpenWrt 25.12 (wifi/ap.uc) always runs WMM and ignores the option.
  // HW-55: on/off flags whose default is off: '1' when on; turned off = the option removed (the
  // default), never a written '0'; an SSID that was already off is left as it is.
  const offFlags: ('disabled' | 'hidden' | 'isolate')[] = [];
  for (const k of ['disabled', 'hidden', 'isolate'] as const) {
    if (s[k] && (!orig || !orig[k])) vals[k] = '1';
    else if (!s[k] && (!orig || orig[k])) offFlags.push(k);
  }
  if (roamingChanged && clearKey && s.roaming) vals.ieee80211r = '1';
  if (!clearKey && (!orig || s.key !== orig.key || wasOpen === true)) vals.key = s.key;
  const macChanged = !orig || s.macfilter !== orig.macfilter || !sameList(s.maclist, orig.maclist);
  if (macChanged && s.macfilter) {
    if (!orig || s.macfilter !== orig.macfilter) vals.macfilter = s.macfilter;
    if (s.maclist.length && (!orig || !sameList(s.maclist, orig.maclist))) vals.maclist = s.maclist;
  }
  if (Object.keys(vals).length) await client.uciSet('wireless', s.ifaceId, vals);
  if (roamingChanged && vals.ieee80211r === '1') await client.uciDelete('wireless', s.ifaceId, FT_KEY_LOCAL).catch(() => {});
  for (const k of offFlags) await client.uciDelete('wireless', s.ifaceId, k).catch(() => {});
  // Fast roaming turned off (or the network became open): remove 802.11r, the same as Mesh Wi-Fi does.
  if (roamingChanged && vals.ieee80211r === undefined && orig?.roaming !== false) {
    for (const k of FT_OPTION_KEYS) await client.uciDelete('wireless', s.ifaceId, k).catch(() => {});
  }
  if (clearKey && (!orig || wasOpen === false)) await client.uciDelete('wireless', s.ifaceId, 'key').catch(() => {});
  if (macChanged && !s.macfilter && (!orig || orig.macfilter)) await client.uciDelete('wireless', s.ifaceId, 'macfilter').catch(() => {});
  if (macChanged && (!s.macfilter || !s.maclist.length) && (!orig || orig.maclist.length > 0)) {
    await client.uciDelete('wireless', s.ifaceId, 'maclist').catch(() => {});
  }
}

/** Validate the radio-level fields before they reach UCI (C-36). Empty string means OK. */
export function radioProblem(r: Pick<WifiRadio, 'channel' | 'htmode' | 'country'>): string {
  const ch = String(r.channel ?? '').trim();
  if (ch !== 'auto' && !(/^\d{1,3}$/.test(ch) && Number(ch) >= 1)) return `Wi-Fi channel "${ch}" must be "auto" or a channel number.`;
  const ht = String(r.htmode ?? '').trim();
  if (ht && !/^(NOHT|(HT|VHT|HE|EHT)\d{2,3}([+-]|\+80)?)$/.test(ht)) return `Channel width "${ht}" is not a valid Wi-Fi mode.`;
  const cc = String(r.country ?? '').trim();
  if (cc && !/^([A-Za-z]{2}|00)$/.test(cc)) return `Country code "${cc}" must be two letters.`;
  return '';
}

export async function saveWireless(
  r: WifiRadio,
  origRadio?: WifiRadio,
  client: UbusClient = defaultUbusClient,
  opts: { radioOnly?: boolean } = {}
): Promise<void> {
  const tp = r.txpower.trim();
  const maxAllowed = r.txpowerOptions.length ? r.txpowerOptions[r.txpowerOptions.length - 1]!.dbm : 30 /* length checked */;
  if (tp && (!/^\d+$/.test(tp) || Number(tp) > maxAllowed)) {
    throw new Error(tr('wireless.transmitPowerMustBeA', 'Transmit power must be a whole number from 0 to {maxAllowed} dBm (or Driver default).', { maxAllowed }));
  }
  const radioBad = radioProblem(r);
  if (radioBad) throw new Error(radioBad);
  const radioOnly = Boolean(opts.radioOnly);
  if (!radioOnly) {
    for (const s of r.ssids) {
      if (s.ifaceId) {
        const origS = origRadio?.ssids.find((x) => x.ifaceId === s.ifaceId);
        validateSsidSection(s, r.band, origS);
      }
    }
  }
  await runWirelessTx(async () => {
    // Re-read right before staging (C-36): the radio may have been changed or removed since this
    // page loaded. With a baseline, only the fields the user actually changed are written, so a
    // value committed meanwhile (e.g. in LuCI) is not overwritten by the stale load-time snapshot.
    const fresh = await getUciConfig('wireless', client);
    if (fresh[r.id]?.['.type'] !== 'wifi-device') throw new Error(tr('wireless.radioNoLongerExistsReload', 'Radio {id} no longer exists. Reload the page.', { id: r.id }));
    if (origRadio) {
      const conflicts = findWirelessConflicts(r, origRadio, fresh, radioOnly);
      if (conflicts.length) {
        throw new Error(
          tr('wireless.changedOutsideFlux', 'These Wi-Fi settings changed outside Flux ({details}). Reload the page before applying.', {
            details: conflicts.join('; ')
          })
        );
      }
    }
    const changed = (k: 'disabled' | 'channel' | 'htmode' | 'country' | 'txpower'): boolean =>
      !origRadio || String(r[k]).trim() !== String(origRadio[k]).trim();
    if (!radioOnly) {
      for (const s of r.ssids) {
        if (s.ifaceId) await saveSsidSection(s, origRadio?.ssids.find((x) => x.ifaceId === s.ifaceId), client);
      }
    }
    const dev: Record<string, unknown> = {};
    // HW-28: on = remove `disabled` (the default), as LuCI does; off writes '1'.
    if (changed('disabled') && r.disabled) dev.disabled = '1';
    if (changed('channel')) dev.channel = r.channel;
    if (r.htmode && changed('htmode')) dev.htmode = r.htmode;
    if (Object.keys(dev).length) await client.uciSet('wireless', r.id, dev);
    if (changed('disabled') && !r.disabled && fresh[r.id]?.disabled !== undefined) await client.uciDelete('wireless', r.id, 'disabled');
    // The regulatory domain is global: a country change on one band goes to every radio, as OpenWrt
    // advises (HIL HW-3). Clearing only deletes the option where it is set (no swallowed errors).
    if (!radioOnly && changed('country')) {
      const cc = r.country.trim().toUpperCase();
      for (const [id, sec] of Object.entries(fresh)) {
        if (sec['.type'] !== 'wifi-device') continue;
        if (cc) await client.uciSet('wireless', id, { country: cc });
        else if (sec.country !== undefined) await client.uciDelete('wireless', id, 'country');
      }
    }
    if (changed('txpower')) {
      if (tp) await client.uciSet('wireless', r.id, { txpower: tp });
      else await client.uciDelete('wireless', r.id, 'txpower').catch(() => {});
    }
  }, client);
}

async function nextWifiIfaceName(client: UbusClient = defaultUbusClient): Promise<string> {
  const r = await getUciConfig('wireless', client).catch(() => ({}));
  const existing = new Set(Object.keys(r));
  let i = 0;
  while (existing.has(`wifinet${i}`)) i++;
  return `wifinet${i}`;
}

export async function addSsidToRadio(
  radioId: string,
  ssid: string,
  encryption: string,
  key: string,
  isolate = false,
  network = 'lan',
  band: WBand = '?',
  client: UbusClient = defaultUbusClient
): Promise<void> {
  if (!isSsidValid(ssid)) throw new Error(tr('wireless.wiFiNameMustBe', 'Wi-Fi name must be 1–32 bytes.'));
  const bad = keyProblem(encryption, key, band);
  if (bad) throw new Error(bad);
  const clearKey = encryption === 'none' || encryption === 'owe';
  await runWirelessTx(async () => {
    const secName = await nextWifiIfaceName(client);
    await client.uciAdd('wireless', 'wifi-iface', secName, {
      device: radioId,
      mode: 'ap',
      network,
      ssid,
      encryption,
      ...(clearKey ? {} : { key }),
      // HW-55: only non-default flags (a new SSID is on, visible and not isolated without them).
      ...(isolate ? { isolate: '1' } : {}),
      ...(network === 'lan' ? fastRoamingOptions(encryption, true) : {})
    });
  }, client);
}

export async function deleteSsid(ifaceId: string, client: UbusClient = defaultUbusClient): Promise<void> {
  await runWirelessTx(async () => {
    await client.uciDelete('wireless', ifaceId);
  }, client);
}

export async function saveRadiosCountry(radios: WifiRadio[], country: string, client: UbusClient = defaultUbusClient): Promise<void> {
  if (!radios.length) return;
  await runWirelessTx(() => stageRadiosCountry(radios, country, client), client);
}

/** Stages the regulatory country on every radio without applying. */
export async function stageRadiosCountry(radios: WifiRadio[], country: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const clean = country.trim().toUpperCase();
  for (const r of radios) {
    if (clean) await client.uciSet('wireless', r.id, { country: clean });
    else await client.uciDelete('wireless', r.id, 'country').catch(() => {});
  }
}

export async function syncPrimarySsidAcrossRadios(
  radios: WifiRadio[],
  ssid: string,
  encryption: string,
  key: string,
  country?: string,
  allRadios?: WifiRadio[],
  client: UbusClient = defaultUbusClient
): Promise<void> {
  await runWirelessTx(() => stagePrimarySsidAcrossRadios(radios, ssid, encryption, key, country, allRadios, client), client);
}

/** Validates and stages one primary SSID (and country) on the given radios without applying. */
export async function stagePrimarySsidAcrossRadios(
  radios: WifiRadio[],
  ssid: string,
  encryption: string,
  key: string,
  country?: string,
  allRadios?: WifiRadio[],
  client: UbusClient = defaultUbusClient
): Promise<void> {
  if (!isSsidValid(ssid)) throw new Error(tr('wireless.wiFiNameMustBe', 'Wi-Fi name must be 1–32 bytes.'));
  const bad = keyProblem(encryption, key);
  if (bad) throw new Error(bad);

  const allocName = await makeWifinetAllocator(client);
  if (country !== undefined) {
    const cleanCountry = country.trim().toUpperCase();
    for (const r of (allRadios && allRadios.length ? allRadios : radios)) {
      if (cleanCountry) await client.uciSet('wireless', r.id, { country: cleanCountry });
      else await client.uciDelete('wireless', r.id, 'country').catch(() => {});
    }
  }
  for (const r of radios) {
    const bandEnc = bandEncryptionFor(r.band, encryption);
    const clearKey = bandEnc === 'none' || bandEnc === 'owe';
    const primary = r.ssids[0];
    // HW-56: a main SSID that already has this name, security and password is left as it is, so a wizard run
    // that only sets the admin password changes no Wi-Fi (it used to turn on 802.11r on such an SSID).
    if (primary?.ifaceId && primary.ssid === ssid && primary.encryption === bandEnc && (clearKey || primary.key === key)) continue;
    if (primary?.ifaceId) {
      await client.uciSet('wireless', primary.ifaceId, {
        ssid,
        encryption: bandEnc,
        ...(clearKey ? {} : { key }),
        ...(clearKey ? {} : fastRoamingOptions(bandEnc, true))
      });
      if (clearKey) await client.uciDelete('wireless', primary.ifaceId, 'key').catch(() => {});
      else await client.uciDelete('wireless', primary.ifaceId, FT_KEY_LOCAL).catch(() => {});
    } else {
      await addWifinetIface(allocName(), r.id, ssid, bandEnc, key, client);
    }
  }
  await stageRoamCodes(client);
}

/** Stages these radios and their main network on, without applying. On = no `disabled` option, as LuCI does (HW-28). */
export async function stageRadiosOn(radios: Pick<WifiRadio, 'id' | 'ssids'>[], client: UbusClient = defaultUbusClient): Promise<void> {
  const fresh = await getUciConfig('wireless', client);
  for (const r of radios) {
    for (const id of [r.id, r.ssids[0]?.ifaceId]) {
      if (id && fresh[id]?.disabled !== undefined) await client.uciDelete('wireless', id, 'disabled');
    }
  }
}

async function makeWifinetAllocator(client: UbusClient = defaultUbusClient): Promise<() => string> {
  const existingCfg = await getUciConfig('wireless', client).catch(() => ({}));
  const taken = new Set(Object.keys(existingCfg));
  let nextIdx = 0;
  return () => {
    while (taken.has(`wifinet${nextIdx}`)) nextIdx++;
    const name = `wifinet${nextIdx}`;
    taken.add(name);
    return name;
  };
}

function addWifinetIface(
  secName: string,
  device: string,
  ssid: string,
  encryption: string,
  key: string,
  client: UbusClient = defaultUbusClient
) {
  const clearKey = encryption === 'none' || encryption === 'owe';
  return client.uciAdd('wireless', 'wifi-iface', secName, {
    device,
    mode: 'ap',
    network: 'lan',
    ssid,
    encryption,
    ...(clearKey ? {} : { key }),
    // HW-55: no default-valued disabled/hidden/isolate '0'.
    ...fastRoamingOptions(encryption, true)
  });
}

/** Add a brand-new SSID across every radio without touching existing per-band or shared SSIDs. */
export async function addSharedSsidAcrossRadios(
  radios: WifiRadio[],
  ssid: string,
  encryption: string,
  key: string,
  client: UbusClient = defaultUbusClient,
  /** More to stage in the same change (country and transmit power). */
  also: (client: UbusClient) => Promise<void> = async () => {}
): Promise<void> {
  if (!isSsidValid(ssid)) throw new Error(tr('wireless.wiFiNameMustBe', 'Wi-Fi name must be 1–32 bytes.'));
  const bad = keyProblem(encryption, key);
  if (bad) throw new Error(bad);
  const collision = radios.find((r) => r.ssids.some((x) => x.ssid === ssid));
  if (collision) {
    throw new Error(tr('wireless.aWiFiNetworkNamed', 'A Wi-Fi network named "{ssid}" already exists on {bandLabel}. Choose a different name or edit it below.', { ssid, bandLabel: collision.bandLabel }));
  }
  const full = radios.map((r) => apLimitProblem(r, 1)).find(Boolean);
  if (full) throw new Error(full);
  await runWirelessTx(async () => {
    await also(client);
    const allocName = await makeWifinetAllocator(client);
    for (const r of radios) {
      await addWifinetIface(allocName(), r.id, ssid, bandEncryptionFor(r.band, encryption), key, client);
    }
  }, client);
}

/** Explicitly edit/rename an existing shared SSID (`originalSsid`) across all radios. */
export async function updateSharedSsidAcrossRadios(
  radios: WifiRadio[],
  originalSsid: string,
  ssid: string,
  encryption: string,
  key: string,
  client: UbusClient = defaultUbusClient,
  /** More to stage in the same change (country and transmit power). */
  also: (client: UbusClient) => Promise<void> = async () => {}
): Promise<void> {
  if (!isSsidValid(ssid)) throw new Error(tr('wireless.wiFiNameMustBe', 'Wi-Fi name must be 1–32 bytes.'));
  const bad = keyProblem(encryption, key);
  if (bad) throw new Error(bad);
  await runWirelessTx(async () => {
    await also(client);
    const allocName = await makeWifinetAllocator(client);
    for (const r of radios) {
      const bandEnc = bandEncryptionFor(r.band, encryption);
      const clearKey = bandEnc === 'none' || bandEnc === 'owe';
      const target = r.ssids.find((x) => x.ssid === originalSsid && isMainWifi(x));
      if (target?.ifaceId) {
        await client.uciSet('wireless', target.ifaceId, {
          ssid,
          encryption: bandEnc,
          ...(clearKey ? {} : { key }),
          // Keep the SSID's own roaming choice (C-29).
        });
        if (clearKey) {
          await client.uciDelete('wireless', target.ifaceId, 'key').catch(() => {});
          // An open network can't use 802.11r: removed, never written as '0'.
          for (const k of FT_OPTION_KEYS) await client.uciDelete('wireless', target.ifaceId, k).catch(() => {});
        }
      } else {
        await addWifinetIface(allocName(), r.id, ssid, bandEnc, key, client);
      }
    }
  }, client);
}

/** Delete all radio instances of a shared SSID across bands without touching other SSIDs. */
export async function deleteSharedSsidAcrossRadios(
  radios: WifiRadio[],
  targetSsid: string,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  await runWirelessTx(async () => {
    for (const r of radios) {
      for (const s of r.ssids) {
        // A guest network with the same name belongs to another page.
        if (s.ssid === targetSsid && s.ifaceId && isMainWifi(s)) {
          await client.uciDelete('wireless', s.ifaceId);
        }
      }
    }
  }, client);
}

export async function setRadioChannel(radioId: string, channel: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const bad = radioProblem({ channel, htmode: '', country: '' });
  if (bad) throw new Error(bad);
  await runWirelessTx(async () => {
    await client.uciSet('wireless', radioId, { channel });
  }, client);
}

/**
 * Inspect `network.wireless` status shortly after apply to catch radios that failed
 * hostapd/driver bring-up (`up: false` and `pending: false` while enabled).
 */
/**
 * After a Wi-Fi apply, confirm the radios actually broadcast. netifd can report a radio as "up"
 * while hostapd failed to start every SSID on it (verified on 25.12.6: world regulatory domain +
 * 5 GHz channel 149 -> "Could not set channel for kernel driver"), so each AP interface is checked
 * with iwinfo: missing, or channel 0, means it is not on the air.
 */
export async function checkWirelessRadioHealth(radioIds: string[], waitMs = 1200, client: UbusClient = defaultUbusClient): Promise<string[]> {
  if (!radioIds.length) return [];
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  const st = await wirelessStatus(client).catch(() => null);
  if (!st || typeof st !== 'object') return [];
  const wUci = await getUciConfig('wireless', client).catch(() => null);
  // netifd's view of each AP vif (HIL HW-I2): on mt798x an AP next to a STA uplink can stay "link
  // down" after `wifi reload` while hostapd and iwinfo still answer. Unreadable: no extra warnings.
  const devs = await callChecked(DeviceStatusMap, 'network.device', 'status', {}, { retries: 0 }, client).catch(() => null);
  const warnings: string[] = [];
  for (const id of radioIds) {
    const dev = st[id];
    if (!dev || typeof dev !== 'object') continue;
    const cfg = dev.config;
    if (truthy(cfg.disabled)) continue;
    const lbl = BAND_LABEL[normBand(cfg)] || id;
    const uciDev: UciSection = wUci?.[id] ?? {};
    const noCountry = !String(uciDev.country ?? cfg.country ?? '').trim();
    const hint = noCountry
      ? ` No Wi-Fi country is set, so channel ${cfg.channel ?? uciDev.channel ?? '?'} may not be allowed here: set your country.`
      : ' Check the channel, width, or country rules.';
    if (dev.up === false && dev.pending === false) {
      warnings.push(`${lbl} (${id}) did not start after apply.${hint}`);
      continue;
    }
    const aps = dev.interfaces.filter((i) => (i.config.mode ?? 'ap') === 'ap' && !truthy(i.config.disabled));
    if (!aps.length) continue;
    const down: string[] = [];
    await Promise.all(aps.map(async (i) => {
      const ssid = String(i.config.ssid ?? i.section ?? 'Wi-Fi');
      if (!i.ifname) { down.push(ssid); return; }
      const info = await callChecked(IwinfoInfo, 'iwinfo', 'info', { device: i.ifname }, { retries: 0 }, client).catch(() => null);
      const nd = devs?.[i.ifname];
      if (!info?.channel || (nd && (nd.up === false || nd.carrier === false))) down.push(ssid);
    }));
    if (down.length) {
      warnings.push(`${lbl}: ${down.length} of ${aps.length} Wi-Fi network${aps.length === 1 ? '' : 's'} not broadcasting (${down.join(', ')}).${hint}`);
    }
  }
  return warnings;
}

/**
 * hostapd needs several seconds after a Wi-Fi reload to bring SSIDs up, so a single early check
 * either misses failures or reports SSIDs that are still starting. Re-check until healthy or timeout.
 */
export async function waitForRadiosHealthy(
  radioIds: string[],
  client: UbusClient = defaultUbusClient,
  timeoutMs = 20_000,
  intervalMs = 3_000
): Promise<string[]> {
  let deadline = Date.now() + timeoutMs;
  await new Promise((r) => setTimeout(r, Math.min(intervalMs, timeoutMs)));
  // HW-30: an AP that OpenWrt leaves off the air next to a Wi-Fi uplink is brought back once.
  const reviver = createApReviver(client);
  let last: string[];
  for (;;) {
    last = await checkWirelessRadioHealth(radioIds, 0, client).catch(() => []);
    if (!last.length) return last;
    if (await reviver.tick()) deadline = Math.max(deadline, Date.now() + TIMEOUT_MS.apDarkWatch);
    if (Date.now() >= deadline) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

/** All enabled radio section ids of a router (for post-apply broadcast checks). */
export async function radioIdsOf(client: UbusClient = defaultUbusClient): Promise<string[]> {
  const w = await getUciConfig('wireless', client).catch(() => null);
  return Object.entries(w ?? {})
    .filter(([, v]) => v['.type'] === 'wifi-device' && !truthy(v.disabled))
    .map(([k]) => k);
}

export const ENC_OPTIONS = [
  { v: 'psk2', label: 'WPA2-PSK · Strong' },
  { v: 'sae', label: 'WPA3-SAE · Strongest' },
  { v: 'sae-mixed', label: 'WPA2 / WPA3 Mixed · Recommended' },
  { v: 'sae-compat', label: 'WPA2 / WPA3 Compatibility' },
  { v: 'psk-mixed', label: 'WPA / WPA2 Mixed · Medium' },
  { v: 'psk', label: 'WPA-PSK · Weak' },
  { v: 'owe', label: 'OWE · Enhanced Open' },
  { v: 'none', label: 'Open · No Encryption' }
];

export function bandEncOptions(band: WBand, current?: string) {
  const opts = band === '6'
    ? [
        { v: 'sae', label: 'WPA3-SAE · Strongest' },
        { v: 'owe', label: 'OWE · Enhanced Open' }
      ]
    : [...ENC_OPTIONS];
  if (current && !opts.some((o) => o.v === current)) {
    const match = ENC_OPTIONS.find((o) => o.v === current);
    opts.push(match ?? { v: current, label: current });
  }
  return opts;
}

export function channelOptions(band: WBand, current: string, legal: (string | ChannelOption)[] = []): ChannelOption[] {
  const normalized: ChannelOption[] = legal.map((item) =>
    typeof item === 'string'
      ? { channel: item, mhz: guessChannelMhz(band, item) }
      : { channel: item.channel, mhz: item.mhz ?? guessChannelMhz(band, item.channel) }
  );
  const fallbackNums =
    band === '5'
      ? ['36', '40', '44', '48', '52', '56', '60', '64', '100', '104', '108', '112', '116', '132', '136', '140', '149', '153', '157', '161']
      : band === '6'
        ? ['1', '5', '9', '13', '17', '21', '37', '53', '69', '85']
        : ['1', '6', '11', '2', '3', '4', '5', '7', '8', '9', '10'];
  const base: ChannelOption[] = [
    { channel: 'auto', mhz: null },
    ...(normalized.length
      ? normalized.filter((c) => c.channel !== 'auto')
      : fallbackNums.map((channel) => ({ channel, mhz: guessChannelMhz(band, channel) })))
  ];
  if (current && !base.some((c) => c.channel === current)) {
    base.splice(1, 0, { channel: current, mhz: guessChannelMhz(band, current) });
  }
  return base;
}

export function channelOptionLabel(opt: ChannelOption): string {
  if (opt.channel === 'auto') return 'auto';
  return opt.mhz ? `${opt.channel} (${opt.mhz} MHz)` : opt.channel;
}

const MODE_PREFIX: Record<WifiMode, string> = {
  Legacy: 'NOHT',
  N: 'HT',
  AC: 'VHT',
  AX: 'HE',
  BE: 'EHT'
};

export function wifiModeFromHtmode(htmode: string): WifiMode {
  const h = (htmode || '').toUpperCase();
  if (h.startsWith('EHT')) return 'BE';
  if (h.startsWith('HE')) return 'AX';
  if (h.startsWith('VHT')) return 'AC';
  if (h.startsWith('HT')) return 'N';
  return 'Legacy';
}

export function supportedWifiModes(
  hwmodes: string[] = [],
  htmodes: string[] = [],
  band: WBand = '?',
  currentHtmode = ''
): WifiMode[] {
  const hw = new Set(hwmodes.map((m) => m.toLowerCase()));
  const hasPref = (p: string) => htmodes.some((h) => h.toUpperCase().startsWith(p));
  const curMode = currentHtmode ? wifiModeFromHtmode(currentHtmode) : null;
  const out: WifiMode[] = [];

  if (hw.size || htmodes.length) {
    if (hw.has('a') || hw.has('b') || hw.has('g') || curMode === 'Legacy') out.push('Legacy');
    if (hw.has('n') || hasPref('HT') || curMode === 'N') out.push('N');
    if ((hw.has('ac') || hasPref('VHT') || curMode === 'AC') && (band !== '24' || curMode === 'AC')) out.push('AC');
    if (hw.has('ax') || hasPref('HE') || curMode === 'AX') out.push('AX');
    if (hw.has('be') || hasPref('EHT') || curMode === 'BE') out.push('BE');
  } else if (band === '6') {
    out.push('AX', 'BE');
  } else if (band === '24') {
    out.push('Legacy', 'N', 'AX', 'BE');
  } else {
    out.push('Legacy', 'N', 'AC', 'AX', 'BE');
  }

  if (curMode && !out.includes(curMode)) out.unshift(curMode);
  return out;
}

const ALL_WIDTHS_BY_MODE: Record<WifiMode, { value: string; label: string; bw: number }[]> = {
  Legacy: [{ value: 'NOHT', label: '20 MHz', bw: 20 }],
  N: [
    { value: 'HT20', label: '20 MHz', bw: 20 },
    { value: 'HT40', label: '40 MHz', bw: 40 },
    { value: 'HT40-', label: '40 MHz (below)', bw: 40 },
    { value: 'HT40+', label: '40 MHz (above)', bw: 40 }
  ],
  AC: [
    { value: 'VHT20', label: '20 MHz', bw: 20 },
    { value: 'VHT40', label: '40 MHz', bw: 40 },
    { value: 'VHT80', label: '80 MHz', bw: 80 },
    { value: 'VHT160', label: '160 MHz', bw: 160 },
    { value: 'VHT80+80', label: '80+80 MHz', bw: 80 }
  ],
  AX: [
    { value: 'HE20', label: '20 MHz', bw: 20 },
    { value: 'HE40', label: '40 MHz', bw: 40 },
    { value: 'HE80', label: '80 MHz', bw: 80 },
    { value: 'HE160', label: '160 MHz', bw: 160 }
  ],
  BE: [
    { value: 'EHT20', label: '20 MHz', bw: 20 },
    { value: 'EHT40', label: '40 MHz', bw: 40 },
    { value: 'EHT80', label: '80 MHz', bw: 80 },
    { value: 'EHT160', label: '160 MHz', bw: 160 },
    { value: 'EHT320', label: '320 MHz', bw: 320 }
  ]
};

export function widthOptionsForMode(
  mode: WifiMode,
  band: WBand = '?',
  supportedHtmodes: string[] = [],
  currentHtmode = ''
): { value: string; label: string; bw: number }[] {
  if (mode === 'Legacy') {
    return currentHtmode === ''
      ? [{ value: '', label: '20 MHz', bw: 20 }]
      : [{ value: 'NOHT', label: '20 MHz', bw: 20 }];
  }
  const supSet = new Set(supportedHtmodes.map((h) => h.toUpperCase()));
  const defs = ALL_WIDTHS_BY_MODE[mode];
  let opts = defs.filter((d) => {
    if (d.value.toUpperCase() === (currentHtmode || '').toUpperCase()) return true;
    if (supSet.size) return supSet.has(d.value.toUpperCase());
    if (d.value === 'HT40-' || d.value === 'HT40+' || d.value === 'VHT80+80') return false;
    if (band === '24' && d.bw > 40) return false;
    if (band === '5' && d.bw > 160) return false; // 320 MHz exists only in 6 GHz
    return true;
  });
  if (!opts.length) {
    // Fallback to standard base widths for this mode if driver omits prefix variants
    opts = defs.filter((d) => d.value !== 'HT40-' && d.value !== 'HT40+' && d.value !== 'VHT80+80' && (band !== '24' || d.bw <= 40) && (band !== '5' || d.bw <= 160));
  }
  if (currentHtmode && wifiModeFromHtmode(currentHtmode) === mode && !opts.some((o) => o.value === currentHtmode)) {
    const bwMatch = /(\d+)/.exec(currentHtmode);
    const bw = bwMatch ? Number(bwMatch[1]) : 20;
    opts = [{ value: currentHtmode, label: `${bw} MHz (${currentHtmode})`, bw }, ...opts];
  }
  return opts;
}

export function switchWifiMode(
  currentHtmode: string,
  nextMode: WifiMode,
  band: WBand = '?',
  supportedHtmodes: string[] = []
): string {
  if (nextMode === 'Legacy') return 'NOHT';
  const opts = widthOptionsForMode(nextMode, band, supportedHtmodes, '');
  const curBwMatch = /(\d+)/.exec(currentHtmode || '');
  const curBw = curBwMatch ? Number(curBwMatch[1]) : 80;
  const exact = opts.find((o) => o.bw === curBw && !o.value.includes('+') && !o.value.includes('-'));
  if (exact) return exact.value;
  // Prefer highest width <= current or default standard width (HE80/VHT80/HT40/HT20)
  const lower = [...opts].reverse().find((o) => o.bw <= curBw);
  return lower?.value ?? opts[opts.length - 1]?.value ?? `${MODE_PREFIX[nextMode]}20`;
}

export function htmodeOptions(current: string, band: WBand = '?', supported: string[] = []): string[] {
  const base = supported.length
    ? [...supported]
    : band === '24'
      ? ['HT20', 'HT40', 'HE20', 'HE40']
      : band === '6'
        ? ['HE20', 'HE40', 'HE80', 'HE160', 'EHT80', 'EHT160', 'EHT320']
        : ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'VHT160', 'HE20', 'HE40', 'HE80', 'HE160', 'EHT80', 'EHT160'];
  if (current && !base.includes(current)) base.unshift(current);
  return base;
}

export function keyProblem(encryption: string, key: string, band: WBand = '?', enforcePolicy = true): string {
  if (band === '6' && encryption !== 'sae' && encryption !== 'owe') {
    return '6 GHz requires WPA3-SAE or OWE (open network).';
  }
  if (encryption === 'none' || encryption === 'owe') return '';
  // A raw 256-bit key (exactly 64 hex digits) is valid WPA and full strength, so neither the length
  // limit nor the passphrase policy applies (C-30: a LuCI-set raw key blocked saving the radio).
  if (/^[0-9a-fA-F]{64}$/.test(key)) return '';
  if (enforcePolicy) return passwordProblem(key, { maxLen: 63, label: 'Wi-Fi password' });
  if (key.length < 8) return 'The Wi-Fi password needs at least 8 characters.';
  if (key.length > 63) return 'The Wi-Fi password can be at most 63 characters.';
  return '';
}

export function pwStrength(k: string): { label: string; color: string } {
  const chk = inspectPassword(k, { maxLen: 63 });
  if (chk.disallowedHint) return { label: 'Invalid char', color: 'var(--crit-text)' };
  if (!chk.valid) return { label: 'Weak', color: 'var(--crit-text)' };
  if (k.length < 12) return { label: 'Fair', color: 'var(--warn-text)' };
  return { label: 'Strong', color: 'var(--good-text)' };
}

/**
 * One-line band status for a family of SSIDs (Guest / IoT): "Active on 2.4 GHz · 5 GHz off".
 * Bands listed in `optionalBands` read "… optional off" when switched off.
 */
export function bandActivitySummary(
  nets: { band: WBand; bandLabel: string; disabled: boolean }[],
  what: string,
  optionalBands: WBand[] = []
): string {
  const uniq = (xs: string[]) => [...new Set(xs)];
  const on = uniq(nets.filter((n) => !n.disabled).map((n) => n.bandLabel));
  if (!on.length) return `All ${what} bands off`;
  const off = uniq(nets.filter((n) => n.disabled && !on.includes(n.bandLabel))
    .map((n) => `${n.bandLabel}${optionalBands.includes(n.band) ? ' optional' : ''} off`));
  return [`Active on ${on.join(' · ')}`, ...off].join(' · ');
}

/** Channel width in MHz from an htmode such as VHT80 / HE40 / HT40+ (20 when unknown). */
/**
 * The radio runs narrower than its setting (HIL HW-10): e.g. 2.4 GHz set to 40 MHz, but hostapd falls
 * back to 20 MHz when nearby networks overlap (802.11n 20/40 coexistence). Empty when it matches,
 * when the live mode is unknown or when the radio is set to "auto"/legacy.
 */
export function liveWidthNote(r: Pick<WifiRadio, 'band' | 'htmode'> & { activeHtmode?: string | undefined }): string {
  if (!r.activeHtmode || !/\d/.test(r.htmode || '')) return '';
  const want = htmodeWidthMhz(r.htmode);
  const live = htmodeWidthMhz(r.activeHtmode);
  if (live >= want) return '';
  return r.band === '24'
    ? tr('wireless.liveWidth2g', 'Running at {live} MHz: nearby Wi-Fi networks overlap, so the router stays at {live} MHz to share the 2.4 GHz band fairly (a Wi-Fi rule). Pick 20 MHz to match.', { live })
    : tr('wireless.liveWidthOther', 'Running at {live} MHz, not {want} MHz: the driver or your country rules limit this channel. Try another channel or width.', { live, want });
}

/**
 * What to say about the saved channel: it is not allowed here, or another one runs than the one that was set
 * (a Wi-Fi uplink on the same radio decides it, or radar was found). '' when there is nothing to add.
 */
export function liveChannelNote(
  r: Pick<WifiRadio, 'disabled' | 'legalChannels' | 'uplinks' | 'activeChannel' | 'savedChannel'>
): string {
  const set = r.savedChannel || 'auto';
  const live = r.activeChannel ?? 0;
  if (r.disabled) return '';
  if (set !== 'auto' && String(live) !== set && r.legalChannels.length && !r.legalChannels.some((c) => c.channel === set))
    return tr('wireless.channelNotAllowed', 'Channel {set} is not allowed in your country, so this band can stay off. Choose another channel.', { set });
  if (!live) return '';
  if (r.uplinks.length && (set === 'auto' || String(live) !== set))
    return tr('wireless.channelFromUplink', 'Running on channel {live}: the Wi-Fi uplink "{uplink}" uses the same radio and decides the channel.', { live, uplink: r.uplinks.join('", "') });
  if (set === 'auto') return tr('wireless.channelAuto', 'Running on channel {live}.', { live });
  return String(live) === set
    ? ''
    : tr('wireless.channelMoved', 'Running on channel {live}, not {set}: the router had to leave it, for example because radar was found there.', { live, set });
}

export function htmodeWidthMhz(htmode: string): number {
  const m = /(\d+)/.exec(htmode || '');
  const bw = m ? Number(m[1]) : 20;
  return bw >= 20 && bw <= 320 ? bw : 20;
}
