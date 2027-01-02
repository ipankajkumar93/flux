// An internet line without a WAN cable. R1 gets a network device `hilwan` (VLAN 900 on its LAN bridge), R2 the other
// end `hilisp` and plays the provider: DHCP, PPPoE or a fixed address, and the way to the real internet. For OpenWrt
// and Flux `hilwan` is a device like the WAN port, so netifd, the firewall and the page run the same code as with a
// cable. The way to the internet: R1 hilwan -> R2 (NAT) -> R1 -> R1's Wi-Fi uplink, by a rule for R2's address only.
// Everything on R2 is runtime only. On R1 the Wi-Fi uplink loses its default route while the line is in, so the page
// edits `wan`; closeLine() puts the configuration back.
import { expect } from '@playwright/test';
import { uplinkOf } from './dut';
import { AP, GW, configSnapshot, restoreConfigs, sh, shIn, trySh, uciChanges, waitFor } from './router';

export const LINE = 'hilwan';
const ISP = 'hilisp';
const TAG = 900;
const NFT = 'hil_isp';
const RULE = 178;

export interface IspNet {
  /** The provider's own address, the gateway of the line. */
  ip: string;
  prefix: number;
  from: string;
  to: string;
  dns?: string[];
  leaseSec?: number;
}
/** Documentation addresses (RFC 5737): public in the eyes of every check. */
export const PUBLIC_NET: IspNet = { ip: '203.0.113.1', prefix: 24, from: '203.0.113.50', to: '203.0.113.60' };
export const SECOND_NET: IspNet = { ip: '198.51.100.1', prefix: 24, from: '198.51.100.50', to: '198.51.100.60' };
export const CGNAT_NET: IspNet = { ip: '100.64.7.1', prefix: 24, from: '100.64.7.50', to: '100.64.7.60' };

const mask = (prefix: number) =>
  [24, 16, 8, 0].map((s) => ((prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0) >>> s) & 255).join('.');

/** A VLAN device on R2: its `ip` (BusyBox) cannot make one, ucode's rtnl can. */
export function addVlan(name: string, link: string, id: number, mac = ''): void {
  shIn(
    AP,
    'cat > /tmp/hilvlan.uc; ucode /tmp/hilvlan.uc; r=$?; rm -f /tmp/hilvlan.uc; exit $r',
    `let r = require('rtnl'), c = r.const;
r.request(c.RTM_NEWLINK, c.NLM_F_REQUEST | c.NLM_F_CREATE | c.NLM_F_EXCL,
	{ ifname: '${name}', link: '${link}', ${mac ? `address: '${mac}', ` : ''}linkinfo: { type: 'vlan', id: ${id} } });
let e = r.error();
if (e) { warn(e + '\\n'); exit(1); }
`
  );
  sh(AP, `ip link set ${name} up`);
}
export const dropLink = (name: string) =>
  void trySh(
    AP,
    `[ ! -e /sys/class/net/${name} ] || ucode -e 'let r = require("rtnl"), c = r.const; r.request(c.RTM_DELLINK, c.NLM_F_REQUEST, { dev: "${name}" });'`
  );

let home = { dev: '', gw: '' };
let before: Record<string, string> = {};
/** R1's configuration while the line is plugged in and `wan` is as it was: the start state of every test. */
let plugged: Record<string, string> = {};

/** R2's packets go out over the Wi-Fi uplink, whatever R1's own default route is. */
export function wayHome(): void {
  sh(
    GW,
    `ip rule show | grep -q 'lookup ${RULE}' || ip rule add from ${AP} lookup ${RULE} prio ${RULE}
ip route replace default via ${home.gw} dev ${home.dev} table ${RULE}`
  );
}
const uplinkUp = () => /"up": true/.test(sh(GW, 'ubus call network.interface.wwan status'));

