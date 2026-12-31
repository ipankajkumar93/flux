// IPv6 for a real device on Wi-Fi: main, guest and IoT network, at the Gateway and at the Adopted AP, also while it moves
// (IP6-07, IP6-08, GUEST-16, IOT-09). The device is this computer's own Wi-Fi, which leaves the owner's network for a
// few minutes; R2 is the provider with IPv6 (lib/isp6.ts). Rules and sizes of ranges: s0-guest-ip6, s0-ipv6-more.
import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { putBoth, takeBoth, type Both } from './lib/both';
import { ON_AP, apBssidOf, expectColumn } from './lib/dut';
import { dropClients, joinClient } from './lib/guests';
import { OTHER, SITE, SITE_PORT, WIDE, connect6, inside, isp6Stop, lanPrefix } from './lib/isp6';
import { LINE, closeLine, letIn, openLine, resetLine, wayHome } from './lib/ispLine';
import {
  address,
  answers,
  anyAccessPoint,
  bssid,
  goHome,
  leaveHome,
  ownMac,
  walkBothWays,
  wifiDevice
} from './lib/laptopWifi';
import { needMode } from './lib/manage';
import { card6, end6, farewells, inRange, range6, setSwitch6, waitRange } from './lib/net6';
import { markLog } from './lib/logMark';
import { makeNet, onAirAt, type Kind } from './lib/ownNet';
import { proofBoth } from './lib/proof';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  dropLease,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { steering } from './lib/steering';
import { keepChanges, signIn } from './lib/ui';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let start: Both | undefined;
let before: Both | undefined;
/** Rules of this file on both routers: replies of the IPv6 site go back over the line, and this computer keeps IPv4. */
const PRIO = 177;

test.beforeAll(async () => {
  test.setTimeout(600_000);
  expectColumn();
  needMode('adopt');
  for (const ip of [GW, AP]) expect(uciChanges(ip), 'start clean').toBe('');
  for (const n of ['guest', 'iot']) expect(uciGet(GW, `network.${n}`), `no ${n} network yet`).toBe('');
  start = takeBoth();
  // This computer stays at the access point it is told to join. The roaming service would send it to the better one and
  // refuse it here (status 17). In memory only: a restart of the service at the end brings its settings back.
  steering(false);
  await openLine();
  before = takeBoth();
});
test.afterEach(async () => {
  test.setTimeout(900_000);
  await goHome();
  end6();
  for (const ip of [GW, AP]) dropClients(ip);
  trySh(
    GW,
    `while ip rule del prio ${PRIO} 2>/dev/null; do :; done; nft delete table inet hil6w 2>/dev/null; nft delete table netdev hil6lane 2>/dev/null; true`
  );
  trySh(
    AP,
    `nft delete table inet hil6w 2>/dev/null; nft delete table netdev hil6lane 2>/dev/null; while ip -6 rule del prio ${PRIO} 2>/dev/null; do :; done; ip -6 route flush table ${PRIO} 2>/dev/null; true`
  );
  if (before) putBoth(before);
  await resetLine();
  isp6Stop();
});
test.afterAll(async () => {
  test.setTimeout(900_000);
  steering(true);
  await closeLine();
  sh(GW, '/etc/init.d/odhcpd restart; ifup wan6; true', 60_000);
  for (const ip of [GW, AP]) expect(changedConfigs(start![ip]!, configSnapshot(ip)), ip).toEqual([]);
});

const tryRun = (cmd: string, args: string[]): string => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};
/** IPv6 addresses this computer may use on the Wi-Fi now, link-local ones left out. */
const mine6 = (): string[] =>
  (
    JSON.parse(tryRun('ip', ['-j', '-6', 'addr', 'show', 'dev', wifiDevice(), 'scope', 'global']) || '[]') as {
      addr_info?: { local?: string; deprecated?: boolean; tentative?: boolean; preferred_life_time?: number }[];
    }[]
  )
    .flatMap((d) => d.addr_info ?? [])
    .filter((a) => a.local && !a.deprecated && !a.tentative && a.preferred_life_time !== 0)
    .map((a) => a.local!);
/** The routers that announce themselves as the way to the IPv6 internet on the Wi-Fi. */
const routers6 = (): string[] => [
  ...new Set(
    [...tryRun('ip', ['-6', 'route', 'show', 'default', 'dev', wifiDevice()]).matchAll(/via (\S+)/g)].map((m) => m[1]!)
  )
];
const linkLocal = (ip: string, dev: string): string =>
  sh(ip, `ip -6 -o addr show dev ${dev} scope link | awk '{print $4}' | cut -d/ -f1 | head -1`);
