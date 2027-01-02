// IPv6 on the Gateway with a provider on R2 (lib/isp6.ts); this computer is the device on the LAN. IP6-01 prefix |
// IP6-02 small lines | IP6-03 the firewall | IP6-04 a new prefix | IP6-06 Pause, Block and schedule.
import { createServer, type Server } from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { addRule } from './lib/fwRules';
import { closeLine, openLine, resetLine } from './lib/ispLine';
import {
  NO_PREFIX,
  ONE_64,
  OTHER,
  SITE,
  SITE_NAME,
  WIDE,
  askFrom6,
  connect6,
  inside,
  isp6Stop,
  laptopWay,
  lanPrefix,
  myAddresses,
  openSite,
  sourceNow,
  status6
} from './lib/isp6';
import { onLan, run } from './lib/laptop';
import { proof } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, sh, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { chooseTime, clock } from './lib/clock';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
let start: Record<string, string> = {};
let cron = '';
test.beforeAll(async () => {
  test.setTimeout(600_000);
  expectColumn();
  start = configSnapshot(GW);
  cron = sh(GW, 'cat /etc/crontabs/root; true');
  await openLine();
});
test.beforeEach(() => test.setTimeout(900_000));
test.afterEach(async () => {
  await resetLine();
  isp6Stop();
  sh(
    GW,
    '/etc/init.d/odhcpd restart; /etc/init.d/firewall reload >/dev/null 2>&1; ifdown wan6; ifup wan6; true',
    60_000
  );
  expect(await waitFor(() => lanPrefix() === '', 60_000), 'the test network has left the LAN').toBe(true);
});
test.afterAll(async () => {
  test.setTimeout(600_000);
  isp6Stop();
  await closeLine();
  sh(GW, '/etc/init.d/odhcpd restart; ifup wan6; true');
  expect(changedConfigs(start, configSnapshot(GW))).toEqual([]);
  expect(sh(GW, 'cat /etc/crontabs/root; true'), 'crontab as before').toBe(cron);
});
const current = () => myAddresses().filter((a) => !a.old);
const device6 = async (net: string): Promise<string> => {
  const own = () => current().find((a) => a.address.startsWith(net));
  expect(await waitFor(() => Boolean(own()), 90_000), `this computer has an address of ${net}`).toBe(true);
  return own()!.address;
};
const head = (p: string) => p.replace(/::$/, '').replace(/:0+$/, '');
const apply = async (page: Page) => {
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'IPv6 settings applied' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(uciChanges(GW)).toBe('');
};

test('@mutate @ip6more IP6-01 A prefix from the provider reaches the devices', async () => {
  await connect6(WIDE);
  expect(await waitFor(() => lanPrefix() !== '', 60_000)).toBe(true);
  const lan = status6('lan')['ipv6-prefix-assignment']!.find((p) => p.address === lanPrefix())!;
  expect(inside(WIDE, lan.address), lan.address).toBe(true);
  expect(sh(GW, 'ip -6 addr show dev br-lan scope global')).toContain(`inet6 ${lan.address}1/`);
  await laptopWay(await device6(head(lan.address)));
  proof('IP6-01', 'with a prefix from the provider the LAN has a global /64 and announces it');
  const both = () => {
    const mine = current().filter((a) => inside(WIDE, a.address));
    return mine.some((a) => a.prefix === 64) && mine.some((a) => a.prefix === 128);
  };
  expect(await waitFor(both, 90_000), JSON.stringify(myAddresses())).toBe(true);
  proof('IP6-01', 'a device gets a global address by itself and by DHCPv6');
  expect(run('dig', ['+short', `@${GW}`, SITE_NAME, 'A']), 'the site has no IPv4 address').toBe('');
  expect(run('dig', ['+short', `@${GW}`, SITE_NAME, 'AAAA'])).toContain(SITE);
  expect(openSite()).toBe(true);
  proof('IP6-01', 'a device opens a page of an IPv6-only site');
});
test('@mutate @ip6more IP6-01 The page shows the prefix', async ({ page }) => {
  await connect6(WIDE);
  const got = status6('wan6')['ipv6-prefix']![0]!;
  await signIn(page, GW);
  await openRoute(page, 'ipv6');
  await expect(main(page)).toContainText(`${got.address}/${got.mask}`, { timeout: 30_000 });
  proof('IP6-01', 'the page shows the prefix');
});

