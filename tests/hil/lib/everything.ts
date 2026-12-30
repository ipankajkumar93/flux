// "Everything on" for the combination rows: guest, IoT, a segment, the VPN server, a forward with a reservation, SQM, ad
// blocking, a download limit, a Wi-Fi schedule, alerts and the wireless link, all at once on the Gateway, and one check
// that asks each of them for its result. What a page does alone is tested elsewhere, so some are written over SSH in the
// form Flux writes them. R2 is reached by its IPv6 link address too: that one holds while the LAN moves.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { apBssidOf, uplinkOf } from './dut';
import { addForward } from './forwards';
import { askDns, onLan } from './laptop';
import { takeLab, type Lab } from './manage';
import { askOutside, lanServer, stopLanServers, type LanServer } from './outside';
import { makeNet, type OwnNet } from './ownNet';
import { addPackage, dropPackages, packageState, type PackageState } from './packages';
import { AP, GW, sh, shIn, trySh, uciChanges, uciGet, waitFor } from './router';
import { signIn } from './ui';
import { deviceWay, forgetDeviceWays } from './vpnProvider';
import { addWgDevice, createWgServer } from './vpnPage';
import { packRouter, unpackRouter } from './wayBack';
import { WG_PKG, dropWgPeers, wgInstall, wgPeer, type WgPeer } from './wgPeer';
import { probeWifi } from './wifiClient';
import { endLink, linkNow, withLink } from './wirelessLink';

export const FWD_PORT = 18_571;
const QUIET = 'FluxHIL-quiet';
const SEG = { ssid: 'FluxHIL-Seg', key: 'FluxHIL-seg-5521', net: '192.168.236' };
const AD = 'doubleclick.net';
const NORMAL = 'example.com';
const ALERT_PORT = 18_098;
const RECEIVED = 'tests/hil/.results/everything-alerts.txt';
/** Some MB from the server the router's own packages come from. */
const FILE = 'https://downloads.openwrt.org/releases/25.12.7/packages/aarch64_cortex-a53/packages/packages.adb';
const LIMIT_MBPS = 4;
const RECEIVER = `import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
class H(BaseHTTPRequestHandler):
    def do_POST(self):
        b = self.rfile.read(int(self.headers.get('content-length') or 0))
        open(sys.argv[2], 'ab').write(b + b'\\n')
        self.send_response(200); self.end_headers(); self.wfile.write(b'{}')
    do_PUT = do_POST
    def log_message(self, *a): pass
HTTPServer(('0.0.0.0', int(sys.argv[1])), H).serve_forever()
`;

export interface Everything {
  guest: OwnNet;
  iot: OwnNet;
  server: LanServer;
  peer: WgPeer;
  /** R2 by its IPv6 link address. */
  r2: string;
  uplink: string;
  /** Every feature gives its result now. `lan` = the Gateway's address. */
  check(lan: string, when: string): Promise<void>;
  /** Everything away, both routers and their packages as before. */
  off(): Promise<void>;
}

/** Address of R2 that does not depend on the LAN range. */
export function linkOf(): string {
  const link = /inet6 (fe80:[0-9a-f:]+)/.exec(sh(AP, 'ip -6 addr show dev br-lan'))?.[1];
  if (!link) throw new Error('R2 has no IPv6 link address');
  const at = `${link}%${onLan().name}`;
  expect(trySh(at, 'echo ok'), 'R2 answers there').toBe('ok');
  return at;
}
const hhmm = (sec: number) => new Date(sec * 1000).toISOString().slice(11, 16);

let packages: PackageState[] = [];
let lab: Lab | null = null;
let receiver: ChildProcess | null = null;
let packed: string[] = [];

export async function installNeeds(): Promise<void> {
  await wgInstall(GW, true);
  addPackage(GW, 'adblock');
}

