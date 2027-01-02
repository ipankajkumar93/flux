import { tr } from './i18n';
import { OPENWRT_LAN_IP } from './defaults';
import { defaultUbusClient, type UbusClient } from './ubus';
import { getUciConfig, readFileOrEmpty, type UciSection } from './schemas';
import { resolveWanSection } from './wan';
import { isHostnameOrIp, isIpv4, isIpv6 } from './validate';
import { isNotPresent } from './errors';
import { statExists } from './capabilities';
import { execFile, type ExecResult } from './exec';

export interface Feature {
  id: string;
  label: string;
  desc: string;
  pkg: string;
  config: string;
  section: string;
  option: string;
  installed: boolean;
  enabled: boolean;
  link?: string;
  /** HW-40: a file the package ships and removes (VERIFIED `apk info -L` on 25.12.7); apk keeps a changed config. */
  bin: string;
}

const DEFS: Omit<Feature, 'installed' | 'enabled'>[] = [
  { id: 'adblock', label: 'Block ads & trackers', desc: 'Removes most ads and hidden trackers for every device.', pkg: 'adblock', config: 'adblock', section: 'global', option: 'adb_enabled', bin: '/usr/bin/adblock.sh' },
  { id: 'banip', label: 'Block dangerous sites', desc: 'Blocks known malicious and abuse IPs using threat feeds.', pkg: 'banip', config: 'banip', section: 'global', option: 'ban_enabled', bin: '/usr/bin/banip-service.sh' }
];

function findGlobal(values: Record<string, UciSection>, type: string): { id: string; s: UciSection } | null {
  for (const [id, s] of Object.entries(values)) {
    if (s['.type'] === type) return { id, s };
  }
  return null;
}

export async function loadProtection(client: UbusClient = defaultUbusClient): Promise<Feature[]> {
  const out: Feature[] = [];
  for (const d of DEFS) {
    try {
      const g = findGlobal(await getUciConfig(d.config, client), d.config);
      if (!(await statExists([d.bin], client))) { out.push({ ...d, installed: false, enabled: false }); continue; }
      const section = g?.id ?? d.section;
      const enabled = (g?.s[d.option] ?? '0') === '1';
      out.push({ ...d, section, installed: true, enabled });
    } catch (e) {
      if (!isNotPresent(e)) throw e; // a failed read is an error (Retry), not "not installed" (U-X5)
      out.push({ ...d, installed: false, enabled: false });
    }
  }
  out.push(await loadAdGuard(client));
  return out;
}

async function loadAdGuard(client: UbusClient = defaultUbusClient): Promise<Feature> {
  const baseHost = client.targetIp || (typeof location !== 'undefined' ? location.hostname : OPENWRT_LAN_IP);
  const base: Omit<Feature, 'installed' | 'enabled'> = {
    id: 'adguardhome', label: 'AdGuard Home', pkg: 'adguardhome',
    desc: 'Network-wide DNS ad & tracker blocking, managed in its own dashboard.',
    config: 'adguardhome', section: 'config', option: 'enabled',
    bin: '/usr/bin/AdGuardHome',
    // HW-42 (VERIFIED adguardhome 1.0.2 on 25.12.7): its dashboard on :3000 is plain HTTP; copying
    // Flux's https: gave a TLS error.
    link: `http://${baseHost}:3000/`
  };
  try {
    const g = findGlobal(await getUciConfig('adguardhome', client), 'adguardhome');
    if (!(await statExists([base.bin], client))) return { ...base, installed: false, enabled: false };
    return { ...base, installed: true, enabled: (g?.s.enabled ?? '1') === '1' };
  } catch (e) {
    if (!isNotPresent(e)) throw e;
    return { ...base, installed: false, enabled: false };
  }
}

/**
 * HW-43 (VERIFIED banIP 1.9.2 on 25.12.7): while banIP finishes a run its init script refuses with
 * exit 1, but `rc init` still answers success, so Flux reported a change that never happened. banIP is
 * therefore restarted through file.exec (exact ACL grants), which returns the exit code (0 on success,
 * 1 only for that refusal: VERIFIED). Not adblock: adblock 4.5.11's init exits 1 after a successful
 * restart too (VERIFIED), so its exit code means nothing and it stays on `rc init`.
 */
const EXEC_SERVICES = new Set(['banip']);

/** Runs `/etc/init.d/<name> <action>`: 'busy' when the init script refuses (exit 1), throws on any other failure. */
async function runInit(name: string, action: 'restart' | 'reload', client: UbusClient): Promise<'ok' | 'busy'> {
  let r: ExecResult;
  try {
    r = await execFile(`/etc/init.d/${name}`, [action], {}, client);
  } catch (e) {
    throw initError(name, action, e instanceof Error ? e.message : String(e), e);
  }
  if (r.ok) return 'ok';
  if (r.code === 1) return 'busy';
  throw initError(name, action, r.stderr.trim() || `exit ${r.code ?? '?'}`, r);
}

function initError(name: string, action: string, detail: string, cause: unknown): Error {
  return Object.assign(new Error(tr('protection.settingsSavedButDidNot', 'Settings saved, but {name} did not {action}: {e}', { name, action, e: detail })), { cause });
}

