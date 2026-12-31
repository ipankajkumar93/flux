// Local Network on the Gateway: LAN-06 a second DHCP server | LAN-07 lease times | LAN-08 Make static | LAN-10 other
// board layouts | LAN-11 Restart, Stop, Start of the uplink and a second network. R2 asks for addresses as a device on
// the cable (lib/dhcpAsk.ts). network and dhcp end as they began.
import { expect, test, type Page } from '@playwright/test';
import { changeReplies, changeReply } from './lib/changeReply';
import { askDhcp, askerMac } from './lib/dhcpAsk';
import { COLUMN, DUT, ON_AP, expectColumn } from './lib/dut';
import { joinLan } from './lib/lanDevice';
import { proof } from './lib/proof';
import { dnsmasqUp } from './lib/refused';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  dropLease,
  restoreConfigs,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { clickIfShown, keepChanges, openRoute, signIn, watchErrors } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';

const main = (page: Page) => page.locator('.main');
const gwOnly = () => test.skip(ON_AP, 'Gateway row');
let before: Record<string, string> = {};
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(() => {
  const left = restoreConfigs(DUT, before);
  if (left.length) console.log(`lan-rows: ${left.join(', ')} put back`);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  if (!ON_AP) expect(dnsmasqUp()).toBe('up');
});

const online = () => trySh(GW, 'ping -c2 -W3 1.1.1.1 >/dev/null 2>&1 && echo ok', 20_000) === 'ok';
const pool = (page: Page, end: 'From' | 'To') =>
  main(page).getByRole('textbox', { name: new RegExp(`DHCP pool ${end}`) });
async function applyKeep(page: Page) {
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 6000);
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing staged').toBe(true);
}

// ---- LAN-06: only the test device is served by the second server, nobody else in the house.
const ROGUE_MAC = '02:48:06:00:00:06';
const rogueOff = () => trySh(AP, 'kill $(cat /tmp/hil-rogue.pid) 2>/dev/null; rm -f /tmp/hil-rogue.*; true');
function rogueOn() {
  sh(
    AP,
    `dnsmasq -C /dev/null --port=0 --interface=br-lan --except-interface=lo --bind-interfaces --pid-file=/tmp/hil-rogue.pid --dhcp-leasefile=/tmp/hil-rogue.leases --dhcp-range=192.168.1.250,192.168.1.251,2m --dhcp-mac=set:hil,${ROGUE_MAC} --dhcp-ignore=tag:!hil --no-ping`
  );
  expect(trySh(AP, 'kill -0 $(cat /tmp/hil-rogue.pid) && echo runs'), 'the second server runs').toBe('runs');
}

test('@mutate @lanrows LAN-06 Two DHCP servers on the LAN: a device hears both', async () => {
  gwOnly();
  test.setTimeout(400_000);
  const dev = await joinLan(ROGUE_MAC);
  try {
    rogueOn();
    sh(
      AP,
      `nft -f - <<'EOF'
table netdev hil_dhcp {
  chain ingress {
    type filter hook ingress device "hilsta" priority 0;
    udp sport 67 ip saddr ${GW} counter
    udp sport 67 ip saddr ${AP} counter
  }
}
EOF`
    );
    for (let i = 0; i < 3; i++) askDhcp({ dev: 'hilsta', keep: true });
    sh(AP, 'sleep 4'); // the device takes the first offer; the other one may come later
    const seen = [...sh(AP, 'nft list table netdev hil_dhcp').matchAll(/counter packets (\d+)/g)].map((m) =>
      Number(m[1])
    );
    expect(seen, 'offers of R1 and of R2').toHaveLength(2);
    for (const n of seen) expect(n).toBeGreaterThan(0);
    proof('LAN-06', 'a second DHCP server on R2: both offers reach a device');
  } finally {
    trySh(AP, 'nft delete table netdev hil_dhcp 2>/dev/null; true');
    rogueOff();
    await dev.stop();
    dropLease(GW, ROGUE_MAC);
  }
});