/** `minutes`: after that the routers go back alone. `packGateway` = false when the caller has its own way back for it. */
export async function everythingOn(page: Page, minutes: number, packGateway = true): Promise<Everything> {
  packages = [packageState(GW), packageState(AP)];
  await wgInstall(AP, false);
  await installNeeds();
  packed = packGateway ? [GW, AP] : [AP];
  for (const ip of packed) await packRouter(ip, minutes);
  lab = takeLab();
  const r2 = linkOf();
  const uplink = JSON.parse(sh(GW, `ubus call network.interface.${uplinkOf(GW).iface} status`)) as {
    l3_device: string;
  };

  await signIn(page, GW);
  const guest = await makeNet(page, 'guest');
  const iot = await makeNet(page, 'iot');
  const port = await createWgServer(page);
  const { conf } = await addWgDevice(page, 'hil-everything');
  const server = lanServer();
  await addForward(page, {
    name: 'hil-everything',
    ip: server.ip,
    port: String(FWD_PORT),
    inside: '18081',
    proto: 'tcp'
  });
  await withLink(page, lab);

  const now = Number(sh(GW, 'date +%s'));
  const zone = sh(GW, 'date +%z');
  expect(zone, 'the lab clock is UTC').toBe('+0000');
  const sqm = /^sqm\.([^.=]+)=queue/m.exec(sh(GW, 'uci show sqm'))?.[1];
  expect(sqm, 'a queue of sqm-scripts').toBeTruthy();
  const mac = server.mac.toUpperCase();
  shIn(
    GW,
    `uci batch && uci commit && cat /etc/crontabs/root > /tmp/hil-cron && { grep -q flux-wifisched /tmp/hil-cron || echo '* * * * * /usr/libexec/flux/wifi-sched.uc # flux-wifisched' >> /etc/crontabs/root; }
rm -f /tmp/hil-cron; /etc/init.d/network reload; sleep 8; /etc/init.d/dnsmasq restart; /etc/init.d/firewall restart >/dev/null 2>&1; wifi reload
/etc/init.d/cron restart; /etc/init.d/sqm restart >/dev/null 2>&1; /etc/init.d/adblock enable; /etc/init.d/adblock restart >/dev/null 2>&1; true`,
    [
      'network.seg_hil_dev=device',
      "network.seg_hil_dev.name='br-seg_hil'",
      "network.seg_hil_dev.type='bridge'",
      "network.seg_hil_dev.bridge_empty='1'",
      'network.seg_hil=interface',
      "network.seg_hil.proto='static'",
      "network.seg_hil.device='br-seg_hil'",
      `network.seg_hil.ipaddr='${SEG.net}.1/24'`,
      'dhcp.seg_hil=dhcp',
      "dhcp.seg_hil.interface='seg_hil'",
      "dhcp.seg_hil.start='100'",
      "dhcp.seg_hil.limit='50'",
      'firewall.seg_hil=zone',
      "firewall.seg_hil.name='seg_hil'",
      "firewall.seg_hil.network='seg_hil'",
      "firewall.seg_hil.input='ACCEPT'",
      "firewall.seg_hil.output='ACCEPT'",
      "firewall.seg_hil.forward='REJECT'",
      'firewall.seg_hil_f=forwarding',
      "firewall.seg_hil_f.src='seg_hil'",
      "firewall.seg_hil_f.dest='wan'",
      'wireless.hil_seg=wifi-iface',
      "wireless.hil_seg.device='radio0'",
      "wireless.hil_seg.mode='ap'",
      "wireless.hil_seg.network='seg_hil'",
      `wireless.hil_seg.ssid='${SEG.ssid}'`,
      "wireless.hil_seg.encryption='psk2'",
      `wireless.hil_seg.key='${SEG.key}'`,
      'wireless.hil_quiet=wifi-iface',
      "wireless.hil_quiet.device='radio0'",
      "wireless.hil_quiet.mode='ap'",
      "wireless.hil_quiet.network='seg_hil'",
      `wireless.hil_quiet.ssid='${QUIET}'`,
      "wireless.hil_quiet.encryption='psk2'",
      `wireless.hil_quiet.key='${SEG.key}'`,
      'flux.hil_quiet=wifisched',
      `flux.hil_quiet.ssid='${QUIET}'`,
      "flux.hil_quiet.enabled='1'",
      `flux.hil_quiet.off_from='${hhmm(now - 1800)}'`,
      `flux.hil_quiet.off_to='${hhmm(now - 3600)}'`,
      "flux.hil_quiet.mirror='0'",
      'dhcp.hil_device=host',
      "dhcp.hil_device.name='hil-device'",
      "dhcp.hil_device.mac='02:48:49:4c:10:01'",
      `dhcp.hil_device.ip='${server.ip}'`,
      'flux.hil_limit=bw_limit',
      `flux.hil_limit.mac='${mac}'`,
      `flux.hil_limit.ip='${server.ip}'`,
      "flux.hil_limit.name='hil-device'",
      "flux.hil_limit.enabled='1'",
      `flux.hil_limit.down_mbps='${LIMIT_MBPS}'`,
      'flux.alerts=alerts',
      "flux.alerts.enabled='1'",
      "flux.alerts.ev_new_device='1'",
      `sqm.${sqm}.enabled='1'`,
      `sqm.${sqm}.interface='${uplink.l3_device}'`,
      "adblock.global.adb_enabled='1'"
    ]
      .map((l) => `set ${l}`)
      .concat(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => `add_list flux.hil_quiet.days='${d}'`))
      .join('\n') + '\n',
    180_000
  );
  shIn(
    GW,
    'umask 077; cat > /etc/flux/alerts.secret',
    JSON.stringify({ ntfy_url: `http://${onLan().address}:${ALERT_PORT}`, ntfy_topic: 'hil-everything' })
  );
  startReceiver();
  expect(await waitFor(() => askDns(AD) === 'blocked', 300_000, 5000), 'the block lists are loaded').toBe(true);

  // Through the LAN: that VPN packets arrive from outside is shown by the VPN rows.
  const gwLink = /inet6 (fe80:[0-9a-f:]+)/.exec(sh(GW, 'ip -6 addr show dev br-lan'))?.[1] ?? '';
  const peer = wgPeer(0, conf, `[${gwLink}%br-lan]:${port}`);
  const on: Everything = {
    guest,
    iot,
    server,
    peer,
    r2,
    uplink: uplink.l3_device,
    check: (lan, when) => check(on, lan, when),
    off: everythingOff
  };
  return on;
}
function startReceiver(): void {
  mkdirSync('tests/hil/.results', { recursive: true });
  rmSync(RECEIVED, { force: true });
  // A program of its own: the checks here block this one for many seconds.
  receiver = spawn('python3', ['-c', RECEIVER, String(ALERT_PORT), RECEIVED], {
    stdio: 'ignore'
  });
}
const received = () => (existsSync(RECEIVED) ? readFileSync(RECEIVED, 'utf8').toUpperCase() : '');
const randomMac = () =>
  `02:48:${[1, 2, 3, 4]
    .map(() =>
      Math.floor(Math.random() * 256)
        .toString(16)
        .padStart(2, '0')
    )
    .join(':')}`;

