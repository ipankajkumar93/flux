// Parental Controls where it gets difficult, always with real traffic of a device of its own (lib/lanDevice.ts):
// PAR-02 the device moves to the access point | PAR-03 schedules over midnight, at the change of daylight saving and
// with a wrong clock | PAR-04 ways around a pause | PAR-06 limits and flow offloading | PAR-07 people and their devices
// | BW6 what a limit leaves behind. Gateway column.
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { dropApDevice, joinAp } from './lib/apDevice';
import { DUT, ON_AP, PEER, apBssidOf, expectColumn } from './lib/dut';
import { dropClients, joinClient } from './lib/guests';
import { joinLan, type LanDevice } from './lib/lanDevice';
import { onLan, outside } from './lib/laptop';
import { laptopBehindGateway, laptopOnline } from './lib/outside';
import { dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { putBoth, takeBoth, type Both } from './lib/both';
import { endOldClock, setClock, startOldClock } from './lib/routerClock';
import { changedConfigs, configSnapshot, sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { pressAnyway } from './lib/tamper';
import { keepChanges, openRoute, pickTab, signIn } from './lib/ui';
import { WG_PKG, wgInstall } from './lib/wgPeer';
import { chooseTime, clock, forceClock } from './lib/clock';

test.skip(ON_AP, 'Gateway rows');

const main = (page: Page) => page.locator('.main');
const btn = (page: Page, n: string) => main(page).getByRole('button', { name: n, exact: true });
let before: Both;
let cron0 = '';
let pkgsPeer: PackageState;
let dev: LanDevice | undefined;
let clockMoved = false;

test.beforeEach(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
  cron0 = sh(DUT, 'cat /etc/crontabs/root');
  pkgsPeer = packageState(PEER);
});
test.afterEach(async () => {
  test.setTimeout(900_000);
  if (clockMoved) endOldClock(DUT);
  clockMoved = false;
  laptopBehindGateway(false);
  dropV6();
  trySh(PEER, 'ip link del hilvpn 2>/dev/null; rm -f /tmp/hilvpn.key; ip rule del prio 176 2>/dev/null; true');
  await dev?.stop();
  dev = undefined;
  dropApDevice();
  dropClients(PEER);
  dropPackages(pkgsPeer, [WG_PKG]);
  putBoth(before);
  // Restore /etc/crontabs/root if a failed PAR-03 run left # flux-tzwatch behind.
  if (trySh(DUT, 'cat /etc/crontabs/root') !== cron0) {
    shIn(DUT, 'cat > /etc/crontabs/root', cron0 + (cron0.endsWith('\n') || !cron0 ? '' : '\n'));
    trySh(DUT, '/etc/init.d/cron restart');
  }
  expect(await waitFor(() => sh(DUT, 'cat /etc/crontabs/root') === cron0, 10_000), 'crontab as before').toBe(true);
});

/** Opens the card of the device; its Wi-Fi may reconnect in the very second the page reads the router. */
async function pick(page: Page, ip: string) {
  const row = main(page)
    .locator('.devrow2')
    .filter({ hasText: new RegExp(`${ip.replace(/\./g, '\\.')}(?!\\d)`) });
  await expect(async () => {
    await page.reload();
    await signIn(page, DUT);
    await openRoute(page, 'parental-controls');
    await expect(row.first(), `${ip} is listed`).toBeVisible({ timeout: 20_000 });
  }).toPass({ timeout: 120_000 });
  await row.first().click();
}
async function press(page: Page, b: Locator, said: RegExp) {
  await expect(b).toBeEnabled({ timeout: 40_000 });
  await b.click();
  const toast = page.locator('.toast').filter({ hasText: said });
  await expect(toast.first(), String(said)).toBeVisible({ timeout: 150_000 });
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000), 'nothing left staged').toBe(true);
  await expect(toast).toHaveCount(0, { timeout: 20_000 });
}
async function flip(page: Page, name: string, on: boolean) {
  const box = main(page).getByRole('checkbox', { name });
  await expect(box).toBeEnabled({ timeout: 40_000 });
  await box.setChecked(on, { force: true });
}
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
async function schedule(page: Page, from: string, to: string, days: string[], said = /Schedule saved/) {
  await flip(page, 'Enable parental schedule', true);
  for (const d of DAYS) {
    const b = btn(page, d);
    if (((await b.getAttribute('aria-pressed')) === 'true') !== days.includes(d)) await b.click();
  }
  const hours = [clock(main(page), 'Blocked from'), clock(main(page), 'Blocked until')] as const;
  await chooseTime(hours[0], from);
  await chooseTime(hours[1], to);
  await press(page, btn(page, 'Save schedule'), said);
}
const online = async (d: { online(): boolean }, want: boolean, sec = 20) =>
  (await waitFor(() => d.online() === want, sec * 1000, 1500)) ? want : !want;
