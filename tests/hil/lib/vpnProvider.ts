// VPN providers for the client side of Flux: WireGuard servers on R2 that answer for the whole internet. Whatever comes
// out of tunnel `n` gets the page "through-n", so one web request tells which way a device goes: a tunnel, the plain
// internet line, or nowhere. Runtime only.
import { expect, type Page } from '@playwright/test';
import { DUT } from './dut';
import { onLan, run } from './laptop';
import { AP, GW, sh, shIn, trySh, uciChanges, waitFor } from './router';
import { openRoute, pickTab } from './ui';

const WEB = 18090;
const main = (page: Page) => page.locator('.main');

export interface Provider {
  /** The file a provider gives its customer. */
  file: string;
  port: number;
  /** Address of the server inside the tunnel. */
  inside: string;
  /** Seconds since the last handshake, -1 = none. */
  handshake(): number;
}
/** Starts provider `n`. `allowed`: what goes into the tunnel; `host`: how the customer's file names the server. */
export function startProvider(n: number, allowed = '0.0.0.0/0', host = AP): Provider {
  const dev = `hilprov${n}`;
  const port = 51_830 + n;
  const inside = `10.77.${n}.1`;
  const keys = sh(
    AP,
    `umask 077; s=$(wg genkey); c=$(wg genkey); echo "$s" > /tmp/${dev}.key
ip link add ${dev} type wireguard && wg set ${dev} listen-port ${port} private-key /tmp/${dev}.key peer "$(echo "$c" | wg pubkey)" allowed-ips 10.77.${n}.2/32 && ip addr add ${inside}/24 dev ${dev} && ip link set ${dev} mtu 1380 up || exit 1
rm -f /tmp/${dev}.key; mkdir -p /tmp/${dev}.www; echo through-${n} > /tmp/${dev}.www/index.html
(uhttpd -f -p ${inside}:${WEB} -h /tmp/${dev}.www >/dev/null 2>&1 & echo $! > /tmp/${dev}.pid)
nft list chain inet fw4 input >/dev/null 2>&1 && nft insert rule inet fw4 input iifname ${dev} accept comment ${dev}
echo "$s" | wg pubkey; echo "$c"`
  ).split('\n');
  shIn(
    AP,
    'nft -f -',
    `table ip ${dev} { chain pre { type nat hook prerouting priority -110; iifname "${dev}" meta l4proto tcp dnat to ${inside}:${WEB}; iifname "${dev}" ip daddr != ${inside} dnat to ${inside}; }; }\n`
  );
  return {
    port,
    inside,
    file: `[Interface]\nPrivateKey = ${keys.at(-1)}\nAddress = 10.77.${n}.2/32\n\n[Peer]\nPublicKey = ${keys.at(-2)}\nEndpoint = ${host}:${port}\nAllowedIPs = ${allowed}\nPersistentKeepalive = 5\n`,
    handshake: () => {
      const at = Number((trySh(AP, `wg show ${dev} latest-handshakes`) ?? '').split(/\s+/)[1] ?? 0);
      return at ? Number(sh(AP, 'date +%s')) - at : -1;
    }
  };
}
export function stopProviders(): void {
  trySh(
    AP,
    `for n in 0 1 2 3; do d=hilprov$n; ip link del $d 2>/dev/null; [ -e /tmp/$d.pid ] && kill $(cat /tmp/$d.pid) 2>/dev/null; rm -rf /tmp/$d.pid /tmp/$d.www /tmp/$d.key; nft delete table ip $d 2>/dev/null
h=$(nft -a list chain inet fw4 input 2>/dev/null | sed -n "s/.*comment \\"$d\\" # handle \\([0-9]*\\)/\\1/p"); [ -z "$h" ] || nft delete rule inet fw4 input handle $h; done; true`,
    40_000
  );
}

/** `through-n`, `direct` (the real internet) or `none`. */
export type Way = string;
const wayOf = (out: string): Way => /through-\d/.exec(out)?.[0] ?? (/HTTP:[1-5]\d\d/.test(out) ? 'direct' : 'none');
const ask = (host: string) => `-s -m 6 -w 'HTTP:%{http_code}' http://${host}/`;
/** The way of a device at an address of R2 (lib/outside.ts, lanServer). */
export const deviceWay = (ip: string, host = '1.1.1.1'): Way => {
  trySh(
    AP,
    `ip rule show | grep -q 'from ${ip} lookup 195' || { ip route replace default via ${GW} dev br-lan table 195; ip rule add from ${ip} lookup 195 prio 195; }`
  );
  return wayOf(trySh(AP, `curl ${ask(host)} --interface ${ip}; true`, 20_000) ?? '');
};
export const forgetDeviceWays = (): void =>
  void trySh(AP, 'while ip rule del prio 195 2>/dev/null; do :; done; ip route flush table 195 2>/dev/null; true');