async function check(on: Everything, lan: string, when: string): Promise<void> {
  const { r2, server, peer } = on;
  sh(lan, 'rm -rf /tmp/flux-alert-rl');
  const macs: string[] = [];
  for (const n of [
    { what: 'guest', ssid: on.guest.ssid, key: on.guest.key, dns: on.guest.ip },
    { what: 'IoT', ssid: on.iot.ssid, key: on.iot.key, dns: on.iot.ip },
    { what: 'segment', ssid: SEG.ssid, key: SEG.key, dns: `${SEG.net}.1` }
  ]) {
    const bssid = await waitFor(() => apBssidOf(lan, n.ssid), 90_000, 3000);
    expect(bssid, `${when}: ${n.what} is on the air`).not.toBe('');
    const mac = randomMac();
    macs.push(mac);
    const p = probeWifi(r2, 'phy0', n.ssid, n.key, 'psk', true, bssid, mac, { out: '1.1.1.1', dns: n.dns });
    expect(p.lease.split('.').slice(0, 3), `${when}: ${n.what} gives an address\n${p.detail.slice(-300)}`).toEqual(
      n.dns.split('.').slice(0, 3)
    );
    expect(p.reach, `${when}: ${n.what}`).toEqual({ out: true, dns: true });
  }
  if (lan === GW)
    expect(
      await waitFor(() => macs.some((m) => received().includes(m.toUpperCase())), 60_000),
      `${when}: an alert for a new device arrived`
    ).toBe(true);
  const vpn = () =>
    trySh(
      r2,
      `ping -c 2 -W 3 -I ${peer.ip} ${lan} >/dev/null && ping -c 2 -W 3 -I ${peer.ip} 1.1.1.1 >/dev/null && echo ok`,
      30_000
    ) === 'ok';
  expect(await waitFor(vpn, 90_000, 3000), `${when}: the VPN reaches the router and the internet`).toBe(true);
  expect(sh(lan, `tc qdisc show dev ${on.uplink}`), `${when}: SQM`).toMatch(/cake/);
  expect(await waitFor(() => askDns(AD, lan) === 'blocked', 60_000), `${when}: ads are blocked`).toBe(true);
  expect(askDns(NORMAL, lan), `${when}: other names`).toBe('address');
  const dev = quietDevice(lan);
  expect(
    await waitFor(() => dev !== '' && !sh(lan, `ip link show dev ${dev}`).includes(',UP'), 90_000),
    `${when}: ${QUIET} is off by its schedule`
  ).toBe(true);
  expect(linkNow(r2)?.link, `${when}: the wireless link stands by`).toMatchObject({ phase: 'linked', connected: true });
  if (lan !== GW) return;
  sh(GW, `ip neigh replace ${server.ip} lladdr ${server.mac} dev br-lan nud permanent`);
  expect(await waitFor(() => askOutside(FWD_PORT).trim() === server.mark, 60_000), `${when}: the forward`).toBe(true);
  expect(deviceWay(server.ip), `${when}: the limited device is online`).not.toBe('none');
  const speed = Number(
    sh(AP, `curl -s -m 15 -o /dev/null -w '%{speed_download}' --interface ${server.ip} ${FILE}; true`, 40_000)
  );
  console.log(`everything, ${when}: the limited device loads at ${((speed * 8) / 1e6).toFixed(1)} Mbit/s`);
  expect(speed * 8, `${when}: it loads something`).toBeGreaterThan(400_000);
  expect(speed * 8, `${when}: and not more than its limit`).toBeLessThan(LIMIT_MBPS * 1.3e6);
}
function quietDevice(lan: string): string {
  const st = JSON.parse(sh(lan, 'ubus call network.wireless status')) as Record<
    string,
    { interfaces: { section: string; ifname?: string }[] }
  >;
  return (
    Object.values(st)
      .flatMap((r) => r.interfaces)
      .find((i) => i.section === 'hil_quiet')?.ifname ?? ''
  );
}

/** Takes the test's helpers on R2 and this computer away; the routers' settings stay. */
export function dropHelpers(): void {
  receiver?.kill();
  receiver = null;
  rmSync(RECEIVED, { force: true });
  dropWgPeers();
  forgetDeviceWays();
  stopLanServers();
}
export async function everythingOff(): Promise<void> {
  dropHelpers();
  if (lab && packed.includes(GW)) await endLink(lab);
  lab = null;
  for (const ip of packed) await unpackRouter(ip);
  const [gw, ap] = packages;
  if (gw && packed.includes(GW)) dropPackages(gw, ['adblock', WG_PKG], ['/etc/adblock']);
  if (ap) dropPackages(ap, [WG_PKG]);
  packages = [];
  packed = [];
  for (const ip of [GW, AP]) expect(uciChanges(ip), `nothing staged on ${ip}`).toBe('');
  expect(uciGet(GW, 'flux.hil_limit'), 'nothing of the test left').toBe('');
}