/** This computer opens the IPv6-only site over its Wi-Fi. */
const site6 = (): boolean =>
  tryRun('curl', ['-6', '-s', '-m', '8', '--interface', wifiDevice(), `http://[${SITE}]:${SITE_PORT}/`]) ===
  'hil-only6';
/** Seconds until this computer knows that it does not reach the site over IPv6; 99 when it does reach it. */
const fails6 = (): number => {
  const t0 = Date.now();
  return site6() ? 99 : (Date.now() - t0) / 1000;
};
const pings6 = (to: string): boolean => tryRun('ping', ['-6', '-c', '3', '-W', '2', '-I', wifiDevice(), to]) !== '';
/** The site opens, or the log says how far the packets came. */
async function opens6(what: string, ms = 30_000): Promise<void> {
  const open = () => {
    letIn();
    return site6();
  };
  if (await waitFor(open, ms)) return;
  const own = mine6().find((a) => a.startsWith('2001:')) ?? '::1';
  for (const ip of [GW, AP])
    sh(
      ip,
      `nft delete table inet hil6w 2>/dev/null; nft add table inet hil6w; for h in prerouting postrouting; do nft "add chain inet hil6w $h { type filter hook $h priority -310; }"; done
for d in ${ip === GW ? `br-lan br-guest br-iot ${LINE}` : 'hilisp'}; do for w in saddr daddr; do nft "add rule inet hil6w prerouting iifname $d ip6 $w ${own} counter"; nft "add rule inet hil6w postrouting oifname $d ip6 $w ${own} counter"; done; done`
    );
  const last = tryRun('curl', ['-6', '-sv', '-m', '6', '--interface', wifiDevice(), `http://[${SITE}]:${SITE_PORT}/`]);
  const seen = (ip: string) =>
    sh(
      ip,
      'nft list table inet hil6w | sed -n \'s/.*\\(iif\\|oif\\)name "\\([^"]*\\)" ip6 \\([sd]\\)addr.*packets \\([0-9]*\\).*/\\1 \\2 \\3:\\4/p\''
    ).replace(/\n/g, ', ');
  console.log(`${what}: ${own} -> ${SITE}: "${last}"
R1 ${seen(GW)}
R2 ${seen(AP)}
R1 way back: ${trySh(GW, `ip -6 route get ${own} from ${SITE} iif ${LINE} 2>&1 | head -1`)}
R2 way back: ${trySh(AP, `ip -6 rule; ip -6 route get ${own} from ${SITE} 2>&1 | head -1`)}
here: ${tryRun('ip', ['-6', 'route', 'show'])}
here: ${tryRun('ip', ['-6', 'route', 'get', SITE])}
here: ${tryRun('ip', ['-6', 'route', 'get', SITE, 'oif', wifiDevice()])}`);
  expect(false, what).toBe(true);
}
const globals = (ip: string, dev: string): string[] =>
  sh(ip, `ip -6 -o addr show dev ${dev} scope global | awk '{print $4}' | cut -d/ -f1; true`)
    .split('\n')
    .filter(Boolean);

/** Frames of this computer in the lanes to the access point (devices br-lan.<number>), read when it gets no address. */
const wifiMac = (): string => {
  const link = execFileSync(
    'sh',
    ['-c', 'ip link show dev "$(ls -d /sys/class/net/*/wireless | head -1 | cut -d/ -f5)"'],
    {
      encoding: 'utf8'
    }
  );
  return (/permaddr (\S+)/.exec(link) ?? /link\/ether (\S+)/.exec(link))![1]!.toLowerCase();
};
function countLanes(): void {
  const mac = wifiMac();
  for (const ip of [GW, AP])
    sh(
      ip,
      `nft delete table netdev hil6lane 2>/dev/null; nft add table netdev hil6lane; n=0
for d in lan1 lan2 $(cd /sys/class/net; ls -d br-lan.1* phy0-ap1 2>/dev/null); do n=$((n+1)); for h in ingress egress; do
nft "add chain netdev hil6lane $h$n { type filter hook $h device \\"$d\\" priority -500; }"; for w in saddr daddr; do nft "add rule netdev hil6lane $h$n ether $w ${mac} counter comment \\"$d-$h-$w\\""; done; done; done`
    );
}
const lanes = (ip: string): string =>
  sh(
    ip,
    `nft list table netdev hil6lane | sed -n 's/.*packets \\([0-9]*\\) .*comment "\\(.*\\)"/\\2:\\1/p'; brctl showmacs br-lan | grep -i ${wifiMac()}; true`
  ).replace(/\s+/g, ' ');