/** The way of this computer as a device of the LAN; needs laptopBehindGateway(true). */
export const laptopWay = (): Way =>
  wayOf(run('curl', ['-s', '-m', '6', '-w', 'HTTP:%{http_code}', '--interface', onLan().name, 'http://1.1.1.1/']));
export const routerWay = (): Way => wayOf(trySh(GW, `curl ${ask('1.1.1.1')}; true`, 20_000) ?? '');

export async function openClients(page: Page): Promise<void> {
  await openRoute(page, 'wireguard-openvpn');
  await pickTab(page, 'Client · connect out').click();
  await expect(main(page).getByRole('button', { name: 'Add connection' })).toBeVisible({ timeout: 60_000 });
}
export async function fillClient(page: Page, name: string, type: 'wg' | 'ovpn', file: string): Promise<void> {
  await main(page).getByPlaceholder('e.g. Office VPN').fill(name);
  await main(page).locator('.form-row').filter({ hasText: 'Type' }).getByRole('combobox').selectOption(type);
  await main(page).getByRole('textbox', { name: 'Config' }).fill(file);
  await main(page).getByRole('button', { name: 'Add connection' }).click();
}
/** Adds a WireGuard connection from a file; returns its interface. */
export async function addClient(page: Page, name: string, file: string): Promise<string> {
  const list = () =>
    sh(DUT, "uci show network | sed -n 's/^network\\.\\(vpnc_[a-z0-9_]*\\)=interface$/\\1/p'").split('\n');
  const was = list();
  await openClients(page);
  await fillClient(page, name, 'wg', file);
  await expect(page.locator('.toast').filter({ hasText: 'Connection added' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(uciChanges(DUT)).toBe('');
  return list().find((i) => !was.includes(i))!;
}
export const clientRow = (page: Page, name: string) => main(page).locator('.devrow2').filter({ hasText: name });
export async function switchClient(page: Page, name: string, on: boolean): Promise<void> {
  await openClients(page);
  const id = sh(
    DUT,
    `uci show network | sed -n "s/^network\\.@wireguard_\\(vpnc_[a-z0-9_]*\\)\\[0\\]\\.description='${name}'$/\\1/p"`
  );
  await clientRow(page, name).getByRole('checkbox').setChecked(on, { force: true });
  const up = () => (trySh(DUT, `ifstatus ${id}`) ?? '').includes('"up": true');
  expect(await waitFor(() => up() === on && uciChanges(DUT) === '', 120_000), `${name} is ${on ? 'on' : 'off'}`).toBe(
    true
  );
}

/** Turns pbr on with the page; the tab VPN Routing stays open. */
export async function turnOnPbr(page: Page): Promise<void> {
  await openRouting(page);
  await main(page).getByRole('button', { name: 'Turn on policy routing' }).click();
  await page
    .getByRole('dialog', { name: 'Turn on policy routing?' })
    .getByRole('button', { name: 'Turn on', exact: true })
    .click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /Policy routing is on/ })
      .first()
  ).toBeVisible({ timeout: 240_000 });
}
export async function openRouting(page: Page): Promise<void> {
  await openRoute(page, 'wireguard-openvpn');
  await pickTab(page, 'VPN Routing').click();
  await expect(main(page).getByRole('heading', { name: 'Device Routing Policies' })).toBeVisible({ timeout: 60_000 });
}
/** A rule for one device, through an interface. pbr must have it in its live rules afterwards. */
export async function addRouteRule(page: Page, src: string, through: string): Promise<void> {
  await openRouting(page);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await main(page).getByRole('textbox', { name: 'Device IP address' }).fill(src);
  await main(page).getByRole('combobox', { name: 'Route through' }).selectOption(through);
  const rows = main(page).locator('.devrow2').filter({ hasText: src });
  const n = await rows.count();
  await main(page).getByRole('button', { name: 'Add rule' }).click();
  await expect(rows).toHaveCount(n + 1, { timeout: 240_000 });
  expect(uciChanges(DUT)).toBe('');
}

