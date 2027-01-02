// VPN connections out of the Gateway: VPN-06 OpenVPN files | VPN-07 kill switch | VPN-08 bad files | VPN-09 two
// connections, and one together with the server | VPN-10 a name that does not resolve, a new outside address. The
// providers are links on R2 that answer for the whole internet (lib/vpnProvider.ts): one web request of a device tells
// which way it goes. The OpenVPN provider runs on R2 with certificates made for the test.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { putBoth, takeBoth } from './lib/both';
import { ON_AP, expectColumn, uplinkOf } from './lib/dut';
import { LINE, PUBLIC_NET, SECOND_NET, closeLine, ispDhcp, ispStop, openLine, wanState } from './lib/ispLine';
import { outside, run } from './lib/laptop';
import { laptopBehindGateway, lanServer, relayFromOutside, stopLanServers, stopRelays } from './lib/outside';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { expectLineRoute } from './lib/lineRoute';
import { proof } from './lib/proof';
import { expectRefused } from './lib/refused';
import { AP, GW, configSnapshot, changedConfigs, sh, shIn, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, pickTab, signIn } from './lib/ui';
import { addWgDevice, createWgServer } from './lib/vpnPage';
import {
  addClient,
  clientRow,
  deviceWay,
  fillClient,
  forgetDeviceWays,
  forgetV6,
  laptopWay,
  openClients,
  startProvider,
  stopProviders,
  switchClient,
  turnOnPbr,
  v6Leak
} from './lib/vpnProvider';
import { WG_PKG, dropWgPeers, seenByGateway, wgInstall, wgPeer } from './lib/wgPeer';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const OVPN = 'openvpn-openssl';
let before: ReturnType<typeof takeBoth>;
let packages: PackageState[] = [];
let lineIn = false;

test.beforeAll(async () => {
  test.setTimeout(900_000);
  expectColumn();
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
  packages = [packageState(GW), packageState(AP)];
  before = takeBoth();
  await wgInstall(GW, true);
  await wgInstall(AP, false);
});
test.afterEach(async () => {
  stopOvpnProvider();
  dropWgPeers();
  stopRelays();
  forgetV6();
  forgetDeviceWays();
  trySh(GW, 'nft delete table ip hil_far 2>/dev/null; true');
  laptopBehindGateway(false);
  if (lineIn) await closeLine();
  lineIn = false;
  if (trySh(GW, 'ls /tmp/dnsmasq.*.d/hil-vpn.conf'))
    sh(GW, 'rm -f /tmp/dnsmasq.*.d/hil-vpn.conf; /etc/init.d/dnsmasq restart');
  try {
    stopLanServers();
  } catch (e) {
    console.log('afterEach stopLanServers skipped:', e instanceof Error ? e.message : String(e));
  }
  stopProviders();
  putBoth(before);
  await expectLineRoute(GW);
});
test.afterAll(() => packages.forEach((p) => dropPackages(p, ['pbr', OVPN, WG_PKG], ['/etc/openvpn', '/tmp/hilovpn'])));

