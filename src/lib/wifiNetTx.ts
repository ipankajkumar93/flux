// Shared UCI transaction guards and helpers for isolated Wi-Fi networks (Guest Wi-Fi & IoT Wi-Fi).
import { tr } from './i18n';
import { defaultUbusClient, type UbusClient } from './ubus';
import { stageV6Gone } from './netIpv6';
import { getUciConfig, noUci } from './schemas';

export { asStringArray, readUciValues } from './uciRead';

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
      tr('wifiNetTx.pendingUncommittedChangesExistOutside', 'Pending uncommitted changes exist outside Flux ({v}). Review or revert them in LuCI before applying {label} settings.', { v: dirty.join(', '), label })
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
  if (!/^[a-z0-9_]+$/.test(net) || net === 'lan' || net === 'wan') throw new Error(tr('wifiNetTx.refusingToRemoveThisNetwork', 'Refusing to remove this network.'));
  const removed: string[] = [];
  let ssids = 0;
  await runWifiNetTx(label, ['wireless', 'network', 'dhcp', 'firewall'], async () => {
    // First what its IPv6 needs in the main network and in the firewall.
    if (opts.alsoNetwork && (net === 'guest' || net === 'iot')) await stageV6Gone(net, client);
    const [w = {}, n = {}, d = {}, f = {}] = await Promise.all(['wireless', 'network', 'dhcp', 'firewall'].map((config) =>
      getUciConfig(config, client).catch(noUci)
    ));
    for (const [id, s] of Object.entries(w)) {
      if (s['.type'] === 'wifi-iface' && asList(s.network).includes(net)) {
        await client.uciDelete('wireless', id); ssids++;
      }
    }
    if (!opts.alsoNetwork) return;
    // Its lane to the access points (netShare.ts) goes first: it would stay behind as a port without a network.
    for (const id of [`flux_share_${net}`, `flux_share_${net}_tag`])
      if (n[id]) { await client.uciDelete('network', id); removed.push(`network.${id}`); }
    const iface = n[net];
    if (iface?.['.type'] === 'interface') {
      const dev = String(iface.device ?? '');
      await client.uciDelete('network', net); removed.push(`network.${net}`);
      const devUsedElsewhere = Object.entries(n).some(([id, s]) => id !== net && s['.type'] === 'interface' && String(s.device ?? '') === dev);
      for (const [id, s] of Object.entries(n)) {
        if (s['.type'] === 'device' && dev && s.name === dev && !devUsedElsewhere) { await client.uciDelete('network', id); removed.push(`network.${id}`); }
      }
    }
    for (const [id, s] of Object.entries(d)) {
      if (s['.type'] === 'dhcp' && s.interface === net) { await client.uciDelete('dhcp', id); removed.push(`dhcp.${id}`); }
    }
    const zones = Object.entries(f).filter(([, s]) => s['.type'] === 'zone' && asList(s.network).length === 1 && asList(s.network)[0] === net);
    for (const [zid, z] of zones) {
      const zname = String(z.name ?? zid);
      await client.uciDelete('firewall', zid); removed.push(`firewall.${zid}`);
      for (const [id, s] of Object.entries(f)) {
        const t = s['.type'];
        if ((t === 'forwarding' || t === 'rule' || t === 'redirect') && (s.src === zname || s.dest === zname)) {
          await client.uciDelete('firewall', id); removed.push(`firewall.${id}`);
        }
      }
    }
  }, client);
  return { ssidsRemoved: ssids, sectionsRemoved: removed };
}
