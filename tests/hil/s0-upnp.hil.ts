// UPnP with a real program: a device on R2 asks the Gateway for a port as a console does (SOAP to miniupnpd), and this
// computer in front of the Gateway tries it. UPNP-01 | UPNP-02 | UPNP-03 | FWD-04 (a port opened by UPnP).
// The uplink of the lab has a private address, for which miniupnpd opens nothing: it is told a public one.
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, apBssidOf, expectColumn } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import { addForward, askForward, cancelForward, liveForwards } from './lib/forwards';
import { dropClients, joinClient } from './lib/guests';
import { run } from './lib/laptop';
import { askOutside, lanServer, stopLanServers, tcpOpen, wanIp } from './lib/outside';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const PKG = 'miniupnpd-nftables';
const main = (page: Page) => page.locator('.main');
let before: Both;
let pkgs: PackageState;

test.beforeEach(async ({ page }) => {
  test.setTimeout(600_000);
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
  pkgs = packageState(DUT);
  addPackage(DUT, PKG);
  sh(DUT, 'uci set upnpd.config.external_ip=1.2.3.4; uci commit upnpd');
  await signIn(page, DUT);
  await openRoute(page, 'upnp');
  await setUpnp(page, true, true);
});
test.afterEach(() => {
  test.setTimeout(600_000);
  dropClients(PEER);
  trySh(
    PEER,
    'while ip rule del prio 177 2>/dev/null; do :; done; ip route flush table 177 2>/dev/null; rm -f /tmp/hil-soap; true'
  );
  stopLanServers();
  dropPackages(pkgs, [PKG]);
  putBoth(before);
  sh(DUT, 'fw4 -q reload; true');
});

async function setUpnp(page: Page, on: boolean, secure: boolean) {
  const box = (label: string) =>
    main(page).locator('.form-row').filter({ hasText: label }).locator('input[type=checkbox]');
  await expect(main(page).getByRole('heading', { name: 'UPnP Service' })).toBeVisible({ timeout: 40_000 });
  await box('Allow automatic port opening').setChecked(on, { force: true });
  if (on) await box('Secure mode').setChecked(secure, { force: true });
  await main(page).getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.toast').filter({ hasText: /UPnP/ }).first()).toBeVisible({ timeout: 120_000 });
  expect(uciGet(DUT, 'upnpd.config.secure_mode') || '1').toBe(secure ? '1' : '0');
  expect(await waitFor(() => (trySh(DUT, 'pidof miniupnpd') ?? '') !== '', 30_000), 'miniupnpd runs').toBe(true);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await page.waitForTimeout(2000);
}

/** One UPnP request from the address `from` on R2; the answer's error code, 0 = done, -1 = no answer. */
function soap(from: string, action: string, args: Record<string, string>, router = DUT): number {
  const type = 'urn:schemas-upnp-org:service:WANIPConnection:1';
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${type}">${Object.entries(
    args
  )
    .map(([k, v]) => `<${k}>${v}</${k}>`)
    .join('')}</u:${action}></s:Body></s:Envelope>`;
  shIn(PEER, 'cat > /tmp/hil-soap', body);
  const path = `$(curl -s -m 5 --interface ${from} http://${router}:5000/rootDesc.xml | tr -d '\\n' | sed -n 's/.*WANIPConnection:1<.serviceType>.*<controlURL>\\([^<]*IPConn[^<]*\\)<.controlURL>.*/\\1/p')`;
  const out = sh(
    PEER,
    `p=${path}; [ -n "$p" ] || { echo NONE; exit 0; }; curl -s -m 6 --interface ${from} -H 'Content-Type: text/xml' -H 'SOAPAction: "${type}#${action}"' --data-binary @/tmp/hil-soap -w ' HTTP:%{http_code}' "http://${router}:5000$p"; true`,
    30_000
  );
  if (out.includes('HTTP:200')) return 0;
  return Number(/<errorCode>(\d+)</.exec(out)?.[1] ?? -1);
}
const open = (from: string, port: number, to = from, seconds = 600) =>
  soap(from, 'AddPortMapping', {
    NewRemoteHost: '',
    NewExternalPort: String(port),
    NewProtocol: 'TCP',
    NewInternalPort: String(port),
    NewInternalClient: to,
    NewEnabled: '1',
    NewPortMappingDescription: 'hil-game',
    NewLeaseDuration: String(seconds)
  });
const row = (page: Page, port: number) =>
  main(page)
    .locator('tbody tr')
    .filter({ hasText: `:${port}` });
async function reopened(page: Page) {
  await page.reload();
  await openRoute(page, 'upnp');
  await expect(main(page).getByRole('heading', { name: 'Active UPnP Port Mappings' })).toBeVisible({ timeout: 40_000 });
}

test('@mutate @upnpmore UPNP-01 A program opens a port: listed, open from outside, closed when its time is over', async ({
  page
}) => {
  test.setTimeout(900_000);
  const srv = lanServer();
  expect(tcpOpen(18196), 'closed before').toBe(false);
  expect(open(srv.ip, 18196, srv.ip, 150), 'the request of the program').toBe(0);
  await reopened(page);
  await expect(row(page, 18196)).toContainText(`${srv.ip}:18196`);
  await expect(row(page, 18196)).toContainText('hil-game');
  proof('UPNP-01', 'a program on the LAN opens a port and the list shows its address and port');
  expect(await waitFor(() => askOutside(18196) === srv.mark, 20_000), 'from outside').toBe(true);
  proof('UPNP-01', 'the outside client reaches the program');
  const text = await askForward(page, { name: 'hil-same', ip: srv.ip, port: '18196', inside: '18196' });
  await cancelForward(page);
  expect(await waitFor(() => !tcpOpen(18196), 260_000, 5000), 'closed after its 150 seconds').toBe(true);
  proof('UPNP-01', 'the port closes when its time is over');
  await reopened(page);
  await expect(main(page)).toContainText('No active UPnP port mappings right now.');
  proof('UPNP-01', 'the list is empty again after a reload');
  expect(text, 'a forward for a port that UPnP has open').toMatch(/UPnP/i);
  proof('FWD-04', 'a port opened by UPnP is named');
});