// ---- VPN-06 ----
const OVPN_PORT = 18_194;
function stopOvpnProvider(): void {
  trySh(
    AP,
    `[ -e /tmp/hilovpn/pid ] && kill $(cat /tmp/hilovpn/pid); rm -rf /tmp/hilovpn; h=$(nft -a list chain inet fw4 input | sed -n 's/.*comment "hilovpn" # handle \\([0-9]*\\)/\\1/p'); [ -z "$h" ] || nft delete rule inet fw4 input handle $h; true`
  );
}
/** A server with its own certificate authority on R2; returns the customer's file. */
function startOvpnProvider(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hil-ovpn-'));
  const ossl = (...args: string[]) => run('openssl', args, 60_000);
  const at = (f: string) => join(dir, f);
  const read = (f: string) => readFileSync(at(f), 'utf8').trim();
  try {
    ossl(
      ...`req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=hil-ca -keyout ${at('ca.key')} -out ${at('ca.crt')}`.split(
        ' '
      )
    );
    for (const who of ['server', 'client']) {
      ossl(
        ...`req -newkey rsa:2048 -nodes -subj /CN=hil-${who} -keyout ${at(`${who}.key`)} -out ${at(`${who}.csr`)}`.split(
          ' '
        )
      );
      ossl(
        ...`x509 -req -in ${at(`${who}.csr`)} -CA ${at('ca.crt')} -CAkey ${at('ca.key')} -CAcreateserial -days 30 -out ${at(`${who}.crt`)}`.split(
          ' '
        )
      );
    }
    const parts = (who: string) =>
      `<ca>\n${read('ca.crt')}\n</ca>\n<cert>\n${read(`${who}.crt`)}\n</cert>\n<key>\n${read(`${who}.key`)}\n</key>\n`;
    shIn(
      AP,
      'mkdir -p /tmp/hilovpn; umask 077; cat > /tmp/hilovpn/server.conf',
      `port ${OVPN_PORT}\nproto udp\ndev hiltun\ndev-type tun\ntopology subnet\nserver 10.79.0.0 255.255.255.0\ndh none\nkeepalive 5 20\nverb 3\n${parts('server')}`
    );
    sh(
      AP,
      'cd /tmp/hilovpn; nft insert rule inet fw4 input iifname hiltun accept comment hilovpn; openvpn --config server.conf --daemon --writepid /tmp/hilovpn/pid --log /tmp/hilovpn/log --status /tmp/hilovpn/status 2'
    );
    return `client\ndev tun\nproto udp\nremote ${AP} ${OVPN_PORT}\nnobind\nverb 3\n${parts('client')}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('@mutate @vpncli VPN-06 OpenVPN: a file with certificates, a harmful one, one with a missing part, a server', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  for (const ip of [GW, AP]) addPackage(ip, OVPN);
  before = { ...takeBoth() };
  const file = startOvpnProvider();
  expect(await waitFor(() => trySh(AP, 'ip addr show dev hiltun | grep -q 10.79.0.1 && echo y') === 'y', 30_000)).toBe(
    true
  );
  await signIn(page, GW);
  await openClients(page);
  await fillClient(page, 'hil ovpn', 'ovpn', file);
  await expect(page.locator('.toast').filter({ hasText: 'Connection added' }).first()).toBeVisible({
    timeout: 180_000
  });
  const path = sh(GW, 'uci show openvpn | sed -n "s/.*\\.config=\'\\(\\/etc\\/openvpn\\/.*hil.*\\)\'/\\1/p"');
  expect(path).toMatch(/^\/etc\/openvpn\/[\w-]+\.ovpn$/);
  expect(sh(GW, `ls -ln ${path}`)).toMatch(/^-rw------- +\d+ +0 +0 /);
  expect(sh(GW, `cat ${path}`)).toBe(file.trim());
  proof('VPN-06', 'a file with certificates inside is stored, readable by root only');
  const running = () => trySh(GW, `ps w | grep '[o]penvpn' | grep -c '${path.split('/').at(-1)}'`) ?? '0';
  expect(await waitFor(() => Number(running()) > 0, 60_000), 'openvpn runs with this file').toBe(true);
  proof('VPN-06', 'the connection runs with it');
  expect(
    await waitFor(() => trySh(GW, 'ping -c 2 -W 2 10.79.0.1 >/dev/null && echo y') === 'y', 60_000),
    'the server inside the tunnel answers'
  ).toBe(true);
  expect(sh(AP, 'cat /tmp/hilovpn/status')).toContain('hil-client');
  proof('VPN-06', 'the connection reaches the other side');

  const now = configSnapshot(GW);
  await openClients(page);
  const harmful = `${file}\nup /tmp/x.sh\nplugin /tmp/y.so\n`;
  await expectRefused(
    page,
    now,
    [harmful],
    (v) => fillClient(page, 'hil bad', 'ovpn', v),
    undefined,
    /up.*plugin|plugin.*up/s
  );
  expect(sh(GW, 'ls /etc/openvpn')).not.toMatch(/bad/);
  proof('VPN-06', 'a file that can run commands is refused and the lines are named');

  // A server as LuCI writes it.
  sh(
    GW,
    "uci batch <<'X'\nset openvpn.hil_server=openvpn\nset openvpn.hil_server.enabled='0'\nset openvpn.hil_server.port='18195'\nset openvpn.hil_server.proto='udp'\nset openvpn.hil_server.dev='tun'\nset openvpn.hil_server.server='10.80.0.0 255.255.255.0'\ncommit openvpn\nX"
  );
  await openRoute(page, 'wireguard-openvpn');
  await pickTab(page, 'OpenVPN').click();
  await expect(main(page).locator('.panel').filter({ hasText: 'hil_server' }).locator('.statechip')).toHaveText('Off', {
    timeout: 60_000
  });
  await openClients(page);
  await expect(clientRow(page, 'hil_server')).toHaveCount(0);
  proof('VPN-06', 'a server made in LuCI is on the Server tab');

  const then = configSnapshot(GW);
  await openClients(page);
  const without = (what: RegExp) => file.replace(what, '');
  await expectRefused(
    page,
    then,
    [without(/^remote .*\n/m)],
    (v) => fillClient(page, 'hil part', 'ovpn', v),
    undefined,
    /remote|server address/i
  );
  await expectRefused(
    page,
    then,
    [without(/<ca>[\s\S]*<\/ca>\n/)],
    (v) => fillClient(page, 'hil part', 'ovpn', v),
    undefined,
    /\bca\b|certificate/i
  );
  proof('VPN-06', 'a file with a missing part says what is missing');
});

// ---- VPN-07 ----
test('@mutate @vpncli VPN-07 Kill switch: the chosen device has no internet while the tunnel is down', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  addPackage(GW, 'pbr');
  before = takeBoth();
  const device = lanServer();
  const leaks = v6Leak('br-lan');
  expect(leaks(), 'IPv6 of the device gets out before').toBeGreaterThan(0);
  expect(deviceWay(device.ip)).toBe('direct');
  laptopBehindGateway(true);
  await signIn(page, GW);
  await turnOnPbr(page);
  const id = await addClient(page, 'hil ks', startProvider(1).file);
  await openClients(page);
  const card = main(page).locator('.ks-panel');
  await card.getByRole('checkbox', { name: 'Block direct WAN leaks' }).check({ force: true });
  await card.locator('#ks-iface').selectOption(id);
  await card.locator('#ks-scope').selectOption('selected');
  await card.locator('#ks-devs').fill(device.mac);
  await card.locator('#ks-bypass').fill('1.0.0.1');
  await card.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Kill switch applied' }).first()).toBeVisible({
    timeout: 180_000
  });
  const through = () => deviceWay(device.ip) === 'through-1';
  expect(await waitFor(through, 60_000), 'the device goes through the tunnel').toBe(true);
  proof('VPN-07', 'on: with the tunnel up the device is online through it');

  sh(GW, `ifdown ${id}`);
  expect(await waitFor(() => trySh(GW, `ip link show ${id}`) === null, 30_000), 'the tunnel is down').toBe(true);
  expect(await waitFor(() => laptopWay() === 'direct', 60_000), 'the line itself works').toBe(true);
  expect(deviceWay(device.ip), 'the device while the tunnel is down').toBe('none');
  proof('VPN-07', 'tunnel stopped: the device has no internet over IPv4');
  expect(leaks(), 'IPv6 packets of the device on the internet line').toBe(0);
  proof('VPN-07', 'IPv6 to the internet is refused too');
  expect(laptopWay(), 'a device that was not chosen').toBe('direct');
  proof('VPN-07', 'only the chosen devices are held back');
  expect(deviceWay(device.ip, '1.0.0.1'), 'the address on the bypass list').toBe('direct');
  sh(GW, `ifup ${id}`);
  expect(await waitFor(through, 120_000), 'through the tunnel again').toBe(true);
  proof('VPN-07', 'tunnel back: the device is online again');
  expect(deviceWay(device.ip, '1.0.0.1'), 'the bypass with the tunnel up').toBe('direct');
  proof('VPN-07', 'an address on the bypass list is reached directly');

  await openClients(page);
  await card.getByRole('checkbox', { name: 'Block direct WAN leaks' }).uncheck({ force: true });
  await card.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Kill switch removed' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(sh(GW, "uci show firewall | grep -iE 'Flux-WG-KS|fluxvpn|flux_vpn'; uci show pbr | grep flux_ks; true")).toBe(
    ''
  );
  expect(sh(GW, "nft list ruleset | grep -ciE 'Flux-WG-KS|fluxvpn'; true")).toBe('0');
  sh(GW, `ifdown ${id}`);
  expect(await waitFor(() => deviceWay(device.ip) === 'direct', 60_000), 'nothing holds the device back').toBe(true);
  proof('VPN-07', 'off: rules and zone are gone');
});

// ---- VPN-08 ----
test('@mutate @vpncli VPN-08 A WireGuard file that is wrong is refused with the reason', async ({ page }) => {
  test.setTimeout(600_000);
  await signIn(page, GW);
  await openClients(page);
  const now = configSnapshot(GW);
  const key = () => randomBytes(32).toString('base64');
  const file = (o: { priv?: string; pub?: string; address?: string; endpoint?: string } = {}) =>
    [
      '[Interface]',
      ...(o.priv === '' ? [] : [`PrivateKey = ${o.priv ?? key()}`]),
      `Address = ${o.address ?? '10.77.8.2/32'}`,
      '[Peer]',
      ...(o.pub === '' ? [] : [`PublicKey = ${o.pub ?? key()}`]),
      `Endpoint = ${o.endpoint ?? '192.0.2.8:51820'}`,
      'AllowedIPs = 10.77.8.0/24',
      ''
    ].join('\n');
  const refuse = (files: string[], names: RegExp) =>
    expectRefused(page, now, files, (v) => fillClient(page, 'hil wrong', 'wg', v), undefined, names);
  await refuse([file({ priv: '' }), file({ priv: 'short' })], /private ?key/i);
  proof('VPN-08', 'no private key: refused with the reason');
  await refuse([file({ pub: '' }), file({ pub: 'short' })], /public ?key/i);
  proof('VPN-08', 'no public key: refused');
  await refuse(['hello', '<html><body>404</body></html>', '{"a":1}'], /WireGuard/);
  proof('VPN-08', 'text that is no configuration: refused');
  await refuse([file({ address: '10.77.8.300/32' }), file({ address: 'office' })], /10\.77\.8\.300|office/);
  await refuse([file({ endpoint: '192.0.2.8:70000' }), file({ endpoint: '192.0.2.8:abc' })], /70000|abc|port/i);
  proof('VPN-08', 'a bad address or port is named');
  expect(changedConfigs(now, configSnapshot(GW)), 'configuration').toEqual([]);
  expect(uciChanges(GW)).toBe('');
  proof('VPN-08', 'nothing is written for a refused file');
  const keys = [key(), key()];
  const two = `[Interface]\nPrivateKey = ${key()}\nAddress = 10.77.8.2/32\n${keys
    .map((k, i) => `[Peer]\nPublicKey = ${k}\nEndpoint = 192.0.2.${8 + i}:5182${i}\nAllowedIPs = 10.77.${8 + i}.0/24\n`)
    .join('')}`;
  const id = await addClient(page, 'hil two', two);
  const dump = sh(GW, `wg show ${id} dump`);
  keys.forEach((k, i) =>
    expect(dump).toMatch(
      new RegExp(`${k.replace(/[+/]/g, '\\$&')}\\t.*192\\.0\\.2\\.${8 + i}:5182${i}\\t10\\.77\\.${8 + i}\\.0/24`)
    )
  );
  proof('VPN-08', 'two peers: both are stored');
});

// ---- VPN-09 ----
test('@mutate @vpncli VPN-09 Two connections for everything, and one together with the server', async ({ page }) => {
  test.setTimeout(1_200_000);
  const FAR = '203.0.113.9';
  const device = lanServer();
  laptopBehindGateway(true);
  await signIn(page, GW);
  // First the server and a connection for everything.
  const port = await createWgServer(page);
  const { conf } = await addWgDevice(page, 'hil-out');
  const { endpoint } = await relayFromOutside(port);
  await addClient(page, 'hil one', startProvider(1).file);
  expect(await waitFor(() => deviceWay(device.ip) === 'through-1', 60_000), 'through the connection').toBe(true);
  const peer = wgPeer(0, conf, endpoint);
  expect(await waitFor(() => peer.handshake() >= 0 && seenByGateway(peer.ip) >= 0, 60_000), 'the server answers').toBe(
    true
  );
  peer.drop();
  // This computer is a neighbour of R1's internet side. A real device outside is far away: give it such an address and
  // look on which line the answers of the server leave.
  const up = sh(GW, "ubus call network.interface.wwan status | jsonfilter -e '@.l3_device'");
  shIn(
    GW,
    'nft -f -',
    `table ip hil_far {
  chain in { type filter hook prerouting priority -310; iifname "${up}" ip saddr ${outside().address} udp dport ${port} ip saddr set ${FAR} counter; }
  chain out { type filter hook postrouting priority 310; ip daddr ${FAR} udp sport ${port} oifname "${up}" counter; }
}
`
  );
  wgPeer(0, conf, endpoint);
  const answers = () => Number(/packets (\d+)/.exec(sh(GW, 'nft list chain ip hil_far out'))?.[1] ?? 0);
  const arrived = await waitFor(() => !/packets 0 /.test(sh(GW, 'nft list chain ip hil_far in')), 40_000);
  expect(arrived, 'the packets of the far device arrive').toBe(true);
  expect(await waitFor(() => answers() > 0, 30_000), 'the answers of the server leave on the internet line').toBe(true);
  proof('VPN-09', 'a client and the server together: the server still answers from outside');

  await addClient(page, 'hil two', startProvider(2).file);
  const ways = async () => {
    let last = '';
    await waitFor(() => {
      const w = deviceWay(device.ip);
      const same = w === last && w !== 'none';
      last = w;
      return same;
    }, 60_000);
    return last;
  };
  const way = await ways();
  expect(way, 'one of the two carries the traffic').toMatch(/^through-[12]$/);
  expect([laptopWay(), deviceWay(device.ip)], 'every device takes the same one').toEqual([way, way]);
  const [first, other] = way === 'through-1' ? ['hil one', 'hil two'] : ['hil two', 'hil one'];
  await openClients(page);
  await switchClient(page, first, false);
  const next = way === 'through-1' ? 'through-2' : 'through-1';
  expect(await waitFor(() => deviceWay(device.ip) === next, 60_000), `${other} takes over`).toBe(true);
  proof('VPN-09', 'the first one off: the other takes over');
  await switchClient(page, first, true);
  expect(await ways()).toMatch(/^through-[12]$/);
  expect(laptopWay()).toMatch(/^through-[12]$/);
  proof('VPN-09', 'LAN devices keep the internet');
  const carrier = (await ways()) === 'through-1' ? 'hil one' : 'hil two';
  await openClients(page);
  const says = async (n: string) =>
    (await clientRow(page, n).innerText()).replace(/hil \w+|vpnc_\w+|Remove/g, '').replace(/\s+/g, ' ');
  const idle = carrier === 'hil one' ? 'hil two' : 'hil one';
  expect(await says(carrier), 'the row of the one that carries the traffic differs from the other').not.toBe(
    await says(idle)
  );
  await expect(
    main(page)
      .locator('.notice, .devrow2')
      .filter({ hasText: /carries|takes|all traffic|not used/i })
      .filter({ hasText: carrier })
      .first()
  ).toBeVisible();
  proof('VPN-09', 'two clients for everything: only one carries the traffic and the page says which');

  const joined = sh(GW, "ubus call network.interface.wwan status | jsonfilter -e '@.uptime'");
  for (const n of [idle, carrier]) await switchClient(page, n, false);
  expect(await waitFor(() => deviceWay(device.ip) === 'direct', 30_000), 'straight to the internet again').toBe(true);
  expect(laptopWay()).toBe('direct');
  const now = sh(GW, "ubus call network.interface.wwan status | jsonfilter -e '@.uptime'");
  expect(Number(now), 'the internet line was not restarted').toBeGreaterThan(Number(joined));
  proof('VPN-09', 'all connections off: every device is online over the line at once, without a restart of it');
});

// ---- VPN-10 ----
const NAME = 'hil-vpn.test';
/** What the Gateway's own DNS says about the provider's name; '' = there is no such name. */
const nameIs = (address: string): void =>
  void sh(
    GW,
    `d=$(ls -d /tmp/dnsmasq.*.d | head -1); mkdir -p $d; echo 'address=/${NAME}/${address}' > $d/hil-vpn.conf; /etc/init.d/dnsmasq restart; sleep 2; nslookup ${NAME} 127.0.0.1 | grep -c 'Address.*${address || 'none'}$'; true`
  );
for (const what of ['the tunnel', 'the page'] as const)
  test(`@mutate @vpncli VPN-10 The name of the provider does not resolve when the connection starts: ${what}`, async ({
    page
  }) => {
    test.setTimeout(1_200_000);
    nameIs('');
    const p = startProvider(3, '10.77.3.0/24', NAME);
    await signIn(page, GW);
    const id = await addClient(page, 'hil name', p.file);
    // As after a restart of the router: the interface starts while the name does not resolve.
    sh(GW, `ifdown ${id}; sleep 1; ifup ${id}`);
    await new Promise((r) => setTimeout(r, 30_000));
    expect(p.handshake(), 'no connection without the name').toBe(-1);
    if (what === 'the page') {
      await openClients(page);
      await expect(clientRow(page, 'hil name')).toBeVisible({ timeout: 60_000 });
      await expect(clientRow(page, 'hil name').locator('.statechip')).toHaveText('Not running', { timeout: 30_000 });
      proof('VPN-10', 'the page shows Not running in between');
      return;
    }
    nameIs(AP);
    expect(await waitFor(() => p.handshake() >= 0, 600_000, 5000), 'the tunnel comes up by itself').toBe(true);
    expect(trySh(GW, `ping -c 2 -W 2 ${p.inside} >/dev/null && echo y`)).toBe('y');
    proof('VPN-10', 'the name of the server does not resolve at the start: the tunnel comes up when it does');
  });

test('@mutate @vpncli VPN-10 The outside address of the Gateway changes: the tunnel is back', async ({ page }) => {
  test.setTimeout(1_200_000);
  const FAR = '198.18.5.1';
  await openLine();
  lineIn = true;
  ispDhcp(PUBLIC_NET);
  sh(
    GW,
    `uci set network.wan.device='${LINE}'; uci set network.wan.proto='dhcp'; uci commit network; ubus call network reload; ifup wan`
  );
  const has = (net: string) => waitFor(() => wanState().up && wanState().address.startsWith(net), 90_000);
  expect(await has('203.0.113.'), 'an address of the provider').toBe(true);
  sh(AP, `ip addr add ${FAR}/32 dev lo`);
  try {
    const p = startProvider(3, '10.77.3.0/24', FAR);
    await signIn(page, GW);
    await addClient(page, 'hil move', p.file);
    const inside = () => trySh(GW, `ping -c 2 -W 2 ${p.inside} >/dev/null && echo y`) === 'y';
    expect(await waitFor(inside, 90_000), 'the tunnel is up over the line').toBe(true);
    expect(sh(AP, 'wg show hilprov3 endpoints')).toContain('203.0.113.');
    ispStop();
    ispDhcp(SECOND_NET);
    sh(GW, 'ifdown wan; sleep 2; ifup wan');
    expect(await has('198.51.100.'), 'a new outside address').toBe(true);
    expect(await waitFor(inside, 300_000, 5000), 'the tunnel is back by itself').toBe(true);
    expect(sh(AP, 'wg show hilprov3 endpoints')).toContain('198.51.100.');
    expect(uplinkOf(GW).iface).toBe('wan');
    proof('VPN-10', 'after the outside address has changed the tunnel is back by itself');
  } finally {
    trySh(AP, `ip addr del ${FAR}/32 dev lo`);
  }
});
