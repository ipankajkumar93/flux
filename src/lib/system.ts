import { rootPasswordSet } from './rootPassword';
import { tr } from './i18n';
import { stageNetLedDark } from './netLed';
import { call, callBatch, defaultUbusClient, getVolatileAuthCreds, setVolatileGatewayPassword, uciSet, uciAdd, uciDelete, uciApply, uciApplyRollback, UbusError, type UbusClient } from './ubus';
import { execFile } from './exec';
import { rebootingState } from './stores';
import { applyWithVerifiedConfirm } from './confirm';
import { editCrontab, replaceMarkedCronLines } from './services';
import { hostnameProblem, isHostnameOrIp, isIntIn } from './validate';
import {
  BoardJson,
  DeviceStatusMap,
  FileStat,
  InterfaceDump,
  Timezones,
  WirelessStatus,
  batchReply,
  callChecked,
  getUciConfig,
  getUciOption,
  getUciSection,
  noUciIfMissing,
  readFileOrEmpty,
  readFileText,
  type UciSection
} from './schemas';
import { errorText } from './errors';

/** A UCI option, or `def` when it is not set (a list reads as its items joined, as String() did). */
const optOr = (x: unknown, def: string): string => (x == null ? def : String(x));

export interface SysCfg { id: string; hostname: string; timezone: string; zonename: string; }
export interface TzEntry { zonename: string; timezone: string; }

export async function loadSystem(client: UbusClient = defaultUbusClient): Promise<SysCfg> {
  const values = await getUciConfig('system', client);
  for (const [id, s] of Object.entries(values)) {
    if (s['.type'] === 'system') {
      return { id, hostname: optOr(s.hostname, 'OpenWrt'), timezone: optOr(s.timezone, 'UTC'), zonename: optOr(s.zonename, 'UTC') };
    }
  }
  return { id: '@system[0]', hostname: 'OpenWrt', timezone: 'UTC', zonename: 'UTC' };
}

/**
 * Saves what the person changed since `loaded` was read, and returns the settings the router has now. A name or time
 * zone set meanwhile in another browser or in LuCI stays (HW-86).
 */
export async function saveSystem(c: SysCfg, loaded: SysCfg, client: UbusClient = defaultUbusClient): Promise<SysCfg> {
  const now = await loadSystem(client);
  // The two time zone options are one setting.
  const zone = c.zonename === loaded.zonename && c.timezone === loaded.timezone ? now : c;
  const next = {
    id: now.id,
    hostname: c.hostname === loaded.hostname ? now.hostname : c.hostname,
    timezone: zone.timezone,
    zonename: zone.zonename
  };
  // The router answers an apply without changes with an error (HW-73).
  if (next.hostname === now.hostname && next.timezone === now.timezone && next.zonename === now.zonename) return now;
  await stageSystem(next, client);
  await client.uciApply();
  return next;
}

/** Stages hostname and time zone without applying (callers batch them into one apply). */
export async function stageSystem(c: SysCfg, client: UbusClient = defaultUbusClient): Promise<void> {
  // Check the name only when it changes: a name set in LuCI (e.g. with '_') must not block a time-zone save.
  const cur = await getUciSection('system', c.id, client).catch(() => null); // unreadable: validate as if new
  const bad = cur?.hostname === c.hostname ? '' : hostnameProblem(c.hostname);
  if (bad) throw new Error(bad);
  await client.uciSet('system', c.id, { hostname: c.hostname, timezone: c.timezone, zonename: c.zonename });
}

export async function setPassword(password: string, client: UbusClient = defaultUbusClient): Promise<void> {
  // rpcd-mod-luci answers { result: true } only when `passwd` succeeded.
  const reply = await client.call<{ result?: unknown } | undefined>('luci', 'setPassword', { username: 'root', password });
  if (reply?.result !== true) {
    throw new Error(tr('system.passwordRefused', 'The router did not accept the new password. The old password still works.'));
  }
  let works: boolean;
  try {
    works = await client.checkPassword('root', password);
  } catch (e) {
    throw Object.assign(new Error(tr('system.passwordUnchecked', 'The password was changed, but Flux could not check it. Stay signed in here and try the new password in another window.')), { cause: e });
  }
  if (!works) {
    throw new Error(tr('system.passwordNotWorking', 'The router refused a test sign-in with the new password. Stay signed in here and set the password again.'));
  }
  if (password) rootPasswordSet(client.targetIp);
  // Only the root password changed: keep what another signed-in user typed.
  if (client === defaultUbusClient && getVolatileAuthCreds()?.username === 'root') setVolatileGatewayPassword(password);
}

export async function reboot(reason = 'Rebooting router…', client: UbusClient = defaultUbusClient): Promise<void> {
  const showOverlay = () => { if (!client.targetIp) rebootingState.set({ active: true, startedAt: Date.now(), reason }); };
  try {
    // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","system","reboot",{}]}'
    await client.call('system', 'reboot', {}, { retries: 0 });
    showOverlay();
    return;
  } catch (e) {
    // Fallback only when system.reboot itself is missing or denied (3 method not found, 4 not found, 6 denied).
    if (e instanceof UbusError && [3, 4, 6].includes(e.code)) {
      await execFile('/sbin/reboot', undefined, { retries: 0 }, client);
      showOverlay();
      return;
    }
    // No answer (-1) or timeout (7): the router may already be going down, so show the overlay.
    if (e instanceof UbusError && (e.code === -1 || e.code === 7)) { showOverlay(); return; }
    throw e; // a real refusal stays visible (no overlay was set)
  }
}

