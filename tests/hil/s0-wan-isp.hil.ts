// Internet > Connection & VLAN on a wired line (WAN-03, 04, 07, 08, 10, 11, 13, 14). R1 has no cable: R2 plays the
// provider on a VLAN between the two routers (lib/ispLine.ts). The page edits `wan` as it does with a real cable.
import { expect, test, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { ON_AP } from './lib/dut';
import {
  CGNAT_NET,
  LINE,
  PUBLIC_NET,
  SECOND_NET,
  askedServers,
  cable,
  clearIspLog,
  closeLine,
  forgetAsked,
  ispAddress,
  ispDead,
  ispDhcp,
  ispLog,
  ispRoute,
  ispStop,
  online,
  openLine,
  resetLine,
  wanOnline,
  wanState,
  type IspNet
} from './lib/ispLine';
import { proof } from './lib/proof';
import { expectRefused } from './lib/refused';
import { AP, GW, configSnapshot, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, pickTab } from './lib/ui';
import {
  applyButton,
  applyWan,
  connectionType,
  field,
  helpText,
  livePanel,
  main,
  openWan,
  reloadWan,
  review,
  unfold,
  wanDevice
} from './lib/wanForm';

test.skip(ON_AP, 'Gateway rows');
test.beforeAll(async () => {
  test.setTimeout(400_000);
  await openLine();
});
test.beforeEach(async () => {
  test.setTimeout(900_000);
  ispDead(false);
  cable(true);
  await resetLine();
});
test.afterAll(async () => {
  test.setTimeout(400_000);
  ispDead(false);
  await closeLine();
});

const exists = (dev: string) => trySh(GW, `test -e /sys/class/net/${dev} && echo y`) === 'y';
const mtuOf = (dev: string) => Number(sh(GW, `cat /sys/class/net/${dev}/mtu`));
const cancelReview = async (page: Page) => {
  const c = review(page).getByRole('button', { name: 'Cancel' });
  if (await c.count()) await c.click();
};

/** Pings R1 from this computer five times a second until stopped; returns the longest run of lost replies. */
function watchLan(): () => Promise<number> {
  const child = spawn('ping', ['-n', '-D', '-i', '0.2', '-W', '1', GW], { stdio: ['ignore', 'pipe', 'ignore'] });
  const seen: number[] = [];
  child.stdout.on('data', (b: Buffer) => {
    for (const m of b.toString().matchAll(/icmp_seq=(\d+) ttl/g)) seen.push(Number(m[1]));
  });
  return async () => {
    child.kill('SIGINT');
    await new Promise((r) => setTimeout(r, 500));
    expect(seen.length, 'the ping of this computer ran').toBeGreaterThan(20);
    return seen.reduce((max, n, i) => (i ? Math.max(max, n - seen[i - 1]! - 1) : 0), 0);
  };
}
async function onTheLine(page: Page): Promise<void> {
  await openWan(page);
  await wanDevice(page).selectOption(LINE);
}

test('@mutate @isp WAN-03 ISP VLAN 35 on the WAN device: tagged line up, LAN untouched, back to untagged', async ({
  page
}) => {
  ispDhcp(PUBLIC_NET, 35);
  await onTheLine(page);
  const stopWatch = watchLan();
  await field(page, 'ISP VLAN ID').fill('35');
  expect(await applyWan(page), 'the review names the VLAN').toMatch(/ISP VLAN[\s\S]*35/);
  expect(uciGet(GW, 'network.wan.device')).toBe(`${LINE}.35`);
  const s = await wanOnline(PUBLIC_NET);
  expect(s.device).toBe(`${LINE}.35`);
  expect(sh(GW, `cat /proc/net/vlan/${LINE}.35 2>/dev/null || ip -d link show ${LINE}.35`)).toMatch(
    /VID: 35|vlan.*id 35/
  );
  proof('WAN-03', 'ISP VLAN 35 with R2 as the provider: the WAN device is the tagged one and gets an address on it');
  proof('WAN-03', 'online through the tagged line');
  const lost = await stopWatch();
  expect(lost, 'replies lost in a row on the LAN (0.2 s each)').toBeLessThan(10);
  proof('WAN-03', 'the LAN is not interrupted');

  await reloadWan(page);
  await expect(wanDevice(page)).toHaveValue(LINE);
  await expect(field(page, 'ISP VLAN ID')).toHaveValue('35');
  await expect(livePanel(page)).toContainText(s.address);
  proof('WAN-03', 'a reload shows device and VLAN in their own fields');

  ispStop();
  ispDhcp(PUBLIC_NET);
  await field(page, 'ISP VLAN ID').fill('');
  await applyWan(page);
  expect(uciGet(GW, 'network.wan.device')).toBe(LINE);
  expect((await wanOnline(PUBLIC_NET)).device).toBe(LINE);
  expect(await waitFor(() => !exists(`${LINE}.35`), 20_000), 'the tagged device is gone').toBe(true);
  proof('WAN-03', 'the VLAN taken out: the untagged device is back, no tagged device is left');
});

test('@mutate @isp WAN-03 IPv6 of the provider follows the ISP VLAN', async ({ page }) => {
  ispDhcp(PUBLIC_NET, 35);
  expect(uciGet(GW, 'network.wan6.device'), 'IPv6 and IPv4 share the port at the start').toBe(
    uciGet(GW, 'network.wan.device')
  );
  await onTheLine(page);
  await field(page, 'ISP VLAN ID').fill('35');
  await applyWan(page);
  await wanOnline(PUBLIC_NET);
  const six = uciGet(GW, 'network.wan6.device');
  expect([`${LINE}.35`, '@wan'], `wan6 is on "${six}"`).toContain(six);
  proof('WAN-03', 'IPv6 of the provider (wan6) uses the tagged device as well');
});

test('@mutate @isp WAN-04 ISP VLAN: limits', async ({ page }) => {
  await openWan(page);
  const before = configSnapshot(GW);
  const vlan = field(page, 'ISP VLAN ID');
  await expectRefused(
    page,
    before,
    ['0', '4095', '-5', '35.5', 'abc', '99999'],
    async (v) => {
      await vlan.fill(v);
      await applyButton(page).click();
    },
    () => cancelReview(page),
    /1 and 4094/
  );
  proof('WAN-04', '0, 4095, a negative number, a fraction and text are refused with the range, nothing written');
  for (const ok of ['1', '4094']) {
    await vlan.fill(ok);
    await applyButton(page).click();
    await expect(review(page)).toContainText(ok);
    await cancelReview(page);
  }
  proof('WAN-04', '1 and 4094 reach the review as typed');
  await vlan.fill('');
  await field(page, 'MTU').fill('1500');
  await applyButton(page).click();
  await expect(review(page)).toContainText('MTU');
  await expect(review(page)).not.toContainText('ISP VLAN');
  await cancelReview(page);
  proof('WAN-04', 'an empty field means no VLAN');
});

test('@mutate @isp WAN-07 Clone MAC address reaches the provider; cleared: the own address again', async ({ page }) => {
  const clone = '02:48:A7:00:00:07';
  const own = sh(GW, `cat /sys/class/net/${LINE}/address`).trim();
  ispDhcp();
  await onTheLine(page);
  await field(page, 'Clone MAC address').fill('02:48:A7:00:00');
  const before = configSnapshot(GW);
  await expectRefused(
    page,
    before,
    ['02:48:A7:00:00', 'hello', '02:48:A7:00:00:0G'],
    async (v) => {
      await field(page, 'Clone MAC address').fill(v);
      await applyButton(page).click();
    },
    () => cancelReview(page)
  );
  proof('WAN-07', 'a value that is no MAC address is refused, nothing written');

  clearIspLog();
  await field(page, 'Clone MAC address').fill(clone);
  await applyWan(page);
  const s = await wanOnline(PUBLIC_NET);
  expect(sh(GW, `cat /sys/class/net/${s.device}/address`).trim().toUpperCase()).toBe(clone);
  proof('WAN-07', 'the typed address is on the WAN device');
  expect(ispLog(), 'the lease was given to the cloned address').toMatch(
    new RegExp(`DHCPACK\\(\\S+\\) ${s.address.replace(/\./g, '\\.')} ${clone}`, 'i')
  );
  proof('WAN-07', 'R2 as the provider sees the request from the cloned address and gives it a lease');
  await reloadWan(page);
  await expect(field(page, 'Clone MAC address')).toHaveValue(clone);
  proof('WAN-07', 'a reload shows the cloned address');

  await field(page, 'Clone MAC address').fill('');
  await applyWan(page);
  await wanOnline(PUBLIC_NET);
  expect(uciGet(GW, 'network.wan.macaddr')).toBe('');
  expect(sh(GW, `cat /sys/class/net/${LINE}/address`).trim()).toBe(own);
  proof('WAN-07', 'cleared: the port has its own address again');
});

test('@mutate @isp WAN-07 A group address and all zeros are no address for a port', async ({ page }) => {
  await openWan(page);
  await expectRefused(
    page,
    configSnapshot(GW),
    ['03:48:A7:00:00:07', '00:00:00:00:00:00', 'FF:FF:FF:FF:FF:FF'],
    async (v) => {
      await field(page, 'Clone MAC address').fill(v);
      await applyButton(page).click();
    },
    () => cancelReview(page)
  );
  proof('WAN-07', 'a group address (first byte odd) and all zeros are refused');
});

test('@mutate @isp WAN-08 MTU: limits, the size on the device, large packets, empty again', async ({ page }) => {
  ispDhcp();
  await onTheLine(page);
  await expectRefused(
    page,
    configSnapshot(GW),
    ['575', '9001', '0', 'big'],
    async (v) => {
      await field(page, 'MTU').fill(v);
      await applyButton(page).click();
    },
    () => cancelReview(page)
  );
  proof('WAN-08', '575, 9001, 0 and text are refused, nothing written');
  // OpenWrt BusyBox ping has no -M do and traceroute -4 -F does not enforce DF at MTU 1280 here:
  // drop fragmented IPv4 packets on R2's ISP interface so 1280 passes intact and 1281 is dropped on the wire.
  const passes = (size: number) => {
    sh(
      AP,
      `nft delete table inet hil_isp_frag 2>/dev/null || true
nft -f - <<'EOF'
table inet hil_isp_frag {
  chain dropfrag {
    type filter hook prerouting priority -450;
    iifname "hilisp*" ip frag-off & 0x3fff != 0 drop;
  }
}
EOF`
    );
    try {
      return trySh(GW, `ping -c 2 -W 2 -s ${size - 28} ${PUBLIC_NET.ip} >/dev/null 2>&1 && echo y`, 15_000) === 'y';
    } finally {
      trySh(AP, 'nft delete table inet hil_isp_frag 2>/dev/null; true');
    }
  };
  for (const size of [576, 1280, 1500]) {
    await unfold(page);
    await field(page, 'MTU').fill(String(size));
    await applyWan(page);
    const s = await wanOnline(PUBLIC_NET);
    expect(await waitFor(() => mtuOf(s.device) === size, 20_000), `${s.device} has ${mtuOf(s.device)}`).toBe(true);
    if (size === 1280) {
      expect(passes(1280), 'a packet of 1280 bytes passes').toBe(true);
      expect(passes(1281), 'a packet of 1281 bytes does not').toBe(false);
      proof('WAN-08', 'large packets pass up to the set size and not above');
    }
  }
  proof('WAN-08', '576, 1280 and 1500 are on the device after Apply');
  await unfold(page);
  await field(page, 'MTU').fill('');
  await applyWan(page);
  await wanOnline(PUBLIC_NET);
  expect(uciGet(GW, 'network.wan.mtu')).toBe('');
  expect(mtuOf(LINE)).toBe(1500);
  proof('WAN-08', 'empty: the default again, no option left');
});

test('@mutate @isp WAN-08 Below 1280 bytes the page says that IPv6 stops', async ({ page }) => {
  await openWan(page);
  await field(page, 'MTU').fill('1200');
  await applyButton(page).click();
  await expect(
    page
      .locator('.main, [role="dialog"], .toast')
      .filter({ hasText: /1200[\s\S]*IPv6|IPv6[\s\S]*1280/ })
      .first()
  ).toBeVisible({ timeout: 10_000 });
  await cancelReview(page);
  proof('WAN-08', 'below 1280 the page says that IPv6 stops');
});

test('@mutate @isp WAN-10 Line lost and back, lease renewed, provider silent for a while', async ({ page }) => {
  // The shortest lease dnsmasq gives is 2 minutes: renewed at half of it.
  ispDhcp({ ...PUBLIC_NET, leaseSec: 120 });
  await onTheLine(page);
  await applyWan(page);
  const first = await wanOnline(PUBLIC_NET);
  const renewals = () => (ispLog().match(/DHCPREQUEST/g) ?? []).length;
  const n = renewals();
  expect(await waitFor(() => renewals() > n, 100_000, 3000), 'asked again before the lease ends').toBe(true);
  expect(wanState().address).toBe(first.address);
  expect(online()).toBe(true);
  proof('WAN-10', 'the lease is renewed before it ends and the address stays');

  await openRoute(page, 'overview');
  await openRoute(page, 'connection-vlan');
  await expect(livePanel(page)).toContainText('Connected');
  const events = () => sh(GW, 'cat /tmp/flux-wan-events.jsonl 2>/dev/null; true').split('\n').filter(Boolean);
  // /tmp/flux-wan-events.jsonl is capped at 200 lines: anchor on the last seen line instead of array length.
  const lastBefore = events().at(-1) ?? '';
  cable(false);
  expect(await waitFor(() => !wanState().up, 30_000), 'netifd sees the line go').toBe(true);
  await expect(livePanel(page), 'the open page shows it by itself').toContainText('Disconnected', { timeout: 60_000 });
  proof('WAN-10', 'line lost: shown as disconnected without a reload');
  await page.waitForTimeout(20_000);
  cable(true);
  await wanOnline(PUBLIC_NET, 90_000);
  proof('WAN-10', 'line back: online again by itself, no restart');
  const allEvents = events();
  const anchor = lastBefore ? allEvents.lastIndexOf(lastBefore) : -1;
  const news = allEvents
    .slice(anchor + 1)
    .map((l) => JSON.parse(l) as { iface: string; action: string; durationSec: number })
    .filter((e) => e.iface === 'wan');
  expect(
    news.map((e) => e.action),
    JSON.stringify(news)
  ).toEqual(['down', 'up']);
  expect(news[1]!.durationSec).toBeGreaterThanOrEqual(18);
  expect(news[1]!.durationSec).toBeLessThan(90);
  await openRoute(page, 'speed-uptime');
  await expect(main(page).locator('.panel').filter({ hasText: 'Internet Downtime Log' }).first()).toContainText('wan');
  proof('WAN-10', 'the outage is in Speed & Uptime once, with its length');

  ispStop();
  sh(GW, 'ifdown wan; sleep 1; ifup wan');
  await page.waitForTimeout(20_000);
  expect(wanState().address, 'no address while nobody answers').toBe('');
  ispDhcp();
  await wanOnline(PUBLIC_NET, 120_000);
  proof('WAN-10', 'the provider does not answer DHCP: no address; it comes by itself once the provider answers');
});

test('@mutate @isp WAN-11 Carrier-grade NAT is named by the Network Doctor, not taken for double NAT', async ({
  page
}) => {
  ispDhcp(CGNAT_NET);
  await onTheLine(page);
  await applyWan(page);
  const s = await wanOnline(CGNAT_NET);
  await reloadWan(page);
  await livePanel(page).getByRole('button', { name: 'Look up' }).click();
  const pub = sh(GW, 'curl -s -m 15 https://api.ipify.org').trim();
  expect(pub).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  await expect(livePanel(page)).toContainText(pub, { timeout: 30_000 });
  proof('WAN-11', 'Look up offers the public address');
  await openRoute(page, 'network-doctor');
  await expect(main(page)).toContainText('Your ISP puts you behind carrier-grade NAT', { timeout: 60_000 });
  await expect(main(page)).toContainText(s.address);
  await expect(main(page)).not.toContainText('behind another router (double NAT)');
  proof(
    'WAN-11',
    'a provider address in 100.64.0.0/10 (R2): the Network Doctor names carrier-grade NAT, not double NAT'
  );
});

test('@mutate @isp WAN-11 Port Forwarding and Dynamic DNS say that nothing can come in on such a line', async ({
  page
}) => {
  ispDhcp(CGNAT_NET);
  await onTheLine(page);
  await applyWan(page);
  await wanOnline(CGNAT_NET);
  const said: Record<string, string> = {};
  for (const id of ['port-forwarding', 'dynamic-dns']) {
    await openRoute(page, id);
    await page.waitForTimeout(3000);
    said[id] = await main(page).innerText();
  }
  const names = /carrier-grade NAT|CGNAT|shared provider address/i;
  expect.soft(said['port-forwarding'], 'Port Forwarding').toMatch(names);
  expect.soft(said['dynamic-dns'], 'Dynamic DNS').toMatch(names);
  if (names.test(said['port-forwarding']!))
    proof('WAN-11', 'Port Forwarding says that forwards cannot work on such a line');
  if (names.test(said['dynamic-dns']!)) proof('WAN-11', 'Dynamic DNS says that the name cannot lead here');
});

test('@mutate @isp WAN-13 Which DNS servers are asked: provider, Internet page, DNS page, Option 6', async ({
  page
}) => {
  ispDhcp({ ...PUBLIC_NET, dns: ['1.1.1.1', '1.0.0.1'] });
  await onTheLine(page);
  await applyWan(page);
  await wanOnline(PUBLIC_NET);
  // Names nobody asked before, so that the router's cache cannot answer.
  let n = 0;
  const asked = async (want: string[], what: string) => {
    forgetAsked();
    for (let i = 0; i < 6; i++) trySh(GW, `nslookup hil-${Date.now()}-${++n}.example.com 127.0.0.1`, 30_000);
    const seen = askedServers();
    expect(seen.length, `${what}: somebody was asked`).toBeGreaterThan(0);
    expect(
      seen.filter((ip) => !want.includes(ip)),
      `${what}: asked ${seen.join(', ')}`
    ).toEqual([]);
  };
  await asked(['1.1.1.1', '1.0.0.1'], "provider's");
  proof('WAN-13', "only the provider's servers: the router asks those");

  const preset = (name: string) =>
    main(page).getByRole('group', { name: 'Upstream DNS preset' }).getByRole('button', { name, exact: true });
  await preset('Quad9 Security (9.9.9.9)').click();
  await applyWan(page);
  await wanOnline(PUBLIC_NET);
  await asked(['9.9.9.9', '149.112.112.112'], 'Internet page');
  proof('WAN-13', "servers on the Internet page: the router asks those, the provider's are out");

  await openRoute(page, 'local-network/dns-local-names');
  await preset('Google (8.8.8.8)').click();
  await main(page).getByRole('button', { name: 'Save DNS', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'DNS settings saved' }).first()).toBeVisible({ timeout: 60_000 });
  await expect(main(page).getByRole('button', { name: 'Save DNS', exact: true })).toBeEnabled({ timeout: 30_000 });
  expect(await waitFor(() => uciGet(GW, 'dhcp.@dnsmasq[0].server').includes('8.8.8.8'), 60_000), 'saved').toBe(true);
  await page.waitForTimeout(5000);
  await asked(['8.8.8.8', '8.8.4.4'], 'DNS page');
  proof('WAN-13', 'servers on DNS & Local Names win over those of the Internet page');

  await openRoute(page, 'local-network');
  await pickTab(page, 'IP & DHCP').click();
  const option6 = main(page)
    .locator('.form-row')
    .filter({ has: page.locator('.lbl', { hasText: 'Option 6' }) })
    .locator('input')
    .first();
  await option6.fill('94.140.14.14');
  await option6.press('Enter');
  await main(page).getByRole('button', { name: 'Apply', exact: true }).first().click();
  const lanReview = page.getByRole('dialog').getByRole('button', { name: /^Apply/ });
  await lanReview.click();
  const keep = page.getByRole('dialog').getByRole('button', { name: /^Keep changes/ });
  await expect(keep).toBeEnabled({ timeout: 90_000 });
  await keep.click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 });
  expect(await waitFor(() => uciChanges(GW) === '', 60_000), 'Option 6 confirmed and nothing left staged').toBe(true);
  expect(await waitFor(() => uciGet(GW, 'dhcp.lan.dhcp_option').includes('6,94.140.14.14'), 30_000)).toBe(true);
  // What dnsmasq really hands out: its running configuration.
  expect(
    await waitFor(() => /dhcp-option=.*6,94\.140\.14\.14/.test(sh(GW, 'cat /var/etc/dnsmasq.conf.*')), 30_000)
  ).toBe(true);
  await asked(['8.8.8.8', '8.8.4.4'], 'with Option 6');
  proof('WAN-13', "DHCP DNS (Option 6): devices get exactly these, the router's own lookups do not change");
});

