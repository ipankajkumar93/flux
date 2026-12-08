// Guest Wi-Fi: manage guest wifi-ifaces, and provision isolated dual/single-band guest stack.
import { call, uciAdd, uciDelete, uciSet } from './ubus';
import { loadWireless, type WBand } from './wireless';
import { findSubnetClash, suggestFreeSubnet } from './segmentsModel';
import { generateWifiPassphrase, runWifiNetTx } from './wifiNetTx';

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

export interface GuestState {
  guests: GuestNet[];
  subnetIp: string;
  netmask: string;
  dhcpStart: string;
  dhcpLimit: string;
  dhcpDisabled: boolean;
  subnetClash: string;
  suggestedFreeIp: string;
}

export async function loadGuestState(): Promise<GuestState> {
  const [wl, netRes, dhcpRes, ifaceDump, radios] = await Promise.all([
    call<any>('uci', 'get', { config: 'wireless' }),
    call<any>('uci', 'get', { config: 'network' }).catch(() => ({})),
    call<any>('uci', 'get', { config: 'dhcp' }).catch(() => ({})),
    call<any>('network.interface', 'dump').catch(() => null),
    loadWireless()
  ]);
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
  const netVals = netRes?.values ?? netRes ?? {};
  const dhcpVals = dhcpRes?.values ?? dhcpRes ?? {};
  const guestDhcp =
    dhcpVals.guest ??
    Object.values<any>(dhcpVals).find((d) => d?.['.type'] === 'dhcp' && String(d?.interface ?? '') === 'guest');
  const rawIp = typeof netVals?.guest?.ipaddr === 'string' ? netVals.guest.ipaddr.split('/')[0].trim() : '';
  const suggestedFreeIp = suggestFreeSubnet({ network: netVals, dhcp: {}, wireless: {}, firewall: {} }, 2, ifaceDump);
  const rawMask = typeof netVals?.guest?.netmask === 'string' && netVals.guest.netmask.trim() ? netVals.guest.netmask.trim() : '255.255.255.0';
  const clash = rawIp
    ? findSubnetClash(rawIp, rawMask, { network: netVals, dhcp: {}, wireless: {}, firewall: {} }, 'guest', ifaceDump)
    : null;
  return {
    guests: out,
    subnetIp: rawIp || suggestedFreeIp,
    netmask: rawMask,
    dhcpStart: String(guestDhcp?.start ?? '100'),
    dhcpLimit: String(guestDhcp?.limit ?? '150'),
    dhcpDisabled: truthy(guestDhcp?.ignore),
    subnetClash: clash ? `${clash.source} (${clash.ip})` : '',
    suggestedFreeIp
  };
}

export async function renumberGuestSubnet(targetIp?: string): Promise<string> {
  let chosen = targetIp?.trim() || '';
  await runWifiNetTx('Guest Wi-Fi', ['network'], async () => {
    const [netRes, ifaceDump] = await Promise.all([
      call<any>('uci', 'get', { config: 'network' }).catch(() => ({})),
      call<any>('network.interface', 'dump').catch(() => null)
    ]);
    const netVals = netRes?.values ?? netRes ?? {};
    const ip = chosen || suggestFreeSubnet({ network: netVals, dhcp: {}, wireless: {}, firewall: {} }, 2, ifaceDump);
    chosen = ip;
    await uciSet('network', 'guest', { ipaddr: ip, netmask: '255.255.255.0' });
  });
  return chosen;
}

export async function loadGuests(): Promise<GuestNet[]> {
  return (await loadGuestState()).guests;
}

export async function saveGuest(g: GuestNet): Promise<void> {
  const clearKey = g.encryption === 'none' || g.encryption === 'owe';
  await runWifiNetTx('Guest Wi-Fi', ['wireless'], async () => {
    const vals: Record<string, unknown> = {
      ssid: g.ssid,
      encryption: g.encryption,
      disabled: g.disabled ? '1' : '0',
      isolate: g.isolate ? '1' : '0'
    };
    if (!clearKey) vals.key = g.key;
    await uciSet('wireless', g.ifaceId, vals);
    if (clearKey) await uciDelete('wireless', g.ifaceId, 'key').catch(() => {});
  });
}

