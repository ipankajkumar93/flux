// VPN page helpers (U-R5z): handshake age, peer/client rows, routing choices, LuCI map rows.
import { WG_DEFAULT_PEER_IP } from './defaults';
import type { NetInterfaceStatus } from './lan';
import { formatBytes } from './net';
import { generatePeerConfig, type OvpnInstance, type WgIface, type WgPeer } from './vpn';
import { isIpv4 } from './validate';

export type VpnSection = 'server' | 'client' | 'routing';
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
}

export const clientRows = (wg: WgIface[], ovpn: OvpnInstance[]): VpnClientRow[] => [
  ...wg.map((w) => ({
    kind: 'wg' as const,
    id: w.id,
    name: w.name,
    sub: 'WireGuard · ' + (w.disabled ? 'off' : 'on'),
    enabled: !w.disabled
  })),
  ...ovpn.map((o) => ({
    kind: 'ovpn' as const,
    id: o.id,
    name: o.name,
    sub: 'OpenVPN · ' + (o.enabled ? 'on' : 'off'),
    enabled: o.enabled
  }))
];

/** Routing targets besides wan and the WireGuard clients (already listed). */
export const otherPbrIfaces = (ifaces: NetInterfaceStatus[], clientWg: WgIface[]): NetInterfaceStatus[] =>
  ifaces.filter(
    (i) =>
      i.name &&
      i.name !== 'loopback' &&
      i.name !== 'lan' &&
      i.name !== 'wan' &&
      !clientWg.some((w) => w.name === i.name)
  );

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