/** Joins this network at one access point; afterwards this computer has internet over IPv4 unless the network has none. */
async function join(net: { ssid: string; key: string }, at: string): Promise<void> {
  steering(false); // a new network makes the service read its settings again
  const mark = markLog(GW);
  countLanes();
  try {
    await leaveHome('2.4 GHz', 25, { ...net, bssid: at }, true);
  } catch (e) {
    console.log(`${wifiMac()} joined ${at} (${bssid() || 'left again'}), address "${address()}"
R1 ${lanes(GW)}
R2 ${lanes(AP)}
R1 log:\n${trySh(GW, `logread | sed -n '/${mark}/,$p' | grep -E 'DHCP|${wifiMac()}|dnsmasq|netifd|flux' | tail -40`)}`);
    throw e;
  }
  expect(bssid()).toBe(at.toLowerCase());
  sh(
    GW,
    `while ip rule del prio ${PRIO} 2>/dev/null; do :; done; ip rule add from ${address()} lookup 178 prio ${PRIO}`
  );
}
/** What the site sends goes back over the line: R2 is in the main network too and would take the short way. */
function repliesOverTheLine(): void {
  const via = linkLocal(GW, LINE);
  sh(
    AP,
    `ip -6 route replace default via ${via} dev hilisp table ${PRIO}; ip -6 rule add from ${SITE} lookup ${PRIO} prio ${PRIO}`
  );
}
const devOf = (ip: string, mac: string) =>
  sh(ip, `grep -il '^${mac}$' /sys/class/net/phy*/address | cut -d/ -f5`).split('\n')[0]!;
/** To the other router and back over IPv6: the addresses it had stay (it may make one more), the pause is short. */
async function walkKeeping(at: Record<string, string>, ours: (a: string) => boolean): Promise<void> {
  letIn();
  const own = mine6().filter(ours);
  const reached = await walkBothWays(at, SITE, (w) => w.pause < 2 && own.every((a) => mine6().includes(a)));
  expect(reached, `both ways with ${own.join(' ')} and a pause below 2 s`).toEqual([GW, AP].sort());
}
/** Asks a TCP port of this device from the IPv6 internet: what arrives at the Gateway, and what it lets through. */
function fromOutside(to: string, out: string): { arrived: number; through: number } {
  sh(
    GW,
    `nft delete table inet hil6w 2>/dev/null; nft -f - <<'E'
table inet hil6w {
  chain i { type filter hook prerouting priority -300; iifname "${LINE}" ip6 daddr ${to} tcp dport 8099 counter; }
  chain o { type filter hook postrouting priority -300; oifname "${out}" ip6 daddr ${to} tcp dport 8099 counter; }
}
E`
  );
  sh(AP, `curl -6 -s -m 4 -o /dev/null --interface ${SITE} 'http://[${to}]:8099/'; true`, 20_000);
  const [i = 0, o = 0] = [...sh(GW, 'nft list table inet hil6w').matchAll(/packets (\d+)/g)].map((m) => Number(m[1]));
  return { arrived: i, through: o };
}

test('@mutate @ip6wifi IP6-07 Main Wi-Fi: IPv6 at the Gateway, at the access point and while moving', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await connect6(WIDE);
  repliesOverTheLine();
  expect(await waitFor(() => lanPrefix() !== '', 60_000)).toBe(true);
  const lan = lanPrefix();
  const net = { ssid: uciGet(GW, 'wireless.default_radio0.ssid'), key: uciGet(GW, 'wireless.default_radio0.key') };
  const at = { [GW]: apBssidOf(GW, net.ssid).toLowerCase(), [AP]: apBssidOf(AP, net.ssid).toLowerCase() };
  const gateway = linkLocal(GW, 'br-lan');
  await page.goto('about:blank');
  try {
    await join(net, at[GW]!);
    expect(await waitFor(() => mine6().some((a) => inRange(a, lan)), 60_000), mine6().join(' ')).toBe(true);
    await opens6('opens the IPv6-only site');
    const outside = fromOutside(
      mine6().find((a) => inRange(a, lan))!,
      'br-lan'
    );
    expect(outside.arrived, 'the question from outside reaches the router').toBeGreaterThan(0);
    expect(outside.through, 'and stops there').toBe(0);
    proofBoth(
      'IP6-07',
      'at the Gateway: a device on the main Wi-Fi has an address of the provider and opens an IPv6-only site; nobody outside reaches it'
    );

    await anyAccessPoint();
    await opens6('the site opens after joining again');
    await walkKeeping(at, (a) => inRange(a, lan));
    proofBoth('IP6-07', 'it walks to the access point and back: the same IPv6 addresses, a pause below 2 seconds');

    await join(net, at[AP]!);
    expect(await waitFor(() => mine6().some((a) => inRange(a, lan)), 60_000), mine6().join(' ')).toBe(true);
    await opens6('opens the site at the access point');
    expect(routers6(), 'only the Gateway announces itself').toEqual([gateway]);
    proofBoth(
      'IP6-07',
      'joined at the access point: the same range, the site opens, and only the Gateway announces itself as router'
    );
  } finally {
    const me = wifiDevice() ? ownMac() : '';
    await goHome();
    if (me) dropLease(GW, me);
  }
});