// ---- Timezones, Localtime & NTP --------------------------------------------
export const TIMEZONES: TzEntry[] = [
  { zonename: 'UTC', timezone: 'UTC' },
  { zonename: 'America/New_York', timezone: 'EST5EDT,M3.2.0,M11.1.0' },
  { zonename: 'America/Chicago', timezone: 'CST6CDT,M3.2.0,M11.1.0' },
  { zonename: 'America/Denver', timezone: 'MST7MDT,M3.2.0,M11.1.0' },
  { zonename: 'America/Los_Angeles', timezone: 'PST8PDT,M3.2.0,M11.1.0' },
  { zonename: 'America/Toronto', timezone: 'EST5EDT,M3.2.0,M11.1.0' },
  { zonename: 'America/Sao_Paulo', timezone: '<-03>3' },
  { zonename: 'Europe/London', timezone: 'GMT0BST,M3.5.0/1,M10.5.0' },
  { zonename: 'Europe/Paris', timezone: 'CET-1CEST,M3.5.0,M10.5.0/3' },
  { zonename: 'Europe/Berlin', timezone: 'CET-1CEST,M3.5.0,M10.5.0/3' },
  { zonename: 'Europe/Amsterdam', timezone: 'CET-1CEST,M3.5.0,M10.5.0/3' },
  { zonename: 'Europe/Warsaw', timezone: 'CET-1CEST,M3.5.0,M10.5.0/3' },
  { zonename: 'Asia/Dubai', timezone: '<+04>-4' },
  { zonename: 'Asia/Kolkata', timezone: 'IST-5:30' },
  { zonename: 'Asia/Dhaka', timezone: '<+06>-6' },
  { zonename: 'Asia/Bangkok', timezone: '<+07>-7' },
  { zonename: 'Asia/Singapore', timezone: '<+08>-8' },
  { zonename: 'Asia/Tokyo', timezone: 'JST-9' },
  { zonename: 'Asia/Seoul', timezone: 'KST-9' },
  { zonename: 'Australia/Sydney', timezone: 'AEST-10AEDT,M10.1.0,M4.1.0/3' },
  { zonename: 'Pacific/Auckland', timezone: 'NZST-12NZDT,M9.5.0,M4.1.0/3' }
];

export async function loadTimezones(): Promise<TzEntry[]> {
  try {
    // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","luci","getTimezones",{}]}'
    const r = await callChecked(Timezones, 'luci', 'getTimezones', {}, { retries: 0 });
    const list: TzEntry[] = [];
    for (const [zn, info] of Object.entries(r)) {
      if (info.tzstring) {
        list.push({ zonename: zn, timezone: info.tzstring });
      }
    }
    if (list.length > 5) {
      // OpenWrt's luci.getTimezones lists Continent/City entries and omits "UTC", which is the factory default in /etc/config/system.
      if (!list.some((t) => t.zonename === 'UTC')) {
        list.push({ zonename: 'UTC', timezone: 'UTC' });
      }
      return list.sort((a, b) => (a.zonename === 'UTC' ? -1 : b.zonename === 'UTC' ? 1 : a.zonename.localeCompare(b.zonename)));
    }
  } catch { /* fallback */ }
  return TIMEZONES;
}

/** Ensure the router's active timezone/zonename always has a matching option in `list`. */
export function normalizeTimezoneChoice(list: TzEntry[], cfg: Pick<SysCfg, 'zonename' | 'timezone'>): { list: TzEntry[]; zonename: string; timezone: string } {
  const zn = cfg.zonename || '';
  const tz = cfg.timezone || 'UTC';
  if (zn && list.some((t) => t.zonename === zn)) {
    return { list, zonename: zn, timezone: tz };
  }
  const byTz = list.find((t) => t.timezone === tz);
  if (!zn && byTz) {
    return { list, zonename: byTz.zonename, timezone: byTz.timezone };
  }
  const label = zn || tz;
  return {
    list: [{ zonename: label, timezone: tz }, ...list],
    zonename: label,
    timezone: tz
  };
}

export async function getLocalTime(client: UbusClient = defaultUbusClient): Promise<number | null> {
  try {
    const u = await client.call<{ result?: number; unixtime?: number }>('luci', 'getUnixtime', {}, { retries: 0 }).catch(() => null);
    const val = u?.unixtime ?? u?.result;
    if (typeof val === 'number') return val;
    const r = await client.call<{ result?: number }>('luci', 'getLocaltime', {}, { retries: 0 }).catch(() => null);
    if (typeof r?.result === 'number') return r.result;
    const info = await client.call<{ unixtime?: number; localtime?: number }>('system', 'info', {}, { retries: 0 }).catch(() => null);
    // Prefer the true epoch; `localtime` is shifted by the router's UTC offset (procd system.c).
    if (typeof info?.unixtime === 'number') return info.unixtime;
    return typeof info?.localtime === 'number' ? info.localtime : null;
  } catch { return null; }
}

export async function syncTimeWithBrowser(client: UbusClient = defaultUbusClient): Promise<void> {
  const unixtime = Math.floor(Date.now() / 1000);
  // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","luci","setLocaltime",{"localtime":1733300000}]}'
  await client.call('luci', 'setLocaltime', { localtime: unixtime }, { retries: 0 });
}

export async function loadNtp(client: UbusClient = defaultUbusClient): Promise<{ enabled: boolean; servers: string[] }> {
  const v: UciSection = await getUciSection('system', 'ntp', client).catch(() => ({}));
  const servers = Array.isArray(v.server) ? v.server.map(String) : v.server ? String(v.server).split(/\s+/) : [];
  return { enabled: v.enabled !== '0', servers };
}

export async function saveNtp(enabled: boolean, servers: string[]): Promise<void> {
  const bad = servers.find((v) => !isHostnameOrIp(v));
  if (bad !== undefined) throw new Error(tr('system.isNotAValidNtp', '"{bad}" is not a valid NTP server name or address.', { bad }));
  await uciSet('system', 'ntp', { enabled: enabled ? '1' : '0', server: servers });
  await uciApply();
}

// ---- Dropbear SSH & Authorized Keys ----------------------------------------
export interface SshCfg {
  id: string;
  installed: boolean;
  port: string;
  passwordAuth: boolean;
  rootPasswordAuth: boolean;
  keys: string;
  /** The key file could not be read: saving would erase it. */
  keysUnread?: boolean;
}

