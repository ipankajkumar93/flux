import { call, uciGet, uciSet, uciDelete, uciApplyRollback } from './ubus';
import { getWan, type WanStatus } from './net';
import { isHostnameOrIp, prefixToMask } from './validate';
import { findSubnetClash } from './segmentsModel';

export interface WanCfg {
  proto: string;
  username: string;
  password: string;
  ipaddr: string;
  netmask: string;
  gateway: string;
  peerdns: boolean;
  dns: string;
  // Enhanced WAN fields
  device: string;
  vlanId: string;
  macaddr: string;
  mtu: string;
}

const text = (v: unknown): string => (v == null ? '' : String(Array.isArray(v) ? v[0] : v));

export async function loadWan(): Promise<WanCfg> {
  const r = await uciGet('network', 'wan').catch(() => ({ values: {} }));
  const v = (r as any)?.values ?? r ?? {};
  const dev = text(v.device || v.ifname);
  const vm = dev.match(/^(.+)\.(\d+)$/);
  return {
    proto: text(v.proto) || 'dhcp',
    username: text(v.username),
    password: text(v.password),
    ipaddr: text(v.ipaddr),
    netmask: text(v.netmask) || '255.255.255.0',
    gateway: text(v.gateway),
    peerdns: v.peerdns !== '0',
    dns: Array.isArray(v.dns) ? v.dns.join(' ') : text(v.dns),
    device: vm ? vm[1] : dev,
    vlanId: vm ? vm[2] : '',
    macaddr: text(v.macaddr),
    mtu: text(v.mtu)
  };
}

export async function findActiveWanConflict(): Promise<string> {
  const [netRes, ifaceDump] = await Promise.all([
    call<any>('uci', 'get', { config: 'network' }).catch(() => ({ values: {} })),
    call<any>('network.interface', 'dump').catch(() => null)
  ]);
  const netVals = netRes?.values ?? netRes ?? {};
  for (const iface of ifaceDump?.interface ?? []) {
    const name = String(iface?.interface ?? '');
    if (name !== 'wan' && name !== 'wwan') continue;
    for (const a of iface?.['ipv4-address'] ?? []) {
      const ip = String(a?.address ?? '');
      const mask = a?.mask != null ? prefixToMask(Number(a.mask)) : '255.255.255.0';
      const clash = findSubnetClash(ip, mask, { network: netVals, dhcp: {}, wireless: {}, firewall: {} }, name, ifaceDump);
      if (clash) return `Active ${name} (${ip}) overlaps ${clash.source} (${clash.ip}). Move the affected local subnet to avoid routing conflicts.`;
    }
  }
  return '';
}

export async function saveWan(c: WanCfg): Promise<void> {
  if (c.proto === 'static') {
    const [netRes, ifaceDump] = await Promise.all([
      call<any>('uci', 'get', { config: 'network' }).catch(() => ({ values: {} })),
      call<any>('network.interface', 'dump').catch(() => null)
    ]);
    const clash = findSubnetClash(
      c.ipaddr,
      c.netmask,
      { network: netRes?.values ?? netRes ?? {}, dhcp: {}, wireless: {}, firewall: {} },
      'wan',
      ifaceDump
    );
    if (clash) {
      throw new Error(`WAN subnet ${c.ipaddr} overlaps ${clash.source} (${clash.ip}). Choose a different WAN IP or renumber ${clash.source}.`);
    }
  }
  const values: Record<string, unknown> = { proto: c.proto, peerdns: c.peerdns ? '1' : '0' };
  if (c.proto === 'pppoe') {
    values.username = c.username;
    values.password = c.password;
  }
  if (c.proto === 'static') {
    values.ipaddr = c.ipaddr;
    values.netmask = c.netmask;
    values.gateway = c.gateway;
  }
  const baseDev = (c.device || '').trim();
  const vlan = (c.vlanId || '').trim();
  if (baseDev) {
    values.device = vlan ? `${baseDev}.${vlan}` : baseDev;
  }
  if (c.macaddr.trim()) values.macaddr = c.macaddr.trim().toUpperCase();
  if (c.mtu.trim()) values.mtu = c.mtu.trim();

  const customDns = !c.peerdns && c.dns.trim() ? c.dns.trim().split(/[\s,;]+/).filter(Boolean) : null;
  if (customDns && customDns.length) values.dns = customDns;

  await uciSet('network', 'wan', values);
  if (!customDns || !customDns.length) await uciDelete('network', 'wan', 'dns').catch(() => {});
  if (!c.macaddr.trim()) await uciDelete('network', 'wan', 'macaddr').catch(() => {});
  if (!c.mtu.trim()) await uciDelete('network', 'wan', 'mtu').catch(() => {});
  await uciApplyRollback();
}

export async function reconnectWan(): Promise<void> {
  // VERIFY: curl -s http://ROUTER/ubus -d '{"jsonrpc":"2.0","id":1,"method":"call","params":["SESSION","network.interface.wan","down",{}]}'
  await call('network.interface.wan', 'down', {}).catch(() => {});
  await call('network.interface.wan', 'up', {});
}

export async function testWanPing(host = '1.1.1.1'): Promise<{ ok: boolean; output: string }> {
  if (!isHostnameOrIp(host)) throw new Error('Invalid host or IP');
  const r = await call<any>('file', 'exec', { command: 'ping', params: ['-c', '3', '-w', '5', host.trim()] }, { timeoutMs: 12_000, retries: 0 });
  const output = String(r?.stdout || r?.stderr || '').trim();
  return { ok: r?.code === 0, output };
}

export async function getWanLive(): Promise<WanStatus> {
  return getWan();
}