test('@mutate @ip6wifi GUEST-16 Guest Wi-Fi: IPv6 at both routers, as separate as over IPv4', async ({ page }) => {
  test.setTimeout(1_500_000);
  await connect6(WIDE);
  repliesOverTheLine();
  await signIn(page, GW);
  await signInToAp(page);
  const net = await makeNet(page, 'guest');
  const range = await waitRange('guest', 'public');
  // The Gateway's own private range for guests comes with it: never one of another network.
  const own6 = await waitRange('guest', 'private');
  const ofGuest = (a: string) => inRange(a, range) || inRange(a, own6);
  const lan = lanPrefix();
  const at = { [GW]: apBssidOf(GW, net.ssid).toLowerCase(), [AP]: (await onAirAt(AP, net)).toLowerCase() };
  expect(at[AP], 'on the air at the access point').not.toBe('');
  const gateway = linkLocal(GW, 'br-guest');
  try {
    for (const router of [GW, AP]) {
      await join(net, at[router]!);
      expect(
        await waitFor(() => mine6().some((a) => inRange(a, range)) && mine6().every(ofGuest), 60_000),
        `only guest addresses: ${mine6().join(' ')}`
      ).toBe(true);
      await opens6(`a guest at ${router} opens the IPv6-only site`);
      expect(routers6()).toEqual([gateway]);
      // Nothing of the house: the Gateway in both networks, by its global and its link-local address, and the access point.
      for (const to of [...globals(GW, 'br-lan'), ...globals(GW, 'br-guest'), ...globals(AP, 'br-lan'), gateway])
        expect(pings6(to), `a guest at ${router} to ${to}`).toBe(false);
      for (const port of [22, 80, 443])
        expect(
          tryRun('curl', [
            '-6',
            '-s',
            '-k',
            '-m',
            '3',
            '-o',
            '/dev/null',
            '-w',
            '%{time_connect}',
            '--interface',
            wifiDevice(),
            `telnet://[${gateway}]:${port}`
          ]).replace(/^0\.0+$/, ''),
          `port ${port} of the Gateway for a guest at ${router}`
        ).toBe('');
      const outside = fromOutside(
        mine6().find((a) => inRange(a, range))!,
        'br-guest'
      );
      expect(outside.arrived).toBeGreaterThan(0);
      expect(outside.through, 'nobody from outside').toBe(0);
    }
    expect(lanPrefix(), 'the main network keeps its range').toBe(lan);
    proofBoth(
      'GUEST-16',
      'a guest at the Gateway and one at the access point have an address of the guest range and open an IPv6-only site'
    );
    proofBoth(
      'GUEST-16',
      'at both they reach neither a router nor the main network over IPv6, and nobody outside reaches them'
    );

    // The other guest: the access point's own radio, joined at the Gateway. The Gateway hears both, they not each other.
    const other = joinClient(AP, 0, 'phy0', at[GW]!, net.ssid, net.key, net.ip.replace(/\.\d+$/, ''));
    const his = linkLocal(AP, other.dev);
    letIn(); // its own firewall would refuse the question, and the check below would prove nothing
    const me = /inet6 (fe80\S+)\//.exec(
      tryRun('ip', ['-6', '-o', 'addr', 'show', 'dev', wifiDevice(), 'scope', 'link'])
    )![1]!;
    for (const a of [his, me])
      expect(
        sh(GW, `ping -6 -c 2 -W 2 -I br-guest ${a} >/dev/null && echo ok || echo no`),
        `the Gateway reaches ${a}`
      ).toBe('ok');
    expect(pings6(his), 'the other guest does not answer').toBe(false);
    const all = tryRun('ping', ['-6', '-c', '3', '-W', '2', '-I', wifiDevice(), 'ff02::1']);
    expect(all.includes(his), 'nor to a question to everybody').toBe(false);
    proofBoth('GUEST-16', 'two guests at different routers do not reach each other over IPv6');
    dropClients(AP);

    await join(net, at[GW]!);
    await opens6('the site opens again', 60_000);
    await anyAccessPoint();
    await opens6('the site opens after joining again');
    await walkKeeping(at, ofGuest);
    proofBoth('GUEST-16', 'a guest walks to the access point: the same IPv6 address, a pause below 2 seconds');
  } finally {
    const me = wifiDevice() ? ownMac() : '';
    await goHome();
    if (me) dropLease(GW, me);
  }
});

