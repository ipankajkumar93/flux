// The Gateway's Guest and IoT Wi-Fi on its Adopted APs (TO_DO F-1). Each network that is shared has a lane of its own:
// a tagged VLAN on top of the LAN bridge (`network.flux_share_<id>`), joined into the bridge of the network. The LAN
// itself is not changed. The lane section is the only mark that a network is shared; the access points get it with the
// Wi-Fi sync (`nets` in the payload) and broadcast only after they heard the Gateway through the lane (ap-nets.uc).
import { tr } from './i18n';
import { MeshInfo, MeshStatus, callChecked, optStr } from './schemas';
import { suggestFreeVlan } from './segmentsModel';
import { defaultUbusClient, type UbusClient } from './ubus';
import {
  isOpen,
  bridgeOf,
  isLaneSection,
  isShared,
  laneSection,
  laneTagSection,
  on,
  wifiOf,
  type ShareId,
  type Uci
} from './sharedNets';
import { asStringArray, readUciValues, runWifiNetTx } from './wifiNetTx';

export {
  SHARE_IDS,
  isShared,
  laneSection,
  laneTagSection,
  laneVids,
  sharedNets,
  type ShareId,
  type SharedNet
} from './sharedNets';

const FIRST_LANE_VID = 101;
/** Linux names of network ports are at most 15 characters. */
const PORT_NAME_MAX = 15;
const ROAM_OPTIONS = ['ieee80211r', 'mobility_domain', 'ft_over_ds', 'ieee80211k', 'ieee80211v', 'bss_transition'];

/** The VLAN rows a lane needs while the LAN bridge separates VLANs: tagged on every port of the LAN's own VLAN. */
function tagValues(net: Uci, bridge: string, lanDevice: string, vid: number): Record<string, unknown> | null {
  const rows = Object.entries(net).filter(
    ([id, s]) => s['.type'] === 'bridge-vlan' && optStr(s.device) === bridge && !isLaneSection(id)
  );
  if (!rows.length) return null;
  const lanVid = lanDevice.split('.')[1];
  const lanRow = rows.find(([, s]) => String(s.vlan) === lanVid) ?? rows[0];
  const ports = asStringArray(lanRow?.[1].ports).map((p) => `${p.split(':')[0]}:t`);
  return { device: bridge, vlan: String(vid), ports };
}

const freshMac = () =>
  `02:${Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join(':')}`;

/** 802.11v only where the installed Wi-Fi service has it: hostapd refuses to start on an option it does not know. */
export const roamOptions = (wnm: boolean): Record<string, string> => ({
  ieee80211r: '1',
  ft_over_ds: '0',
  ieee80211k: '1',
  ...(wnm ? { ieee80211v: '1', bss_transition: '1' } : {})
});

export const readWnm = (client: UbusClient = defaultUbusClient): Promise<boolean> =>
  callChecked(MeshInfo, 'flux.mesh', 'info', {}, {}, client).then(
    (i) => i.wnm === true,
    () => false
  );

/** Only a mesh Gateway has access points to share with. */
export const isMeshGateway = (client: UbusClient = defaultUbusClient): Promise<boolean> =>
  callChecked(MeshStatus, 'flux.mesh', 'status', {}, {}, client).then(
    (s) => s.role === 'controller',
    () => false
  );

/**
 * Stages the lane of one network. Runs inside a transaction of the caller, after the network and its Wi-Fi are staged:
 * the settings are read again, staged ones included.
 */
