// "Is this address range free?" needs the range of the uplink, and that comes by DHCP. After any Wi-Fi change a Wi-Fi
// uplink has no address for about ten seconds (recorded on 25.12.7): asked in that time, its range looked free, and an IoT
// network could be put on it (IOT-03, HW-131). So a write waits for the address first.
import { InterfaceDump, callChecked, getUciConfig, type InterfaceStatus, type UciSection } from './schemas';
import { defaultUbusClient, type UbusClient } from './ubus';

const timing = { waitMs: 25_000, stepMs: 2_000 };
/** Tests only. */
export const setUplinkRangeTiming = (waitMs: number, stepMs: number): void =>
  void Object.assign(timing, { waitMs, stepMs });

const off = (s: UciSection | undefined) => String(s?.disabled ?? '0') === '1';

/** Networks that are up through a Wi-Fi connection to another router, by the config. */
export function wifiUplinks(wireless: Record<string, UciSection>): Set<string> {
  const nets = Object.values(wireless)
    .filter((s) => s['.type'] === 'wifi-iface' && s.mode === 'sta' && !off(s) && !off(wireless[String(s.device)]))
    .flatMap((s) => (Array.isArray(s.network) ? s.network.map(String) : String(s.network ?? '').split(/\s+/)));
  return new Set(nets.filter(Boolean));
}

const waitsForAddress = (i: InterfaceStatus, uplinks: Set<string>): boolean =>
  uplinks.has(i.interface ?? '') && i.proto === 'dhcp' && i.autostart !== false && !i['ipv4-address'].length;

/**
 * What runs now, once every Wi-Fi uplink has its address. An uplink that stays away (its router is off) does not hold a
 * change up for ever: then its range is not known, and nobody can compare with it.
 */
export async function dumpWithUplink(client: UbusClient = defaultUbusClient): Promise<InterfaceDump> {
  const read = () => callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, client);
  let dump = await read();
  if (dump.interface.every((i) => i.proto !== 'dhcp' || i['ipv4-address'].length)) return dump;
  const uplinks = wifiUplinks(await getUciConfig('wireless', client).catch(() => ({})));
  for (let waited = 0; waited < timing.waitMs; waited += timing.stepMs) {
    if (!dump.interface.some((i) => waitsForAddress(i, uplinks))) break;
    await new Promise((r) => setTimeout(r, timing.stepMs));
    dump = await read().catch(() => dump);
  }
  return dump;
}