test('@mutate @lanrows LAN-06 The page or Config Health names a second DHCP server', async ({ page }) => {
  gwOnly();
  test.setTimeout(300_000);
  // Here the second server answers everyone who asks from R1 itself, so any check of the router can hear it.
  const own = sh(GW, 'cat /sys/class/net/br-lan/address');
  try {
    sh(
      AP,
      `dnsmasq -C /dev/null --port=0 --interface=br-lan --except-interface=lo --bind-interfaces --pid-file=/tmp/hil-rogue.pid --dhcp-leasefile=/tmp/hil-rogue.leases --dhcp-range=192.168.1.250,192.168.1.251,2m --dhcp-mac=set:hil,${own} --dhcp-ignore=tag:!hil --no-ping`
    );
    expect(askDhcp({ via: GW })?.server, 'control: R1 can hear it').toBe(AP);
    await signIn(page, GW);
    const named = new RegExp(
      `DHCP server[^.]*${AP.replace(/\./g, '\\.')}|${AP.replace(/\./g, '\\.')}[^.]*DHCP server`,
      'i'
    );
    const look = async () => {
      await openRoute(page, 'config-health');
      const scan = main(page).getByRole('button', { name: /^Rescan/ });
      await scan.click();
      await expect(scan).toBeEnabled({ timeout: 90_000 });
      const health = await main(page).innerText();
      await openRoute(page, 'local-network');
      return `${health}\n${await main(page).innerText()}`;
    };
    expect(await look(), 'the second DHCP server is named').toMatch(named);
    proof('LAN-06', 'the page or Config Health names the second server');
    // The setting alone, the running server of R1 is not touched; afterEach puts the file back.
    const asks = () =>
      (JSON.parse(sh(GW, 'ubus call flux.monitor dhcp_servers', 30_000)) as { servers: { ip: string }[] }).servers;
    expect(asks().map((x) => x.ip)).toEqual([AP]);
    sh(GW, "uci set dhcp.lan.ignore='1'; uci commit dhcp");
    expect(asks(), 'a router that hands out no addresses').toEqual([]);
    proof('LAN-06', 'DHCP switched off on the Gateway: the other server is the right one and is not named');
    restoreConfigs(DUT, before);

    rogueOff();
    expect(await look()).not.toMatch(named);
    proof('LAN-06', 'the finding goes when it stops');
  } finally {
    rogueOff();
  }
});

