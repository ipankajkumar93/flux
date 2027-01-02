// R2 as a router of its own for the Operation Mode and Extend Wi-Fi rows: LAN 192.168.77.1/24 with a DHCP server, own
// test networks on both bands. Its cable to R1 (lan1) is taken out of the LAN:
//   'wan'  the cable is the WAN port (fixed address 192.168.1.2), as behind any other router
//   'mgmt' the cable only carries the test itself (192.168.1.2, no route), the WAN port is empty
// The way back does not need a person: R2 restores its own files after `minutes`, also when nobody reaches it.
import { spawn, type ChildProcess } from 'node:child_process';
import { expect } from '@playwright/test';
import {
  AP,
  GW,
  SSH_OPTS,
  changedConfigs,
  configSnapshot,
  sh,
  shIn,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './router';
import { netsUp } from './testNets';

export const LAN = '192.168.77.1';
/** Where R2 is on R1's network after a switch that puts it there. */
export const AP_NEW = '192.168.1.3';
export const OWN = { ssid: 'FluxHIL-bench', key: 'hil-Bench-4186' };
const DIR = '/tmp/hil-bench';
const SERVICES = ['firewall', 'odhcpd', 'dnsmasq'];

const RESTORE = `#!/bin/sh
# Puts R2 back as it was before the test. Runs by itself when the test is gone.
[ -d ${DIR}/cfg ] || exit 0
[ "$1" = now ] || { sleep "$1"; [ -d ${DIR}/cfg ] || exit 0; }
for f in ${DIR}/cfg/*; do [ -s "$f" ] && cat "$f" > /etc/config/\${f##*/}; done
rm -rf /tmp/.uci/* /var/run/rpcd/uci-*
while read s on; do /etc/init.d/$s $on; done < ${DIR}/svc
rm -rf ${DIR}/cfg
for s in network firewall odhcpd dnsmasq; do /etc/init.d/$s restart; done
wifi reload
logger -t hil-bench "restored"
`;

let before: Record<string, string> | undefined;
let tunnel: ChildProcess | undefined;

export const bootState = (ip: string): Record<string, boolean> =>
  Object.fromEntries(
    SERVICES.map((s) => [s, sh(ip, `/etc/init.d/${s} enabled && echo on || echo off`) === 'on'])
  );

export async function startBench(cable: 'wan' | 'mgmt', minutes = 25): Promise<void> {
  expect(uciGet(AP, 'flux.mesh.role') || 'standalone', 'R2 must be standalone').toBe('standalone');
  expect(uciGet(GW, 'network.lan.ipaddr').split('/')[0]).toBe(GW);
  expect(uciChanges(AP), 'R2 starts clean').toBe('');
  expect(trySh(GW, `ping -c 2 -W 1 ${AP_NEW} >/dev/null 2>&1 && echo used`), `${AP_NEW} is free`).toBeNull();
  before = configSnapshot(AP);
  sh(
    AP,
    `rm -rf ${DIR}; mkdir -p ${DIR}/cfg && cp /etc/config/* ${DIR}/cfg/; for s in ${SERVICES.join(' ')}; do /etc/init.d/$s enabled && echo "$s enable" || echo "$s disable"; done > ${DIR}/svc`
  );
  shIn(AP, `cat > ${DIR}/restore.sh`, RESTORE);
  sh(AP, `(sh ${DIR}/restore.sh ${minutes * 60} >/dev/null 2>&1 &)`);

  const br = sh(AP, `uci show network | sed -n "s/^network\\.\\([^.]*\\)\\.name='br-lan'$/\\1/p"`);
  const wanDev = uciGet(AP, 'network.wan.device');
  const port =
    cable === 'wan'
      ? `uci set network.wan.device=lan1; uci set network.wan.proto=static; uci set network.wan.ipaddr=${AP}; uci set network.wan.netmask=255.255.255.0; uci set network.wan.gateway=${GW}; uci set network.wan.dns=${GW}; uci set network.wan6.device=lan1`
      : `uci set network.hil_mgmt=interface; uci set network.hil_mgmt.device=lan1; uci set network.hil_mgmt.proto=static; uci set network.hil_mgmt.ipaddr=${AP}; uci set network.hil_mgmt.netmask=255.255.255.0; uci set firewall.hil_mgmt=zone; uci set firewall.hil_mgmt.name=hilmgmt; uci set firewall.hil_mgmt.network=hil_mgmt; uci set firewall.hil_mgmt.input=ACCEPT; uci set firewall.hil_mgmt.output=ACCEPT; uci set firewall.hil_mgmt.forward=REJECT`;
  expect(wanDev, 'R2 has a WAN port').toBeTruthy();
  sh(
    AP,
    `set -e
for p in lan1 ${wanDev}; do uci -q del_list network.${br}.ports=$p || true; done
for o in gateway dns netmask multipath; do uci -q delete network.lan.$o || true; done
uci set network.lan.proto=static; uci set network.lan.ipaddr=${LAN}/24; uci set network.lan.ip6assign=60
for i in wan wan6; do uci -q delete network.$i.disabled || true; done
${port}
uci -q delete dhcp.lan.ignore || true; uci -q delete dhcp.lan.ndp || true; uci set dhcp.lan.ra=server; uci set dhcp.lan.dhcpv6=server
uci set firewall.hil_in=rule; uci set firewall.hil_in.src=wan; uci set firewall.hil_in.proto=tcp; uci set firewall.hil_in.dest_port='22 80 443'; uci set firewall.hil_in.target=ACCEPT
for s in $(uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p'); do
  [ "$(uci -q get wireless.$s.mode)" = sta ] && uci delete wireless.$s || uci set wireless.$s.disabled=1
done
for r in 0 1; do s=hil_own$r; uci set wireless.$s=wifi-iface; uci set wireless.$s.device=radio$r; uci set wireless.$s.mode=ap; uci set wireless.$s.network=lan; uci set wireless.$s.ssid='${OWN.ssid}'; uci set wireless.$s.encryption=psk2; uci set wireless.$s.key='${OWN.key}'; done
for r in radio0 radio1; do uci -q delete wireless.$r.disabled || true; done
uci commit
for s in ${SERVICES.join(' ')}; do /etc/init.d/$s enable; done
(sleep 1; for s in network firewall odhcpd dnsmasq; do /etc/init.d/$s restart; done; wifi reload) >/dev/null 2>&1 &`
  );
  await new Promise((r) => setTimeout(r, 15_000));
  expect(await waitFor(() => trySh(AP, 'ip -4 -o addr show dev br-lan')?.includes(`${LAN}/24`), 120_000), 'bench up').toBe(
    true
  );
  await netsUp(AP, ['hil_own0', 'hil_own1'], 120_000);
  sh(GW, `ip route replace 192.168.77.0/24 via ${AP}`);
}

/** R2 is at one of these addresses while a test runs. */
const findR2 = () =>
  [AP, AP_NEW].find((ip) => trySh(ip, `[ -d ${DIR} ] && echo r2`, 10_000) === 'r2');

export async function endBench(): Promise<void> {
  if (!before) return;
  trySh(GW, 'ip route del 192.168.77.0/24 2>/dev/null; true');
  const now = findR2();
  // Not reachable: R2 puts itself back when its own timer ends.
  if (now) trySh(now, `(sh ${DIR}/restore.sh now >/dev/null 2>&1 &)`);
  const back = () => {
    const c = trySh(AP, `[ -d ${DIR} ] && [ ! -d ${DIR}/cfg ] && echo back`, 10_000) === 'back';
    return c && changedConfigs(before!, configSnapshot(AP)).length === 0;
  };
  await new Promise((r) => setTimeout(r, 20_000));
  expect(await waitFor(back, now ? 180_000 : 1_800_000, 5000), 'R2 as before the test').toBe(true);
  sh(AP, `pkill -f '${DIR}/restore.sh' ; rm -rf ${DIR}; true`);
  before = undefined;
}

/** R2's configuration as the bench made it, to compare after a change that was not kept. */
export const benchConfigs = (ip = AP): Record<string, string> => configSnapshot(ip);

/** The browser asks through R1, which knows the way to 192.168.77.1 as a device behind R2 would. */
export const PROXY = 'socks5://127.0.0.1:18155';
export async function openTunnel(): Promise<void> {
  tunnel = spawn('ssh', [...SSH_OPTS, '-o', 'ExitOnForwardFailure=yes', '-N', '-D', '127.0.0.1:18155', `root@${GW}`], {
    stdio: 'ignore'
  });
  await new Promise((r) => setTimeout(r, 3000));
  expect(tunnel.exitCode, 'tunnel through R1').toBeNull();
}
export function closeTunnel(): void {
  tunnel?.kill();
  tunnel = undefined;
}