async function missingAdblockTrigger(client: UbusClient, section = 'global'): Promise<string> {
  const cur = await getUciConfig('adblock', client).catch(() => ({} as Record<string, UciSection>));
  if (String(cur[section]?.adb_trigger ?? '').trim()) return '';
  return resolveWanSection(client).catch(() => '');
}

export async function setFeature(f: Feature, on: boolean, client: UbusClient = defaultUbusClient): Promise<void> {
  const vals: Record<string, unknown> = { [f.option]: on ? '1' : '0' };
  // PROT-03: without adb_trigger, adblock never reloads its lists when the uplink comes back after boot/outage.
  if (f.id === 'adblock' && on) {
    const wanIface = await missingAdblockTrigger(client, f.section);
    if (wanIface) vals.adb_trigger = wanIface;
  }
  await client.uciSet(f.config, f.section, vals);
  await client.uciApply();
  if (!EXEC_SERVICES.has(f.id)) {
    await restartService(f.id, 'restart', client);
    return;
  }
  if ((await runInit(f.id, 'restart', client)) === 'busy') {
    // The service kept its old state: put the setting back so the router and Flux agree.
    await client.uciSet(f.config, f.section, { [f.option]: on ? '0' : '1' });
    await client.uciApply();
    throw new Error(tr('protection.busyNothingChanged', '{name} is busy finishing its last run; nothing was changed. Try again in a minute.', { name: f.pkg }));
  }
}

/** A failed service restart is reported, not swallowed: the setting is saved but not active (C-69). */
async function restartService(name: string, action: 'restart' | 'reload', client: UbusClient): Promise<void> {
  try {
    await client.call('rc', 'init', { name, action });
  } catch (e) {
    throw Object.assign(new Error(tr('protection.settingsSavedButDidNot', 'Settings saved, but {name} did not {action}: {e}', { name, action, e: e instanceof Error ? e.message : String(e) })), { cause: e });
  }
}

export async function refreshProtection(id: 'adblock' | 'banip', client: UbusClient = defaultUbusClient): Promise<void> {
  if (!EXEC_SERVICES.has(id)) {
    // OpenWrt ships adblock enabled with adb_trigger="" (PROT-03): fill it on refresh too unless adblock has staged edits.
    if (id === 'adblock') {
      const pending = await client.uciChanges().catch(() => null);
      if (!pending?.changes?.adblock?.length) {
        const wanIface = await missingAdblockTrigger(client);
        if (wanIface) {
          await client.uciSet('adblock', 'global', { adb_trigger: wanIface });
          await client.uciApply();
        }
      }
    }
    await restartService(id, 'reload', client);
    return;
  }
  // HW-43: exec, not rc init, so a refused reload is reported instead of "Refreshing…".
  if ((await runInit(id, 'reload', client)) === 'busy') {
    throw new Error(tr('protection.busyTryAgain', '{name} is busy finishing its last run. Try again in a minute.', { name: id }));
  }
}

// adblock 4.x names the user block list `adblock.blocklist`, older releases `adblock.blacklist`
// (UNVERIFIED which one a given release reads): use whichever file exists, preferring the ACL-granted legacy name.
const ADBLOCK_BLOCK_FILES = ['/etc/adblock/adblock.blacklist', '/etc/adblock/adblock.blocklist'];

async function adblockBlockFile(client: UbusClient): Promise<string> {
  for (const path of ADBLOCK_BLOCK_FILES) {
    const ok = await client.call('file', 'stat', { path }).then(() => true, () => false);
    if (ok) return path;
  }
  return ADBLOCK_BLOCK_FILES[0]!;
}

export async function loadAdblockLists(client: UbusClient = defaultUbusClient): Promise<{ allow: string; block: string }> {
  const blockFile = await adblockBlockFile(client);
  const [a, b] = await Promise.all([
    readFileOrEmpty('/etc/adblock/adblock.allowlist', client),
    readFileOrEmpty(blockFile, client)
  ]);
  return { allow: a, block: b };
}

/** The first line that is no domain (blank lines and "# remark" are fine), or ''. */
export function badDomainLine(text: string): string {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim());
  // Some ad servers have an underscore in their name.
  const domain = (l: string) => isHostnameOrIp(l.replace(/_/g, 'x')) && !isIpv4(l) && !isIpv6(l);
  return lines.find((l) => l && !domain(l)) ?? '';
}
const asFile = (text: string) => {
  const t = text.replace(/\r/g, '').trim();
  return t ? t + '\n' : '';
};

export async function saveAdblockLists(allow: string, block: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const bad = badDomainLine(allow) || badDomainLine(block);
  if (bad) throw new Error(tr('protection.notADomain', '"{line}" is not a domain. Write one per line, like ads.example.com.', { line: bad.slice(0, 60) }));
  const blockFile = await adblockBlockFile(client);
  await client.call('file', 'write', { path: '/etc/adblock/adblock.allowlist', data: asFile(allow), mode: 0o644 });
  await client.call('file', 'write', { path: blockFile, data: asFile(block), mode: 0o644 });
  await refreshProtection('adblock', client);
}