// ---- LAN-07
test('@mutate @lanrows LAN-07 Each lease time is what a device gets; others are kept', async ({ page }) => {
  gwOnly();
  test.setTimeout(900_000);
  await signIn(page, GW);
  await openRoute(page, 'local-network');
  const times = main(page).getByRole('group', { name: 'Lease time' });
  for (const [label, sec] of [
    ['1h', 3600],
    ['24h', 86_400],
    ['7 days', 604_800],
    ['12h', 43_200]
  ] as const) {
    await times.getByRole('button', { name: label, exact: true }).click();
    await applyKeep(page);
    expect(await waitFor(() => askDhcp()?.leaseSec === sec, 30_000, 3000), `${label}: a device gets ${sec} s`).toBe(
      true
    );
  }
  proof('LAN-07', 'each of the offered times is what a device gets');

  for (const [value, sec] of [
    ['2m', 120],
    ['infinite', 0xffffffff]
  ] as const) {
    sh(GW, `uci set dhcp.lan.leasetime='${value}'; uci commit dhcp; /etc/init.d/dnsmasq reload`);
    await page.reload();
    await expect(main(page)).toContainText(new RegExp(`Current custom value:\\s*${value}`), { timeout: 30_000 });
    const to = Number(await pool(page, 'To').inputValue());
    await pool(page, 'To').fill(String(to - 1));
    await applyKeep(page);
    expect(uciGet(GW, 'dhcp.lan.leasetime'), 'kept while the pool changed').toBe(value);
    expect(askDhcp()?.leaseSec, `${value}: a device gets it`).toBe(sec);
  }
  proof(
    'LAN-07',
    '2 minutes and infinite, set outside Flux, are shown as they are and kept when something else is saved'
  );

  // A device that stays: it asks again after half of the two minutes.
  dropLease(GW, askerMac());
  sh(GW, "uci set dhcp.lan.leasetime='2m'; uci commit dhcp; /etc/init.d/dnsmasq restart; sleep 2");
  try {
    const log = sh(
      AP,
      `cat > /tmp/hil-renew.sh <<'EOF'
#!/bin/sh
[ "$1" = deconfig ] || echo "$1 $ip $(cut -d. -f1 /proc/uptime)" >> /tmp/hil-renew.log
# udhcpc renews from the address itself, so the device must really have it.
[ "$1" = bound ] && ip addr add "$ip/32" dev br-lan && echo "$ip" > /tmp/hil-renew.ip
exit 0
EOF
chmod +x /tmp/hil-renew.sh; rm -f /tmp/hil-renew.log
udhcpc -f -R -i br-lan -s /tmp/hil-renew.sh >/dev/null 2>&1 & p=$!; sleep 80; kill $p; sleep 1; cat /tmp/hil-renew.log`,
      110_000
    ).split('\n');
    const [first, second] = log.map((l) => l.split(' '));
    expect(first?.[0]).toBe('bound');
    expect(second?.[0], log.join(' | ')).toBe('renew');
    expect(second?.[1], 'the same address').toBe(first?.[1]);
    const after = Number(second?.[2]) - Number(first?.[2]);
    expect(after, `renewed after ${after} s`).toBeGreaterThanOrEqual(55);
    expect(after).toBeLessThanOrEqual(70);
    proof('LAN-07', 'a device renews at half time and keeps its address');
  } finally {
    trySh(
      AP,
      '[ -s /tmp/hil-renew.ip ] && ip addr del "$(cat /tmp/hil-renew.ip)/32" dev br-lan; rm -f /tmp/hil-renew.*; true'
    );
    dropLease(GW, askerMac());
  }

  sh(GW, "uci set dhcp.lan.leasetime='soon'; uci commit dhcp");
  await page.reload();
  const to = Number(await pool(page, 'To').inputValue());
  await pool(page, 'To').fill(String(to - 2));
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 3000);
  await expect(page.locator('.toast').filter({ hasText: 'Lease time looks like' }).first()).toBeVisible({
    timeout: 20_000
  });
  expect(uciChanges(GW)).toBe('');
  await expect(page.locator('[role="dialog"][aria-labelledby="ca-title"]')).toHaveCount(0);
  proof('LAN-07', 'nonsense set outside Flux is not applied again: refused with a message');
});

