// Port Forwarding and DMZ, seen from outside: this computer's own Wi-Fi is in front of the Gateway, and a test server
// at a free LAN address on R2 answers on every port (lib/outside.ts). FWD-01 to FWD-08 | DMZ-01 | DMZ-02 | DMZ-03 | F4.
// The port opened by UPnP (FWD-04) is in s0-upnp.
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, PEER, expectColumn, uplinkOf } from './lib/dut';
import { putBoth, takeBoth, type Both } from './lib/both';
import {
  addForward,
  applyReview,
  askForward,
  cancelForward,
  deleteForward,
  dmzOff,
  dmzOn,
  editForward,
  forwardRow,
  liveForwards,
  redirectId,
  redirectOf,
  said,
  setDmz,
  switchForward
} from './lib/forwards';
import { joinLan, type LanDevice } from './lib/lanDevice';
import { outside } from './lib/laptop';
import {
  askFromLan,
  askOutside,
  freeLanIp,
  lanServer,
  relayFromOutside,
  stopLanServers,
  stopRelays,
  tcpOpen,
  udpFromOutside,
  wanIp
} from './lib/outside';
import { dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { expectRefused } from './lib/refused';
import { changedConfigs, configSnapshot, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { confirmPending, openRoute, signIn } from './lib/ui';
import { WG_PKG, dropWgPeers, wgInstall, wgPeer } from './lib/wgPeer';
import { addWgDevice, createWgServer } from './lib/vpnPage';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
let before: Both;
let pkgs: PackageState;
let pkgsPeer: PackageState;
let dev: LanDevice | undefined;

test.beforeEach(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  expect(liveForwards(''), 'no forward and no DMZ before').toEqual([]);
  before = takeBoth();
  pkgs = packageState(DUT);
  pkgsPeer = packageState(PEER);
});
test.afterEach(async () => {
  test.setTimeout(900_000);
  stopRelays();
  dropWgPeers();
  await dev?.stop();
  dev = undefined;
  stopLanServers();
  dropPackages(pkgs, [WG_PKG]);
  dropPackages(pkgsPeer, [WG_PKG]);
  putBoth(before);
});
const asBefore = () => changedConfigs(before[DUT]!, configSnapshot(DUT));
const opens = (port: number, mark: string) => waitFor(() => askOutside(port) === mark, 30_000);
const closes = (port: number) => waitFor(() => !tcpOpen(port), 30_000);

const PRESETS: [string, number, string][] = [
  ['Minecraft', 25565, 'tcp'],
  ['SSH', 22, 'tcp'],
  ['Web (HTTPS)', 443, 'tcp'],
  ['Plex Media', 32400, 'tcp'],
  ['Game console', 3074, 'tcp udp'],
  ['Remote desktop', 3389, 'tcp']
];

test('@mutate @fwdnew FWD-01 Every preset and the custom form: open from outside, closed after Delete', async ({
  page
}) => {
  test.setTimeout(1_800_000);
  const srv = lanServer();
  for (const [, port] of PRESETS) expect(tcpOpen(port), `port ${port} is closed before`).toBe(false);
  await signIn(page, DUT);
  const form = (n: string) => main(page).getByRole('textbox', { name: n, exact: true });
  for (const [name, port, proto] of PRESETS) {
    await openRoute(page, 'port-forwarding');
    await main(page).getByRole('button', { name: '+ Open access' }).click();
    await main(page).getByRole('button', { name, exact: true }).click();
    expect(
      [
        await form('Rule name').inputValue(),
        await form('External port').inputValue(),
        await form('Internal port').inputValue(),
        await main(page).getByRole('combobox', { name: 'Protocol' }).inputValue()
      ],
      `the form for ${name}`
    ).toEqual([name, String(port), String(port), proto]);
    await cancelForward(page);
  }
  proof('FWD-01', 'each preset fills name, ports and protocol');
  for (const [name, port, proto] of PRESETS) {
    await addForward(page, { preset: name, ip: srv.ip });
    expect(redirectOf(name, ['src', 'src_dport', 'proto', 'dest_ip', 'dest_port', 'target'])).toEqual([
      'wan',
      String(port),
      proto,
      srv.ip,
      String(port),
      'DNAT'
    ]);
    const live = liveForwards(String(port)).join('\n');
    expect(live, `${name} in the live rules`).toContain(`dnat ip to ${srv.ip}:${port}`);
    for (const p of proto.split(' ')) expect(live).toContain(p);
    srv.forget();
    expect(await opens(port, srv.mark), `${name} answers from outside`).toBe(true);
    expect(srv.seen('tcp'), 'at the port of the device').toContain(port);
    if (proto.includes('udp')) {
      await udpFromOutside(port);
      expect(srv.seen('udp'), `${name} over UDP`).toContain(port);
    }
    await deleteForward(page, name);
    expect(await closes(port), `${name} is closed`).toBe(true);
    expect(asBefore(), `settings after ${name}`).toEqual([]);
  }
  proof('FWD-01', 'each preset writes these ports, and the live rule has them');
  proof('FWD-01', 'a program behind each preset port answers from outside');
  proof('FWD-01', 'deleted: the port is closed from outside');

  await addForward(page, { name: 'hil-custom', ip: srv.ip, port: '18181', inside: '18282', proto: 'tcp' });
  srv.forget();
  expect(await opens(18181, srv.mark), 'the custom forward').toBe(true);
  expect(srv.seen('tcp')).toEqual([18282]);
  expect(tcpOpen(18282), 'the inside port is not open outside').toBe(false);
  await deleteForward(page, 'hil-custom');
  expect(await closes(18181)).toBe(true);
  proof('FWD-01', 'the custom form does the same with other outside and inside ports');

  await askForward(page, { name: 'hil-unkept', ip: srv.ip, port: '18183', inside: '18183' });
  await applyReview(page, false);
  expect(await opens(18183, srv.mark), 'open while the countdown runs').toBe(true);
  expect(await waitFor(() => asBefore().length === 0, 200_000, 4000), 'the router took it back').toBe(true);
  expect(await closes(18183), 'closed again').toBe(true);
  expect(await confirmPending(page).catch(() => false)).toBe(false);
  await expect.poll(() => uciChanges(DUT), { timeout: 60_000 }).toBe('');
  proof('FWD-01', 'not confirmed: closed and settings as before');
});

test('@mutate @fwdnew FWD-02 NAT loopback on and off', async ({ page }) => {
  test.setTimeout(600_000);
  const srv = lanServer();
  await signIn(page, DUT);
  await addForward(page, { name: 'hil-loop', ip: srv.ip, port: '18184', inside: '18184', loopback: true });
  expect(await opens(18184, srv.mark), 'from outside with loopback').toBe(true);
  expect(await waitFor(() => askFromLan(wanIp(), 18184) === srv.mark, 20_000), 'from the LAN').toBe(true);
  proof('FWD-02', 'loopback on: the outside address answers from the LAN');
  await editForward(page, 'hil-loop', { ip: srv.ip, loopback: false });
  expect(await waitFor(() => askFromLan(wanIp(), 18184) !== srv.mark, 20_000), 'from the LAN without it').toBe(true);
  expect(redirectOf('hil-loop', ['reflection'])).toEqual(['0']);
  proof('FWD-02', 'loopback off: it does not');
  expect(askOutside(18184), 'from outside without loopback').toBe(srv.mark);
  proof('FWD-02', 'from outside it answers both times');
});

test('@mutate @fwdnew FWD-03 Ports of a forward: bad ones refused, a range works on each port', async ({ page }) => {
  test.setTimeout(900_000);
  const srv = lanServer();
  await signIn(page, DUT);
  const type = async (v: string) => {
    const [port, inside = ''] = v.split(' > ');
    await main(page).getByRole('textbox', { name: 'External port' }).fill(port!);
    await main(page).getByRole('textbox', { name: 'Internal port' }).fill(inside);
    await main(page).getByRole('button', { name: 'Open access', exact: true }).last().click();
  };
  const undo = async () => {
    const cancel = page.getByRole('dialog').getByRole('button', { name: /^(Cancel|Back)/ });
    if (await cancel.isVisible()) await cancel.click();
  };
  const open = async () => {
    await openRoute(page, 'port-forwarding');
    await main(page).getByRole('button', { name: '+ Open access' }).click();
    await main(page).getByRole('button', { name: 'Custom', exact: true }).click();
    await main(page).getByRole('textbox', { name: 'Rule name' }).fill('hil-ports');
    await main(page).getByRole('textbox', { name: 'Target device IP' }).fill(srv.ip);
  };
  await open();
  await expectRefused(page, before[DUT]!, ['0', '65536', 'http', '18080 > 0', '18080 > 65536'], type, undo, /port/i);
  proof('FWD-03', '0, 65536 and text are refused with a message');
  await expectRefused(page, before[DUT]!, ['90-80', '18090-18080'], type, undo, /port/i);
  proof('FWD-03', '90-80 is refused');
  await cancelForward(page);

  await addForward(page, { name: 'hil-range', ip: srv.ip, port: '80-90', inside: '80-90' });
  expect(redirectOf('hil-range', ['src_dport', 'dest_port'])).toEqual(['80-90', '80-90']);
  srv.forget();
  const ports = Array.from({ length: 11 }, (_, i) => 80 + i);
  expect(await opens(80, srv.mark)).toBe(true);
  expect(
    ports.filter((p) => askOutside(p) !== srv.mark),
    'ports of the range that do not answer'
  ).toEqual([]);
  expect(
    srv.seen('tcp').sort((a, b) => a - b),
    'each port arrives as itself'
  ).toEqual(ports);
  expect([tcpOpen(79), tcpOpen(91)], 'the ports beside it').toEqual([false, false]);
  proof('FWD-03', '80-90 is stored as a range and each port of it answers');
  await deleteForward(page, 'hil-range');

  await open();
  await expectRefused(page, before[DUT]!, ['18100-18110 > 18200-18205'], type, undo, /range|ports|length|many/i);
  proof('FWD-03', 'a range to a range of another length is refused');
  await undo();
  expect([asBefore(), uciChanges(DUT)], 'nothing written').toEqual([[], '']);
  proof('FWD-03', 'nothing is written for a refused entry');
  await cancelForward(page);
  await addForward(page, { name: 'hil-many', ip: srv.ip, port: '18100-18105', inside: '18200' });
  srv.forget();
  expect(await opens(18100, srv.mark)).toBe(true);
  const many = [18100, 18101, 18102, 18103, 18104, 18105];
  expect(
    many.filter((p) => askOutside(p) !== srv.mark),
    'ports that do not answer'
  ).toEqual([]);
  expect(srv.seen('tcp'), 'all of them at the one port').toEqual([18200]);
  proof('FWD-03', 'a range to one port: each port of it reaches that one port');
});

test('@mutate @fwdnew FWD-04 An outside port that something else uses: the page names it', async ({ page }) => {
  test.setTimeout(1_500_000);
  const srv = lanServer();
  await wgInstall(DUT, true);
  await signIn(page, DUT);
  await addForward(page, { name: 'hil-taken', ip: srv.ip, port: '18185', inside: '18185', proto: 'tcp' });
  const missing: string[] = [];
  /** Asks for a forward and leaves it; notes when the page does not name the other use. */
  const named = async (row: string, port: string, proto: 'tcp' | 'udp', what: RegExp) => {
    const text = await askForward(page, { name: 'hil-second', ip: srv.ip, port, inside: port, proto });
    console.log(`FWD-04 ${port}/${proto}: ${text.slice(0, 300)}`);
    await cancelForward(page);
    if (what.test(text)) proof('FWD-04', row);
    else missing.push(`${port}/${proto}: ${text.slice(0, 200)}`);
  };
  await named('an outside port already used by another forward: that forward is named', '18185', 'tcp', /hil-taken/);

  const other = await askForward(page, { name: 'hil-udp', ip: srv.ip, port: '18185', inside: '18185', proto: 'udp' });
  expect(other, 'the same port for UDP').not.toContain('hil-taken');
  await applyReview(page);
  srv.forget();
  await udpFromOutside(18185);
  expect(await opens(18185, srv.mark), 'TCP still').toBe(true);
  expect(srv.seen('udp')).toContain(18185);
  proof('FWD-04', 'the same port for another protocol is accepted');

  const port = await createWgServer(page);
  await named('the port of the VPN server is named', String(port), 'udp', /VPN|WireGuard|wg0/i);
  // Open to one address that does not exist, so nobody gets in.
  sh(
    DUT,
    `for p in 22 443; do uci batch <<X
set firewall.hil_own$p=rule
set firewall.hil_own$p.name=hil-router-$p
set firewall.hil_own$p.src=wan
set firewall.hil_own$p.src_ip=203.0.113.9
set firewall.hil_own$p.proto=tcp
set firewall.hil_own$p.dest_port=$p
set firewall.hil_own$p.target=ACCEPT
X
done; uci commit firewall; fw4 -q reload`
  );
  const row = 'a port the router itself has open to the internet (SSH, its page) is named';
  const text: string[] = [];
  for (const p of ['22', '443']) {
    text.push(await askForward(page, { name: 'hil-second', ip: srv.ip, port: p, inside: p }));
    await cancelForward(page);
  }
  if (text[0]!.includes('hil-router-22') && text[1]!.includes('hil-router-443')) proof('FWD-04', row);
  else missing.push(`22 and 443: ${text.join(' / ').slice(0, 300)}`);
  expect(missing, 'uses the page does not name').toEqual([]);
});

test('@mutate @fwdnew FWD-05 A target with a changing address: a fixed address is offered', async ({ page }) => {
  test.setTimeout(900_000);
  const mac = '02:00:5e:44:55:69';
  dev = await joinLan(mac);
  const ip = dev.ip;
  let srv = lanServer(ip, true);
  await signIn(page, DUT);
  const text = await askForward(page, { name: 'hil-lease', ip, port: '18187', inside: '18187' });
  const form = `${text} ${await main(page).innerText()}`;
  console.log(`FWD-05 the page says: ${text.slice(0, 400)}`);
  expect(form, 'the page speaks of the changing address').toMatch(
    /(fixed|reserve|static|same) (address|IP)|address (may|can|will) change/i
  );
  const offer = page
    .getByRole('checkbox', { name: /reserve|fixed|static|same/i })
    .or(page.getByRole('button', { name: /reserve|fixed address|static/i }))
    .first();
  await expect(offer, 'and offers to fix it').toBeVisible();
  proof('FWD-05', 'a target with a changing address: a fixed address is offered');
  if ((await offer.getAttribute('type')) === 'checkbox') await offer.setChecked(true, { force: true });
  else await offer.click();
  await applyReview(page);
  const host = () => sh(DUT, `uci show dhcp | grep -i "mac='*${mac}" | cut -d. -f2 | head -1`);
  expect(await waitFor(() => host() !== '', 30_000), 'a reservation for the device').toBe(true);
  expect(uciGet(DUT, `dhcp.${host()}.ip`)).toBe(ip);
  proof('FWD-05', 'accepted: the reservation is on the router');
  expect(await opens(18187, srv.mark)).toBe(true);
  stopLanServers();
  await dev.stop();
  sh(
    DUT,
    `awk 'tolower($2) != "${mac}"' /tmp/dhcp.leases > /tmp/hil.leases && cat /tmp/hil.leases > /tmp/dhcp.leases; rm -f /tmp/hil.leases; /etc/init.d/dnsmasq restart; sleep 3`
  );
  dev = await joinLan(mac);
  expect(dev.ip, 'the new lease').toBe(ip);
  srv = lanServer(ip, true);
  expect(await opens(18187, srv.mark), 'the forward after a new lease').toBe(true);
  proof('FWD-05', 'after a new lease the forward still reaches the device');
});

test('@mutate @fwdnew FWD-06 Behind another router: the page and Network Doctor say so', async ({ page }) => {
  test.setTimeout(400_000);
  const wan = wanIp();
  expect(wan, 'the uplink has a private address here').toMatch(/^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./);
  const srv = lanServer();
  await signIn(page, DUT);
  await openRoute(page, 'network-doctor');
  await expect(main(page)).toContainText(/behind another router \(double NAT\)/i, { timeout: 120_000 });
  proof('FWD-06', 'Network Doctor says the same');
  const text = `${await askForward(page, { name: 'hil-nat', ip: srv.ip, port: '18188', inside: '18188' })} ${await main(page).innerText()}`;
  expect(text).toMatch(/another router|double NAT|not (open|reachable) from the internet/i);
  proof('FWD-06', 'behind another router the page says that the port is not open from the internet');
  expect(text).toContain(wan);
  proof('FWD-06', 'it names the address of the outside connection');
  await cancelForward(page);
});

test('@mutate @fwdnew FWD-07 Forwards of risky ports warn before they are saved', async ({ page }) => {
  test.setTimeout(400_000);
  const srv = lanServer();
  await signIn(page, DUT);
  const danger = /attack|password|risk|danger|break in|unsafe|careful|encrypt/i;
  const missing: string[] = [];
  const texts: string[] = [];
  for (const [what, port] of [
    ['SSH', '22'],
    ['remote desktop', '3389'],
    ['file sharing', '445'],
    ['the page of a router', '80']
  ] as const) {
    const text = await askForward(page, { name: `hil-${port}`, ip: srv.ip, port, inside: port });
    texts.push(text);
    if (!danger.test(text)) missing.push(`${what} (${port}): ${text.slice(0, 160)}`);
    await cancelForward(page);
    expect([asBefore(), uciChanges(DUT)], `Cancel after ${what}`).toEqual([[], '']);
  }
  proof('FWD-07', 'Cancel writes nothing');
  expect(missing, 'risky ports without a warning').toEqual([]);
  proof('FWD-07', 'SSH, remote desktop, file sharing and the pages of the router: a warning before saving');
  for (const t of texts) expect(t, 'more than a word').toMatch(/(anyone|internet|bots|guess).{0,160}/i);
  proof('FWD-07', 'the warning says what the danger is');
  const calm = await askForward(page, { preset: 'Minecraft', ip: srv.ip });
  expect(calm, 'Minecraft').not.toMatch(danger);
  await cancelForward(page);
  proof('FWD-07', 'a harmless port gives no warning');
});

test('@mutate @fwdnew FWD-08 Edit, off and on, one protocol, one allowed address', async ({ page }) => {
  test.setTimeout(1_200_000);
  const srv = lanServer();
  await signIn(page, DUT);
  const id = await addForward(page, { name: 'hil-edit', ip: srv.ip, port: '18189', inside: '18189', proto: 'tcp' });
  expect(await opens(18189, srv.mark)).toBe(true);
  await editForward(page, 'hil-edit', { ip: srv.ip, port: '18190', inside: '18191' });
  expect(redirectId('hil-edit'), 'the same rule').toBe(id);
  expect(await opens(18190, srv.mark), 'the new port').toBe(true);
  expect(tcpOpen(18189), 'the old port').toBe(false);
  proof('FWD-08', 'Edit changes the same rule, the old port is closed and the new one open');

  await switchForward(page, 'hil-edit', false);
  expect(uciGet(DUT, `firewall.${id}.enabled`)).toBe('0');
  expect(await closes(18190), 'off').toBe(true);
  await expect(forwardRow(page, 'hil-edit')).toContainText('Paused');
  proof('FWD-08', 'off: closed from outside, the rule is still there');
  await switchForward(page, 'hil-edit', true);
  expect(await opens(18190, srv.mark), 'on again').toBe(true);
  proof('FWD-08', 'on: open again');

  srv.forget();
  await udpFromOutside(18190);
  expect(srv.seen('udp'), 'UDP of a TCP forward').toEqual([]);
  await editForward(page, 'hil-edit', { ip: srv.ip, proto: 'udp' });
  srv.forget();
  await udpFromOutside(18190);
  expect(srv.seen('udp'), 'UDP of a UDP forward').toContain(18191);
  expect(tcpOpen(18190), 'TCP of a UDP forward').toBe(false);
  proof('FWD-08', 'only TCP or only UDP: the other protocol is closed');

  await editForward(page, 'hil-edit', { ip: srv.ip, proto: 'tcp', from: '203.0.113.9' });
  expect(await closes(18190), 'for this computer').toBe(true);
  expect(liveForwards('18190').join(), 'open for the other address').toContain('203.0.113.9');
  proof('FWD-08', 'Allow only from IP: another address is refused');
  await editForward(page, 'hil-edit', { ip: srv.ip, from: outside().address });
  expect(await opens(18190, srv.mark), 'its own address').toBe(true);
  proof('FWD-08', 'the allowed address gets through');

  await page.reload();
  await openRoute(page, 'port-forwarding');
  await forwardRow(page, 'hil-edit').getByRole('button', { name: 'Edit', exact: true }).click();
  const box = (n: string) => main(page).getByRole('textbox', { name: n, exact: true });
  await expect(box('External port')).toHaveValue('18190');
  await expect(box('Internal port')).toHaveValue('18191');
  await expect(box('Target device IP')).toHaveValue(srv.ip);
  await expect(box('Allow only from IP')).toHaveValue(outside().address);
  await expect(main(page).getByRole('combobox', { name: 'Protocol' })).toHaveValue('tcp');
  expect(redirectOf('hil-edit', ['src_dport', 'dest_port', 'dest_ip', 'src_ip', 'proto'])).toEqual([
    '18190',
    '18191',
    srv.ip,
    outside().address,
    'tcp'
  ]);
  proof('FWD-08', 'a reload shows the values of the router');
});

test('@mutate @fwdnew DMZ-01 DMZ next to forwards and the VPN server of the router', async ({ page }) => {
  test.setTimeout(1_800_000);
  const own = lanServer();
  const dmz = lanServer();
  expect(dmz.ip).not.toBe(own.ip);
  await wgInstall(DUT, true);
  await wgInstall(PEER, false);
  await signIn(page, DUT);
  const port = await createWgServer(page);
  const { conf } = await addWgDevice(page, 'hil-peer');
  const relay = await relayFromOutside(port);
  const peer = wgPeer(0, conf, relay.endpoint);
  expect(await waitFor(() => peer.ping('10.66.66.1'), 60_000, 3000), 'the VPN from outside before').toBe(true);
  await addForward(page, { name: 'hil-first', ip: own.ip, port: '18192', inside: '18192' });
  await openRoute(page, 'dmz');
  const problems: string[] = [];
  await dmzOn(page, dmz.ip);
  expect(await opens(18193, dmz.mark), 'any port goes to the DMZ device').toBe(true);
  expect(askOutside(18192), 'the forward made before').toBe(own.mark);
  proof('DMZ-01', 'a port forward still goes to its own device with the DMZ on');
  for (const p of [80, 443, 8080, 50_123]) expect(askOutside(p), `port ${p}`).toBe(dmz.mark);
  dmz.forget();
  await udpFromOutside(18193);
  expect(dmz.seen('udp')).toContain(18193);
  proof('DMZ-01', 'all other ports go to the DMZ device');

  await addForward(page, { name: 'hil-later', ip: own.ip, port: '18194', inside: '18194' });
  if (await opens(18194, own.mark)) proof('DMZ-01', 'a forward added after the DMZ does too');
  else problems.push(`the forward made after the DMZ: port 18194 shows "${askOutside(18194)}"`);
  /** Whether a VPN device that connects anew gets through: an open session could live on. */
  const vpnAnswers = async (n: number) => {
    const way = await relayFromOutside(port, 18_460 + n);
    const back = wgPeer(n, conf, way.endpoint);
    const ok = await waitFor(() => back.ping('10.66.66.1'), 45_000, 3000);
    back.drop();
    way.stop();
    return ok;
  };
  peer.drop();
  relay.stop();
  if (await vpnAnswers(1)) proof('DMZ-01', 'the VPN server of the router still answers from outside');
  else problems.push('a VPN device that connects anew does not get through with the DMZ on');

  await dmzOff(page);
  expect(await closes(18193), 'the other ports are closed').toBe(true);
  expect([await opens(18192, own.mark), await opens(18194, own.mark)], 'both forwards').toEqual([true, true]);
  proof('DMZ-01', 'off: only the forwards are left');
  expect(await vpnAnswers(2), 'the VPN server with the DMZ off').toBe(true);
  expect(problems).toEqual([]);
});

test('@mutate @fwdnew DMZ-02 Addresses that cannot be the DMZ device', async ({ page }) => {
  test.setTimeout(400_000);
  await signIn(page, DUT, 'dmz');
  const lan = DUT.replace(/\d+$/, '');
  const act = (v: string) => setDmz(page, v);
  await expectRefused(page, before[DUT]!, [DUT, uplinkOf(DUT).address], act, undefined, /router|outside/i);
  proof('DMZ-02', 'the address of the router is refused with a message');
  await expectRefused(page, before[DUT]!, [PEER], act, undefined, /router|access point/i);
  proof('DMZ-02', 'the address of an access point is refused');
  await expectRefused(page, before[DUT]!, ['10.9.9.9', '1.1.1.1', '127.0.0.1', `${lan}0`, `${lan}255`], act);
  proof('DMZ-02', 'an address outside the LAN is refused');
  await expectRefused(page, before[DUT]!, ['nas', '', `${lan}300`], act);
  proof('DMZ-02', 'text and an empty field are refused');
  expect([asBefore(), uciChanges(DUT), liveForwards('')]).toEqual([[], '', []]);
  proof('DMZ-02', 'nothing is written');
});

test('@mutate @fwdnew DMZ-03 A DMZ device that is off or has a changing address', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  const gone = freeLanIp();
  await dmzOn(page, gone);
  await page.reload();
  await openRoute(page, 'dmz');
  await expect(main(page)).toContainText('DMZ Active', { timeout: 40_000 });
  await expect(main(page)).toContainText(gone);
  proof('DMZ-03', 'the page still shows the DMZ as on after the device has gone');
  const text = await main(page).innerText();
  await dmzOff(page);
  dev = await joinLan('02:00:5e:44:55:6a');
  // Dmz.svelte displays the dynamic-address notice and "Set fixed address" button once DMZ is confirmed active (DMZ-03).
  await dmzOn(page, dev.ip);
  await page.reload();
  await openRoute(page, 'dmz');
  await expect(main(page)).toContainText('DMZ Active', { timeout: 40_000 });
  const lease = await main(page).innerText();
  const problems: string[] = [];
  if (/(off|offline|not (there|connected|online)).{0,160}(another|other) device/i.test(text))
    proof('DMZ-03', 'a device that is off: a warning that another one may get the address');
  else problems.push('no warning for a device that is off');
  // "It should have a fixed local address" stands in the help text; an offer is a control.
  const offer = page
    .getByRole('button', { name: /reserve|fixed address|static/i })
    .or(page.getByRole('checkbox', { name: /reserve|fixed/i }));
  if ((await offer.count()) > 0 && /(fixed|reserve)/i.test(lease))
    proof('DMZ-03', 'a device with a changing address: a fixed one is offered');
  else problems.push('no fixed address is offered');
  await dmzOff(page);
  expect(await waitFor(() => asBefore().length === 0, 200_000, 4000), 'taken back').toBe(true);
  expect(problems).toEqual([]);
});

test('@mutate @fwdnew F4 DMZ on and off, seen from outside', async ({ page }) => {
  test.setTimeout(600_000);
  const srv = lanServer();
  await signIn(page, DUT);
  await dmzOn(page, srv.ip);
  const live = trySh(DUT, 'nft list chain inet fw4 dstnat_wan') ?? '';
  expect(live, 'everything goes to the device').toMatch(new RegExp(`\\bdnat ip to ${srv.ip.replace(/\./g, '\\.')}\\b`));
  expect([uciGet(DUT, 'firewall.dmz.proto'), uciGet(DUT, 'firewall.dmz.src_dport')]).toEqual(['all', '']);
  proof('F4', 'on: the live rule sends everything to the device');
  expect(await opens(18195, srv.mark)).toBe(true);
  proof('F4', 'the outside client gets the page of the device');
  await page.reload();
  await openRoute(page, 'dmz');
  await expect(main(page)).toContainText(srv.ip, { timeout: 40_000 });
  await expect(main(page)).toContainText('DMZ Active');
  proof('F4', 'a reload shows the device');
  await dmzOff(page);
  expect(await closes(18195)).toBe(true);
  expect(asBefore()).toEqual([]);
  proof('F4', 'off: closed from outside, settings as before');
});
