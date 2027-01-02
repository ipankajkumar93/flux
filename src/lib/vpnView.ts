// VPN page helpers (U-R5z): handshake age, peer/client rows, routing choices, LuCI map rows.
import { tr } from './i18n';
import { WG_DEFAULT_PEER_IP } from './defaults';
import type { NetInterfaceStatus } from './lan';
import { formatBytes } from './net';
import { generatePeerConfig, pbrUplinkPlan, type OvpnInstance, type WgIface, type WgPeer, type WgSupport } from './vpn';
import { isIpv4 } from './validate';

export type VpnSection = 'server' | 'client' | 'vpn-routing';
export type ServerProto = 'wireguard' | 'openvpn';

export function fmtHandshake(ts: number | undefined, nowSec: number = Math.floor(Date.now() / 1000)): string {
  if (!ts) return 'no handshake';
  const age = Math.max(0, nowSec - ts);
  return age < 60 ? `${age}s ago` : age < 3600 ? `${Math.floor(age / 60)}m ago` : `${Math.floor(age / 3600)}h ago`;
}

export function peerSummary(p: WgPeer, nowSec?: number): string {
  const traffic = p.rxBytes != null ? ` · ↓${formatBytes(p.rxBytes)} ↑${formatBytes(p.txBytes ?? 0)}` : '';
  return `${p.allowedIps.join(', ')} · ${fmtHandshake(p.lastHandshake, nowSec)}${traffic}`;
}

export interface VpnClientRow {
  kind: 'wg' | 'ovpn';
  id: string;
  name: string;
  sub: string;
  enabled: boolean;
  /** With 2+ enabled full-tunnel WireGuard clients: which of them has the route now (VPN-09). Unknown = no claim. */
  routeRole?: 'active' | 'standby';
}

/** The name typed when the connection was added: Flux keeps it on the peers, numbered when there are several. */
export function wgClientName(w: WgIface): string {
  const names = w.peers.map((p) => p.description);
  if (!names[0]) return w.name;
  if (names.length === 1) return names[0];
  const base = names[0].replace(/ 1$/, '');
  return names.every((n, i) => n === `${base} ${i + 1}`) ? base : w.name;
}

const isFullTunnelWg = (w: WgIface): boolean =>
  !w.disabled && w.peers.some((p) => (p.allowedIps ?? []).some((ip) => ip === '0.0.0.0/0' || ip === '::/0'));

/** Two or more of them want all traffic: the page then asks the router which one has it. */
export const competingTunnels = (wg: WgIface[]): string[] => {
  const ids = wg.filter(isFullTunnelWg).map((w) => w.id);
  return ids.length >= 2 ? ids : [];
};

/** `internetDevice`: the device of the router's default route now ('' = not known). */
export const clientRows = (wg: WgIface[], ovpn: OvpnInstance[], internetDevice = ''): VpnClientRow[] => {
  const competing = competingTunnels(wg);
  const known = competing.includes(internetDevice);
  return [
    ...wg.map((w) => {
      const routeRole = known && competing.includes(w.id) ? (w.id === internetDevice ? ('active' as const) : ('standby' as const)) : undefined;
      const roleNote =
        routeRole === 'active'
          ? tr('vpnView.fullTunnelActive', 'carries internet traffic')
          : routeRole === 'standby'
            ? tr('vpnView.fullTunnelStandby', 'standby (same 0.0.0.0/0 route)')
            : '';
      return {
        kind: 'wg' as const,
        id: w.id,
        name: wgClientName(w),
        // The interface id is what LuCI shows: keep it findable.
        sub: ['WireGuard', ...(wgClientName(w) === w.name ? [] : [w.name]), w.disabled ? 'off' : 'on', ...(roleNote ? [roleNote] : [])].join(' · '),
        enabled: !w.disabled,
        ...(routeRole ? { routeRole } : {})
      };
    }),
    ...ovpn.map((o) => ({
      kind: 'ovpn' as const,
      id: o.id,
      name: o.name,
      sub: 'OpenVPN · ' + (o.enabled ? 'on' : 'off'),
      enabled: o.enabled
    }))
  ];
};

/**
 * Routing targets besides the live uplink(s) and the WireGuard clients (both listed first). HW-47: no
 * hardcoded 'wan': an interface named wan that is not the uplink is a real choice like any other.
 */
export const otherPbrIfaces = (ifaces: NetInterfaceStatus[], clientWg: WgIface[], uplinks: string[] = []): NetInterfaceStatus[] =>
  ifaces.filter(
    (i) =>
      i.name &&
      i.name !== 'loopback' &&
      i.name !== 'lan' &&
      !uplinks.includes(i.name) &&
      !clientWg.some((w) => w.name === i.name)
  );

/** HW-47: every "Route through" value in list order: live uplink(s), WireGuard clients, other interfaces. */
export const pbrRouteChoices = (uplinks: string[], clientWg: WgIface[], others: NetInterfaceStatus[]): string[] => [
  ...uplinks,
  ...clientWg.map((w) => w.name),
  ...others.map((i) => i.name)
];