/** The device has a fixed address, as a download limit asks for (a test set-up, not Flux's button). */
function reserve(d: LanDevice) {
  sh(
    DUT,
    `s=$(uci add dhcp host); uci set dhcp.$s.name=hil_device; uci add_list dhcp.$s.mac='${d.mac}'; uci set dhcp.$s.ip='${d.ip}'; uci commit dhcp; /etc/init.d/dnsmasq reload; sleep 3`
  );
}
/** A download as fast as the line allows, in the background; the device's stopTraffic() ends it. */
const fastDownload = (d: LanDevice) =>
  sh(
    PEER,
    `(curl -s -o /dev/null --interface ${d.ip} 'https://speed.cloudflare.com/__down?bytes=90000000' >/dev/null 2>&1 & echo $! > /tmp/hil-traffic.pid)`
  );
const mbps = (bytes: number) => (bytes * 8) / 1e6;

test('@mutate @parlab PAR-02 A paused and a limited device moves to the access point: both still hold', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  dev = await joinLan();
  const mac = dev.mac;
  await signIn(page, DUT);
  await pick(page, dev.ip);
  await flip(page, 'Enable bandwidth limit', true);
  await main(page).getByRole('spinbutton', { name: 'Upload (Mbps)' }).fill('2');
  await press(page, main(page).getByRole('button', { name: 'Save', exact: true }), /Bandwidth limit saved/);
  await press(page, btn(page, 'Pause Internet'), /^\s*Paused /);
  expect(await online(dev, false), 'paused on the Gateway').toBe(false);
  await dev.stop();
  dev = undefined;

  const moved = await joinAp(mac);
  try {
    expect(await online(moved, false, 8), 'paused, now on the access point').toBe(false);
    proof('PAR-02', 'a device paused on the Gateway has no internet through the access point');
    await pick(page, moved.ip);
    await press(page, btn(page, 'Resume Internet'), /Resumed/);
    expect(await online(moved, true, 40), 'resumed').toBe(true);
    proof('PAR-02', 'Resume on the Gateway lets it out there too');
    const held = moved.uploadMbps(12);
    await press(page, btn(page, 'Remove'), /Bandwidth limit removed/);
    const free = moved.uploadMbps(8);
    console.log(`PAR-02 upload through the access point: ${held.toFixed(2)} Mbps limited, ${free.toFixed(2)} free`);
    expect(free, 'the line is faster than the limit').toBeGreaterThan(3);
    expect(held, 'the limit holds').toBeLessThan(2.4);
    expect(held, 'and traffic flowed').toBeGreaterThan(0.8);
    proof('PAR-02', 'a limited device keeps its limit after moving to the access point');
    expect(changedConfigs(before[PEER]!, configSnapshot(PEER)), 'settings of the access point').toEqual([]);
    expect(sh(PEER, 'nft list ruleset').toLowerCase(), 'its live rules').not.toContain(mac.toLowerCase());
    proof('PAR-02', 'no rule is written on the access point');
  } finally {
    await moved.stop();
  }
});

/** The last `weekday` (0 = Sunday) that is at least a day ago, as a UTC date. */
function lastWeekday(weekday: number): Date {
  const d = new Date(Date.now() - 2 * 86_400_000);
  while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() - 1);
  return d;
}
const day = (d: Date, plus = 0) => new Date(d.getTime() + plus * 86_400_000).toISOString().slice(0, 10);
/** Is the device online when the router's clock shows this UTC time? */
async function at(utc: string, want: boolean) {
  setClock(DUT, utc);
  return online(dev!, want, 6);
}

