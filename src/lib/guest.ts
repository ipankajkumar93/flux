// Guest Wi-Fi: manage guest wifi-ifaces, and provision isolated dual/single-band guest stack.
import { call, uciSet, uciAdd, uciApplyRollback } from './ubus';
import { loadWireless, type WBand } from './wireless';

const truthy = (v: unknown) => v === '1' || v === 1 || v === true;

export interface GuestNet {
  ifaceId: string;
  ssid: string;
  key: string;
  encryption: string;
  disabled: boolean;
  isolate: boolean;
  device: string;
  band: WBand;
  bandLabel: string;
}

export async function loadGuests(): Promise<GuestNet[]> {
  const [wl, radios] = await Promise.all([call<any>('uci', 'get', { config: 'wireless' }), loadWireless()]);
  const bandByDev: Record<string, { band: WBand; label: string }> = {};
  for (const r of radios) bandByDev[r.id] = { band: r.band, label: r.bandLabel };
  const values = wl?.values ?? wl ?? {};
  const out: GuestNet[] = [];
  for (const [name, s] of Object.entries<any>(values)) {
    if (s?.['.type'] !== 'wifi-iface') continue;
    const net = String(s.network ?? '');
    const isGuest = net.startsWith('guest') || /guest/i.test(String(s.ssid ?? ''));
    if (!isGuest) continue;
    const dev = String(s.device ?? '');
    out.push({
      ifaceId: name,
      ssid: s.ssid ?? '',
      key: s.key ?? '',
      encryption: s.encryption ?? 'psk2',
      disabled: truthy(s.disabled),
      isolate: truthy(s.isolate),
      device: dev,
      band: bandByDev[dev]?.band ?? '?',
      bandLabel: bandByDev[dev]?.label ?? 'Wi-Fi'
    });
  }
  return out;
}

export async function saveGuest(g: GuestNet): Promise<void> {
  const clearKey = g.encryption === 'none' || g.encryption === 'owe';
  await uciSet('wireless', g.ifaceId, {
    ssid: g.ssid,
    key: clearKey ? '' : g.key,
    encryption: g.encryption,
    disabled: g.disabled ? '1' : '0',
    isolate: g.isolate ? '1' : '0'
  });
  await uciApplyRollback();
}

export async function setAllGuestsEnabled(list: GuestNet[], enabled: boolean): Promise<void> {
  const disabled = enabled ? '0' : '1';
  for (const g of list) {
    await uciSet('wireless', g.ifaceId, { disabled });
  }
  await uciApplyRollback();
}

function randomKey(): string {
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const upper = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  const digits = '23456789';
  const special = '@#$%&+-_:=!';
  const all = lower + upper + digits;
  const b = crypto.getRandomValues(new Uint8Array(12));
  const chars = [
    upper[b[0] % upper.length],
    lower[b[1] % lower.length],
    digits[b[2] % digits.length],
    special[b[3] % special.length],
    ...Array.from(b.slice(4), (v) => all[v % all.length])
  ];
  return chars.join('');
}

export async function createGuest(ssid = 'OpenWrt-Guest', key = randomKey(), encryption = 'sae-mixed'): Promise<void> {
  await uciAdd('network', 'interface', 'guest', {
    proto: 'static',
    ipaddr: '192.168.3.1',
    netmask: '255.255.255.0'
  });
  await uciAdd('dhcp', 'dhcp', 'guest', {
    interface: 'guest',
    start: '100',
    limit: '150',
    leasetime: '12h'
  });
  await uciAdd('firewall', 'zone', 'guest', {
    name: 'guest',
    network: ['guest'],
    input: 'REJECT',
    output: 'ACCEPT',
    forward: 'REJECT'
  });
  await uciAdd('firewall', 'forwarding', undefined, { src: 'guest', dest: 'wan' });
  await uciAdd('firewall', 'rule', undefined, {
    name: 'Guest-DHCP-DNS',
    src: 'guest',
    proto: ['tcp', 'udp'],
    dest_port: '53 67 68',
    target: 'ACCEPT'
  });
  const [wl, radios] = await Promise.all([
    call<any>('uci', 'get', { config: 'wireless' }).catch(() => ({})),
    loadWireless()
  ]);
  const existing = new Set(Object.keys(wl?.values ?? wl ?? {}));
  let idx = 0;
  // Create named wifinet# guest SSIDs on all 2.4/5 GHz radios so LuCI shows them without migration prompts.
  for (const rad of radios.filter((r) => r.band !== '6')) {
    while (existing.has(`wifinet${idx}`)) idx++;
    const secName = `wifinet${idx}`;
    existing.add(secName);
    await uciAdd('wireless', 'wifi-iface', secName, {
      device: rad.id,
      mode: 'ap',
      network: 'guest',
      ssid,
      encryption,
      key: encryption === 'none' ? '' : key,
      disabled: '0',
      hidden: '0',
      wmm: '1',
      isolate: '1'
    });
  }
  await uciApplyRollback();
}