/** HW-47: keep a still-offered pick; otherwise the live uplink (first in the list), else the first choice. */
export const pbrRouteDefault = (current: string, choices: string[]): string =>
  current && choices.includes(current) ? current : (choices[0] ?? '');

/** HW-47: the "Turn on policy routing" confirmation, stating what changes (pbr's uplink included). */
export function pbrTurnOnMessage(current: string, uplinks: string[]): string {
  const plan = pbrUplinkPlan(current, uplinks);
  const lead = tr('vpnView.pbrOnLead', 'Devices matching your rules will be routed as set; other devices are not affected.');
  const tail = tr('vpnView.pbrOnTail', 'If this page loses the router, the change rolls back by itself.');
  const mid =
    plan.kind === 'switch'
      ? tr('vpnView.pbrOnSwitch', "pbr's uplink becomes {to} (it is set to {from}, which is not carrying your internet now).", { to: plan.to, from: current })
      : plan.kind === 'several'
        ? tr('vpnView.pbrOnSeveral', "pbr's uplink stays {from}: this router has several internet connections ({live}), so check it in LuCI → Services → Policy Routing.", { from: current, live: plan.live.join(', ') })
        : plan.kind === 'none'
          ? tr('vpnView.pbrOnNone', "pbr's uplink stays {from}: no interface carries an internet route right now, so rules may not route until one does.", { from: current })
          : tr('vpnView.pbrOnKeep', 'pbr keeps {from} as the direct internet connection.', { from: current });
  return `${lead} ${mid} ${tail}`;
}

export const pbrSourceProblem = (src: string): string =>
  !src.trim() || !isIpv4(src.split('/')[0]!) ? 'Choose a valid device IP' : '';

/** Client config for the QR code, only when the key pair was made here and the server key is known. */
export function peerConfigFor(w: WgIface, generatedPriv: string, peerIp: string, wanIp: string): string {
  if (!generatedPriv || !w.publicKey) return '';
  return generatePeerConfig({
    clientPrivateKey: generatedPriv,
    clientIp: peerIp || WG_DEFAULT_PEER_IP,
    serverPublicKey: w.publicKey,
    endpointHost: wanIp || 'your-router-ip-or-ddns',
    listenPort: w.listenPort || '51820'
  });
}

/** Imported file name without its .ovpn/.conf extension. */
export const configNameFromFile = (fileName: string): string => fileName.replace(/\.(ovpn|conf)$/i, '');

export const CLIENT_PLACEHOLDER = {
  ovpn: 'client\ndev tun\nremote vpn.example.com 1194\n…',
  wg: '[Interface]\nPrivateKey = …\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = …\nEndpoint = vpn.example.com:51820\nAllowedIPs = 0.0.0.0/0'
};

export function vpnLuciRows(section: VpnSection, proto: ServerProto) {
  if (section === 'server')
    return proto === 'wireguard'
      ? [
          {
            what: 'WireGuard server interface, listen port & client peers',
            luci: 'Network → Interfaces → wg0 → Edit (Peers tab)',
            config: '/etc/config/network'
          },
          {
            what: 'VPN firewall zone & UDP port rule',
            luci: 'Network → Firewall → General Settings (Zones) / Traffic Rules',
            config: '/etc/config/firewall'
          }
        ]
      : [{ what: 'OpenVPN server instances & toggles', luci: 'VPN → OpenVPN', config: '/etc/config/openvpn' }];
  if (section === 'client')
    return [
      {
        what: 'WireGuard client tunnel interfaces & peers',
        luci: 'Network → Interfaces → [WireGuard iface] → Edit',
        config: '/etc/config/network'
      },
      {
        what: 'OpenVPN client profiles & toggles',
        luci: 'VPN → OpenVPN',
        config: '/etc/config/openvpn · /etc/openvpn/*.ovpn'
      }
    ];
  return [
    {
      what: 'Per-device VPN policy routing (VPN Director)',
      luci: 'Services → Policy Routing',
      config: '/etc/config/pbr'
    }
  ];
}

/**
 * The status chip of a WireGuard interface (HW-33): from netifd's live state, not only from the
 * `disabled` flag, so a server that cannot start never shows "Active".
 */
export function wgIfaceState(w: Pick<WgIface, 'disabled' | 'up' | 'errorCode'>, support: WgSupport): { cls: string; label: string; reason: string } {
  if (w.disabled) return { cls: 'st-paused', label: tr('common.disabled', 'Disabled'), reason: '' };
  if (w.up === true) return { cls: 'st-ok', label: tr('common.active', 'Active'), reason: '' };
  if (w.up === undefined) return { cls: 'st-sched', label: tr('vpnView.wgStateUnknown', 'Status unknown'), reason: '' };
  const reason = support === 'missing'
    ? tr('vpnView.wgNotInstalledReason', 'WireGuard is not installed, so this tunnel cannot start.')
    : support === 'needs-restart'
      ? tr('vpnView.wgNotLoadedReason', 'WireGuard is installed but not loaded yet: restart the network service (above).')
      : w.errorCode
      ? tr('vpnView.wgNetifdReason', 'The router reports {code}.', { code: w.errorCode })
      : '';
  return { cls: 'st-sched', label: tr('vpnView.wgNotRunning', 'Not running'), reason };
}