test('@mutate @parlab PAR-03 A schedule over midnight, on all days, with the same start and end, and with a clock that is not set', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  dev = await joinLan();
  expect(sh(DUT, 'date +%z'), 'the router runs on UTC here').toBe('+0000');
  await signIn(page, DUT);
  await pick(page, dev.ip);
  await schedule(page, '22:30', '06:45', DAYS.slice(0, 5));
  const own = sh(DUT, `uci show firewall | grep -i "src_mac='${dev.mac}'" | cut -d. -f2`).split('\n');
  const of = (o: string) => own.map((s) => uciGet(DUT, `firewall.${s}.${o}`)).sort();
  expect(of('weekdays')).toEqual(['Mon Tue Wed Thu Fri', 'Tue Wed Thu Fri Sat']);
  expect(of('start_time').map((t) => t.slice(0, 5))).toEqual(['00:00', '22:30']);
  proof('PAR-03', 'a time over midnight becomes two rules with the days moved');

  const fri = lastWeekday(5);
  clockMoved = true;
  startOldClock(DUT);
  const seen = {
    'Fri 22:28': await at(`${day(fri)}T22:28:00`, true),
    'Fri 22:31': await at(`${day(fri)}T22:31:00`, false),
    'Fri 23:58': await at(`${day(fri)}T23:58:00`, false),
    'Sat 00:02': await at(`${day(fri, 1)}T00:02:00`, false),
    'Sat 06:43': await at(`${day(fri, 1)}T06:43:00`, false),
    'Sat 06:46': await at(`${day(fri, 1)}T06:46:00`, true),
    'Sat 23:00': await at(`${day(fri, 1)}T23:00:00`, true),
    'Sun 03:00': await at(`${day(fri, 2)}T03:00:00`, true)
  };
  expect(seen).toEqual({
    'Fri 22:28': true,
    'Fri 22:31': false,
    'Fri 23:58': false,
    'Sat 00:02': false,
    'Sat 06:43': false,
    'Sat 06:46': true,
    'Sat 23:00': true,
    'Sun 03:00': true
  });
  endOldClock(DUT);
  clockMoved = false;
  proof('PAR-03', 'blocked inside the hours, free outside, before and after midnight');

  await pick(page, dev.ip);
  await schedule(page, '22:30', '06:45', DAYS);
  clockMoved = true;
  startOldClock(DUT);
  const nights: boolean[] = [];
  for (let i = 0; i < 7; i++) nights.push(await at(`${day(fri, i - 6)}T23:00:00`, false));
  expect(nights, 'seven nights').toEqual(Array(7).fill(false));
  expect(await at(`${day(fri, -3)}T12:00:00`, true), 'and free at noon').toBe(true);
  endOldClock(DUT);
  clockMoved = false;
  proof('PAR-03', 'all seven days block every day');

  await pick(page, dev.ip);
  const saved = sh(DUT, 'uci export firewall');
  const hours = [clock(main(page), 'Blocked from'), clock(main(page), 'Blocked until')] as const;
  await chooseTime(hours[0], '21:00');
  await chooseTime(hours[1], '21:00');
  const save = btn(page, 'Save schedule');
  if (await save.isEnabled()) await save.click();
  await page.waitForTimeout(3000);
  const said = `${await main(page).locator('.pc-detail').innerText()} ${(await page.locator('.toast').allInnerTexts()).join(' ')}`;
  expect(sh(DUT, 'uci export firewall'), 'nothing written').toBe(saved);
  expect(said, 'the page says why').toMatch(/same time|cannot be the same|must be different|differ/i);
  proof('PAR-03', 'the same start and end is refused by name');
  for (const bad of ['', '25:00', '21:60']) {
    await forceClock(hours[0], bad);
    await pressAnyway(page, save, /start and end times/);
    expect(sh(DUT, 'uci export firewall'), `"${bad}" is not written`).toBe(saved);
  }
  proof('PAR-03', 'an emptied or impossible time is refused, also when the page is changed in the browser');

  await page.reload();
  await pick(page, dev.ip);
  await flip(page, 'Enable parental schedule', false);
  await press(page, btn(page, 'Save schedule'), /schedule turned off/);

  // A pause of an hour, pressed two hours ago. Then the router starts without the time: the pause stays, and is over
  // the moment the time is known.
  await addPerson(page, 'Hil Clock', [dev.mac]);
  clockMoved = true;
  startOldClock(DUT);
  setClock(DUT, new Date(Date.now() - 7_200_000).toISOString().slice(0, 19));
  await press(page, person(page, 'Hil Clock').getByRole('button', { name: 'Pause 1h' }), /paused/i);
  expect(await online(dev, false), 'paused').toBe(false);
  setClock(DUT, '2023-01-01T00:00:10');
  sh(DUT, '/usr/libexec/flux/fw-rules.uc --apply');
  expect(await online(dev, false, 5), 'the time is not known: still paused').toBe(false);
  endOldClock(DUT);
  clockMoved = false;
  expect(await online(dev, true, 30), 'the time is known: the hour is over').toBe(true);
  proof('PAR-03', 'a clock that is not set does not block for ever');
});