test('@mutate @ip6more IP6-02 Only a /64 from the provider', async () => {
  await connect6(ONE_64);
  expect(status6('wan6')['ipv6-prefix']![0]!.mask, 'no more than a /64').toBe(64);
  expect(await waitFor(() => lanPrefix() !== '', 60_000)).toBe(true);
  const mine = await device6(head(lanPrefix()));
  await laptopWay(mine);
  expect(openSite(mine)).toBe(true);
  proof('IP6-02', 'only a /64 from the provider: devices get addresses out of it');
});
test('@mutate @ip6more IP6-02 Only an address on the line: the page says why devices have none', async ({ page }) => {
  await connect6(NO_PREFIX);
  expect(status6('wan6')['ipv6-prefix'] ?? [], 'no prefix').toEqual([]);
  expect(lanPrefix(), 'nothing for the LAN').toBe('');
  await signIn(page, GW);
  await openRoute(page, 'ipv6');
  await expect(main(page)).toContainText(
    /(no|without a|does not (give|hand out) a|gives no) (IPv6 )?(prefix|network)|Relay.*(try|choose|use)/i,
    {
      timeout: 20_000
    }
  );
  proof('IP6-02', 'only a WAN address: the page says why devices have no IPv6');
});
test('@mutate @ip6more IP6-02 Relay on a line without a prefix', async ({ page }) => {
  await connect6(NO_PREFIX);
  await signIn(page, GW);
  await openRoute(page, 'ipv6');
  await main(page).getByRole('combobox', { name: 'Hand out IPv6 to devices' }).selectOption('relay');
  await apply(page);
  const mine = await device6('2001:db8:400:');
  await laptopWay(mine);
  expect(await waitFor(() => openSite(mine), 60_000), 'and it is online with it').toBe(true);
  proof('IP6-02', "Relay on such a line: a device gets an address of the provider's network");
});

test('@mutate @ip6more IP6-03 The firewall for IPv6: closed, pings, one port opened on purpose', async ({ page }) => {
  await connect6(WIDE);
  expect(await waitFor(() => lanPrefix() !== '', 60_000)).toBe(true);
  const mine = await device6(head(lanPrefix()));
  await laptopWay(mine);
  const servers: Server[] = [];
  try {
    for (const p of [18544, 18545]) {
      const s = createServer((_q, r) => void r.end(`port ${p}`));
      await new Promise<void>((ok, bad) => s.once('error', bad).listen(p, '::', ok));
      servers.push(s);
    }
    // Control: the ports are open on the LAN, so only the Gateway can be what stops them.
    for (const p of [18544, 18545])
      expect(
        await waitFor(() => trySh(GW, `curl -6 -s -m 4 'http://[${mine}]:${p}/'`) === `port ${p}`, 15_000),
        `open on the LAN: ${p}`
      ).toBe(true);
    expect(askFrom6(mine, 18544)).toBe('');
    expect(askFrom6(mine, 18545)).toBe('');
    proof('IP6-03', "from outside, a device's open port is not reachable over IPv6");

    const wan = status6('wan6')['ipv6-address']![0]!.address;
    const lan = `${lanPrefix()}1`;
    for (const at of [wan, lan]) {
      for (const p of [80, 443]) expect(askFrom6(at, p), `[${at}]:${p}`).toBe('');
      expect(trySh(AP, `echo | nc -w 4 ${at} 22 2>/dev/null | head -c 7; true`), `SSH at ${at}`).not.toContain('SSH');
    }
    expect(
      sh(GW, `curl -6 -s -k -m 4 -o /dev/null -w '%{http_code}' 'https://[${lan}]/flux/'; true`),
      'control: it runs there'
    ).toBe('200');
    proof('IP6-03', "the router's own pages and SSH are not reachable over IPv6 from outside");

    for (const at of [wan, lan, mine])
      expect(trySh(AP, `ping -6 -c 3 -W 3 -I ${SITE} ${at} >/dev/null 2>&1 && echo ok`, 20_000), `ping ${at}`).toBe(
        'ok'
      );
    // A hop too many: "time exceeded" has to come back from the Gateway and through it.
    const hop = run('ping', ['-6', '-c', '2', '-W', '3', '-t', '2', '-I', mine, SITE]);
    expect(hop, 'two hops are enough for the site').toMatch(/bytes from/);
    expect(run('sh', ['-c', `ping -6 -c 2 -W 3 -t 1 -I ${mine} ${SITE}; true`])).toMatch(/time exceeded|hop limit/i);
    // A large packet: the Gateway must say "too big" on a line with a smaller size.
    sh(GW, 'echo 1280 > /proc/sys/net/ipv6/conf/hilwan/mtu');
    expect(run('sh', ['-c', `ping -6 -M do -s 1400 -c 3 -W 3 -I ${mine} ${SITE} 2>&1; true`])).toMatch(
      /too big|message too long|mtu[= ]*1280/i
    );
    proof('IP6-03', 'ping and the ICMPv6 types IPv6 needs are answered');

    await signIn(page, GW);
    await addRule(page, {
      name: 'hil-v6-port',
      from: 'wan',
      to: 'lan',
      proto: 'tcp',
      ports: '18544',
      action: 'ACCEPT'
    });
    expect(await waitFor(() => askFrom6(mine, 18544) === '200', 30_000), 'open now').toBe(true);
    expect(askFrom6(mine, 18545), 'the other one stays closed').toBe('');
    proof('IP6-03', 'a port opened on purpose is reachable, only that one');
  } finally {
    for (const s of servers) s.close();
  }
});