const V6 = 'fd48:1::';
/**
 * IPv6 without an IPv6 line: a network that exists only on R1's uplink port. Returns how many packets a device of R2
 * (`dev`: br-lan or the test client hilsta) got out of the uplink in one try.
 */
export function v6Leak(dev: string): () => number {
  const up = sh(GW, "ubus call network.interface.wwan status | jsonfilter -e '@.l3_device'");
  const prefix = sh(
    GW,
    `ip -6 addr show dev br-lan scope global | sed -n 's/.*inet6 \\([0-9a-f:]*::\\)1\\/.*/\\1/p' | grep -E '^f' | head -1; ip -6 addr show dev br-lan scope global | sed -n 's/.*inet6 \\([0-9a-f:]*::\\)1\\/.*/\\1/p' | head -1`
  ).split('\n').filter(Boolean)[0] ?? '';
  expect(prefix, 'the LAN has a non-link-local IPv6 range').toMatch(/^[0-9a-f:]+::$/i);
  expect(prefix.toLowerCase().startsWith('fe80:')).toBe(false);
  const me = `${prefix}480a`;
  const ll = sh(GW, "ip -6 addr show dev br-lan scope link | sed -n 's/.*inet6 \\([0-9a-f:]*\\)\\/.*/\\1/p' | head -1");
  sh(
    GW,
    `ip -6 addr add ${V6}1/64 dev ${up}; ip -6 neigh replace ${V6}2 lladdr 02:48:06:00:00:02 dev ${up} nud permanent
nft add table inet hil_v6; nft add chain inet hil_v6 out '{ type filter hook postrouting priority 300; }'; nft add rule inet hil_v6 out oifname ${up} ip6 daddr ${V6}2 counter`
  );
  sh(
    AP,
    `ip -6 addr add ${me}/128 dev ${dev}; sleep 2; ip -6 route add default via ${ll} dev ${dev} table 196; ip -6 rule add from ${me} lookup 196 prio 196`
  );
  const packets = () => Number(/packets (\d+)/.exec(sh(GW, 'nft list chain inet hil_v6 out'))?.[1] ?? 0);
  return () => {
    const was = packets();
    sh(AP, `ping -6 -c 4 -W 1 -I ${me} ${V6}2 >/dev/null 2>&1; true`, 20_000);
    return packets() - was;
  };
}
export function forgetV6(): void {
  trySh(
    GW,
    `nft delete table inet hil_v6 2>/dev/null; for d in $(ip -6 addr show | sed -n 's/^[0-9]*: \\([^:@]*\\).*/\\1/p'); do ip -6 neigh del ${V6}2 dev $d 2>/dev/null; ip -6 addr del ${V6}1/64 dev $d 2>/dev/null; done; true`
  );
  trySh(
    AP,
    'while ip -6 rule del prio 196 2>/dev/null; do :; done; ip -6 route flush table 196 2>/dev/null; for d in br-lan hilsta; do for a in $(ip -6 addr show dev $d 2>/dev/null | sed -n "s/.*inet6 \\([0-9a-f:]*:480a\\)\\/128.*/\\1/p"); do ip -6 addr del $a/128 dev $d; done; done; true'
  );
}

/** Counts DNS questions for names that begin with `label` (8 characters) on R1's internet line. */
export function namesOnLine(label: string): () => number {
  if (!/^[a-z0-9]{8}$/.test(label)) throw new Error('eight characters');
  const up = sh(GW, "ubus call network.interface.wwan status | jsonfilter -e '@.l3_device'");
  sh(
    GW,
    `nft delete table inet hil_names 2>/dev/null; nft add table inet hil_names; nft add chain inet hil_names out '{ type filter hook postrouting priority 300; }'; nft add rule inet hil_names out oifname ${up} udp dport 53 @th,168,64 0x${Buffer.from(label).toString('hex')} counter`
  );
  return () => Number(/packets (\d+)/.exec(sh(GW, 'nft list chain inet hil_names out'))?.[1] ?? 0);
}
export const forgetNames = (): void => void trySh(GW, 'nft delete table inet hil_names 2>/dev/null; true');
/** The device asks its DNS server, the Gateway, for a name. */
export const deviceAsks = (ip: string, name: string): void =>
  void trySh(
    AP,
    `ip route replace ${GW}/32 dev br-lan src ${ip}; nslookup ${name} ${GW} >/dev/null 2>&1; ip route del ${GW}/32 dev br-lan src ${ip}; true`,
    30_000
  );