export async function loadSsh(): Promise<SshCfg> {
  try {
    const values = await getUciConfig('dropbear');
    let id = '@dropbear[0]', s: UciSection = {};
    for (const [k, v] of Object.entries(values)) {
      if (v['.type'] === 'dropbear') { id = k; s = v; break; }
    }
    const keys = await readFileOrEmpty('/etc/dropbear/authorized_keys').catch(() => null);
    return {
      id,
      installed: true,
      port: optOr(s.Port, '22'),
      passwordAuth: s.PasswordAuth !== 'off' && s.PasswordAuth !== '0',
      rootPasswordAuth: s.RootPasswordAuth !== 'off' && s.RootPasswordAuth !== '0',
      keys: keys ?? '',
      ...(keys === null ? { keysUnread: true } : {})
    };
  } catch {
    return { id: '', installed: false, port: '22', passwordAuth: true, rootPasswordAuth: true, keys: '' };
  }
}

const SSH_KEY_LINE = /^(?:[^\s]+\s+)?(ssh-(?:rsa|ed25519|dss)|ecdsa-sha2-nistp\d+|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)\s+[A-Za-z0-9+/=]+/;

/** Public keys in an authorized_keys text (comments and blank lines ignored). */
export function sshKeyCount(keys: string): number {
  return String(keys ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && SSH_KEY_LINE.test(l)).length;
}

/** Why these SSH settings would lock everyone out of SSH, or '' when safe. */
export function sshLockoutProblem(c: Pick<SshCfg, 'passwordAuth' | 'rootPasswordAuth' | 'keys'>): string {
  if ((!c.passwordAuth || !c.rootPasswordAuth) && sshKeyCount(c.keys) === 0) {
    return 'Add at least one SSH public key before turning off password login, or nobody could sign in over SSH.';
  }
  return '';
}

/** What else on this router answers on `port` (TCP): SSH there would not start, or would take the page away. */
async function sshPortTaken(port: string): Promise<string> {
  const web = await getUciConfig('uhttpd').catch(noUciIfMissing);
  const ports = Object.values(web)
    .filter((s) => s['.type'] === 'uhttpd')
    .flatMap((s) => [s.listen_http, s.listen_https])
    .flatMap((v) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/\s+/) : []))
    .map((v) => v.slice(v.lastIndexOf(':') + 1));
  if (ports.includes(port)) {
    return tr('system.sshPortIsWeb', 'Port {port} is used by the web page of this router. Choose another port for SSH.', { port });
  }
  return port === '53' ? tr('system.sshPortIsDns', 'Port 53 is used by the DNS server of this router. Choose another port for SSH.') : '';
}

export async function saveSsh(c: SshCfg): Promise<void> {
  if (c.keysUnread) {
    throw new Error(tr('system.sshKeysUnread', 'The SSH keys on the router could not be read, so nothing was saved. Reload the page and try again.'));
  }
  const problem = sshLockoutProblem(c);
  if (problem) throw new Error(problem);
  const port = c.port.trim() || '22';
  if (!isIntIn(port, 1, 65535)) throw new Error(tr('system.sshPortMustBeBetween', 'SSH port must be between 1 and 65535.'));
  const taken = await sshPortTaken(port);
  if (taken) throw new Error(taken);
  // Keys first: password login is only switched off once the keys that replace it are on disk.
  try {
    await call('file', 'write', { path: '/etc/dropbear/authorized_keys', data: c.keys, mode: 0o600 });
  } catch (e) {
    throw Object.assign(new Error(tr('system.couldNotWriteTheSsh', 'Could not write the SSH keys ({v}); nothing was changed.', { v: errorText(e, tr('system.routerError', 'router error')) })), { cause: e });
  }
  await uciSet('dropbear', c.id, {
    Port: port,
    PasswordAuth: c.passwordAuth ? 'on' : 'off',
    RootPasswordAuth: c.rootPasswordAuth ? 'on' : 'off'
  });
  // Rollback-protected (C-76): a bad port/auth change reverts by itself if the router stops answering.
  await applyWithVerifiedConfirm({ configs: ['dropbear'] });
  try {
    await call('rc', 'init', { name: 'dropbear', action: 'restart' });
  } catch (e) {
    throw Object.assign(new Error(tr('system.settingsSavedButTheSsh', 'Settings saved, but the SSH server did not restart ({v}). The new settings apply after its next restart.', { v: errorText(e, tr('system.routerError', 'router error')) })), { cause: e });
  }
}

// ---- HTTPS redirect (uhttpd) & LEDs ----------------------------------------
export async function loadHttpsRedirect(): Promise<boolean> {
  return (await getUciOption('uhttpd', 'main', 'redirect_https').catch(() => null)) === '1';
}

/**
 * Why turning on the HTTP->HTTPS redirect would strand the browser, or '' when it is safe.
 * Mirrors the 91-flux-https guard: an HTTPS listener must be configured AND a TLS library
 * (any libustream-* variant ships /lib/libustream-ssl.so) must be installed.
 */
export async function httpsRedirectProblem(client: UbusClient = defaultUbusClient): Promise<string> {
  const value = await getUciOption('uhttpd', 'main', 'listen_https', client).catch(() => null);
  const listen = ([] as unknown[]).concat(value ?? []).filter((v) => String(v ?? '').trim());
  if (!listen.length) {
    return 'uhttpd has no HTTPS listener (uhttpd.main.listen_https is empty). Install flux-full or configure HTTPS first.';
  }
  const tls = await callChecked(FileStat, 'file', 'stat', { path: '/lib/libustream-ssl.so' }, { retries: 0 }, client).catch(() => null);
  if (!tls || !(tls.type || tls.size != null || tls.inode != null)) {
    return 'No TLS library is installed (/lib/libustream-ssl.so is missing), so uhttpd cannot serve HTTPS.';
  }
  return '';
}

/**
 * Toggle the uhttpd HTTP->HTTPS redirect with apply-with-rollback. The caller must start
 * the interactive confirm (with an https:// hand-off when the page is on plain HTTP).
 */
