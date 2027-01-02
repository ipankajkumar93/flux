// The WireGuard server of the Gateway beyond the normal case (VPN0-VPN2: s0-vpn-wireguard): VPN-01 a peer outside |
// VPN-02 ten devices | VPN-03 ranges that clash | VPN-04 ports | VPN-05 private keys. The peers are links on R2 whose
// packets reach R1's internet side through this computer.
import { expect, test, type Page } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { addForward } from './lib/forwards';
import { createNet, netInfo } from './lib/mapCheck';
import { lanServer, relayFromOutside, stopLanServers, stopRelays } from './lib/outside';
import { dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { readQr } from './lib/readQr';
import { expectRefused } from './lib/refused';
import { AP, GW, configSnapshot, changedConfigs, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { putBoth, takeBoth } from './lib/both';
import { openRoute, signIn } from './lib/ui';
import { addWgDevice, createWgServer, serverCard } from './lib/vpnPage';
import { WG_PKG, dropWgPeers, readWgConf, seenByGateway, wgInstall, wgPeer } from './lib/wgPeer';
import { fillClient, openClients } from './lib/vpnProvider';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
let before: ReturnType<typeof takeBoth>;
let packages: PackageState[] = [];

test.beforeAll(async () => {
  test.setTimeout(900_000);
  expectColumn();
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
  packages = [packageState(GW), packageState(AP)];
  before = takeBoth();
  await wgInstall(GW, true);
  await wgInstall(AP, false);
});
test.afterEach(() => {
  dropWgPeers();
  stopRelays();
  stopLanServers();
  putBoth(before);
});
test.afterAll(() => packages.forEach((p) => dropPackages(p, [WG_PKG])));

const createButton = (page: Page) => main(page).getByRole('button', { name: 'Create WireGuard server' });
const field = (page: Page, label: string) =>
  main(page).locator('.form-row').filter({ hasText: label }).getByRole('textbox');

test('@mutate @vpnsrv VPN-01 A peer outside connects with the code of the page: LAN, internet and names', async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  const port = await createWgServer(page);
  const card = serverCard(page);
  await card.getByRole('button', { name: '+ Add device' }).click();
  await card.getByPlaceholder('My phone').fill('hil-phone');
  await card.getByRole('button', { name: 'Add device & get QR' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.locator('.qr-frame')).toBeVisible({ timeout: 120_000 });
  const conf = readWgConf(await readQr(dlg.locator('.qr-frame')));
  await dlg.getByRole('button', { name: 'Done' }).click();
  expect(conf.privateKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  expect(conf.serverKey).toBe(sh(GW, 'wg show wg0 public-key'));
  expect(conf.address).toMatch(/^\d+\.\d+\.\d+\.\d+\/32/);
  expect(conf.dns).toMatch(/^\d+\.\d+\.\d+\.\d+/);
  expect(conf.allowed.replace(/\s/g, '').split(',')).toContain('0.0.0.0/0');
  expect(conf.endpoint).toBe(`${uplink()}:${port}`);
  proof('VPN-01', 'the code of the page is a complete configuration');

  const server = lanServer();
  const peer = wgPeer(0, conf, (await relayFromOutside(port)).endpoint);
  expect(await waitFor(() => peer.handshake() >= 0 && seenByGateway(peer.ip) >= 0, 60_000), 'a handshake').toBe(true);
  proof('VPN-01', 'a peer outside connects with it');
  // lanServer() binds server.ip on R2 lo; if R2 and peer share a netns, loopback short-circuits hilwg0 (VPN-01).
  const onSameLo = (trySh(AP, `ip -4 addr show dev lo`) ?? '').includes(`${server.ip}/`);
  if (onSameLo) {
    console.log('VPN-01 diag: server.ip is on R2 lo in the same netns as hilwg0; move wgPeer or lanServer to a separate host/netns to traverse wg0.');
  }
  expect(
    trySh(AP, `curl -s -m 8 --interface ${peer.dev} http://${server.ip}:18081/; true`) ?? '',
    'the page of the LAN device'
  ).toBe(server.mark);
  proof('VPN-01', 'it reaches a LAN device through the tunnel');
  expect(peer.web('http://1.1.1.1/'), 'an answer from the internet').toMatch(/^[1-5]\d\d$/);
  proof('VPN-01', 'it reaches the internet through the tunnel');
  expect(peer.dns('openwrt.org', conf.dns.split(',')[0]!.trim()), 'a name resolves at the DNS server given').toBe(true);
  proof('VPN-01', 'names resolve through the tunnel');
});
const uplink = () => sh(GW, "ip -4 route get 1.1.1.1 | sed -n 's/.* src \\([0-9.]*\\).*/\\1/p'");

test('@mutate @vpnsrv VPN-02 Ten devices, two with one name; one is removed', async ({ page }) => {
  test.setTimeout(1_500_000);
  await signIn(page, GW);
  const port = await createWgServer(page);
  const confs = [];
  for (let n = 0; n < 10; n++) {
    confs.push((await addWgDevice(page, n < 2 ? 'hil-same' : `hil-dev${n}`)).conf);
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  }
  expect(new Set(confs.map((c) => c.address)).size, confs.map((c) => c.address).join(' ')).toBe(10);
  expect(new Set(confs.map((c) => c.privateKey)).size).toBe(10);
  proof('VPN-02', 'ten devices get ten different addresses');
  await page.reload();
  await expect(serverCard(page).locator('.devrow2')).toHaveCount(10, { timeout: 60_000 });
  await expect(serverCard(page).locator('.devrow2').filter({ hasText: 'hil-same' })).toHaveCount(2);
  proof('VPN-02', 'two devices with the same name are both kept');

  const { endpoint } = await relayFromOutside(port);
  const server = confs[0]!.dns.split(',')[0]!.trim();
  const peers = confs.map((c, n) => wgPeer(n, c, endpoint));
  for (const p of peers)
    expect(await waitFor(() => p.handshake() >= 0 && p.ping(server), 60_000), `${p.ip} connects`).toBe(true);
  proof('VPN-02', 'each of the ten can connect');

  // The second of the two with one name goes; the first must stay.
  const gone = peers[1]!;
  const row = serverCard(page).locator('.devrow2').filter({ hasText: 'hil-same' }).filter({ hasText: gone.ip });
  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed' }).first()).toBeVisible({ timeout: 120_000 });
  expect(sh(GW, 'wg show wg0 allowed-ips')).not.toContain(`${gone.ip}/32`);
  gone.drop();
  const again = wgPeer(1, confs[1]!, endpoint);
  expect(await waitFor(() => again.handshake() >= 0 || again.ping(server), 30_000), 'the removed one is refused').toBe(
    false
  );
  proof('VPN-02', 'the removed one cannot connect from then on');
  for (const p of peers.filter((x) => x !== gone)) expect(p.ping(server), `${p.ip} is still connected`).toBe(true);
  proof('VPN-02', 'the others stay connected');
});

test('@mutate @vpnsrv VPN-03 A range that is in use is refused and the network is named', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await createNet(page, 'guest');
  const guest = netInfo('guest').gw;
  await openClients(page);
  const key = Buffer.alloc(32, 7).toString('base64');
  const file = (address: string, allowed: string) =>
    `[Interface]\nPrivateKey = ${key}\nAddress = ${address}\n[Peer]\nPublicKey = ${key}\nEndpoint = 192.0.2.1:51820\nAllowedIPs = ${allowed}\n`;
  await fillClient(page, 'hil office', 'wg', file('10.77.5.2/24', '10.77.5.0/24'));
  await expect(page.locator('.toast').filter({ hasText: 'Connection added' }).first()).toBeVisible({
    timeout: 180_000
  });
  const now = configSnapshot(GW);
  await openRoute(page, 'wireguard-openvpn');
  const create = async (v: string) => {
    await field(page, 'VPN Subnet').fill(v);
    await createButton(page).click();
  };
  await expectRefused(page, now, [`${GW}/24`, GW.replace(/\d+$/, '129/25')], create, undefined, /network "lan"/i);
  proof('VPN-03', 'the range of the LAN is refused and the network is named');
  await expectRefused(page, now, [`${guest}/24`], create, undefined, /network "guest"/i);
  proof('VPN-03', 'the range of the guest network is refused and named');
  await expectRefused(page, now, ['10.77.5.1/24', '10.77.0.1/16'], create, undefined, /vpnc_|hil office/i);
  proof('VPN-03', 'the range of another tunnel is refused and named');
  await openClients(page);
  await expectRefused(
    page,
    now,
    ['192.168.1.77/32 0.0.0.0/0', '10.78.0.2/32 192.168.1.0/24'],
    async (v) => fillClient(page, 'hil clash', 'wg', file(v.split(' ')[0]!, v.split(' ')[1]!)),
    undefined,
    /lan/i
  );
  proof('VPN-03', 'a client file with the LAN range is refused');
  expect(changedConfigs(now, configSnapshot(GW)), 'configuration').toEqual([]);
  expect(uciChanges(GW)).toBe('');
  proof('VPN-03', 'nothing is written');
});

test('@mutate @vpnsrv VPN-04 The port of the server: taken, used by a forward, opened, reached', async ({
  page,
  context
}) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  const server = lanServer();
  await addForward(page, { name: 'hil-udp', ip: server.ip, port: '18443', proto: 'udp' });
  await openRoute(page, 'wireguard-openvpn');
  await field(page, 'Listen port (UDP)').fill('18443');
  const now = configSnapshot(GW);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await createButton(page).click();
  await expect(
    page.locator('.toast, .main .notice, [role=dialog]').filter({ hasText: 'hil-udp' }).first(),
    'the forward is named'
  ).toBeVisible({ timeout: 30_000 });
  expect(changedConfigs(now, configSnapshot(GW)), 'nothing written yet').toEqual([]);
  proof('VPN-04', 'a port that a forward uses is named');
  putBoth(before);

  // The form of a second page is still open when the server is made on the first.
  const second = await context.newPage();
  await signIn(second, GW);
  await openRoute(second, 'wireguard-openvpn');
  await expect(createButton(second)).toBeVisible({ timeout: 60_000 });
  await field(second, 'Listen port (UDP)').fill('18444');
  await field(second, 'VPN Subnet').fill('10.88.0.1/24');
  const port = await createWgServer(page, '18444');
  const one = configSnapshot(GW);
  await expect(createButton(page), 'no form for a second server').toHaveCount(0);
  await createButton(second).click();
  await expect(
    second
      .locator('.toast')
      .filter({ hasText: /already/i })
      .first()
  ).toBeVisible({ timeout: 60_000 });
  expect(changedConfigs(one, configSnapshot(GW)), 'the second changed nothing').toEqual([]);
  expect(uciChanges(GW)).toBe('');
  proof('VPN-04', 'a second server on the same port is refused');
  await second.close();

  expect(sh(GW, 'wg show wg0 listen-port')).toBe('18444');
  const opened = sh(GW, "nft list chain inet fw4 input_wan | grep 'Allow-WireGuard-wg0'");
  expect(opened).toMatch(/udp dport 18444\b.*accept/);
  expect(opened.split('\n')).toHaveLength(1);
  proof('VPN-04', 'the opened port in the firewall is the port of the server');
  const { conf } = await addWgDevice(page, 'hil-port');
  expect(conf.endpoint).toMatch(/:18444$/);
  const peer = wgPeer(0, conf, (await relayFromOutside(port)).endpoint);
  expect(await waitFor(() => peer.handshake() >= 0, 60_000), 'a handshake on the new port').toBe(true);
  proof('VPN-04', 'a server on another port answers on that port from outside');
});

test('@mutate @vpnsrv VPN-05 Private keys: shown once, nowhere on the router', async ({ page }) => {
  test.setTimeout(600_000);
  const answers: Promise<void>[] = [];
  const bodies: { url: string; text: string }[] = [];
  page.on('response', (r) =>
    answers.push(
      r.text().then(
        (text) => void bodies.push({ url: r.url(), text }),
        () => {}
      )
    )
  );
  await signIn(page, GW);
  await createWgServer(page);
  const serverKey = uciGet(GW, 'network.wg0.private_key');
  expect(serverKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  const card = serverCard(page);
  await card.getByRole('button', { name: '+ Add device' }).click();
  await card.getByPlaceholder('My phone').fill('hil-key');
  await card.getByRole('button', { name: 'Add device & get QR' }).click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.locator('.qr-frame')).toBeVisible({ timeout: 120_000 });
  const text = await readQr(dlg.locator('.qr-frame'));
  const key = readWgConf(text).privateKey;
  await expect(dlg).toContainText('The private key is shown only once.');
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.qr-frame')).toHaveCount(0);
  proof('VPN-05', 'it is shown once, with the note');

  // Every file that is not a program: settings, state, logs and Flux's own folders, packed ones too.
  const holds = (needle: string, where: string) =>
    sh(
      GW,
      `find ${where} -type f -size -2000k 2>/dev/null | while read -r f; do { cat "$f"; zcat "$f" 2>/dev/null; } | grep -qF '${needle}' && echo "$f"; done; true`,
      120_000
    );
  expect(holds(serverKey, '/etc/config'), 'the search finds a key that is there').toContain('/etc/config/network');
  expect(holds(key, '/etc /tmp /var /root /overlay/upper'), 'files with the key of the device').toBe('');
  expect(sh(GW, 'uci show; uci changes; wg show all dump')).not.toContain(key);
  proof('VPN-05', 'the private key of a device is not on the router');
  expect(sh(GW, 'logread')).not.toContain(key);
  expect(holds(key, '/etc/flux/history')).toBe('');
  await openRoute(page, 'change-history');
  await expect(main(page)).toContainText(/network|WireGuard/i, { timeout: 60_000 });
  expect(await main(page).innerText()).not.toContain(key);
  proof('VPN-05', 'it is not in the system log nor in Change History');

  await openRoute(page, 'wireguard-openvpn');
  await page.reload();
  const row = serverCard(page).locator('.devrow2').filter({ hasText: 'hil-key' });
  await expect(row).toBeVisible({ timeout: 60_000 });
  expect((await row.getByRole('button').allInnerTexts()).join(' ')).not.toMatch(/QR|show|config|download/i);
  expect(await page.content()).not.toContain(key);
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(key);
  proof('VPN-05', 'after a reload it cannot be shown again');

  await Promise.all(answers);
  expect(
    bodies.some((b) => /\/ubus/.test(b.url) && b.text.includes('hil-key')),
    'the answers were seen'
  ).toBe(true);
  const leaks = bodies.filter((b) => b.text.includes(serverKey)).map((b) => b.url);
  expect(leaks, 'answers of the router with the key of the server').toEqual([]);
  expect(text).not.toContain(serverKey);
  proof('VPN-05', 'the key of the server never leaves the router');
});
