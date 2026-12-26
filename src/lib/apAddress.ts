// Changing a Monitored AP's own address from the Gateway (S-41). Flux reaches the AP through the Gateway,
// so the new address must be one the Gateway can reach and nobody uses: anything else could never be
// confirmed and would always roll back.
import { tr } from './i18n';
import { isIpInNetmask } from './meshCrypto';
import { getClients } from './net';
import { DeviceStatusMap, InterfaceDump, callChecked } from './schemas';
import { defaultUbusClient, type UbusClient } from './ubus';
import { isIpv4, prefixToMask } from './validate';

export const apAddressDeps = { getClients };

/** The hardware addresses of a router's own ports and bridges, upper case. */
async function ownMacs(router: UbusClient): Promise<Set<string>> {
  const devs = await callChecked(DeviceStatusMap, 'network.device', 'status', {}, {}, router);
  return new Set(Object.values(devs).map((d) => (d.macaddr ?? '').toUpperCase()));
}

/** Why the AP cannot move from `oldIp` to `newIp`, '' when it can. */
export async function apAddressProblem(
  oldIp: string,
  newIp: string,
  ap: UbusClient,
  gateway: UbusClient = defaultUbusClient,
  deps = apAddressDeps
): Promise<string> {
  const next = newIp.trim();
  if (!isIpv4(next)) return tr('apNetworkTab.enterAValidIpv4Address', 'Enter a valid IPv4 address');
  const dump = await callChecked(InterfaceDump, 'network.interface', 'dump', {}, {}, gateway);
  const nets = (dump.interface ?? [])
    .flatMap((i) => i['ipv4-address'] ?? [])
    .map((a) => ({ address: a.address ?? '', mask: a.mask ?? 32 }));
  if (nets.some((a) => a.address === next)) {
    return tr('apAddress.isGateway', '{ip} is the address of the Gateway.', { ip: next });
  }
  const home = nets.find((a) => isIpInNetmask(oldIp, a.address, prefixToMask(a.mask)));
  if (!home || !isIpInNetmask(next, home.address, prefixToMask(home.mask))) {
    return tr(
      'apAddress.outsideNetwork',
      'Choose an address in the network of the Gateway ({net}). At another address Flux could not reach this access point to keep the change.',
      { net: home ? `${home.address}/${home.mask}` : oldIp }
    );
  }
  const user = (await deps.getClients()).find((c) => c.ip === next);
  // The Gateway remembers an address for a while: right after a move, the old one still belongs to this very AP.
  if (user && !(await ownMacs(ap)).has(user.mac.toUpperCase())) {
    return tr('apAddress.inUse', '{ip} is already used by {name}.', { ip: next, name: user.name || user.mac });
  }
  return '';
}