test('@mutate @parlab PAR-03 The change to and from daylight saving moves the hours of a schedule by itself', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  dev = await joinLan();
  // Central Europe; the change is on the last Sunday of March and of October at 01:00 UTC.
  sh(
    DUT,
    "uci set system.@system[0].timezone='CET-1CEST,M3.5.0,M10.5.0/3'; uci set system.@system[0].zonename='Europe/Berlin'; uci commit system; /etc/init.d/system reload; sleep 2"
  );
  await signIn(page, DUT);
  await pick(page, dev.ip);
  await schedule(page, '22:30', '23:30', DAYS);
  expect(sh(DUT, 'cat /etc/crontabs/root'), 'the watcher runs').toContain('/usr/libexec/flux/tz-watch');
  const lastSunday = (month: number) => {
    for (let y = new Date().getUTCFullYear(); ; y--) {
      const d = new Date(Date.UTC(y, month + 1, 0));
      while (d.getUTCDay() !== 0) d.setUTCDate(d.getUTCDate() - 1);
      if (d.getTime() < Date.now() - 3 * 86_400_000) return d;
    }
  };
  /** Local 22:15, 22:45 and 23:45 of that day, given as UTC with this offset. */
  const evening = async (d: string, offset: number) => {
    const h = (n: number) => String(n - offset).padStart(2, '0');
    return [
      await at(`${d}T${h(22)}:15:00`, true),
      await at(`${d}T${h(22)}:45:00`, false),
      await at(`${d}T${h(23)}:45:00`, true)
    ];
  };
  const watcherRan = async (offset: number) =>
    expect(
      await waitFor(() => trySh(DUT, 'cat /var/run/flux-fw-rules.tz') === String(offset * 3600), 150_000, 3000),
      `the hours follow UTC+${offset} by themselves`
    ).toBe(true);
  for (const [month, was, is] of [
    [2, 1, 2],
    [9, 2, 1]
  ] as const) {
    const sunday = lastSunday(month);
    clockMoved = true;
    startOldClock(DUT);
    setClock(DUT, `${day(sunday, -1)}T12:00:00`);
    await watcherRan(was);
    expect(await evening(day(sunday, -1), was), `the evening before ${day(sunday)}`).toEqual([true, false, true]);
    setClock(DUT, `${day(sunday)}T12:00:00`);
    await watcherRan(is);
    expect(await evening(day(sunday), is), `the evening after ${day(sunday)}`).toEqual([true, false, true]);
    endOldClock(DUT);
    clockMoved = false;
  }
  proof('PAR-03', 'a change to or from daylight saving moves the hours by itself');
});

const V6 = 'fd48:1::'; // a network that exists only between the Gateway's uplink port and its neighbour table
function dropV6() {
  trySh(
    DUT,
    `nft delete table inet hil_v6 2>/dev/null; d=$(ip -4 route get 1.1.1.1 | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p'); ip -6 neigh del ${V6}2 dev $d 2>/dev/null; ip -6 addr del ${V6}1/64 dev $d 2>/dev/null; true`
  );
  trySh(PEER, 'while ip -6 rule del prio 177 2>/dev/null; do :; done; ip -6 route flush table 177 2>/dev/null; true');
}
/** Gives the device an IPv6 address; returns how many of its packets left through the uplink port in one try. */
function v6Out(d: LanDevice): () => number {
  const prefix = sh(
    DUT,
    `ip -6 addr show dev br-lan scope global | sed -n 's/.*inet6 \\([0-9a-f:]*::\\)1\\/.*/\\1/p' | head -1`
  );
  expect(prefix, 'the LAN has an IPv6 range').toMatch(/^f/);
  const me = `${prefix}4809`;
  sh(
    DUT,
    `d=$(ip -4 route get 1.1.1.1 | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p'); ip -6 addr add ${V6}1/64 dev $d; ip -6 neigh replace ${V6}2 lladdr 02:48:06:00:00:02 dev $d nud permanent
nft add table inet hil_v6; nft add chain inet hil_v6 out '{ type filter hook postrouting priority 300; }'; nft add rule inet hil_v6 out ip6 daddr ${V6}2 counter`
  );
  const ll = sh(
    DUT,
    "ip -6 addr show dev br-lan scope link | sed -n 's/.*inet6 \\([0-9a-f:]*\\)\\/.*/\\1/p' | head -1"
  );
  sh(
    PEER,
    `ip -6 addr add ${me}/128 dev hilsta; sleep 2; ip -6 route add default via ${ll} dev hilsta table 177; ip -6 rule add from ${me} lookup 177 prio 177`
  );
  const packets = () => Number(/packets (\d+)/.exec(sh(DUT, 'nft list chain inet hil_v6 out'))?.[1] ?? 0);
  expect(d.ip).not.toBe('');
  return () => {
    const was = packets();
    sh(PEER, `ping -6 -c 4 -W 1 -I ${me} ${V6}2 >/dev/null 2>&1; true`);
    return packets() - was;
  };
}

