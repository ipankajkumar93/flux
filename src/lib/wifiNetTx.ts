// Shared UCI transaction guards and helpers for isolated Wi-Fi networks (Guest Wi-Fi & IoT Wi-Fi).
import { defaultUbusClient, type UbusClient } from './ubus';

export function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  return [];
}

export function generateWifiPassphrase(): string {
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const upper = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const digits = '23456789';
  const special = '@#$%&+-_:=!';
  const all = lower + upper + digits;
  const b = crypto.getRandomValues(new Uint8Array(12));
  // b holds 12 bytes, so indexes 0-3 are in range.
  return [
    upper[b[0]! % upper.length],
    lower[b[1]! % lower.length],
    digits[b[2]! % digits.length],
    special[b[3]! % special.length],
    ...Array.from(b.slice(4), (v) => all[v % all.length])
  ].join('');
}

/**
 * Read a whole UCI config for use INSIDE a write transaction (C-34). Only "config does not exist"
 * (ubus code 4) counts as empty; any other failure throws so the transaction reverts, instead of
 * a failed read being taken for "nothing there yet" and re-adding sections or clashing subnets.
 */
export async function readUciValues(client: UbusClient, config: string): Promise<Record<string, Record<string, unknown>>> {
  try {
    const r = await client.call<{ values?: Record<string, Record<string, unknown>> }>('uci', 'get', { config });
    return r?.values ?? (r as Record<string, Record<string, unknown>> | null) ?? {};
  } catch (e) {
    if ((e as { code?: number } | null)?.code === 4) return {};
    throw e;
  }
}

export async function runWifiNetTx(
  label: string,
  configs: string[],
  fn: () => Promise<void>,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  const external = await client.findExternalUciChanges(configs);
  const dirty = Object.keys(external);
  if (dirty.length) {
    throw new Error(
      `Pending uncommitted changes exist outside Flux (${dirty.join(', ')}). Review or revert them in LuCI before applying ${label} settings.`
    );
  }
  try {
    await fn();
    await client.uciApplyRollback();
  } catch (e) {
    for (const c of configs) await client.uciRevert(c).catch(() => {});
    throw e;
  }
}

const asList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === 'string' && v.trim() ? v.trim().split(/\s+/) : [];

/**
 * Remove an isolated Wi-Fi network (Guest / IoT) with rollback. Always deletes the Wi-Fi names
 * (wifi-ifaces) attached to `net`. With `alsoNetwork`, also deletes its interface, its bridge
 * device (only when no other interface uses it), its DHCP pool, the firewall zone that covers
 * ONLY this network, and the forwardings/rules that reference that zone. Never touches a zone
 * shared with other networks.
 */
export async function removeIsolatedWifiNetwork(
  label: string,
  net: string,
  opts: { alsoNetwork?: boolean } = {},
  client: UbusClient = defaultUbusClient
): Promise<{ ssidsRemoved: number; sectionsRemoved: string[] }> {
  if (!/^[a-z0-9_]+$/.test(net) || net === 'lan' || net === 'wan') throw new Error('Refusing to remove this network.');
  const removed: string[] = [];
  let ssids = 0;
  await runWifiNetTx(label, ['wireless', 'network', 'dhcp', 'firewall'], async () => {
    const [w, n, d, f] = await Promise.all(['wireless', 'network', 'dhcp', 'firewall'].map((config) =>
      client.call<any>('uci', 'get', { config }).then((r) => r?.values ?? {}).catch(() => ({}))
    ));
    for (const [id, s] of Object.entries<any>(w)) {
      if (s?.['.type'] === 'wifi-iface' && asList(s.network).includes(net)) {
        await client.uciDelete('wireless', id); ssids++;
      }
    }
    if (!opts.alsoNetwork) return;
    const iface = n[net];
    if (iface?.['.type'] === 'interface') {
      const dev = String(iface.device ?? '');
      await client.uciDelete('network', net); removed.push(`network.${net}`);
      const devUsedElsewhere = Object.entries<any>(n).some(([id, s]) => id !== net && s?.['.type'] === 'interface' && String(s.device ?? '') === dev);
      for (const [id, s] of Object.entries<any>(n)) {
        if (s?.['.type'] === 'device' && dev && s.name === dev && !devUsedElsewhere) { await client.uciDelete('network', id); removed.push(`network.${id}`); }
      }
    }
    for (const [id, s] of Object.entries<any>(d)) {
      if (s?.['.type'] === 'dhcp' && s.interface === net) { await client.uciDelete('dhcp', id); removed.push(`dhcp.${id}`); }
    }
    const zones = Object.entries<any>(f).filter(([, s]) => s?.['.type'] === 'zone' && asList(s.network).length === 1 && asList(s.network)[0] === net);
    for (const [zid, z] of zones) {
      const zname = String(z.name ?? zid);
      await client.uciDelete('firewall', zid); removed.push(`firewall.${zid}`);
      for (const [id, s] of Object.entries<any>(f)) {
        const t = s?.['.type'];
        if ((t === 'forwarding' || t === 'rule' || t === 'redirect') && (s.src === zname || s.dest === zname)) {
          await client.uciDelete('firewall', id); removed.push(`firewall.${id}`);
        }
      }
    }
  }, client);
  return { ssidsRemoved: ssids, sectionsRemoved: removed };
}