export async function setHttpsRedirect(on: boolean): Promise<void> {
  if (on) {
    const problem = await httpsRedirectProblem();
    if (problem) throw new Error(problem);
  }
  await uciSet('uhttpd', 'main', { redirect_https: on ? '1' : '0' });
  await uciApplyRollback(120);
  await execFile('/etc/init.d/uhttpd', ['reload']).catch(() => {});
}

export type NetdevMode =
  | 'link'
  | 'link_10'
  | 'link_100'
  | 'link_1000'
  | 'link_2500'
  | 'link_5000'
  | 'link_10000'
  | 'half_duplex'
  | 'full_duplex'
  | 'tx'
  | 'rx';

export const NETDEV_MODE_OPTIONS: { value: NetdevMode; label: string }[] = [
  { value: 'link', label: 'Link On' },
  { value: 'link_10', label: 'Link 10M On' },
  { value: 'link_100', label: 'Link 100M On' },
  { value: 'link_1000', label: 'Link 1G On' },
  { value: 'link_2500', label: 'Link 2.5G On' },
  { value: 'link_5000', label: 'Link 5G On' },
  { value: 'link_10000', label: 'Link 10G On' },
  { value: 'half_duplex', label: 'Half Duplex' },
  { value: 'full_duplex', label: 'Full Duplex' },
  { value: 'tx', label: 'Transmit' },
  { value: 'rx', label: 'Receive' }
];

export interface LedCfg {
  id: string;
  name: string;
  sysfs: string;
  trigger: string;
  defaultOn: boolean;
  dev: string;
  interval: string;
  mode: NetdevMode[];
  delayon: string;
  delayoff: string;
  triggers: { value: string; label: string }[];
}

export interface SysfsLedInfo {
  sysfs: string;
  activeTrigger: string;
  triggers: { value: string; label: string }[];
  brightness?: number | undefined;
  maxBrightness?: number | undefined;
}

export const LED_TRIGGERS = [
  { value: 'default-on', label: 'Always On (default-on)' },
  { value: 'heartbeat', label: 'Heartbeat (heartbeat)' },
  { value: 'netdev', label: 'Network Activity (netdev)' },
  { value: 'none', label: 'Always Off (none)' },
  { value: 'timer', label: 'Blink Timer (timer)' }
];

const SUPPORTED_LED_TRIGGERS = new Set(LED_TRIGGERS.map((t) => t.value));
const LED_TRIGGER_LABELS: Record<string, string> = Object.fromEntries(
  LED_TRIGGERS.map((t) => [t.value, t.label])
);
const SYSFS_LED_RE = /^[a-zA-Z0-9:._-]+$/;
const NETDEV_MODES: NetdevMode[] = NETDEV_MODE_OPTIONS.map((m) => m.value);

function friendlyTriggerLabel(value: string): string {
  return LED_TRIGGER_LABELS[value] ?? value;
}

function parseNetdevModes(raw: unknown): NetdevMode[] {
  const tokens = Array.isArray(raw)
    ? raw.map((x) => String(x).trim())
    : typeof raw === 'string'
      ? raw.trim().split(/\s+/)
      : [];
  const valid = tokens.filter((t): t is NetdevMode => (NETDEV_MODES as string[]).includes(t));
  return Array.from(new Set(valid));
}

async function restartLedService(): Promise<void> {
  await call('rc', 'init', { name: 'led', action: 'restart' }, { retries: 0 }).catch(() => {});
}

/** Parse `/sys/class/leds/<sysfs>/trigger` content (space-separated, active trigger in `[brackets]`). */
export function parseLedTriggers(raw: string): string[] {
  const seen = new Set<string>();
  for (const tok of String(raw || '').trim().split(/\s+/)) {
    const clean = tok.replace(/^\[|\]$/g, '').trim();
    if (clean) seen.add(clean);
  }
  return Array.from(seen);
}

export function buildLedTriggerOptions(sysfsTriggers: string[], current = ''): { value: string; label: string }[] {
  // Match LuCI leds.js: intersect kernel triggers from luci.getLEDs with the UI-supported triggers.
  const supportedFromKernel = sysfsTriggers.length
    ? LED_TRIGGERS.map((t) => t.value).filter((v) => sysfsTriggers.includes(v))
    : [];
  const base = supportedFromKernel.length ? supportedFromKernel : LED_TRIGGERS.map((t) => t.value);
  const seen = new Set<string>(base);
  if (current) seen.add(current);
  return Array.from(seen)
    .filter((v) => SUPPORTED_LED_TRIGGERS.has(v) || v === current)
    .map((value) => ({
      value,
      label: friendlyTriggerLabel(value)
    }));
}

/** Normalize `ubus call luci getLEDs` output across modern rpcd-mod-luci (`{ [sysfs]: {...} }`) and legacy `{ leds: [...] }`. */
export function parseLuciGetLeds(raw: unknown): SysfsLedInfo[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const out: SysfsLedInfo[] = [];

  if (Array.isArray(obj.leds)) {
    for (const item of obj.leds) {
      const sysfs = String(item?.sysfs ?? item?.name ?? '').trim();
      if (!sysfs || !SYSFS_LED_RE.test(sysfs)) continue;
      const trigs = Array.isArray(item?.triggers) ? item.triggers.map(String).filter(Boolean) : [];
      const active = String(item?.active_trigger ?? item?.trigger ?? '');
      out.push({
        sysfs,
        activeTrigger: active,
        triggers: buildLedTriggerOptions(trigs, active),
        brightness: typeof item?.brightness === 'number' ? item.brightness : undefined,
        maxBrightness: typeof item?.max_brightness === 'number' ? item.max_brightness : undefined
      });
    }
  } else {
    for (const [sysfs, value] of Object.entries(obj)) {
      if (!value || typeof value !== 'object' || !SYSFS_LED_RE.test(sysfs)) continue;
      const info = value as Record<string, unknown>;
      const trigs = Array.isArray(info.triggers) ? info.triggers.map(String).filter(Boolean) : [];
      const active = String(info.active_trigger ?? info.trigger ?? '');
      out.push({
        sysfs,
        activeTrigger: active,
        triggers: buildLedTriggerOptions(trigs, active),
        brightness: typeof info.brightness === 'number' ? info.brightness : undefined,
        maxBrightness: typeof info.max_brightness === 'number' ? info.max_brightness : undefined
      });
    }
  }

  return out.sort((a, b) => a.sysfs.localeCompare(b.sysfs));
}