// ---- LAN-08
test('@mutate @lanrows LAN-08 Make static: right device, shown under Static IP, once only', async ({ page }) => {
  gwOnly();
  test.setTimeout(500_000);
  const MAC = '02:48:08:00:00:08';
  const wifi = mainWifiOf();
  const join = () => probeWifi(AP, 'phy0', wifi.ssid, wifi.key, 'psk', true, wifi.bssid, MAC);
  const sections = () =>
    sh(GW, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.mac='${MAC.toUpperCase()}'$/\\1/p"`)
      .split('\n')
      .filter(Boolean);
  try {
    const first = join();
    expect(first.lease, first.detail).toMatch(/^192\.168\.1\./);
    await signIn(page, GW);
    await openRoute(page, 'local-network');
    await main(page)
      .getByRole('tab', { name: /^Active Leases/ })
      .click();
    const row = main(page)
      .locator('.tbl-desktop tbody tr')
      .filter({ hasText: new RegExp(MAC, 'i') });
    await expect(row).toContainText(first.lease, { timeout: 30_000 });
    await row.getByRole('button', { name: 'Make static' }).click();
    const saved = page.locator('.toast').filter({ hasText: `Fixed IP ${first.lease} saved` });
    await expect(saved.first()).toBeVisible({ timeout: 90_000 });
    expect(sections(), 'one reservation').toHaveLength(1);
    expect(uciGet(GW, `dhcp.${sections()[0]}.ip`)).toBe(first.lease);
    proof('LAN-08', 'Make static writes MAC and address of that device');

    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
    const again = row.getByRole('button', { name: 'Make static' });
    if (await again.count()) {
      await again.click();
      await expect(page.locator('.toast').first(), 'an answer to the second press').toBeVisible({ timeout: 60_000 });
      expect(await waitFor(() => uciChanges(GW) === '', 30_000)).toBe(true);
    }
    expect(sections(), 'still one reservation').toHaveLength(1);
    proof('LAN-08', 'a second press adds no second entry');

    await main(page).getByRole('button', { name: 'Static devices', exact: true }).click();
    await expect(page).toHaveURL(/#devices\/static-ip/);
    await expect(main(page)).toContainText(new RegExp(MAC, 'i'), { timeout: 30_000 });
    await expect(main(page)).toContainText(first.lease);
    proof('LAN-08', 'Static devices opens Devices on Static IP with the new entry');

    // The address goes to another device meanwhile unless it is really reserved: a new one must not get it.
    dropLease(GW, MAC);
    sh(GW, '/etc/init.d/dnsmasq restart; sleep 2');
    expect(askDhcp()?.ip, 'another device').not.toBe(first.lease);
    const second = join();
    expect(second.lease, second.detail).toBe(first.lease);
    proof('LAN-08', 'the device gets this address after it asks again');
  } finally {
    cleanupProbe(AP);
    dropLease(GW, MAC);
  }
});
function mainWifiOf() {
  const sec = sh(GW, `uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.network='lan'$/\\1/p"`)
    .split('\n')
    .find((s) => uciGet(GW, `wireless.${s}.device`) === 'radio0')!;
  return {
    ssid: uciGet(GW, `wireless.${sec}.ssid`),
    key: uciGet(GW, `wireless.${sec}.key`),
    bssid: sh(GW, 'cat /sys/class/net/phy0-ap0/address')
  };
}

// ---- LAN-10: layouts the lab routers do not have, made in the answers on their way to the page.
type Sections = Record<string, Record<string, unknown>>;
const networkWith = (change: (v: Sections) => void) => (args: Record<string, unknown>, data: unknown) => {
  const d = structuredClone(data) as { values?: Sections };
  if (args.config === 'network' && !args.section && d.values) change(d.values);
  return d;
};

test('@lanrows LAN-10 LAN on a plain port, a bridge without ports, no switch: the pages open', async ({ page }) => {
  test.skip(COLUMN === 'adopted', 'Gateway and Monitored AP');
  test.setTimeout(300_000);
  const bridgeOf = (v: Sections) =>
    Object.entries(v).find(([, s]) => s['.type'] === 'device' && s.name === 'br-lan')![0];
  const layouts: [string, (v: Sections) => void][] = [
    ['a plain port', (v) => ((v.lan!.device = 'eth0'), delete v[bridgeOf(v)])],
    ['a bridge without ports', (v) => delete v[bridgeOf(v)]!.ports]
  ];
  await signIn(page, DUT);
  for (const [what, change] of layouts) {
    const errors = watchErrors(page);
    const n = await changeReply(page, 'uci', 'get', networkWith(change));
    await page.reload();
    for (const tab of ['ip-dhcp', 'interfaces', 'ports-routes']) {
      await openRoute(page, `local-network/${tab}`);
      await expect(main(page).locator('[role="alert"]'), `${what}, ${tab}`).toHaveCount(0);
    }
    await expect(main(page).getByRole('heading', { name: 'Static Routes' })).toBeVisible();
    await expect(main(page)).not.toContainText('Could not read');
    expect(n(), 'the layout reached the page').toBeGreaterThan(0);
    expect(errors, what).toEqual([]);
    await page.unrouteAll({ behavior: 'wait' });
  }
  proof('LAN-10', 'lan on a plain port and a bridge without ports: the page opens without an error');

  const noSwitch = (_a: unknown, data: unknown) => {
    const d = structuredClone(data) as { switch?: unknown; network?: { lan?: Record<string, unknown> } };
    delete d.switch;
    if (d.network?.lan) d.network.lan = { device: 'eth0', protocol: 'static' };
    return d;
  };
  const [board] = await changeReplies(page, [
    ['luci-rpc', 'getBoardJSON', noSwitch],
    ['uci', 'get', networkWith(layouts[0]![1])]
  ]);
  await page.reload();
  await openRoute(page, 'local-network/ports-routes');
  await expect(main(page)).toContainText('This router has no configurable switch ports', { timeout: 30_000 });
  await expect(main(page).locator('.pm-table')).toHaveCount(0);
  expect(board!()).toBeGreaterThan(0);
  proof('LAN-10', 'no switch: the page says that there is nothing to configure');
  expect(changedConfigs(before, configSnapshot(DUT))).toEqual([]);
});

// ---- LAN-11 (the WireGuard server: s0-vpn-lan)
const st = (i: string) =>
  JSON.parse(sh(GW, `ubus call network.interface.${i} status`)) as { up: boolean; uptime?: number };
const row = (page: Page, name: string) =>
  main(page)
    .locator('.tbl-desktop tbody tr')
    .filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
async function press(page: Page, name: string, what: 'Restart' | 'Stop' | 'Start') {
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await row(page, name).getByRole('button', { name: what, exact: true }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: `Interface "${name}" updated` })
      .first()
  ).toBeVisible({ timeout: 30_000 });
}
const shows = (page: Page, name: string, up: boolean) =>
  expect(row(page, name).locator('.statechip'), `${name} on the page`).toHaveText(up ? 'Up' : 'Down', {
    timeout: 60_000
  });