/** Counts the packets of a client's VPN at this computer, in front of the Gateway, and answers each. */
function vpnServer(): { port: number; count(): number; stop(): void } {
  const port = 18631;
  const file = join(tmpdir(), `hil-vpn-${process.pid}`);
  writeFileSync(file, '0');
  const code = `import socket,sys
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.bind((sys.argv[1],int(sys.argv[2]))); n=0
while True:
    d,a=s.recvfrom(4096); n+=1; open(sys.argv[3],'w').write(str(n)); s.sendto(b'x',a)`;
  const child: ChildProcess = spawn('python3', ['-c', code, outside().address, String(port), file], {
    stdio: 'ignore'
  });
  return {
    port,
    count: () => Number(readFileSync(file, 'utf8') || 0),
    stop: () => {
      child.kill();
      rmSync(file, { force: true });
    }
  };
}

test('@mutate @parlab PAR-04 Ways around a pause: IPv6, an open VPN, a new MAC address, the guest network', async ({
  page
}) => {
  test.setTimeout(1_800_000);
  await signIn(page, DUT);
  await openRoute(page, 'guest-wi-fi');
  await main(page).getByRole('button', { name: 'Create guest network' }).click();
  await keepChanges(page, 120_000);
  await wgInstall(PEER, false);
  // Wait for the Gateway main 2.4 GHz AP beacon to come back after guest Wi-Fi creation reloads wireless (PAR-04).
  const mainSsid = sh(DUT, "uci -q show wireless | sed -n \"s/^wireless\\.\\([^.]*\\)\\.ssid='\\(.*\\)'/\\1 \\2/p\" | head -1 | cut -d' ' -f2-");
  if (mainSsid) await waitFor(() => apBssidOf(DUT, mainSsid) !== '', 60_000, 2000);
  dev = await joinLan();
  const sent = v6Out(dev);
  expect(sent(), 'IPv6 packets leave before the pause').toBeGreaterThan(0);
  // A real WireGuard client on the device: it calls its server every five seconds from one port.
  const vpn = vpnServer();
  sh(
    PEER,
    `umask 077; wg genkey > /tmp/hilvpn.key; ip link add hilvpn type wireguard && wg set hilvpn private-key /tmp/hilvpn.key peer "$(wg genkey | wg pubkey)" endpoint ${outside().address}:${vpn.port} allowed-ips 192.0.2.1/32 persistent-keepalive 5; ip rule add to ${outside().address}/32 lookup 177 prio 176; ip link set hilvpn up`
  );
  const problems: string[] = [];
  try {
    expect(await waitFor(() => vpn.count() >= 2, 40_000), 'the VPN of the device gets out').toBe(true);
    const mac = dev.mac;
    await pick(page, dev.ip);
    await press(page, btn(page, 'Pause Internet'), /^\s*Paused /);
    expect(await online(dev, false), 'paused').toBe(false);
    expect(sent(), 'IPv6 packets that leave').toBe(0);
    proof('PAR-04', 'a paused device cannot reach the internet over IPv6');
    const calls = vpn.count();
    await page.waitForTimeout(16_000);
    expect(vpn.count(), 'the open VPN of the device').toBe(calls);
    expect(sh(PEER, 'wg show hilvpn transfer').split(/\s+/)[2], 'though it kept calling').not.toBe('0');
    proof('PAR-04', 'an open VPN connection of the device is cut too');
    sh(PEER, `ip route add ${onLan().address}/32 dev hilsta src ${dev.ip} table 177`);
    expect(
      trySh(PEER, `curl -sk -m 8 --interface ${dev.ip} -o /dev/null -w '%{http_code}' https://${DUT}/flux/`),
      'the router page'
    ).toBe('200');
    expect(trySh(PEER, `ping -c 2 -W 2 -I ${dev.ip} ${onLan().address} >/dev/null && echo ok`), 'this computer').toBe(
      'ok'
    );
    proof('PAR-04', 'it can still open the router page and LAN devices as the page says');
    sh(PEER, 'ip link del hilvpn; ip rule del prio 176');
    dropV6();
    await dev.stop();
    dev = undefined;
    const text = async () => {
      await openRoute(page, 'parental-controls');
      const one = await main(page).innerText();
      await pickTab(main(page), 'People').click();
      const all = `${one} ${await main(page).innerText()}`;
      await pickTab(main(page), 'By device').click();
      return all;
    };
    const page1 = await text();

    dev = await joinLan('02:00:5e:44:55:67');
    expect(dev.mac).not.toBe(mac);
    expect(await online(dev, true), 'the same device with another MAC address').toBe(true);
    await dev.stop();
    dev = undefined;
    if (
      /(private|random|new|other|changes? its).{0,40}(MAC|address)/i.test(page1.replace(/IPv6 privacy addresses/i, ''))
    )
      proof('PAR-04', 'a new MAC address gets around it, and the page says so');
    else problems.push('the page does not say that a new or private MAC address gets around a pause');

    const secs = sh(DUT, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='guest'$/\\1/p"`).split('\n');
    const sec = secs.find((s) => uciGet(DUT, `wireless.${s}.device`) === 'radio0')!;
    const ssid = uciGet(DUT, `wireless.${sec}.ssid`);
    const net = uciGet(DUT, 'network.guest.ipaddr').replace(/\.\d+(\/\d+)?$/, '');
    const c = joinClient(PEER, 0, 'phy0', apBssidOf(DUT, ssid), ssid, uciGet(DUT, `wireless.${sec}.key`), net);
    sh(
      PEER,
      `ip route add default via ${net}.1 dev ${c.dev} onlink table 177; ip rule add from ${net}.240 lookup 177 prio 177`
    );
    const out = trySh(PEER, `ping -c 2 -W 3 -I ${net}.240 1.1.1.1 >/dev/null && echo ok`) === 'ok';
    sh(PEER, 'ip rule del prio 177; ip route flush table 177');
    if (out && /guest/i.test(page1)) proof('PAR-04', 'the guest network gets around it, and the page says so');
    else problems.push(`guest network: internet ${out}, but the page does not mention it`);
  } finally {
    vpn.stop();
  }
  expect(problems).toEqual([]);
});

test('@mutate @parlab PAR-06 A download limit with flow offloading on', async ({ page }) => {
  test.setTimeout(1_200_000);
  dev = await joinLan();
  const d = dev;
  reserve(d);
  sh(
    DUT,
    "uci set firewall.@defaults[0].flow_offloading='1'; uci commit firewall; /etc/init.d/firewall reload 2>/dev/null; sleep 2",
    30_000
  );
  const offloading = () => sh(DUT, 'nft list flowtables | grep -c "flowtable ft" || true');
  expect(offloading(), 'offloading is on').toBe('1');
  fastDownload(d);
  await page.waitForTimeout(6000);
  const free = mbps(d.rate('rx', 6));
  expect(free, 'the line is much faster than the limit').toBeGreaterThan(8);

  await signIn(page, DUT);
  await pick(page, d.ip);
  const card = main(page).locator('.pc-bw');
  await expect(card).toContainText(/Flow Offloading is active in Firewall and may bypass this limit/i);
  proof('PAR-06', 'software offloading on: the page names the conflict or handles it');
  await flip(page, 'Enable bandwidth limit', true);
  await card.locator('#pc-bw-down').fill('2');
  await press(page, card.getByRole('button', { name: 'Save', exact: true }), /Bandwidth limit saved/);
  const running = mbps(d.rate('rx', 12));
  const stillThere = trySh(PEER, 'kill -0 $(cat /tmp/hil-traffic.pid) && echo y') === 'y';
  d.stopTraffic();
  fastDownload(d);
  await page.waitForTimeout(8000);
  const fresh = mbps(d.rate('rx', 15));
  d.stopTraffic();
  console.log(`PAR-06 Mbps: free ${free.toFixed(1)}, running ${running.toFixed(2)}, new ${fresh.toFixed(2)}`);
  await press(page, card.getByRole('button', { name: 'Remove', exact: true }), /Bandwidth limit removed/);
  fastDownload(d);
  await page.waitForTimeout(6000);
  const back = mbps(d.rate('rx', 6));
  d.stopTraffic();
  expect(back, `free again (was ${free.toFixed(1)})`).toBeGreaterThan(Math.min(8, free / 2));
  expect(offloading(), 'offloading is still on').toBe('1');
  proof('PAR-06', 'the limit removed: the speed is back and offloading is still on');
  expect(fresh, 'a new download with a 2 Mbps limit').toBeLessThan(2.4);
  expect(fresh).toBeGreaterThan(1);
  proof('PAR-06', 'the download stays at the limit with offloading on');
  expect(stillThere, 'the running download was not just broken off').toBe(true);
  expect(running, 'the download that ran before').toBeLessThan(2.6);
  expect(running).toBeGreaterThan(0.5);
  proof('PAR-06', 'a download that ran before the limit is limited too');
});

const person = (page: Page, name: string) =>
  main(page)
    .locator('.pp-top')
    .filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
async function choose(page: Page, macs: string[]) {
  const form = main(page).locator('.pp-form');
  for (const box of await form.locator('label.pp-check').all()) {
    const mac = (await box.locator('small').innerText()).toUpperCase();
    await box.locator('input').setChecked(macs.some((m) => m.toUpperCase() === mac));
  }
}
async function addPerson(page: Page, name: string, macs: string[]) {
  await expect(async () => {
    await page.reload();
    await signIn(page, DUT);
    await openRoute(page, 'parental-controls');
    await pickTab(main(page), 'People').click();
    await main(page).getByRole('button', { name: 'Add person', exact: true }).click({ timeout: 10_000 });
    for (const m of macs)
      await expect(
        main(page)
          .locator('.pp-form label.pp-check')
          .filter({ hasText: new RegExp(m, 'i') })
      ).toHaveCount(1, {
        timeout: 8000
      });
  }).toPass({ timeout: 120_000 });
  await main(page).getByPlaceholder('e.g. Maya').fill(name);
  await choose(page, macs);
  await main(page).locator('.pp-form').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(person(page, name)).toBeVisible({ timeout: 90_000 });
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
}

test('@mutate @parlab PAR-07 A person with two devices, and a device that goes to another person', async ({ page }) => {
  test.setTimeout(1_200_000);
  dev = await joinLan();
  const mine = onLan().mac.toUpperCase();
  laptopBehindGateway(true);
  expect(await waitFor(() => laptopOnline(), 30_000), 'this computer is online through the Gateway').toBe(true);
  await signIn(page, DUT);
  await addPerson(page, 'Hil One', [dev.mac, mine]);
  const one = person(page, 'Hil One');
  await press(page, one.getByRole('button', { name: 'Pause', exact: true }), /paused/i);
  expect([await online(dev, false), laptopOnline()], 'both devices paused').toEqual([false, false]);
  proof('PAR-07', 'a person with two devices: Pause stops both');
  const live = sh(DUT, 'nft list table inet flux').toLowerCase();
  const sets = [...live.matchAll(/ether saddr \{([^}]*)\}/g)].map((m) => m[1]!);
  expect(sets.length).toBeGreaterThan(0);
  for (const s of sets) for (const m of [dev.mac, mine]) expect(s).toContain(m.toLowerCase());
  proof('PAR-07', 'the rule has both addresses');
  await press(page, one.getByRole('button', { name: 'Resume' }), /resumed/i);
  expect([await online(dev, true), await waitFor(() => laptopOnline(), 20_000)], 'both back').toEqual([true, true]);
  proof('PAR-07', 'Resume lets both out');

  await addPerson(page, 'Hil Two', [dev.mac]);
  const id = (n: string) => sh(DUT, `uci show flux | sed -n "s/^flux\\.\\([^.]*\\)\\.name='${n}'$/\\1/p"`);
  await press(page, person(page, 'Hil Two').getByRole('button', { name: 'Pause', exact: true }), /paused/i);
  expect(await online(dev, false), 'the device of Two is paused').toBe(false);
  expect(laptopOnline(), 'the device of One is not').toBe(true);
  proof('PAR-07', 'the devices of the other person are not touched');
  await press(page, person(page, 'Hil Two').getByRole('button', { name: 'Resume' }), /resumed/i);
  const macsOf = (n: string) =>
    uciGet(DUT, `flux.${id(n)}.mac`)
      .toUpperCase()
      .split(/\s+/)
      .sort();
  expect(macsOf('Hil Two')).toEqual([dev.mac]);
  expect(macsOf('Hil One'), 'the device has left the first person').toEqual([mine]);
  proof('PAR-07', 'a device of one person given to another leaves the first');
});

