import { tr } from './i18n';
import { OPENWRT_LAN_IP } from './defaults';
import { defaultUbusClient, type UbusClient } from './ubus';
import { getUciConfig, readFileText, type UciSection } from './schemas';
import { isNotPresent } from './errors';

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
}

const DEFS: Omit<Feature, 'installed' | 'enabled'>[] = [
  { id: 'adblock', label: 'Block ads & trackers', desc: 'Removes most ads and hidden trackers for every device.', pkg: 'adblock', config: 'adblock', section: 'global', option: 'adb_enabled' },
  { id: 'banip', label: 'Block dangerous sites', desc: 'Blocks known malicious and abuse IPs using threat feeds.', pkg: 'banip', config: 'banip', section: 'global', option: 'ban_enabled' }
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
  const proto = typeof location !== 'undefined' ? location.protocol : 'http:';
  const base: Omit<Feature, 'installed' | 'enabled'> = {
    id: 'adguardhome', label: 'AdGuard Home', pkg: 'adguardhome',
    desc: 'Network-wide DNS ad & tracker blocking, managed in its own dashboard.',
    config: 'adguardhome', section: 'config', option: 'enabled',
    link: `${proto}//${baseHost}:3000/`
  };
  try {
    const g = findGlobal(await getUciConfig('adguardhome', client), 'adguardhome');
    return { ...base, installed: true, enabled: (g?.s.enabled ?? '1') === '1' };
  } catch (e) {
    if (!isNotPresent(e)) throw e;
    return { ...base, installed: false, enabled: false };
  }
}

export async function setFeature(f: Feature, on: boolean, client: UbusClient = defaultUbusClient): Promise<void> {
  await client.uciSet(f.config, f.section, { [f.option]: on ? '1' : '0' });
  await client.uciApply();
  await restartService(f.id, 'restart', client);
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
  await restartService(id, 'reload', client);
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
    readFileText('/etc/adblock/adblock.allowlist', client).catch(() => ''),
    readFileText(blockFile, client).catch(() => '')
  ]);
  return { allow: a, block: b };
}

export async function saveAdblockLists(allow: string, block: string, client: UbusClient = defaultUbusClient): Promise<void> {
  const blockFile = await adblockBlockFile(client);
  await client.call('file', 'write', { path: '/etc/adblock/adblock.allowlist', data: allow, mode: 0o644 });
  await client.call('file', 'write', { path: blockFile, data: block, mode: 0o644 });
  await refreshProtection('adblock', client);
}