test('@mutate @ip6wifi IOT-09 IoT Wi-Fi: private IPv6 at both routers, internet only when allowed, off', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await connect6(WIDE);
  repliesOverTheLine();
  await signIn(page, GW);
  await signInToAp(page);
  const net = await makeNet(page, 'iot');
  const hidden = await waitRange('iot', 'private');
  const at = { [GW]: apBssidOf(GW, net.ssid).toLowerCase(), [AP]: (await onAirAt(AP, net)).toLowerCase() };
  expect(at[AP], 'on the air at the access point').not.toBe('');
  const pick = async (name: string) => {
    await card6(page).getByRole('button', { name, exact: true }).click();
    await keepChanges(page, 120_000);
  };
  try {
    for (const router of [GW, AP]) {
      await join(net, at[router]!);
      expect(
        await waitFor(() => mine6().length > 0 && mine6().every((a) => inRange(a, hidden)), 60_000),
        mine6().join(' ')
      ).toBe(true);
      expect(site6(), `no IPv6 internet at ${router}`).toBe(false);
      for (const to of [...globals(GW, 'br-lan'), ...globals(GW, 'br-iot'), linkLocal(GW, 'br-iot')])
        expect(pings6(to), `an IoT device at ${router} to ${to}`).toBe(false);
    }
    proofBoth(
      'IOT-09',
      'at both routers a device gets private addresses only, no IPv6 internet and no way to a router or the main network'
    );
    // Still at the access point.
    await pick('With internet');
    const range = await waitRange('iot', 'public');
    expect(await waitFor(() => mine6().some((a) => inRange(a, range)), 90_000)).toBe(true);
    await opens6('the site opens');
    for (const to of globals(GW, 'br-lan')) expect(pings6(to), to).toBe(false);
    proofBoth('IOT-09', 'With internet: a device at the access point opens the site, still not the main network');
    // The Gateway says it once, to everybody (lifetime 0): counted where it leaves, reaches the access point and goes on the air.
    const lane = `br-lan.${uciGet(GW, 'network.flux_share_iot.vid')}`;
    const air = devOf(AP, at[AP]!);
    sh(
      AP,
      `nft delete table netdev hil6lane 2>/dev/null; nft add table netdev hil6lane
for x in "ingress ${lane}" "egress ${air}"; do set -- $x; nft "add chain netdev hil6lane $1 { type filter hook $1 device \\"$2\\" priority -500; }"; nft "add rule netdev hil6lane $1 icmpv6 type nd-router-advert @th,48,16 0 counter"; done`
    );
    const left = await farewells('iot', () => pick('Off'));
    // The address itself may stay until it runs out: without a way nothing uses it.
    const gone = await waitFor(() => routers6().length === 0, 90_000);
    const seen = [...sh(AP, 'nft list table netdev hil6lane').matchAll(/packets (\d+)/g)]
      .map((m) => m[1])
      .join(' and ');
    console.log(
      `IOT-09 off: told ${left} times by the Gateway, at the access point (in and on the air) ${seen}; way out gone: ${gone}; still on ${bssid()}`
    );
    // The message is sent once and nobody confirms it: this computer may have missed it and still have its way.
    await waitFor(() => fails6() < 2, 30_000);
    const [first, second] = [fails6(), fails6()];
    console.log(`IOT-09 off: IPv6 to the site ends after ${first} and ${second} s`);
    expect(Math.max(first, second), 'refused at once, nothing hangs').toBeLessThan(2);
    expect(await waitFor(() => answers('1.1.1.1'), 60_000), 'online over IPv4').toBe(true);
    proofBoth(
      'IOT-09',
      'Off: a device at the access point is refused over IPv6 at once and goes on over IPv4, also when it missed the message that there is no way out'
    );
  } finally {
    const me = wifiDevice() ? ownMac() : '';
    await goHome();
    if (me) dropLease(GW, me);
  }
});