export async function stageShare(id: ShareId, wnm: boolean, client: UbusClient = defaultUbusClient): Promise<void> {
  const [net, wifi] = await Promise.all([readUciValues(client, 'network'), readUciValues(client, 'wireless')]);
  const iface = net[id];
  if (!iface) throw new Error(tr('netShare.noNetwork', 'This network does not exist any more. Reload the page.'));
  const lanDevice = optStr(net.lan?.device);
  const lan = lanDevice.split('.')[0] ?? '';
  if (!bridgeOf(net, lan))
    throw new Error(
      tr(
        'netShare.noLanBridge',
        'The local network of this router is not a bridge, so access points cannot be reached this way.'
      )
    );
  const device = optStr(iface.device);
  const bridge = bridgeOf(net, device);
  if (!bridge)
    throw new Error(
      tr(
        'netShare.ownDevice',
        'This network was set up outside Flux on {device}. Only a network with its own bridge can be shared with access points.',
        { device: device || '—' }
      )
    );
  if (!isShared(net, id)) {
    const used = Object.values(net).flatMap((s) => [
      Number(s.vlan),
      Number(s.vid),
      Number(/\.(\d+)$/.exec(optStr(s.device) || optStr(s.name))?.[1]),
      ...asStringArray(s.ports).map((p) => Number(/\.(\d+)$/.exec(p)?.[1]))
    ]);
    const vid = suggestFreeVlan(used.filter(Boolean), FIRST_LANE_VID);
    const port = `${lan}.${vid}`;
    if (port.length > PORT_NAME_MAX)
      throw new Error(tr('netShare.longName', 'The name of the network bridge "{lan}" is too long for this.', { lan }));
    const isolate = wifiOf(wifi, id).every(([, s]) => on(s.isolate));
    await client.uciAdd('network', 'device', laneSection(id), {
      type: '8021q',
      ifname: lan,
      vid: String(vid),
      name: port,
      ipv6: '0',
      ...(isolate ? { isolate: '1' } : {})
    });
    const tag = tagValues(net, lan, lanDevice, vid);
    if (tag) await client.uciAdd('network', 'bridge-vlan', laneTagSection(id), tag);
    await client.uciSet('network', bridge[0], {
      ports: [...asStringArray(bridge[1].ports).filter((p) => p !== port), port],
      // Fixed, so that the access points can tell the Gateway from everybody else on the lane.
      ...(optStr(bridge[1].macaddr) ? {} : { macaddr: freshMac() })
    });
  }
  // Guests walk through the house; IoT devices stay where they are and many cannot join a Wi-Fi with fast roaming.
  if (id !== 'guest') return;
  for (const [section, s] of wifiOf(wifi, id))
    if (!isOpen(optStr(s.encryption) || 'none')) await client.uciSet('wireless', section, roamOptions(wnm));
}

/** Stages the removal of the lane. `keepBridge` false: the bridge is deleted by the caller. */
export async function stageUnshare(id: ShareId, client: UbusClient, keepBridge = true): Promise<void> {
  const [net, wifi] = await Promise.all([readUciValues(client, 'network'), readUciValues(client, 'wireless')]);
  const lane = net[laneSection(id)];
  if (!lane) return;
  const bridge = keepBridge ? bridgeOf(net, optStr(net[id]?.device)) : undefined;
  if (bridge) {
    const ports = asStringArray(bridge[1].ports).filter((p) => p !== optStr(lane.name));
    if (ports.length) await client.uciSet('network', bridge[0], { ports });
    else await client.uciDelete('network', bridge[0], 'ports');
  }
  if (net[laneTagSection(id)]) await client.uciDelete('network', laneTagSection(id));
  await client.uciDelete('network', laneSection(id));
  if (id !== 'guest') return;
  for (const [section, s] of wifiOf(wifi, id))
    for (const o of ROAM_OPTIONS) if (s[o] !== undefined) await client.uciDelete('wireless', section, o);
}

export async function setShare(
  id: ShareId,
  shared: boolean,
  label: string,
  client: UbusClient = defaultUbusClient
): Promise<void> {
  const wnm = shared && (await readWnm(client));
  await runWifiNetTx(
    label,
    ['network', 'wireless'],
    () => (shared ? stageShare(id, wnm, client) : stageUnshare(id, client)),
    client
  );
}

