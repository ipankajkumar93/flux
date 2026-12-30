// LAN-01, LAN-02, LAN-09: the LAN of the Gateway moves to another range (10.87.0.1/16) and back. This computer is the
// device: it asks for an address again after each move, as a person who plugs the cable out and in. R2 keeps its old
// address, so it is reached by its IPv6 link address meanwhile. Way back without a person: Flux's own countdown, and the
// router puts its packed settings back after 25 minutes (lib/wayBack.ts).
import { execFileSync } from 'node:child_process';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { onLan, run } from './lib/laptop';
import { dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  reachable,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { base, clickIfShown, keepChanges, openRoute, signIn } from './lib/ui';
import { packRouter, unpackRouter } from './lib/wayBack';
import { WG_PKG, wgInstall } from './lib/wgPeer';
import { probeWifi } from './lib/wifiClient';

test.skip(ON_AP, 'Gateway rows');
const NEW = '10.87.0.1';
const MASK16 = '255.255.0.0';
const main = (page: Page) => page.locator('.main');
let wired = '';
let r2 = '';
let packages: { gw: PackageState; ap: PackageState } | null = null;

/** This computer asks for an address on the cable again. */
const renew = () => run('nmcli', ['device', 'connect', wired], 60_000);
const mine = () => /inet (\d[\d.]+)\/(\d+)/.exec(run('ip', ['-4', 'addr', 'show', 'dev', wired]))?.[1] ?? '';
const at = (ip: string) => trySh(ip, 'echo ok', 10_000) === 'ok';

test.beforeAll(async () => {
  test.setTimeout(900_000);
  expectColumn();
  wired = onLan().name;
  expect(sh(GW, 'ip route'), '10.87.0.0/16 is free').not.toMatch(/(^|\n)10\.(87|0\.0\.0\/8)/);
  execFileSync('ssh-keygen', ['-R', NEW, '-f', 'tests/hil/.results/known_hosts'], { stdio: 'ignore' });
  const link = /inet6 (fe80:[0-9a-f:]+)/.exec(sh(AP, 'ip -6 addr show dev br-lan'))?.[1];
  if (!link) throw new Error('R2 has no IPv6 link address');
  r2 = `${link}%${wired}`;
  expect(at(r2), 'R2 answers on its link address').toBe(true);
});
test.beforeEach(async () => {
  test.setTimeout(1_500_000);
  await packRouter(GW, 25);
});
test.afterEach(async () => {
  test.setTimeout(1_500_000);
  if (!reachable(GW)) renew();
  if (!reachable(GW) && at(NEW)) {
    trySh(
      NEW,
      `uci set network.lan.ipaddr='${GW}/24'; uci commit network; (sleep 2; /etc/init.d/network reload) >/dev/null 2>&1 &`
    );
    await new Promise((r) => setTimeout(r, 12_000));
  }
  // The router's own way back comes after 25 minutes at the latest.
  expect(await waitFor(() => (reachable(GW) ? true : (renew(), false)), 1_300_000, 10_000), 'R1 at its address').toBe(
    true
  );
  await unpackRouter(GW);
  trySh(
    AP,
    'ip link del hilwg 2>/dev/null; while ip rule del prio 179 2>/dev/null; do :; done; ip route flush table 179 2>/dev/null; true'
  );
  if (packages) {
    dropPackages(packages.gw, [WG_PKG]);
    dropPackages(packages.ap, [WG_PKG]);
    packages = null;
  }
  expect(
    await waitFor(() => trySh(GW, `ping -c1 -W2 ${AP} >/dev/null && echo ok`) === 'ok', 60_000),
    'R2 is back'
  ).toBe(true);
});

const box = (page: Page, name: string) => main(page).getByRole('textbox', { name });
async function fillMove(page: Page, to: string, mask: string): Promise<void> {
  await openRoute(page, 'local-network/ip-dhcp');
  await box(page, 'Router address').fill(to);
  const m = main(page).locator('.form-row').filter({ hasText: 'Subnet mask' }).locator('input');
  await m.fill(mask);
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
}
const review = (page: Page) =>
  page.getByRole('dialog').filter({ has: page.getByRole('button', { name: 'Apply with rollback timer' }) });
/** Review -> new address -> Keep there. Returns the text of the review. */
async function move(page: Page, from: string, to: string, mask: string): Promise<string> {
  await fillMove(page, to, mask);
  await expect(review(page)).toBeVisible({ timeout: 30_000 });
  const text = await review(page).innerText();
  await review(page).getByRole('button', { name: 'Apply with rollback timer' }).click();
  const ask = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  await expect(ask).toBeVisible({ timeout: 60_000 });
  await expect(ask, 'the window names the new address').toContainText(to);
  expect(await waitFor(() => (at(to) ? true : (renew(), false)), 60_000, 1000), `${to} answers this computer`).toBe(
    true
  );
  await ask.getByRole('link', { name: new RegExp(to.replace(/\./g, '\\.')) }).click();
  await page.waitForURL(new RegExp(`^https://${to.replace(/\./g, '\\.')}/`), { timeout: 60_000 });
  await keepChanges(page, 100_000);
  expect(reachable(from), 'the old address is gone').toBe(false);
  return text;
}

test('@mutate @risky @lanmove LAN-01 192.168.1.1/24 to 10.87.0.1/16 and back', async ({ page }) => {
  const before = configSnapshot(GW);
  await signIn(page, GW);
  await move(page, GW, NEW, MASK16);
  proof('LAN-01', '192.168.1.1/24 to 10.x.0.1/16: the page moves to the new address and asks there to keep');
  await page.waitForTimeout(130_000); // longer than the countdown: it has to hold
  expect(uciGet(NEW, 'network.lan.ipaddr')).toBe(`${NEW}/16`);
  expect(uciChanges(NEW)).toBe('');
  const range = /dhcp-range=set:lan,([\d.]+),([\d.]+),([\d.]+)/.exec(sh(NEW, 'cat /var/etc/dnsmasq.conf.*'));
  expect(range?.[1]).toMatch(/^10\.87\./);
  expect(range?.[2]).toMatch(/^10\.87\./);
  expect(range?.[3]).toBe(MASK16);
  renew();
  expect(await waitFor(() => mine().startsWith('10.87.'), 30_000)).toBe(true);
  expect(run('nmcli', ['-g', 'IP4.GATEWAY', 'device', 'show', wired]), 'gateway of the lease').toBe(NEW);
  expect(sh(NEW, 'cat /tmp/dhcp.leases')).toContain(mine());
  proof('LAN-01', 'the address pool lies in the new range and a device gets an address and a gateway from it');
  const code = (url: string) => run('curl', ['-s', '-k', '-m', '8', '-o', '/dev/null', '-w', '%{http_code}', url]);
  expect(code(base(NEW))).toBe('200');
  expect(code(`https://${NEW}/cgi-bin/luci/`), 'LuCI asks to sign in').toMatch(/^(200|403)$/);
  expect(at(NEW), 'SSH').toBe(true);
  await page.goto(`${base(NEW)}#local-network`);
  await signIn(page, NEW, 'local-network');
  await expect(box(page, 'Router address')).toHaveValue(NEW, { timeout: 30_000 });
  proof('LAN-01', 'kept: Flux, LuCI and SSH answer at the new address');
  await move(page, NEW, GW, '255.255.255.0');
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
  proof('LAN-01', 'moved back: configuration as before');
});

/** A reservation for this computer, a port forward and a local name, all with addresses of the old range. */
function oldReferences(): void {
  const { mac } = onLan();
  sh(
    GW,
    `uci batch <<'EOF'
set dhcp.hilhost=host
set dhcp.hilhost.name='FluxHIL-res'
add_list dhcp.hilhost.mac='02:48:1a:00:00:02'
set dhcp.hilhost.ip='192.168.1.241'
set dhcp.hilown=host
set dhcp.hilown.name='FluxHIL-own'
add_list dhcp.hilown.mac='${mac}'
set dhcp.hilown.ip='192.168.1.242'
set dhcp.hilname=domain
set dhcp.hilname.name='hil-name.lan'
set dhcp.hilname.ip='192.168.1.241'
set firewall.hilfwd=redirect
set firewall.hilfwd.name='FluxHIL-fwd'
set firewall.hilfwd.src='wan'
set firewall.hilfwd.dest='lan'
set firewall.hilfwd.proto='tcp'
set firewall.hilfwd.src_dport='18561'
set firewall.hilfwd.dest_ip='192.168.1.241'
set firewall.hilfwd.target='DNAT'
commit dhcp
commit firewall
EOF
/etc/init.d/dnsmasq reload; /etc/init.d/firewall reload >/dev/null 2>&1; true`
  );
}
test('@mutate @risky @lanmove LAN-01 Reservations outside the new range are named before Apply', async ({ page }) => {
  oldReferences();
  await signIn(page, GW);
  await fillMove(page, NEW, MASK16);
  await expect(review(page)).toBeVisible({ timeout: 30_000 });
  await expect(review(page)).toContainText(/FluxHIL-res|192\.168\.1\.241/);
  await expect(review(page)).toContainText(/FluxHIL-own|192\.168\.1\.242/);
  proof('LAN-01', 'reservations outside the new range are named before Apply');
});
test('@mutate @risky @lanmove LAN-02 What points to the old range is listed or changed with it', async ({ page }) => {
  oldReferences();
  await signIn(page, GW);
  const text = await move(page, GW, NEW, MASK16);
  const now: [string, string][] = [
    ['FluxHIL-fwd', uciGet(NEW, 'firewall.hilfwd.dest_ip')],
    ['FluxHIL-res', uciGet(NEW, 'dhcp.hilhost.ip')],
    ['hil-name', uciGet(NEW, 'dhcp.hilname.ip')]
  ];
  const lost = now.filter(([name, ip]) => !text.includes(name) && !ip.startsWith('10.87.'));
  expect(lost, 'neither listed before Apply nor changed').toEqual([]);
  proof(
    'LAN-02',
    'port forwards, reservations and local names that point to the old range are listed before Apply or changed with it'
  );
});

test('@mutate @risky @lanmove LAN-02 A reserved device, guest, IoT and VPN after the move', async ({ page }) => {
  packages = { gw: packageState(GW), ap: packageState(AP) };
  await wgInstall(GW, true);
  await wgInstall(AP, false);
  oldReferences();
  const KEY = 'FluxHIL-pass-22';
  const nets = [
    { id: 'hilguest', ssid: 'FluxHIL-Guest22', net: '192.168.248', mac: '02:48:22:00:00:01' },
    { id: 'hiliot', ssid: 'FluxHIL-IoT22', net: '192.168.249', mac: '02:48:22:00:00:02' }
  ];
  const own = nets.flatMap(({ id, ssid, net }) => [
    `set network.${id}_dev=device`,
    `set network.${id}_dev.name='br-${id}'`,
    `set network.${id}_dev.type='bridge'`,
    `set network.${id}_dev.bridge_empty='1'`,
    `set network.${id}=interface`,
    `set network.${id}.proto='static'`,
    `set network.${id}.device='br-${id}'`,
    `set network.${id}.ipaddr='${net}.1/24'`,
    `set dhcp.${id}=dhcp`,
    `set dhcp.${id}.interface='${id}'`,
    `set dhcp.${id}.start='100'`,
    `set dhcp.${id}.limit='50'`,
    `set firewall.${id}=zone`,
    `set firewall.${id}.name='${id}'`,
    `add_list firewall.${id}.network='${id}'`,
    `set firewall.${id}.input='ACCEPT'`,
    `set firewall.${id}.output='ACCEPT'`,
    `set firewall.${id}.forward='REJECT'`,
    `set firewall.${id}_f=forwarding`,
    `set firewall.${id}_f.src='${id}'`,
    `set firewall.${id}_f.dest='wan'`,
    `set wireless.${id}=wifi-iface`,
    `set wireless.${id}.device='radio0'`,
    `set wireless.${id}.mode='ap'`,
    `set wireless.${id}.network='${id}'`,
    `set wireless.${id}.ssid='${ssid}'`,
    `set wireless.${id}.encryption='psk2'`,
    `set wireless.${id}.key='${KEY}'`
  ]);
  const pub = sh(AP, 'umask 77; wg genkey > /tmp/hil-wg.key; wg pubkey < /tmp/hil-wg.key');
  sh(
    GW,
    `uci batch <<'EOF'
${own.join('\n')}
set network.hilvpn=interface
set network.hilvpn.proto='wireguard'
set network.hilvpn.listen_port='51899'
add_list network.hilvpn.addresses='10.33.0.1/24'
set network.hilpeer=wireguard_hilvpn
set network.hilpeer.public_key='${pub}'
add_list network.hilpeer.allowed_ips='10.33.0.2/32'
add_list firewall.@zone[0].network='hilvpn'
EOF
uci set network.hilvpn.private_key="$(wg genkey)"; for c in network dhcp firewall wireless; do uci commit $c; done
/etc/init.d/network reload; sleep 8; /etc/init.d/dnsmasq restart; /etc/init.d/firewall restart >/dev/null 2>&1; true`,
    90_000
  );
  expect(await waitFor(() => trySh(GW, 'wg show hilvpn public-key') !== null, 60_000), 'the tunnel is up').toBe(true);
  const gwLink = /inet6 (fe80:[0-9a-f:]+)/.exec(sh(GW, 'ip -6 addr show dev br-lan'))?.[1] ?? '';
  sh(
    AP,
    `ip link add hilwg type wireguard; wg set hilwg private-key /tmp/hil-wg.key peer '${sh(GW, 'wg show hilvpn public-key')}' allowed-ips 0.0.0.0/0 endpoint '[${gwLink}%br-lan]:51899' persistent-keepalive 5
rm -f /tmp/hil-wg.key; ip addr add 10.33.0.2/32 dev hilwg; ip link set hilwg up
ip route add default dev hilwg table 179; ip rule add from 10.33.0.2 lookup 179 prio 179`
  );
  const vpn = (lan: string) =>
    trySh(
      r2,
      `ping -c 2 -W 3 -I 10.33.0.2 1.1.1.1 >/dev/null && ping -c 2 -W 3 -I 10.33.0.2 ${lan} >/dev/null && echo ok`,
      30_000
    ) === 'ok';
  const all = async (lan: string, when: string) => {
    for (const n of nets) {
      const bssid = sh(lan, `iw dev | awk '/addr/{a=$2} /ssid ${n.ssid}$/{print a}'`).toLowerCase();
      const p = probeWifi(r2, 'phy0', n.ssid, KEY, 'psk', true, bssid, n.mac, { out: '1.1.1.1', dns: `${n.net}.1` });
      expect(p.lease, `${when}: ${n.id} gives an address (${p.detail.slice(-200)})`).toMatch(
        new RegExp(`^${n.net.replace(/\./g, '\\.')}\\.`)
      );
      expect(p.reach, `${when}: ${n.id}`).toEqual({ out: true, dns: true });
    }
    expect(await waitFor(() => vpn(lan), 60_000, 3000), `${when}: VPN`).toBe(true);
  };
  await waitFor(() => (trySh(GW, 'iw dev') ?? '').includes('FluxHIL-IoT22'), 60_000);
  await all(GW, 'before');

  await signIn(page, GW);
  await move(page, GW, NEW, MASK16);
  renew();
  expect(
    await waitFor(() => mine().startsWith('10.87.'), 45_000),
    `reserved at an address of the old range, now: ${mine()}`
  ).toBe(true);
  expect(run('nmcli', ['-g', 'IP4.GATEWAY', 'device', 'show', wired])).toBe(NEW);
  proof('LAN-02', 'a device with a reservation still gets a working address');
  await all(NEW, 'after the move');
  proof('LAN-02', 'guest, IoT and VPN keep working');
});

test('@mutate @risky @lanmove LAN-02 The Adopted AP after the move', async ({ page }) => {
  await signIn(page, GW);
  const text = await move(page, GW, NEW, MASK16);
  const managed = () =>
    (trySh(NEW, 'ubus call flux.mesh nodes', 30_000) ?? '').includes(AP) &&
    trySh(NEW, `ping -c1 -W2 ${AP} >/dev/null && echo ok`) === 'ok';
  if (!(await waitFor(managed, 90_000, 5000))) {
    await openRoute(page, 'mesh-wi-fi');
    await page.waitForTimeout(10_000);
    const said = `${text}\n${await main(page).innerText()}`;
    expect(said, 'what to do about the access point').toMatch(
      /access point[^.]*\b(address|range|adopt|reach)[^.]*\b(new|change|again|first|move)/i
    );
  }
  proof('LAN-02', 'the Adopted AP stays managed or the page says what to do there');
});
test('@mutate @risky @lanmove LAN-02 Config Health names what points nowhere', async ({ page }) => {
  oldReferences();
  await signIn(page, GW);
  await move(page, GW, NEW, MASK16);
  await openRoute(page, 'config-health');
  await clickIfShown(main(page).getByRole('button', { name: 'Rescan Fleet' }), 30_000);
  await page.waitForTimeout(20_000);
  for (const what of [/FluxHIL-fwd/, /FluxHIL-res/, /hil-name/]) await expect.soft(main(page)).toContainText(what);
  expect(test.info().errors).toEqual([]);
  proof('LAN-02', 'after it Config Health names every reference that points nowhere');
});

test('@mutate @risky @lanmove LAN-09 A second person at the old address', async ({ page, browser }) => {
  const other = await secondPerson(browser);
  await signIn(page, GW);
  await signIn(other, GW);
  await openRoute(other, 'local-network/ip-dhcp');
  await expect(box(other, 'Router address')).toHaveValue(GW, { timeout: 30_000 });
  await main(other).locator('#lan-dhcp-from').fill('133');
  await move(page, GW, NEW, MASK16);
  await expect(other.locator('body')).toContainText(
    /(router|address)[^.]*(does not answer|not answering|cannot be reached|not reachable|moved)|connection (to the router )?(is )?lost|lost (the )?connection/i,
    { timeout: 90_000 }
  );
  proof('LAN-09', 'second browser at the old address: a clear notice that the router does not answer there');

  const third = await secondPerson(browser);
  await signIn(third, NEW, 'local-network');
  await expect(box(third, 'Router address')).toHaveValue(NEW, { timeout: 30_000 });
  await expect(main(third).locator('.form-row').filter({ hasText: 'Subnet mask' }).locator('input')).toHaveValue(
    MASK16
  );
  proof('LAN-09', 'at the new address the second person signs in and sees the new settings');

  await move(page, NEW, GW, '255.255.255.0');
  const now = configSnapshot(GW);
  await other.waitForTimeout(90_000); // the old page reaches the router again
  expect(changedConfigs(now, configSnapshot(GW))).toEqual([]);
  expect(uciChanges(GW)).toBe('');
  expect(uciGet(GW, 'dhcp.lan.start')).not.toBe('133');
  proof('LAN-09', 'its unsaved values are not written to the router later');
  await other.context().close();
  await third.context().close();
});
async function secondPerson(browser: Browser): Promise<Page> {
  return (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
}
