// The internet line for R2 as a new router: `hilwan` on R2 is its WAN port (VLAN 900 on the LAN cable), R1 plays the
// provider with DHCP and passes the packets on to the real internet. The other way round than ispLine.ts. On R1
// everything is runtime only; the settings of R2 are put back by the test.
import { expect } from '@playwright/test';
import { PUBLIC_NET as NET, addVlan, dropLink } from './ispLine';
import { AP, GW, sh, trySh } from './router';

export const FRESH_WAN = 'hilwan';
const ISP = 'hilisp';
const TAG = 900;
const NOTE = 'hil_fresh';

export function openFreshLine(): void {
  closeFreshLine();
  sh(
    GW,
    `ip link add link br-lan name ${ISP} type vlan id ${TAG} && ip addr add ${NET.ip}/${NET.prefix} dev ${ISP} && ip link set ${ISP} up
nft insert rule inet fw4 input iifname "${ISP}" accept comment \\"${NOTE}\\"
nft insert rule inet fw4 forward iifname "${ISP}" accept comment \\"${NOTE}\\"
dnsmasq -C /dev/null --port=0 --interface=${ISP} --bind-interfaces --except-interface=lo --user=root \\
 --dhcp-range=${NET.from},${NET.to},255.255.255.0,3600 --dhcp-option=3,${NET.ip} --dhcp-option=6,1.1.1.1 \\
 --dhcp-authoritative --dhcp-leasefile=/tmp/hilisp.leases --pid-file=/tmp/hilisp.pid`
  );
  addVlan(FRESH_WAN, 'br-lan', TAG);
}

export function closeFreshLine(): void {
  dropLink(FRESH_WAN);
  trySh(
    GW,
    `[ ! -e /tmp/hilisp.pid ] || kill $(cat /tmp/hilisp.pid) 2>/dev/null
for c in input forward; do for h in $(nft -a list chain inet fw4 $c | sed -n 's/.*comment "${NOTE}" # handle \\([0-9]*\\)$/\\1/p'); do nft delete rule inet fw4 $c handle $h; done; done
ip link del ${ISP} 2>/dev/null; rm -f /tmp/hilisp.pid /tmp/hilisp.leases; true`
  );
  expect(sh(GW, `nft list ruleset | grep -c ${NOTE}; true`), 'no test rule left on R1').toBe('0');
  expect(sh(AP, `[ -e /sys/class/net/${FRESH_WAN} ] && echo there || echo gone`)).toBe('gone');
}