/** Fetch live hardware LEDs and their kernel triggers via LuCI's `luci.getLEDs` RPC. */
export async function loadHardwareLeds(): Promise<SysfsLedInfo[]> {
  try {
    // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","luci","getLEDs",{}]}'
    return parseLuciGetLeds(await call<unknown>('luci', 'getLEDs', {}, { retries: 0 }));
  } catch {
    return [];
  }
}

export async function loadLedSysfsHints(): Promise<{ name: string; sysfs: string }[]> {
  try {
    const b = await callChecked(BoardJson, 'luci-rpc', 'getBoardJSON', {}, { retries: 0 });
    const out: { name: string; sysfs: string }[] = [];
    for (const [k, v] of Object.entries(b.led)) {
      const sysfs = (v.sysfs ?? '').trim();
      if (!sysfs || !SYSFS_LED_RE.test(sysfs)) continue;
      out.push({ name: v.name || k, sysfs });
    }
    return out;
  } catch {
    return [];
  }
}

export type LedNetDeviceKind = 'bridge' | 'switch' | 'port' | 'vlan' | 'eth' | 'wifi';

export interface LedNetDeviceOption {
  value: string;
  label: string;
  kind: LedNetDeviceKind;
}

function formatWifiModeLabel(raw: unknown): string {
  const m = String(raw ?? '').trim().toLowerCase();
  if (m === 'sta' || m === 'client') return 'Client';
  if (m === 'mesh' || m === 'mesh point') return 'Mesh Point';
  if (m === 'adhoc' || m === 'ad-hoc') return 'Ad-Hoc';
  if (m === 'monitor') return 'Monitor';
  if (m === 'wds') return 'WDS';
  return 'Master';
}

function toNetList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(/\s+/).map((s) => s.trim()).filter(Boolean);
  return [];
}

// Router JSON read by buildLedNetDevices. Every field is optional and unknown until checked:
// these come from network.device status, network.interface dump, network.wireless status,
// uci wireless and luci-rpc getNetworkDevices/getWirelessDevices.
interface NetDev {
  [field: string]: unknown;
  type?: unknown;
  devtype?: unknown;
  conduit?: unknown;
  parent?: unknown;
  bridge?: unknown;
  'bridge-members'?: unknown;
  networks?: unknown;
  wireless?: unknown;
  iwinfo?: { mode?: unknown; ssid?: unknown };
}
interface WifiTreeIface {
  ifname?: unknown;
  section?: unknown;
  config?: { ifname?: unknown; mode?: unknown; ssid?: unknown; network?: unknown };
  iwinfo?: { mode?: unknown; ssid?: unknown };
}
type WifiTree = Record<string, { interfaces?: WifiTreeIface[] } | null | undefined>;
type UciWifiSection = { mode?: unknown; ssid?: unknown; network?: unknown };
/** A plain object from unvalidated router JSON, typed as the optional-unknown shape T; else undefined. */
const objOf = <T>(v: unknown): T | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as T) : undefined);