/** Makes the guest or IoT network, joins it from R2 and asks for a port there and at the LAN address. */
async function fromNetwork(page: Page, net: 'guest' | 'iot', to: string): Promise<number[]> {
  await openRoute(page, `${net}-wi-fi`);
  await main(page)
    .getByRole('button', { name: /^Create (guest network|IoT Wi-Fi)$/i })
    .click();
  await keepChanges(page, 120_000);
  const secs = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='${net}'$/\\1/p"`).split('\n');
  const sec = secs.find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0')!;
  expect(sec, `a ${net} Wi-Fi at 2.4 GHz`).toBeTruthy();
  const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
  expect(await waitFor(() => apBssidOf(DUT, ssid) !== '', 90_000), `${ssid} is on the air`).toBe(true);
  const gw = uciGet(DUT, `network.${net}.ipaddr`).split('/')[0]!;
  const base = gw.replace(/\.\d+$/, '');
  const c = joinClient(PEER, 0, 'phy0', apBssidOf(DUT, ssid), ssid, uciGet(DUT, `wireless.${sec}.key`), base);
  const me = `${base}.240`;
  sh(PEER, `ip route add default via ${gw} dev ${c.dev} onlink table 177; ip rule add from ${me} lookup 177 prio 177`);
  expect(
    trySh(
      PEER,
      `ping -c 3 -W 2 -I ${me} 1.1.1.1 >/dev/null; ip neigh show ${gw} dev ${c.dev} | grep -q lladdr && echo ok`
    ),
    'the device is on that network'
  ).toBe('ok');
  const codes = [open(me, 18197, me, 120), open(me, 18198, to, 120)];
  const atHome = soap(me, 'GetExternalIPAddress', {}, gw);
  dropClients(PEER);
  sh(PEER, 'ip rule del prio 177; ip route flush table 177');
  return [...codes, atHome];
}

test('@mutate @upnpmore UPNP-02 Secure mode, guests, smart home and requests from outside', async ({ page }) => {
  test.setTimeout(1_800_000);
  const srv = lanServer();
  expect(open(PEER, 18199, srv.ip), 'another device asks for this one').not.toBe(0);
  expect(open(srv.ip, 18199), 'the device itself may').toBe(0);
  expect(await waitFor(() => askOutside(18199) === srv.mark, 20_000)).toBe(true);
  proof('UPNP-02', 'secure mode: a device cannot open a port for another device');

  const outside = `import socket,sys
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.settimeout(4); s.connect((sys.argv[1],5351)); s.send(bytes([0,0]))
try: print(s.recv(64).hex())
except OSError as e: print('none')`;
  expect(run('python3', ['-c', outside, wanIp()]), 'NAT-PMP from outside').toBe('none');
  expect(run('python3', ['-c', outside, DUT]), 'the same question from the LAN').toMatch(/^0080/);
  expect(tcpOpen(5000), 'the UPnP port from outside').toBe(false);
  proof('UPNP-02', 'the router does not answer such requests from outside');

  for (const [net, what] of [
    ['guest', 'a guest device cannot open a port'],
    ['iot', 'a smart home device cannot open a port']
  ] as const) {
    const codes = await fromNetwork(page, net, srv.ip);
    expect(codes, `answers to a device of ${net}`).toEqual([-1, -1, -1]);
    expect([tcpOpen(18197), tcpOpen(18198)]).toEqual([false, false]);
    proof('UPNP-02', what);
  }

  await openRoute(page, 'upnp');
  await setUpnp(page, true, false);
  expect(open(PEER, 18200, srv.ip), 'without secure mode another device may').toBe(0);
  expect(await waitFor(() => askOutside(18200) === srv.mark, 20_000)).toBe(true);
  const text = (await main(page).locator('.notice, .hint, .form-row').allInnerTexts()).join(' ');
  expect(text, 'the page says what that means').toMatch(/(any|every|another|other) devices?/i);
  proof('UPNP-02', 'secure mode off: it can, and the page says so');
});

test('@mutate @upnpmore UPNP-03 A port that has a forward made by hand; another router in front', async ({ page }) => {
  test.setTimeout(900_000);
  const own = lanServer();
  const game = lanServer();
  await addForward(page, { name: 'hil-hand', ip: own.ip, port: '18201', inside: '18201' });
  expect(await waitFor(() => askOutside(18201) === own.mark, 20_000)).toBe(true);
  const code = open(game.ip, 18201);
  console.log(`UPNP-03 miniupnpd answers ${code} for a port with a forward`);
  expect(liveForwards('18201').join(), 'the forward is still there').toContain(own.ip);
  for (let i = 0; i < 3; i++) expect(askOutside(18201), 'who answers').toBe(own.mark);
  proof('UPNP-03', 'a port with a forward made by hand: the forward keeps it');
  proof('UPNP-03', 'the forward still reaches its device');
  sh(
    DUT,
    'uci -q delete upnpd.config.external_ip; uci commit upnpd; /etc/init.d/miniupnpd restart >/dev/null 2>&1; true'
  );
  await reopened(page);
  expect(await main(page).innerText(), 'a router in front, where no port can be opened').toMatch(
    /another router|double NAT|behind (a|the|your)/i
  );
  proof('UPNP-03', 'the page says that another router is in front');
});
