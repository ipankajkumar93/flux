// Guest Wi-Fi: manage guest wifi-ifaces, and provision isolated dual/single-band guest stack.
import { DEFAULT_NETMASK } from './defaults';
import { defaultUbusClient, type UbusClient } from './ubus';
import { InterfaceDump, callChecked, getUciConfig, noUci } from './schemas';
import { loadWireless, type WBand } from './wireless';
import { findSubnetClash, suggestFreeSubnet } from './segmentsModel';
import { dumpWithUplink } from './uplinkRange';
import { stageV6, v6Default } from './netIpv6';
import { isMeshGateway, readWnm, stageShare, stageShareFollows } from './netShare';
import { generateWifiPassphrase, readUciValues, runWifiNetTx } from './wifiNetTx';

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

export async function loadGuestState(client: UbusClient = defaultUbusClient): Promise<GuestState> {
  const [values, netVals, dhcpVals, ifaceDump, radios] = await Promise.all([
    getUciConfig('wireless', client),
    getUciConfig('network', client).catch(noUci),
    getUciConfig('dhcp', client).catch(noUci),
    callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client).catch(() => null),
    loadWireless(client)
  ]);
  const bandByDev: Record<string, { band: WBand; label: string }> = {};
  for (const r of radios) bandByDev[r.id] = { band: r.band, label: r.bandLabel };
  const out: GuestNet[] = [];
  for (const [name, s] of Object.entries(values)) {
    if (s['.type'] !== 'wifi-iface') continue;
    const net = String(s.network ?? '');
    // Classified by the network the SSID is attached to, never by its name (C-32): a main-LAN
    // SSID called "Guestroom" must not show up here and be switchable from this page.
    if (!net.startsWith('guest')) continue;
    const dev = String(s.device ?? '');
    out.push({
      ifaceId: name,
      ssid: s.ssid == null ? '' : String(s.ssid),
      key: s.key == null ? '' : String(s.key),
      encryption: s.encryption == null ? 'psk2' : String(s.encryption),
      disabled: truthy(s.disabled),
      isolate: truthy(s.isolate),
      device: dev,
      band: bandByDev[dev]?.band ?? '?',
      bandLabel: bandByDev[dev]?.label ?? 'Wi-Fi'
    });
  }
  const guestDhcp =
    dhcpVals.guest ??
    Object.values(dhcpVals).find((d) => d['.type'] === 'dhcp' && String(d.interface ?? '') === 'guest');
  const guestIp = netVals.guest?.ipaddr;
  const rawIp = typeof guestIp === 'string' ? (guestIp.split('/')[0] ?? '').trim() : '';
  const suggestedFreeIp = suggestFreeSubnet({ network: netVals, dhcp: {}, wireless: {}, firewall: {} }, 2, ifaceDump);
  const guestMask = netVals.guest?.netmask;
  const rawMask = typeof guestMask === 'string' && guestMask.trim() ? guestMask.trim() : DEFAULT_NETMASK;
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

export async function renumberGuestSubnet(targetIp?: string, client: UbusClient = defaultUbusClient): Promise<string> {
  let chosen = targetIp?.trim() || '';
  await runWifiNetTx('Guest Wi-Fi', ['network'], async () => {
    const [netVals, ifaceDump] = await Promise.all([
      readUciValues(client, 'network'),
      dumpWithUplink(client).catch(() => null)
    ]);
    const uci = { network: netVals, dhcp: {}, wireless: {}, firewall: {} };
    // The suggestion is from when the page was read: a range taken since then (HW-131) is replaced.
    const taken = chosen !== '' && findSubnetClash(chosen, DEFAULT_NETMASK, uci, 'guest', ifaceDump);
    const ip = chosen && !taken ? chosen : suggestFreeSubnet(uci, 2, ifaceDump);
    chosen = ip;
    await client.uciSet('network', 'guest', { ipaddr: ip, netmask: DEFAULT_NETMASK });
  }, client);
  return chosen;
}

export async function loadGuests(client: UbusClient = defaultUbusClient): Promise<GuestNet[]> {
  return (await loadGuestState(client)).guests;
}