export async function setAllGuestsEnabled(list: GuestNet[], enabled: boolean): Promise<void> {
  const disabled = enabled ? '0' : '1';
  await runWifiNetTx('Guest Wi-Fi', ['wireless'], async () => {
    for (const g of list) {
      await uciSet('wireless', g.ifaceId, { disabled });
    }
  });
}

export async function createGuest(ssid = 'OpenWrt-Guest', key = generateWifiPassphrase(), encryption = 'sae-mixed'): Promise<void> {
  await runWifiNetTx('Guest Wi-Fi', ['network', 'dhcp', 'firewall', 'wireless'], async () => {
    const [netRes, dhcpRes, fwRes, wlRes, ifaceDump, radios] = await Promise.all([
      call<any>('uci', 'get', { config: 'network' }).catch(() => ({})),
      call<any>('uci', 'get', { config: 'dhcp' }).catch(() => ({})),
      call<any>('uci', 'get', { config: 'firewall' }).catch(() => ({})),
      call<any>('uci', 'get', { config: 'wireless' }).catch(() => ({})),
      call<any>('network.interface', 'dump').catch(() => null),
      loadWireless()
    ]);

    const netVals = netRes?.values ?? netRes ?? {};
    const dhcpVals = dhcpRes?.values ?? dhcpRes ?? {};
    const fwVals = fwRes?.values ?? fwRes ?? {};
    const wlVals = wlRes?.values ?? wlRes ?? {};

    if (!netVals.br_guest) {
      await uciAdd('network', 'device', 'br_guest', {
        name: 'br-guest',
        type: 'bridge',
        bridge_empty: '1'
      });
    }
    if (!netVals.guest) {
      const ipaddr = suggestFreeSubnet({ network: netVals, dhcp: {}, wireless: {}, firewall: {} }, 2, ifaceDump);
      await uciAdd('network', 'interface', 'guest', {
        proto: 'static',
        device: 'br-guest',
        ipaddr,
        netmask: '255.255.255.0'
      });
    }
    if (!dhcpVals.guest) {
      await uciAdd('dhcp', 'dhcp', 'guest', {
        interface: 'guest',
        start: '100',
        limit: '150',
        leasetime: '12h'
      });
    }
    if (!fwVals.guest) {
      await uciAdd('firewall', 'zone', 'guest', {
        name: 'guest',
        network: ['guest'],
        input: 'REJECT',
        output: 'ACCEPT',
        forward: 'REJECT'
      });
    }
    const hasWanFwd = Object.values<any>(fwVals).some(
      (s) => s?.['.type'] === 'forwarding' && String(s.src ?? '') === 'guest' && String(s.dest ?? '') === 'wan'
    );
    if (!hasWanFwd) {
      await uciAdd('firewall', 'forwarding', fwVals.guest_wan ? undefined : 'guest_wan', {
        src: 'guest',
        dest: 'wan'
      });
    }
    if (!fwVals.guest_dhcp_dns) {
      await uciAdd('firewall', 'rule', 'guest_dhcp_dns', {
        name: 'Guest-DHCP-DNS',
        src: 'guest',
        proto: ['tcp', 'udp'],
        dest_port: '53 67 68',
        target: 'ACCEPT'
      });
    }

    const existing = new Set(Object.keys(wlVals));
    const existingGuestDevs = new Set(
      Object.values<any>(wlVals)
        .filter((s) => s?.['.type'] === 'wifi-iface' && String(s.network ?? '') === 'guest')
        .map((s) => String(s.device ?? ''))
    );
    let idx = 0;
    const clearKey = encryption === 'none' || encryption === 'owe';
    // Create named wifinet# guest SSIDs on all 2.4/5 GHz radios so LuCI shows them without migration prompts.
    for (const rad of radios.filter((r) => r.band !== '6')) {
      if (existingGuestDevs.has(rad.id)) continue;
      while (existing.has(`wifinet${idx}`)) idx++;
      const secName = `wifinet${idx}`;
      existing.add(secName);
      await uciAdd('wireless', 'wifi-iface', secName, {
        device: rad.id,
        mode: 'ap',
        network: 'guest',
        ssid,
        encryption,
        ...(clearKey ? {} : { key }),
        disabled: '0',
        hidden: '0',
        wmm: '1',
        isolate: '1'
      });
    }
  });
}