/** Build LuCI-style netdev device options (e.g. `Wireless Network: Master "SSID" (lan)`, `Bridge: "br-lan" (lan)`). */
export function buildLedNetDevices(
  devStatus: Record<string, NetDev | undefined> = {},
  ifaceDump: { interface?: Array<{ interface?: unknown; l3_device?: unknown; device?: unknown }> } = {},
  wifiStatus: WifiTree = {},
  uciWireless: Record<string, unknown> = {},
  luciNetDevicesRaw: Record<string, unknown> = {},
  luciWireless: Record<string, unknown> = {}
): LedNetDeviceOption[] {
  const luciNetDevices: Record<string, NetDev | undefined> = {};
  for (const [k, v] of Object.entries(luciNetDevicesRaw ?? {})) luciNetDevices[k] = objOf<NetDev>(v);
  const ifacesByDev = new Map<string, string[]>();
  const addIfaceDev = (dev: string, ifcName: string) => {
    if (!dev || dev === 'lo' || !ifcName || ifcName === 'loopback') return;
    const list = ifacesByDev.get(dev) ?? [];
    if (!list.includes(ifcName)) list.push(ifcName);
    ifacesByDev.set(dev, list);
  };

  for (const ifc of ifaceDump?.interface ?? []) {
    const ifcName = String(ifc?.interface ?? '').trim();
    if (!ifcName || ifcName === 'loopback') continue;
    addIfaceDev(String(ifc?.l3_device ?? '').trim(), ifcName);
    addIfaceDev(String(ifc?.device ?? '').trim(), ifcName);
  }
  for (const [devName, ldev] of Object.entries(luciNetDevices ?? {})) {
    for (const netName of toNetList(ldev?.networks)) addIfaceDev(devName, netName);
  }

  const wifiByIfname = new Map<string, { mode: string; ssid: string; networks: string[] }>();
  const ingestWifiTree = (tree: Record<string, unknown>) => {
    for (const raw of Object.values(tree ?? {})) {
      const radio = objOf<{ interfaces?: unknown }>(raw);
      if (!radio || !Array.isArray(radio.interfaces)) continue;
      for (const item of radio.interfaces) {
        const iface = objOf<WifiTreeIface>(item);
        const ifname = String(iface?.ifname || iface?.config?.ifname || '').trim();
        if (!ifname) continue;
        const secName = String(iface?.section ?? '').trim();
        const uciSec = secName ? objOf<UciWifiSection>(uciWireless?.[secName]) : undefined;
        const cfg = objOf<NonNullable<WifiTreeIface['config']>>(iface?.config) ?? {};
        const iw = objOf<NonNullable<WifiTreeIface['iwinfo']>>(iface?.iwinfo) ?? {};
        const prev = wifiByIfname.get(ifname);
        const rawMode = iw.mode || cfg.mode || uciSec?.mode || '';
        const mode = rawMode ? formatWifiModeLabel(rawMode) : (prev?.mode ?? 'Master');
        const ssid = String(iw.ssid ?? cfg.ssid ?? uciSec?.ssid ?? '').trim() || prev?.ssid || '';
        const nets = Array.from(new Set([
          ...(prev?.networks ?? []),
          ...toNetList(cfg.network),
          ...toNetList(uciSec?.network)
        ]));
        wifiByIfname.set(ifname, { mode, ssid, networks: nets });
      }
    }
  };
  ingestWifiTree(luciWireless);
  ingestWifiTree(wifiStatus);

  for (const [devName, ldev] of Object.entries(luciNetDevices ?? {})) {
    if (!ldev?.wireless && !ldev?.iwinfo?.ssid) continue;
    const prev = wifiByIfname.get(devName);
    const iw = ldev?.iwinfo ?? {};
    wifiByIfname.set(devName, {
      mode: iw.mode ? formatWifiModeLabel(iw.mode) : (prev?.mode ?? 'Master'),
      ssid: String(iw.ssid ?? '').trim() || prev?.ssid || '',
      networks: prev?.networks?.length ? prev.networks : (ifacesByDev.get(devName) ?? [])
    });
  }

  const conduits = new Set<string>();
  let hasDsaPort = false;
  for (const [devName, d] of Object.entries(devStatus ?? {})) {
    const ld = luciNetDevices?.[devName];
    const devtype = d?.devtype ?? ld?.devtype;
    if (devtype === 'dsa') {
      hasDsaPort = true;
      const conduit = d?.conduit ?? ld?.conduit ?? d?.parent ?? ld?.parent;
      if (typeof conduit === 'string' && conduit) conduits.add(conduit);
    }
  }
  for (const ld of Object.values(luciNetDevices ?? {})) {
    if (ld?.devtype === 'dsa') {
      hasDsaPort = true;
      const conduit = ld?.conduit ?? ld?.parent;
      if (typeof conduit === 'string' && conduit) conduits.add(conduit);
    }
  }
  if (hasDsaPort) {
    for (const [name, d] of Object.entries(devStatus ?? {})) {
      const ld = luciNetDevices?.[name];
      const isBridge = d?.type === 'bridge' || d?.devtype === 'bridge' || Array.isArray(d?.['bridge-members']) || Boolean(ld?.bridge);
      if (/^eth\d+$/.test(name) && !isBridge && !name.includes('.') && !ifacesByDev.has(name)) {
        conduits.add(name);
      }
    }
  }

  const allNames = new Set<string>([
    ...Object.keys(devStatus ?? {}),
    ...Object.keys(luciNetDevices ?? {}),
    ...wifiByIfname.keys()
  ]);

  const out: { value: string; label: string; kind: LedNetDeviceKind; rank: number }[] = [];
  for (const name of allNames) {
    if (!name || name === 'lo') continue;
    const d = devStatus?.[name];
    const ld = luciNetDevices?.[name];
    const nets = ifacesByDev.get(name);
    const netTag = nets?.length ? ` (${nets.join(', ')})` : '';
    const isBridge = d?.type === 'bridge' || d?.devtype === 'bridge' || Array.isArray(d?.['bridge-members']) || Boolean(ld?.bridge) || ld?.type === 'bridge';
    const devtype = d?.devtype ?? ld?.devtype;
    let label: string;
    let kind: LedNetDeviceKind;
    let rank: number;

    const wifi = wifiByIfname.get(name);
    if (wifi || ld?.wireless || devtype === 'wlan') {
      const mode = wifi?.mode ?? 'Master';
      const ssid = wifi?.ssid || '';
      const wNet = wifi?.networks?.length ? ` (${wifi.networks.join(', ')})` : netTag;
      label = ssid
        ? `Wireless Network: ${mode} "${ssid}"${wNet}`
        : `Wireless Network: ${mode} "${name}"${wNet}`;
      kind = 'wifi';
      rank = 5;
    } else if (isBridge) {
      label = `Bridge: "${name}"${netTag}`;
      kind = 'bridge';
      rank = 0;
    } else if (conduits.has(name)) {
      label = `Ethernet Switch: "${name}"${netTag}`;
      kind = 'switch';
      rank = 1;
    } else if (devtype === 'dsa' || /^(lan|wan|sfp)/i.test(name)) {
      label = `Switch port: "${name}"${netTag}`;
      kind = 'port';
      rank = 2;
    } else if (devtype === 'vlan' || name.includes('.')) {
      label = `VLAN Interface: "${name}"${netTag}`;
      kind = 'vlan';
      rank = 4;
    } else {
      label = `Ethernet Adapter: "${name}"${netTag}`;
      kind = 'eth';
      rank = 3;
    }

    out.push({ value: name, label, kind, rank });
  }

  out.sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label, undefined, { numeric: true }));
  return out.map(({ value, label, kind }) => ({ value, label, kind }));
}

const plainOrEmpty = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {};