export async function saveGuest(g: GuestNet, client: UbusClient = defaultUbusClient): Promise<void> {
  const clearKey = g.encryption === 'none' || g.encryption === 'owe';
  await runWifiNetTx('Guest Wi-Fi', ['wireless', 'network'], async () => {
    const vals: Record<string, unknown> = {
      ssid: g.ssid,
      encryption: g.encryption,
      disabled: g.disabled ? '1' : '0',
      isolate: g.isolate ? '1' : '0',
      ...(g.isolate ? { bridge_isolate: '1' } : {})
    };
    if (!clearKey) vals.key = g.key;
    await client.uciSet('wireless', g.ifaceId, vals);
    if (!g.isolate) await client.uciDelete('wireless', g.ifaceId, 'bridge_isolate').catch(() => {});
    if (clearKey) await client.uciDelete('wireless', g.ifaceId, 'key').catch(() => {});
    await stageShareFollows('guest', client);
  }, client);
}

export async function setAllGuestsEnabled(list: GuestNet[], enabled: boolean, client: UbusClient = defaultUbusClient): Promise<void> {
  const disabled = enabled ? '0' : '1';
  await runWifiNetTx('Guest Wi-Fi', ['wireless'], async () => {
    for (const g of list) {
      await client.uciSet('wireless', g.ifaceId, { disabled });
    }
  }, client);
}

export async function createGuest(
  ssid = 'OpenWrt-Guest',
  key = generateWifiPassphrase(),
  encryption = 'sae-mixed',
  client: UbusClient = defaultUbusClient
): Promise<void> {
  // A new guest network is on the access points from the start (user decision 2026-12-30).
  const share = await isMeshGateway(client);
  const wnm = share && (await readWnm(client));
  await runWifiNetTx('Guest Wi-Fi', ['network', 'dhcp', 'firewall', 'wireless'], async () => {
    // A failed read must abort (and revert) the transaction, not look like an empty config (C-34).
    const [netVals, dhcpVals, fwVals, wlVals, ifaceDump, radios] = await Promise.all([
      readUciValues(client, 'network'),
      readUciValues(client, 'dhcp'),
      readUciValues(client, 'firewall'),
      readUciValues(client, 'wireless'),
      dumpWithUplink(client).catch(() => null),
      loadWireless(client)
    ]);

    if (!netVals.br_guest) {
      await client.uciAdd('network', 'device', 'br_guest', {
        name: 'br-guest',
        type: 'bridge',
        bridge_empty: '1'
      });
    }
    if (!netVals.guest) {
      const ipaddr = suggestFreeSubnet({ network: netVals, dhcp: {}, wireless: {}, firewall: {} }, 2, ifaceDump);
      await client.uciAdd('network', 'interface', 'guest', {
        proto: 'static',
        device: 'br-guest',
        ipaddr,
        netmask: DEFAULT_NETMASK
      });
    }
    if (!dhcpVals.guest) {
      await client.uciAdd('dhcp', 'dhcp', 'guest', {
        interface: 'guest',
        start: '100',
        limit: '150',
        leasetime: '12h'
      });
    }
    if (!fwVals.guest) {
      await client.uciAdd('firewall', 'zone', 'guest', {
        name: 'guest',
        network: ['guest'],
        input: 'REJECT',
        output: 'ACCEPT',
        forward: 'REJECT'
      });
    }
    const hasWanFwd = Object.values(fwVals).some(
      (s) => s['.type'] === 'forwarding' && String(s.src ?? '') === 'guest' && String(s.dest ?? '') === 'wan'
    );
    if (!hasWanFwd) {
      await client.uciAdd('firewall', 'forwarding', fwVals.guest_wan ? undefined : 'guest_wan', {
        src: 'guest',
        dest: 'wan'
      });
    }
    if (!fwVals.guest_dhcp_dns) {
      await client.uciAdd('firewall', 'rule', 'guest_dhcp_dns', {
        name: 'Guest-DHCP-DNS',
        src: 'guest',
        proto: ['tcp', 'udp'],
        dest_port: '53 67 68',
        target: 'ACCEPT'
      });
    }

    const existing = new Set(Object.keys(wlVals));
    const existingGuestDevs = new Set(
      Object.values(wlVals)
        .filter((s) => s['.type'] === 'wifi-iface' && String(s.network ?? '') === 'guest')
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
      await client.uciAdd('wireless', 'wifi-iface', secName, {
        device: rad.id,
        mode: 'ap',
        network: 'guest',
        ssid,
        encryption,
        ...(clearKey ? {} : { key }),
        // HW-55: only non-default flags; guests are isolated from each other (HW-102: across bands too).
        isolate: '1',
        bridge_isolate: '1'
      });
    }
    if (share) await stageShare('guest', wnm, client);
    // Only for a network made here; one that was kept has its own choice already.
    const v6 = netVals.guest ? 'off' : v6Default(netVals, ifaceDump, 'guest');
    if (v6 !== 'off') await stageV6('guest', v6, false, client, true);
  }, client);
}