/** HW-22: netifd can leave a Wi-Fi uplink down after a change of its settings. */
async function uplink(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    if (await waitFor(uplinkUp, 30_000)) return;
    sh(GW, 'ifdown wwan; sleep 2; ifup wwan');
  }
  throw new Error('the Wi-Fi uplink of R1 does not come up');
}
export const online = (ip = GW): boolean =>
  trySh(ip, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo ok', 20_000) === 'ok';

/**
 * R2's firewall lets the line in, and questions to the test devices on its radio (hilg*). Its next reload forgets that, and a new Guest or IoT network on the access point
 * reloads it: call this again before the provider is asked. Does nothing while the rules are there.
 */
export function letIn(): void {
  sh(
    AP,
    `nft list chain inet fw4 input | grep -q ${NFT} && exit 0
nft insert rule inet fw4 input iifname { "${ISP}*", "hilg*" } accept comment \\"${NFT}\\"
nft insert rule inet fw4 input iifname "ppp*" accept comment \\"${NFT}\\"
nft insert rule inet fw4 forward iifname { "${ISP}*", "ppp*" } accept comment \\"${NFT}\\"`
  );
}

/** Plugs the line in. Nothing answers on it until a provider is started. */
export async function openLine(): Promise<void> {
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
  const up = uplinkOf(GW);
  expect(up.iface, 'the internet of R1 comes over its Wi-Fi uplink').toBe('wwan');
  before = configSnapshot(GW);
  home = {
    dev: sh(GW, "ubus call network.interface.wwan status | jsonfilter -e '@.l3_device'").trim(),
    gw: up.nexthop
  };
  ispStop();
  addVlan(ISP, 'br-lan', TAG);
  sh(GW, `ip link add link br-lan name ${LINE} type vlan id ${TAG} && ip link set ${LINE} up`);
  letIn();
  shIn(
    AP,
    'nft -f -',
    `table inet ${NFT} {
  set asked { type ipv4_addr; flags dynamic; size 256; }
  chain see { type filter hook prerouting priority -300; iifname { "${ISP}*", "ppp*" } udp dport 53 add @asked { ip daddr }; }
  chain nat { type nat hook postrouting priority 90; iifname { "${ISP}*", "ppp*" } oifname "br-lan" masquerade; }
}
`
  );
  // The interface without a protocol makes the line known to the network service: only then the WAN form offers it.
  sh(
    GW,
    `uci set network.hilline=interface; uci set network.hilline.proto=none; uci set network.hilline.device=${LINE}`
  );
  sh(GW, 'uci set network.wwan.defaultroute=0; uci commit network; ubus call network reload; sleep 3', 30_000);
  await uplink();
  wayHome();
  expect(await waitFor(() => online(AP), 60_000), 'R2 has internet over the rule').toBe(true);
  plugged = configSnapshot(GW);
}

/** `wan` as it was, the line still plugged in and no provider on it. */
export async function resetLine(): Promise<void> {
  ispStop();
  restoreConfigs(GW, plugged);
  await uplink();
  wayHome();
  expect(uciChanges(GW), 'nothing staged').toBe('');
}

/** Pulls the line out and puts R1 back, online over its Wi-Fi uplink. */
export async function closeLine(): Promise<void> {
  ispStop();
  if (Object.keys(before).length) restoreConfigs(GW, before);
  trySh(
    GW,
    `ip link del ${LINE} 2>/dev/null; while ip rule del prio ${RULE} 2>/dev/null; do :; done; ip route flush table ${RULE} 2>/dev/null; true`
  );
  dropLink(`${ISP}.35`);
  dropLink(ISP);
  trySh(
    AP,
    `nft delete table inet ${NFT} 2>/dev/null
for c in input forward; do for h in $(nft -a list chain inet fw4 $c | sed -n 's/.*comment "${NFT}" # handle \\([0-9]*\\)$/\\1/p'); do nft delete rule inet fw4 $c handle $h; done; done
rm -f /tmp/hilisp.*; true`
  );
  await uplink();
  const back = await waitFor(() => uplinkOf(GW).iface === 'wwan' && online(), 60_000);
  if (!back) sh(GW, 'ifdown wwan; sleep 2; ifup wwan');
  expect(back || (await waitFor(() => online(), 90_000)), 'R1 online over its own uplink again').toBe(true);
  expect(sh(AP, `nft -a list chain inet fw4 input | grep -c ${NFT}; true`), 'no test rule left on R2').toBe('0');
}

/** The provider gives addresses by DHCP, on the line itself or on a VLAN of it. */
export function ispDhcp(net: IspNet = PUBLIC_NET, vlan = 0): void {
  const dev = vlan ? `${ISP}.${vlan}` : ISP;
  if (vlan && trySh(AP, `test -e /sys/class/net/${dev} && echo y`) !== 'y') addVlan(dev, ISP, vlan);
  ispAddress(net, vlan);
  sh(
    AP,
    `dnsmasq -C /dev/null --port=0 --interface=${dev} --bind-interfaces --except-interface=lo --user=root --log-dhcp \\
 --dhcp-range=${net.from},${net.to},${mask(net.prefix)},${net.leaseSec ?? 3600} --dhcp-option=3,${net.ip} \\
 --dhcp-option=6,${(net.dns ?? ['1.1.1.1', '9.9.9.9']).join(',')} --dhcp-authoritative --dhcp-leasefile=/tmp/hilisp.leases${vlan} \\
 --pid-file=/tmp/hilisp.pid${vlan} --log-facility=/tmp/hilisp.log`
  );
}
/** Only the provider's own address, for a line with a fixed address. */
export function ispAddress(net: IspNet, vlan = 0): void {
  const dev = vlan ? `${ISP}.${vlan}` : ISP;
  sh(AP, `ip addr flush dev ${dev}; ip addr add ${net.ip}/${net.prefix} dev ${dev}; ip link set ${dev} up`);
}
/** A single customer address behind the line, for a /32. */
export const ispRoute = (address: string): void => void sh(AP, `ip route replace ${address}/32 dev ${ISP}`);
/** Stops every provider service; the line itself stays plugged in. */
export function ispStop(): void {
  trySh(
    AP,
    `for p in /tmp/hilisp.pid*; do [ -e "$p" ] && kill $(cat "$p") 2>/dev/null; rm -f "$p"; done
killall -q pppoe-server; for p in $(pgrep -f 'pppd.*hilisp'); do kill $p 2>/dev/null; done
for d in ${ISP} ${ISP}.35; do [ ! -e /sys/class/net/$d ] || ip addr flush dev $d; done; rm -f /tmp/hilisp.leases*; true`,
    30_000
  );
}
/** The provider's DHCP log: who asked, with which MAC address. */
export const ispLog = (): string => trySh(AP, 'cat /tmp/hilisp.log 2>/dev/null; true') ?? '';
export const clearIspLog = (): void => void trySh(AP, ': > /tmp/hilisp.log');

/** Is the line cut (nothing passes), as when the provider is down but the cable is in? */
export function ispDead(dead: boolean): void {
  trySh(AP, `nft delete table inet ${NFT}_dead 2>/dev/null; true`);
  if (!dead) return;
  shIn(
    AP,
    'nft -f -',
    `table inet ${NFT}_dead {
  chain in { type filter hook prerouting priority -310; iifname { "${ISP}*", "ppp*" } drop; }
  chain out { type filter hook postrouting priority 310; oifname { "${ISP}*", "ppp*" } drop; }
}
`
  );
}
/** The cable out / in: R1 sees the link go. */
export const cable = (into: boolean): void => void sh(GW, `ip link set ${LINE} ${into ? 'up' : 'down'}`);

/** DNS servers that were asked over the line since the last call of forgetAsked(). */
export function askedServers(): string[] {
  const set = sh(AP, `nft list set inet ${NFT} asked`);
  return [...(/elements = \{([\s\S]*?)\}/.exec(set)?.[1] ?? '').matchAll(/(\d+\.\d+\.\d+\.\d+)/g)]
    .map((m) => m[1]!)
    .sort();
}
export const forgetAsked = (): void => void sh(AP, `nft flush set inet ${NFT} asked`);

export interface WanState {
  up: boolean;
  proto: string;
  device: string;
  address: string;
  gateway: string;
  dns: string[];
}
export function wanState(iface = 'wan'): WanState {
  const s = JSON.parse(sh(GW, `ubus call network.interface.${iface} status`)) as {
    up?: boolean;
    proto?: string;
    l3_device?: string;
    'ipv4-address'?: { address: string }[];
    route?: { target: string; mask: number; nexthop: string }[];
    'dns-server'?: string[];
  };
  return {
    up: Boolean(s.up),
    proto: s.proto ?? '',
    device: s.l3_device ?? '',
    address: s['ipv4-address']?.[0]?.address ?? '',
    gateway: s.route?.find((r) => r.target === '0.0.0.0' && r.mask === 0)?.nexthop ?? '',
    dns: s['dns-server'] ?? []
  };
}
/** Waits until `wan` has an address of this provider and the internet answers through it. */
export async function wanOnline(net: IspNet, ms = 60_000): Promise<WanState> {
  const own = net.ip.split('.').slice(0, 3).join('.') + '.';
  const ok = await waitFor(() => wanState().up && wanState().address.startsWith(own), ms);
  const s = wanState();
  expect(ok, `wan has an address of the provider (${JSON.stringify(s)})`).toBe(true);
  expect(sh(GW, 'ip route get 1.1.1.1'), 'the way to the internet is the line, not the Wi-Fi uplink').toContain(
    `dev ${s.device}`
  );
  const isUp = await waitFor(() => online(), 30_000);
  if (!isUp) {
    const diag = trySh(
      GW,
      `echo "route:"; ip route get 1.1.1.1; echo "dev:"; ip addr show dev ${s.device}; echo "neigh:"; ip neigh show dev ${s.device}; echo "isp_ping:"; ping -c 1 -W 2 ${net.ip} 2>&1 || true; echo "ap_rule:"; ip rule show | grep ${RULE} || true; echo "ap_route:"; ip route show table ${RULE} || true; echo "fw4_wan_in:"; nft list chain inet fw4 input_wan 2>&1 | head -n 20; true`,
      15_000
    );
    const apDiag = trySh(
      AP,
      `echo "ap_isp:"; ip addr show dev ${ISP}; echo "ap_fw4_in:"; nft list chain inet fw4 input 2>&1 | head -n 15; echo "ap_hil_nat:"; nft list table inet ${NFT} 2>&1 | head -n 20; echo "ap_neigh:"; ip neigh show dev ${ISP}; true`,
      15_000
    );
    console.log(`wanOnline(${net.ip}) offline diag:\n${diag}\nR2 online=${online(AP)}\n${apDiag}`);
  }
  expect(isUp, 'online through the line').toBe(true);
  return s;
}

/** PPPoE provider on the line (needs rp-pppoe-server on R2). The secret is added to R2's file and taken out again. */
const SECRETS = '/etc/ppp/chap-secrets';
export function ispPppoe(user: string, password: string, vlan = 0, net: IspNet = PUBLIC_NET): void {
  if (!/^[\w@.-]+$/.test(user) || !/^[\w@.-]+$/.test(password)) throw new Error('plain test account only');
  const dev = vlan ? `${ISP}.${vlan}` : ISP;
  if (vlan && trySh(AP, `test -e /sys/class/net/${dev} && echo y`) !== 'y') addVlan(dev, ISP, vlan);
  sh(
    AP,
    `[ -e /tmp/hil-chap ] || cp -p ${SECRETS} /tmp/hil-chap; cat /tmp/hil-chap > ${SECRETS}; echo '"${user}" * "${password}" *' >> ${SECRETS}
printf '%s\\n' require-chap 'lcp-echo-interval 10' 'lcp-echo-failure 3' 'mtu 1492' 'mru 1492' 'ms-dns 1.1.1.1' 'ms-dns 9.9.9.9' debug 'logfile /tmp/hilisp.log' > /tmp/hilisp.ppp
ip addr flush dev ${dev}; ip link set ${dev} up
pppoe-server -k -I ${dev} -L ${net.ip} -R ${net.from} -N 4 -C hilisp -O /tmp/hilisp.ppp`
  );
}
export function pppoeSecretsBack(): void {
  trySh(AP, `[ ! -e /tmp/hil-chap ] || { cat /tmp/hil-chap > ${SECRETS}; rm -f /tmp/hil-chap; }; true`);
}