export async function loadLedNetDevices(): Promise<LedNetDeviceOption[]> {
  try {
    const res = await callBatch([
      { object: 'network.device', method: 'status', params: {} },
      { object: 'network.interface', method: 'dump', params: {} },
      { object: 'network.wireless', method: 'status', params: {} },
      { object: 'luci-rpc', method: 'getNetworkDevices', params: {} },
      { object: 'luci-rpc', method: 'getWirelessDevices', params: {} }
    ]);
    // A failed or malformed entry reads as "no data". The two luci-rpc trees stay raw: buildLedNetDevices
    // checks every field it reads from them.
    const devStatus = batchReply(res[0], DeviceStatusMap, 'network.device.status') ?? {};
    const ifaceDump = batchReply(res[1], InterfaceDump, 'network.interface.dump') ?? { interface: [] };
    const wifiStatus = batchReply(res[2], WirelessStatus, 'network.wireless.status') ?? {};
    const luciNetDevices = plainOrEmpty(res[3]?.ok ? res[3].data : null);
    const luciWireless = plainOrEmpty(res[4]?.ok ? res[4].data : null);

    let opts = buildLedNetDevices(devStatus, ifaceDump, wifiStatus, {}, luciNetDevices, luciWireless);
    const hasMissingSsid = opts.some((o) => o.kind === 'wifi' && o.label.includes(`"${o.value}"`));
    if (hasMissingSsid || !Object.keys(luciWireless).length) {
      const uciValues = await getUciConfig('wireless').catch(() => ({}));
      if (Object.keys(uciValues).length) {
        opts = buildLedNetDevices(devStatus, ifaceDump, wifiStatus, uciValues, luciNetDevices, luciWireless);
      }
    }
    return opts;
  } catch {
    return [];
  }
}

export async function loadLeds(): Promise<LedCfg[]> {
  const [r, hwLeds] = await Promise.all([
    getUciConfig('system').catch(() => ({}) as Record<string, UciSection>),
    loadHardwareLeds()
  ]);
  const hwMap = new Map(hwLeds.map((h) => [h.sysfs, h]));
  const entries: LedCfg[] = [];
  for (const [id, s] of Object.entries(r)) {
    if (s['.type'] === 'led') {
      const sysfs = String(s.sysfs || '');
      const trigger = String(s.trigger || 'default-on');
      const hw = hwMap.get(sysfs);
      const rawTriggers = hw ? hw.triggers.map((t) => t.value) : [];
      entries.push({
        id,
        name: String(s.name || s.sysfs || id),
        sysfs,
        trigger,
        defaultOn: s.default !== '0',
        dev: String(s.dev || ''),
        interval: s.interval != null ? String(s.interval) : '',
        mode: parseNetdevModes(s.mode),
        delayon: String(s.delayon ?? '500'),
        delayoff: String(s.delayoff ?? '500'),
        triggers: buildLedTriggerOptions(rawTriggers, trigger)
      });
    }
  }
  await Promise.all(
    entries.map(async (led) => {
      if (hwMap.has(led.sysfs)) return;
      if (!led.sysfs || !SYSFS_LED_RE.test(led.sysfs)) return;
      try {
        const res = await call<{ data?: string }>('file', 'read', {
          path: `/sys/class/leds/${led.sysfs}/trigger`
        });
        const parsed = parseLedTriggers(res?.data ?? '');
        if (parsed.length) led.triggers = buildLedTriggerOptions(parsed, led.trigger);
      } catch { /* fall back to LED_TRIGGERS when ACL/sysfs unavailable */ }
    })
  );
  return entries;
}

function buildLedUciValues(led: Omit<LedCfg, 'id' | 'triggers'>): Record<string, unknown> {
  const trigger = led.trigger.trim() || 'default-on';
  const sysfs = led.sysfs.trim();
  if (sysfs && !SYSFS_LED_RE.test(sysfs)) {
    throw new Error(tr('system.sysfsLedNameMayOnly', 'Sysfs LED name may only contain letters, numbers, :, ., _, and -.'));
  }
  const vals: Record<string, unknown> = {
    name: led.name.trim() || sysfs || 'LED',
    trigger,
    default: trigger === 'none' ? '0' : (led.defaultOn ? '1' : '0')
  };
  if (sysfs) vals.sysfs = sysfs;
  if (trigger === 'netdev') {
    if (led.dev.trim()) vals.dev = led.dev.trim();
    const modes = (led.mode ?? []).filter((m) => (NETDEV_MODES as string[]).includes(m));
    if (modes.length) vals.mode = modes;
    const iv = String(led.interval ?? '').trim();
    if (iv) {
      const ivMs = Math.min(60000, Math.max(10, Math.trunc(Number(iv) || 50)));
      vals.interval = String(ivMs);
    }
  }
  if (trigger === 'timer') {
    const onMs = Math.min(60000, Math.max(1, Math.trunc(Number(led.delayon) || 500)));
    const offMs = Math.min(60000, Math.max(1, Math.trunc(Number(led.delayoff) || 500)));
    vals.delayon = String(onMs);
    vals.delayoff = String(offMs);
  }
  return vals;
}

export async function saveLed(led: LedCfg): Promise<void> {
  const vals = buildLedUciValues(led);
  await uciSet('system', led.id, vals);
  if (vals.trigger !== 'netdev') {
    await uciDelete('system', led.id, 'dev').catch(() => {});
    await uciDelete('system', led.id, 'mode').catch(() => {});
    await uciDelete('system', led.id, 'interval').catch(() => {});
  } else {
    if (!vals.dev) await uciDelete('system', led.id, 'dev').catch(() => {});
    if (!vals.mode) await uciDelete('system', led.id, 'mode').catch(() => {});
    if (!vals.interval) await uciDelete('system', led.id, 'interval').catch(() => {});
  }
  if (vals.trigger !== 'timer') {
    await uciDelete('system', led.id, 'delayon').catch(() => {});
    await uciDelete('system', led.id, 'delayoff').catch(() => {});
  }
  await uciDelete('system', led.id, LED_PREV_TRIGGER);
  await uciDelete('system', led.id, LED_PREV_DEFAULT);
  await uciApply();
  await restartLedService();
}

export async function addLed(led: Omit<LedCfg, 'id' | 'triggers'>): Promise<string> {
  if (!led.sysfs.trim()) throw new Error(tr('system.enterASysfsLedName', 'Enter a sysfs LED name (e.g. green:wan).'));
  const vals = buildLedUciValues(led);
  const res = await uciAdd('system', 'led', undefined, vals);
  await uciApply();
  await restartLedService();
  return String(res?.section ?? '');
}