test('@isp WAN-13 The three help texts say who uses which servers', async ({ page }) => {
  await openWan(page);
  expect(await helpText(page, 'Upstream DNS preset')).toMatch(/this router itself asks/);
  await openRoute(page, 'local-network/dns-local-names');
  expect(await helpText(page, 'Upstream DNS preset')).toMatch(/Connection & VLAN|Internet page|instead of|override/i);
  await openRoute(page, 'local-network');
  expect(await helpText(page, 'Option 6')).toMatch(/(clients|devices)[\s\S]*instead of this router/);
  proof('WAN-13', 'each of the three help texts says who uses its servers, and which one wins');
});

test('@mutate @isp WAN-14 WAN device: neither a LAN port nor the LAN bridge is offered', async ({ page }) => {
  await openWan(page);
  const offered = await wanDevice(page).locator('option').allTextContents();
  const lan = sh(GW, 'ls /sys/class/net/br-lan/brif').split('\n').filter(Boolean);
  expect(offered, 'the list is filled').toContain(LINE);
  expect(lan.length).toBeGreaterThan(0);
  expect(offered.filter((d) => lan.includes(d))).toEqual([]);
  proof('WAN-14', 'a port of the LAN is not offered as WAN device');
  expect(offered).not.toContain('br-lan');
  proof('WAN-14', 'the LAN bridge itself is not offered');
});