test('@mutate @parlab BW6 A download limit and its live rules: each address of the device is known, Remove leaves nothing', async ({
  page
}) => {
  test.setTimeout(600_000);
  dev = await joinLan();
  reserve(dev);
  const sent = v6Out(dev);
  expect(sent(), 'the device uses IPv6 before the limit').toBeGreaterThan(0);
  await signIn(page, DUT);
  await pick(page, dev.ip);
  await flip(page, 'Enable bandwidth limit', true);
  await main(page).locator('#pc-bw-down').fill('5');
  await press(
    page,
    main(page).locator('.pc-bw').getByRole('button', { name: 'Save', exact: true }),
    /Bandwidth limit saved/
  );
  expect(sent(), 'the device uses IPv6').toBeGreaterThan(0);
  const table = sh(DUT, 'nft list table inet flux');
  expect(table, 'its IPv6 address was noted').toMatch(/ip6_[0-9a-f]+ \{[\s\S]*?elements = \{[^}]*4809/);
  expect(table).toContain(dev.ip);
  await press(page, main(page).locator('.pc-bw').getByRole('button', { name: 'Remove', exact: true }), /limit removed/);
  expect(sh(DUT, 'nft list ruleset').toLowerCase()).not.toContain(dev.mac.toLowerCase());
  expect(sh(DUT, 'nft list ruleset')).not.toMatch(/dl_[0-9a-f]{12}|ip6_[0-9a-f]{12}/);
  proof('BW6', 'Remove leaves nothing in the live rules');
});

test('@mutate @parlab F3 Block internet for this computer in Devices: it is offline, the LAN goes on, Unblock lets it out', async ({
  page
}) => {
  test.setTimeout(600_000);
  const me = onLan();
  const mac = me.mac.toUpperCase();
  laptopBehindGateway(true);
  expect(await waitFor(() => laptopOnline(), 30_000), 'online through the Gateway before').toBe(true);
  const rules = () => sh(DUT, `uci show firewall | grep -ic "src_mac='${mac}'" || true`);
  const row = main(page)
    .locator('tr')
    .filter({ hasText: new RegExp(mac, 'i') });
  const drawer = page.getByRole('dialog', { name: 'Device details' });
  const open = async () => {
    await signIn(page, DUT, 'devices');
    await expect(row.first()).toBeVisible({ timeout: 60_000 });
    await row.first().locator('td').nth(1).click();
    await expect(drawer).toBeVisible();
  };
  await open();
  await drawer.getByRole('button', { name: 'Block Internet' }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /blocked/ })
      .first()
  ).toBeVisible({ timeout: 150_000 });
  expect(rules(), 'one rule for this device').toBe('1');
  expect(uciChanges(DUT)).toBe('');
  proof('F3', 'Block writes one rule for the device');
  expect(await waitFor(() => !laptopOnline(), 20_000), 'its internet').toBe(true);
  expect(trySh(PEER, `ping -c 2 -W 2 ${me.address} >/dev/null && echo ok`), 'its LAN').toBe('ok');
  proof('F3', 'its traffic to the internet stops, the LAN goes on');
  await page.reload();
  await open();
  await expect(drawer.getByRole('button', { name: 'Unblock Internet' })).toBeVisible({ timeout: 30_000 });
  proof('F3', 'a reload shows it as blocked');
  await drawer.getByRole('button', { name: 'Unblock Internet' }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /unblocked/ })
      .first()
  ).toBeVisible({ timeout: 150_000 });
  expect(await waitFor(() => laptopOnline(), 20_000), 'online again').toBe(true);
  expect(changedConfigs(before[DUT]!, configSnapshot(DUT)), 'settings as before').toEqual([]);
  proof('F3', 'Unblock lets it out and the settings are as before');
});