test('@mutate @lanrows LAN-11 Restart, Stop and Start: the page shows what netifd says', async ({ page }) => {
  gwOnly();
  test.setTimeout(600_000);
  sh(
    GW,
    `uci batch <<'EOF'
set network.hil_brg=device
set network.hil_brg.name='br-hilg'
set network.hil_brg.type='bridge'
set network.hil_brg.bridge_empty='1'
set network.hilguest=interface
set network.hilguest.proto='static'
set network.hilguest.device='br-hilg'
set network.hilguest.ipaddr='192.168.248.1/24'
commit network
EOF
ubus call network reload`
  );
  expect(await waitFor(() => st('hilguest').up, 30_000), 'the second network is up').toBe(true);
  const start = configSnapshot(GW);
  try {
    await signIn(page, GW);
    await openRoute(page, 'local-network/interfaces');
    for (const name of ['hilguest', 'wwan']) {
      await expect.poll(() => (st(name).uptime ?? 0) > 5, { timeout: 30_000 }).toBe(true);
      const up0 = st(name).uptime ?? 0;
      await press(page, name, 'Restart');
      expect(await waitFor(() => st(name).up && (st(name).uptime ?? 1e9) < up0, 90_000), `${name} started again`).toBe(
        true
      );
      await shows(page, name, true);
      if (name === 'wwan') expect(st('hilguest').up, 'the stopped one stays stopped').toBe(false);
      await press(page, name, 'Stop');
      expect(await waitFor(() => !st(name).up, 30_000)).toBe(true);
      await shows(page, name, false);
      if (name === 'wwan') {
        expect(online(), 'offline while stopped').toBe(false);
        await press(page, name, 'Start');
        expect(await waitFor(() => st(name).up && online(), 90_000), 'online again').toBe(true);
        await shows(page, name, true);
        proof('LAN-11', "Restart, Stop and Start of the internet uplink: the state on the page is netifd's after each");
      }
    }
    expect(st('hilguest').up).toBe(false);
    proof('LAN-11', 'a stopped interface stays stopped while others are changed');
    await press(page, 'hilguest', 'Start');
    expect(await waitFor(() => st('hilguest').up, 30_000)).toBe(true);
    await shows(page, 'hilguest', true);

    const lanUp = st('lan').uptime ?? 0;
    await row(page, 'lan').getByRole('button', { name: 'Restart', exact: true }).click();
    await expect(page.locator('.toast').filter({ hasText: /lan/ }).first()).toBeVisible();
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
    await row(page, 'lan').getByRole('button', { name: 'Stop', exact: true }).click();
    const ask = page.getByRole('dialog', { name: "Stop 'lan' interface?" });
    await expect(ask).toBeVisible();
    await ask.getByRole('button', { name: 'Cancel' }).click();
    expect(st('lan').up && (st('lan').uptime ?? 0) >= lanUp, 'lan never stopped').toBe(true);
    proof('LAN-11', 'lan: Restart is refused, Stop asks first');
    expect(changedConfigs(start, configSnapshot(GW))).toEqual([]);
    expect(uciChanges(GW)).toBe('');
    proof('LAN-11', 'nothing is written');
  } finally {
    if (!st('wwan').up) sh(GW, 'ifup wwan');
    expect(await waitFor(online, 90_000), 'R1 online at the end').toBe(true);
  }
});