export async function deleteLed(id: string): Promise<void> {
  await uciDelete('system', id);
  await uciApply();
  await restartLedService();
}

// Night mode remembers each LED's trigger in these options so turning the LEDs back on restores it.
const LED_PREV_TRIGGER = 'flux_prev_trigger';
const LED_PREV_DEFAULT = 'flux_prev_default';

export async function setAllLeds(on: boolean): Promise<void> {
  const light = await stageNetLedDark(!on); // the internet status light has no LED rule of its own
  const values = await getUciConfig('system').catch(() => ({}) as Record<string, UciSection>);
  let changed = false;
  for (const [id, s] of Object.entries(values)) {
    if (s['.type'] !== 'led') continue;
    const trigger = String(s.trigger || 'default-on');
    if (on) {
      const prev = String(s[LED_PREV_TRIGGER] ?? '');
      if (prev) {
        await uciSet('system', id, { trigger: prev, default: s[LED_PREV_DEFAULT] === '0' ? '0' : '1' });
        await uciDelete('system', id, LED_PREV_TRIGGER);
        await uciDelete('system', id, LED_PREV_DEFAULT);
      } else {
        await uciSet('system', id, { trigger: 'default-on', default: '1' }); // nothing remembered (older night mode)
      }
    } else {
      if (trigger !== 'none' && !s[LED_PREV_TRIGGER]) {
        await uciSet('system', id, { [LED_PREV_TRIGGER]: trigger, [LED_PREV_DEFAULT]: s.default === '0' ? '0' : '1' });
      }
      await uciSet('system', id, { trigger: 'none', default: '0' });
    }
    changed = true;
  }
  if (changed || light) await uciApply();
  if (changed) await restartLedService();
}

// ---- Scheduled reboot (preserved for ui-checks.cjs) ------------------------
const CRON_PATH = '/etc/crontabs/root';
const CRON_MARK = '# flux-reboot';

export interface RebootSchedule {
  enabled: boolean;
  hour: number;
  minute: number;
  day: string;
}

async function readCron(): Promise<string> {
  try {
    return await readFileText(CRON_PATH);
  } catch (e) {
    if (e instanceof UbusError && e.code === 4) return '';
    throw e;
  }
}

/** Is this line of the task list the reboot set under Administration? */
export const isRebootTask = (command: string): boolean => command.includes(CRON_MARK);

/** Day and time of the reboot line; null when it was given a schedule by hand that this form cannot show. */
export function rebootOf(schedule: string): RebootSchedule | null {
  const m = schedule.trim().match(/^(\d+)\s+(\d+)\s+\*\s+\*\s+(\S+)$/);
  if (!m) return null;
  const s = { enabled: true, minute: Number(m[1]), hour: Number(m[2]), day: m[3] === '7' ? '0' : m[3]! };
  return rebootTimeProblem(s) ? null : s;
}

export async function loadRebootSchedule(): Promise<RebootSchedule> {
  const line = (await readCron().catch(() => '')).split('\n').find((l) => l.includes(CRON_MARK));
  const def: RebootSchedule = { enabled: false, hour: 4, minute: 0, day: '*' };
  if (!line) return def;
  // Set by hand to something else: no time is shown, instead of one the router does not use.
  return rebootOf(line.trim().split(/\s+/).slice(0, 5).join(' ')) ?? { ...def, enabled: true, hour: NaN, minute: NaN };
}

/** Why the router cannot restart at this time, or ''. Never turned into another time: midnight is a time someone chooses. */
export function rebootTimeProblem(s: RebootSchedule): string {
  const whole = (v: number, max: number) => Number.isInteger(v) && v >= 0 && v <= max;
  if (s.enabled && !(whole(s.hour, 23) && whole(s.minute, 59) && /^(\*|[0-6])$/.test(s.day)))
    return tr('system.rebootTime', 'Choose a day and a time between 00:00 and 23:59.');
  return '';
}

export async function saveRebootSchedule(s: RebootSchedule): Promise<void> {
  const bad = rebootTimeProblem(s);
  if (bad) throw new Error(bad);
  const lines = s.enabled ? [`${s.minute} ${s.hour} * * ${s.day} /sbin/reboot ${CRON_MARK}`] : [];
  // Shared crontab writer (C-79): one re-read, only the marker line changes.
  await editCrontab((cur) => replaceMarkedCronLines(cur, [CRON_MARK], lines));
}

// ---- Default page: make http://router/ open Flux ----------------------
const HOME = 'flux-home.html';

async function indexPages(): Promise<string[]> {
  const value = await getUciOption('uhttpd', 'main', 'index_page').catch(() => null);
  return ([] as unknown[]).concat(value ?? []).map(String);
}

export async function loadDefaultPage(): Promise<boolean> {
  return (await indexPages()).includes(HOME);
}

export async function setDefaultPage(on: boolean): Promise<void> {
  const rest = (await indexPages()).filter((v) => v !== HOME);
  const list = on ? [HOME, ...(rest.length ? rest : ['index.html'])] : rest;
  if (list.length && !(list.length === 1 && list[0] === 'index.html')) {
    await uciSet('uhttpd', 'main', { index_page: list });
  } else {
    await uciDelete('uhttpd', 'main', 'index_page').catch(() => {});
  }
  // Applying already reloads uhttpd (its procd trigger); a second reload here would run after the change was
  // confirmed, when the router can no longer undo it (S-37).
  await applyWithVerifiedConfirm({ configs: ['uhttpd'] });
}

/** True when LuCI's page is on this router: its file, or its answer when the file may not be read. */
export async function luciInstalled(): Promise<boolean> {
  try {
    const r = await callChecked(FileStat, 'file', 'stat', { path: '/www/cgi-bin/luci' }, { retries: 0 });
    if (r.type || r.size != null || r.inode != null) return true;
  } catch {
    /* ask the web server instead */
  }
  try {
    const res = await fetch('/cgi-bin/luci', { method: 'HEAD' });
    return res.ok || res.status === 403;
  } catch {
    return false;
  }
}