test('@mutate @ip6wifi IP6-08 Main, guest and IoT together: own ranges, a restart, a new range, one switched off', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await connect6(WIDE);
  expect(await waitFor(() => lanPrefix() !== '', 60_000)).toBe(true);
  const lan = lanPrefix();
  await signIn(page, GW);
  await makeNet(page, 'iot');
  await card6(page).getByRole('button', { name: 'With internet', exact: true }).click();
  await keepChanges(page, 120_000);
  await makeNet(page, 'guest');
  const kinds: Kind[] = ['guest', 'iot'];
  const now = () => [lanPrefix(), ...kinds.map((k) => range6(k, 'public'))];
  const full = (inNet = WIDE) => now().every((r) => r !== '' && inside(inNet, r)) && new Set(now()).size === 3;
  expect(await waitFor(() => full(), 90_000), now().join(' ')).toBe(true);
  expect(lanPrefix(), 'the main network keeps its range').toBe(lan);
  const bridges = ['br-lan', 'br-guest', 'br-iot'];
  // One that only runs out (the provider of the test before) is not in use any more.
  const inUse = (b: string) =>
    sh(GW, `ip -6 -o addr show dev ${b} scope global | grep -v deprecated | awk '{print $4}' | cut -d/ -f1; true`)
      .split('\n')
      .filter(Boolean);
  const used = () =>
    bridges.map((b, i) =>
      inUse(b)
        .filter((a) => a.startsWith('2001:'))
        .every((a) => inRange(a, now()[i]!))
    );
  expect(
    used(),
    `each network has addresses of its own range only: ${now().join(' ')} | ${bridges.map((b) => inUse(b).join(' ')).join(' | ')}`
  ).toEqual([true, true, true]);
  proofBoth('IP6-08', 'main, guest and IoT network each have a range of their own out of the one of the provider');

  const ranges = now();
  trySh(GW, '(sleep 1; /etc/init.d/network restart) >/dev/null 2>&1 &');
  await page.waitForTimeout(20_000);
  // The test's cable is a VLAN device on br-lan and goes with it: plugged in again, as a real one would still be there.
  const plug = `[ -e /sys/class/net/br-lan ] && { [ -e /sys/class/net/${LINE} ] || ip link add link br-lan name ${LINE} type vlan id 900; ip link set ${LINE} up; } && echo ok`;
  expect(await waitFor(() => trySh(GW, plug) === 'ok', 120_000, 3000), 'the line is back').toBe(true);
  wayHome();
  expect(
    await waitFor(() => (trySh(GW, 'echo ok') ?? '') === 'ok' && full(), 240_000, 5000),
    `after the restart: ${now().join(' ')}`
  ).toBe(true);
  // Which part of its own range this router gets is up to the provider; the places inside it are Flux's.
  const places = (r: string[]) => r.map((a) => parseInt(a.split(':')[3]!, 16) - parseInt(r[0]!.split(':')[3]!, 16));
  expect(places(now()), `the same places as before: ${ranges.join(' ')} | ${now().join(' ')}`).toEqual(places(ranges));
  proofBoth(
    'IP6-08',
    'after a restart of the network service all three are back, each at the same place in the range of the provider'
  );

  // The line of the provider is a device made by the test: the restart may have taken it out of the firewall.
  await connect6(OTHER);
  expect(await waitFor(() => full(OTHER), 120_000), now().join(' ')).toBe(true);
  expect(await waitFor(() => bridges.every((b) => globals(GW, b).some((a) => inside(OTHER, a))), 60_000)).toBe(true);
  proofBoth('IP6-08', 'another range of the provider: all three move to it');

  await signIn(page, GW, 'guest-wi-fi');
  const [main, , iot] = now();
  await setSwitch6(page, false);
  expect(await waitFor(() => range6('guest', 'public') === '', 60_000)).toBe(true);
  expect([lanPrefix(), range6('iot', 'public')], 'the others keep theirs').toEqual([main, iot]);
  proofBoth('IP6-08', 'IPv6 off for guests changes nothing for the main and the IoT network');
});