test('@mutate @ip6more IP6-04 The provider gives a new prefix', async () => {
  await connect6(WIDE);
  expect(await waitFor(() => lanPrefix() !== '', 60_000)).toBe(true);
  const old = head(lanPrefix());
  await laptopWay(await device6(old));
  expect(openSite()).toBe(true);
  await connect6(OTHER);
  const t0 = Date.now();
  expect(await waitFor(() => inside(OTHER, lanPrefix()), 60_000)).toBe(true);
  const outdated = () => myAddresses().filter((a) => a.address.startsWith(`${old}:`));
  expect(await waitFor(() => outdated().every((a) => a.old), 60_000), JSON.stringify(myAddresses())).toBe(true);
  proof('IP6-04', 'new prefix: the old one is announced with preferred time 0');
  await laptopWay(await device6(head(lanPrefix())));
  expect(
    await waitFor(() => inside(OTHER, sourceNow()) && openSite(), Math.max(1000, 60_000 - (Date.now() - t0)), 1000)
  ).toBe(true);
  expect(Date.now() - t0).toBeLessThan(62_000);
  proof('IP6-04', 'a device uses the new address for new connections within a minute');
  // RFC 4862/7084 / OpenWrt netifd drains the old prefix as deprecated (preferred_lft 0sec) rather than deleting it immediately (IP6-04).
  const brAddr = sh(GW, 'ip -6 addr show dev br-lan');
  const oldBlock = brAddr.split(/(?=^\s*\d+:|\s+inet6 )/m).filter((b) => b.includes(old));
  expect(
    oldBlock.every((b) => b.includes('deprecated') || /preferred_lft 0sec\b/.test(b)),
    `old prefix still preferred on br-lan:\n${oldBlock.join('\n')}`
  ).toBe(true);
  expect(
    outdated().filter((a) => !a.old),
    'none in use on a device'
  ).toEqual([]);
  // A device that comes now gets the new one only: this computer drops what it has and asks again.
  run('nmcli', ['device', 'connect', onLan().name], 60_000);
  await device6(head(lanPrefix()));
  expect(await waitFor(() => outdated().length === 0, 60_000), JSON.stringify(myAddresses())).toBe(true);
  proof('IP6-04', 'no address of the old prefix is left on the LAN');
});

// ---- IP6-06: this computer is the device; only what it sends through the Gateway is stopped, not the way to it.
test('@mutate @ip6more IP6-06 Pause, Block and a schedule stop IPv6 too', async ({ page }) => {
  await connect6(WIDE);
  expect(await waitFor(() => lanPrefix() !== '', 60_000)).toBe(true);
  const mine = await device6(head(lanPrefix()));
  await laptopWay(mine);
  const me = onLan();
  const reach = async (want: boolean, why: string) =>
    expect(await waitFor(() => openSite(mine) === want, 30_000, 1500), why).toBe(true);
  await reach(true, 'control: online over IPv6');
  await signIn(page, DUT);
  await openRoute(page, 'parental-controls');
  const row = main(page)
    .locator('.devrow2')
    .filter({ hasText: new RegExp(`${me.address.replace(/\./g, '\\.')}(?!\\d)`) });
  await row.first().click({ timeout: 60_000 });
  const press = async (name: string) => {
    const b = main(page).getByRole('button', { name, exact: true });
    await expect(b).toBeEnabled({ timeout: 60_000 });
    await b.click();
    expect(await waitFor(() => uciChanges(GW) === '', 60_000)).toBe(true);
  };
  const rules = () => sh(GW, `nft list table inet fw4 | grep -i 'ether saddr.*${me.mac}'`).split('\n').filter(Boolean);
  const anyFamily = (what: string) => {
    expect(rules().length, `${what}: a rule for the MAC address`).toBeGreaterThan(0);
    for (const r of rules()) expect(r, what).not.toMatch(/nfproto ipv4|\bip saddr\b/);
  };
  await press('Pause Internet');
  await reach(false, 'paused');
  anyFamily('Pause');
  proof('IP6-06', "Pause stops a device's IPv6 packets too");
  await press('Resume Internet');
  await reach(true, 'resumed');
  await press('Block Internet');
  await reach(false, 'blocked');
  anyFamily('Block');
  proof('IP6-06', 'Block stops them too');
  await press('Unblock Internet');
  await reach(true, 'unblocked');

  await main(page).getByRole('checkbox', { name: 'Enable parental schedule' }).setChecked(true, { force: true });
  for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) {
    const b = main(page).getByRole('button', { name: d, exact: true });
    if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
  }
  const hhmm = (plus: number) => sh(GW, `date -d @$(( $(date +%s) + ${plus} )) +%H:%M`);
  const hours = [clock(main(page), 'Blocked from'), clock(main(page), 'Blocked until')] as const;
  await chooseTime(hours[0], hhmm(-600));
  await chooseTime(hours[1], hhmm(3600));
  await press('Save schedule');
  await reach(false, 'inside the blocked hours');
  anyFamily('schedule');
  proof('IP6-06', 'a schedule stops them too');
  proof('IP6-06', 'the rules match the MAC address and are not for IPv4 only');
});