test('@mutate @isp WAN-06 Static address: /24, /31 and /32 with R2 as the other end', async ({ page }) => {
  const tryIt = async (net: IspNet, address: string, mask: string): Promise<'online' | string> => {
    ispStop();
    ispAddress(net);
    if (net.prefix === 32) ispRoute(address);
    await connectionType(page).selectOption('static');
    await field(page, 'IP address').fill(address);
    await field(page, 'Subnet mask').fill(mask);
    await field(page, 'Gateway address').fill(net.ip);
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 });
    await applyButton(page).click();
    const said = page.locator('.toast').first();
    await expect(review(page).or(said).first()).toBeVisible({ timeout: 15_000 });
    if (!(await review(page).isVisible())) return (await said.innerText()).trim();
    await cancelReview(page);
    await applyWan(page);
    const s = await wanOnline(net);
    expect(s).toMatchObject({ proto: 'static', address, gateway: net.ip });
    return 'online';
  };
  await onTheLine(page);
  expect(await tryIt({ ...SECOND_NET }, '198.51.100.77', '255.255.255.0')).toBe('online');
  await reloadWan(page);
  await expect(field(page, 'IP address')).toHaveValue('198.51.100.77');
  // Refused is fine only with a reason that is about the mask or the gateway.
  const two = await tryIt({ ...PUBLIC_NET, ip: '203.0.113.0', prefix: 31 }, '203.0.113.1', '255.255.255.254');
  expect(two).toMatch(/^online$|\/31|mask|network address/i);
  proof('WAN-06', '/31: accepted and online with R2 as the other end, or refused with a reason');
  const one = await tryIt({ ...PUBLIC_NET, prefix: 32 }, '203.0.113.77', '255.255.255.255');
  expect(one).toMatch(/^online$|\/32|mask|outside/i);
  proof('WAN-06', '/32 with a gateway: accepted with an on-link route, or refused with a reason');
});