/** After the Wi-Fi of a network was staged: the lane follows its device isolation, a new password gets roaming. */
export async function stageShareFollows(id: ShareId, client: UbusClient): Promise<void> {
  const net = await readUciValues(client, 'network');
  if (!isShared(net, id)) return;
  const wifi = wifiOf(await readUciValues(client, 'wireless'), id);
  const isolate = wifi.every(([, s]) => on(s.isolate));
  if (isolate !== on(net[laneSection(id)]?.isolate)) {
    if (isolate) await client.uciSet('network', laneSection(id), { isolate: '1' });
    else await client.uciDelete('network', laneSection(id), 'isolate');
  }
  if (id !== 'guest') return;
  const late = wifi.filter(([, s]) => !on(s.ieee80211r) && !isOpen(optStr(s.encryption) || 'none'));
  if (!late.length) return;
  const wnm = await readWnm(client);
  for (const [section] of late) await client.uciSet('wireless', section, roamOptions(wnm));
}

/** What an access point says about one network: `flux.mesh status` has "guest:ok iot:blocked". */
export type ApNetState = 'ok' | 'checking' | 'blocked' | 'mixed' | 'filter' | 'waiting' | 'old' | 'unknown';
export function apNetState(nets: string | undefined, id: ShareId): ApNetState {
  if (nets === undefined) return 'old';
  const said = nets
    .split(' ')
    .find((x) => x.startsWith(`${id}:`))
    ?.slice(id.length + 1);
  if (!said) return 'waiting';
  return said === 'ok' || said === 'checking' || said === 'blocked' || said === 'mixed' || said === 'filter'
    ? said
    : 'unknown';
}

/** The same state on the access point's own page, where "it" would be the wrong router. */
export function ownNetText(state: ApNetState): ReturnType<typeof apNetText> {
  const said = apNetText(state);
  if (state === 'checking')
    return { ...said, why: tr('netShare.ownCheckingWhy', 'This access point looks for the Gateway on this network first. This takes a few seconds.') };
  if (state === 'blocked')
    return {
      ...said,
      why: tr(
        'netShare.ownBlockedWhy',
        'This network does not reach this access point. A switch in between may drop tagged traffic (VLAN). It keeps trying.'
      )
    };
  if (state === 'unknown') return { ...said, why: tr('netShare.ownUnknownWhy', 'The state could not be read. Refresh to try again.') };
  return said;
}

export function apNetText(state: ApNetState): { chip: string; tone: 'st-ok' | 'st-sched' | 'st-paused'; why: string } {
  switch (state) {
    case 'ok':
      return { chip: tr('netShare.onAir', 'On the air'), tone: 'st-ok', why: '' };
    case 'checking':
      return {
        chip: tr('netShare.checking', 'Checking'),
        tone: 'st-sched',
        why: tr('netShare.checkingWhy', 'It looks for this router first. This takes a few seconds.')
      };
    case 'blocked':
      return {
        chip: tr('netShare.off', 'Off'),
        tone: 'st-paused',
        why: tr(
          'netShare.blockedWhy',
          'This network does not get through to it. A switch in between may drop tagged traffic (VLAN). It keeps trying.'
        )
      };
    case 'mixed':
      return {
        chip: tr('netShare.off', 'Off'),
        tone: 'st-paused',
        why: tr(
          'netShare.mixedWhy',
          'Something in between mixes this network with another one, so it stays off to keep your devices separate.'
        )
      };
    case 'filter':
      return {
        chip: tr('netShare.off', 'Off'),
        tone: 'st-paused',
        why: tr('netShare.filterWhy', 'It could not load its protection rules, so it does not broadcast this network.')
      };
    case 'waiting':
      return {
        chip: tr('netShare.waiting', 'Not synced yet'),
        tone: 'st-sched',
        why: tr('netShare.waitingWhy', 'It gets this network with the next Wi-Fi sync.')
      };
    case 'old':
      return {
        chip: tr('netShare.off', 'Off'),
        tone: 'st-sched',
        why: tr('netShare.oldWhy', 'Its Flux is too old for this. Update Flux on it, then sync the Wi-Fi.')
      };
    default:
      return {
        chip: tr('common.unknown', 'Unknown'),
        tone: 'st-sched',
        why: tr('netShare.unknownWhy', 'It did not answer. It is asked again shortly.')
      };
  }
}
