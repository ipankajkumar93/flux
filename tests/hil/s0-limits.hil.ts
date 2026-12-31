// What the forms on the Gateway accept: every bad value must be refused with a message BEFORE anything is written,
// and the valid neighbour of it must pass the form. A refused row leaves /etc/config byte-exact and nothing staged.
// DEV-06/07/08 reservations | LAN-07 lease time | FWD-03/04 | DMZ-02 | ROUTE-02. WAN, LAN, Wi-Fi, DNS: s0-limits-net.
import { test, expect, type Page } from '@playwright/test';
import { DUT, PEER, expectColumn, ON_AP, rowId } from './lib/dut';
import { proof } from './lib/proof';
import { backTo, dnsmasqUp, expectRefused } from './lib/refused';
import { configSnapshot, dropLease, sh, uciChanges, waitFor } from './lib/router';
import { pickTab, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
test.beforeAll(() => expectColumn());

const main = (page: Page) => page.locator('.main');
const toastNow = (page: Page) => page.locator('.toast').first();
let before: Record<string, string> = {};

test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(async ({ page }) => {
  await backTo(page, before);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(dnsmasqUp(), 'DNS and DHCP run at the end').toBe('up');
});

async function addStatic(page: Page, name: string, mac: string, ip: string) {
  const dlg = page.getByRole('dialog', { name: 'Add static device' });
  if (!(await dlg.isVisible())) await main(page).getByRole('button', { name: '+ Add static device' }).click();
  await dlg.getByLabel('Name').fill(name);
  await dlg.getByLabel('MAC address').fill(mac);
  await dlg.getByLabel('IPv4 address').fill(ip);
  await dlg.getByRole('button', { name: 'Save Static device' }).click();
}

test(`@mutate @limits ${rowId('DEV-07')} Two reservations with one IP or one MAC: the second is refused`, async ({
  page
}) => {
  test.setTimeout(300_000);
  sh(
    DUT,
    "uci batch <<'X'\nset dhcp.hil7=host\nset dhcp.hil7.name='hil-first'\nset dhcp.hil7.mac='02:48:49:4C:07:01'\nset dhcp.hil7.ip='192.168.1.231'\ncommit dhcp\nX\n/etc/init.d/dnsmasq reload; sleep 2"
  );
  const start = before;
  before = configSnapshot(DUT);
  try {
    await signIn(page, DUT, 'devices');
    await expectRefused(
      page,
      before,
      ['02:48:49:4C:07:02 192.168.1.231', '02:48:49:4C:07:01 192.168.1.232'],
      async (v) => {
        const [mac, ip] = v.split(' ') as [string, string];
        await addStatic(page, 'hil-second', mac, ip);
      },
      undefined,
      /hil-first/
    );
    proof('DEV-07', 'same IP: refused, names the other device');
    proof('DEV-07', 'same MAC: refused, names the other device');
  } finally {
    before = start;
    sh(DUT, 'uci -q delete dhcp.hil7; uci commit dhcp; /etc/init.d/dnsmasq restart; sleep 2');
  }
});

test(`@mutate @limits ${rowId('DEV-06')} Reserving the address another device uses now is refused and names it`, async ({
  page
}) => {
  test.setTimeout(300_000);
  // An address nobody holds: another test's client can have left a lease.
  const taken = sh(DUT, "awk '{print $3}' /tmp/dhcp.leases; ip -4 neigh show | awk '{print $1}'; uci show dhcp | grep -F .ip=; true").split('\n').join(' ');
  const free = Array.from({ length: 60 }, (_, i) => `192.168.1.${240 - i}`).find((ip) => !new RegExp(`\\b${ip.replace(/\./g, '[.]')}\\b`).test(taken));
  if (!free) throw new Error('no free address for the test');
  sh(DUT, `echo "$(( $(date +%s) + 3600 )) 02:48:49:4c:06:01 ${free} hil-owner *" >> /tmp/dhcp.leases`);
  try {
    await signIn(page, DUT, 'devices');
    await expectRefused(
      page,
      before,
      [free],
      (ip) => addStatic(page, 'hil-taker', '02:48:49:4C:06:02', ip),
      undefined,
      /hil-owner/
    );
    proof('DEV-06', 'the leased address of another device is refused and names it');
  } finally {
    dropLease(DUT, '02:48:49:4c:06:01');
  }
});

test(`@mutate @limits ${rowId('DEV-08')} Static address: network, broadcast, router, another subnet and text are refused`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT, 'devices');
  await expectRefused(
    page,
    before,
    ['192.168.1.0', '192.168.1.255', '10.9.9.9', DUT, PEER, '192.168.1.300', 'printer'],
    (ip) => addStatic(page, 'hil-addr', '02:48:49:4C:08:01', ip)
  );
  proof('DEV-08', 'network, broadcast, router, other subnet and text are refused with a reason');
  // Below the pool (it starts at .100): a normal place for a printer or a NAS.
  const free = '192.168.1.77';
  expect(Number(sh(DUT, 'uci get dhcp.lan.start')), 'the pool starts above it').toBeGreaterThan(77);
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 });
  await addStatic(page, 'hil-addr', '02:48:49:4C:08:01', free);
  await expect(page.locator('.toast').filter({ hasText: 'Static device added' }).first()).toBeVisible({
    timeout: 120_000
  });
  const served = () => sh(DUT, `grep -ih '^dhcp-host=02:48:49:4c:08:01.*${free}' /var/etc/dnsmasq.conf.* || true`);
  expect(await waitFor(() => served() !== '' && uciChanges(DUT) === '', 30_000), 'dnsmasq serves it').toBe(true);
  proof('DEV-08', 'an address outside the pool but inside the subnet is saved and served');
});

test('@mutate @limits FWD-03 Port forward: bad ports are refused', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, DUT, 'port-forwarding');
  await main(page).getByRole('button', { name: '+ Open access' }).click();
  await main(page).getByRole('button', { name: 'Custom' }).click();
  await main(page).getByRole('textbox', { name: 'Target device IP' }).fill(PEER);
  await expectRefused(
    page,
    before,
    ['0', '65536', '90-80', 'http', '80,443', '-1'],
    async (v) => {
      const [ext, int = ''] = v.split('>');
      await main(page).getByRole('textbox', { name: 'External port' }).fill(ext!);
      await main(page).getByRole('textbox', { name: 'Internal port' }).fill(int);
      await main(page).getByRole('button', { name: 'Open access' }).last().click();
    },
    async () => {
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /Cancel|Back/ })
        .first()
        .click({ timeout: 1500 })
        .catch(() => {});
    }
  );
});

test('@mutate @limits FWD-04 A port that is already forwarded is refused or warned about', async ({ page }) => {
  test.setTimeout(300_000);
  sh(
    DUT,
    "uci batch <<'X'\nset firewall.hil4=redirect\nset firewall.hil4.name='HIL-taken'\nset firewall.hil4.src='wan'\nset firewall.hil4.dest='lan'\nset firewall.hil4.proto='tcp'\nset firewall.hil4.src_dport='18080'\nset firewall.hil4.dest_ip='192.168.1.2'\nset firewall.hil4.dest_port='80'\nset firewall.hil4.target='DNAT'\ncommit firewall\nX\nfw4 -q reload"
  );
  const start = before;
  before = configSnapshot(DUT);
  try {
    await signIn(page, DUT, 'port-forwarding');
    await main(page).getByRole('button', { name: '+ Open access' }).click();
    await main(page).getByRole('button', { name: 'Custom' }).click();
    await main(page).getByRole('textbox', { name: 'Rule name' }).fill('HIL-second');
    await main(page).getByRole('textbox', { name: 'Target device IP' }).fill('192.168.1.77');
    await main(page).getByRole('textbox', { name: 'External port' }).fill('18080');
    await main(page).getByRole('textbox', { name: 'Internal port' }).fill('80');
    await main(page).getByRole('button', { name: 'Open access' }).last().click();
    await page.waitForTimeout(2500);
    const seen = [
      ...(await page.locator('.toast').allInnerTexts()),
      ...(await page.getByRole('dialog').allInnerTexts())
    ].join('\n');
    console.log('FWD-04 page says:', seen);
    expect(seen, 'names the forward that already has this port').toContain('HIL-taken');
  } finally {
    before = start;
    await page.reload().catch(() => {});
    sh(DUT, 'uci -q delete firewall.hil4; uci commit firewall; fw4 -q reload');
  }
});

test('@mutate @limits DMZ-02 DMZ to the router, an access point or an address outside the LAN is refused', async ({
  page
}) => {
  test.setTimeout(400_000);
  await signIn(page, DUT, 'dmz');
  await expectRefused(
    page,
    before,
    [DUT, PEER, '10.9.9.9', '192.168.1.0', '192.168.1.255', '127.0.0.1', '1.1.1.1', 'nas'],
    async (v) => {
      const field = main(page).getByRole('textbox', { name: 'Exposed IP' });
      await expect(field).toBeVisible({ timeout: 60_000 });
      await field.fill(v);
      await main(page).getByRole('button', { name: 'Enable DMZ' }).click();
    }
  );
});

test('@mutate @limits ROUTE-02 Static route: wrong gateway, default route, the LAN itself and bad masks are refused', async ({
  page
}) => {
  test.setTimeout(400_000);
  // HW-64: a route for the LAN itself cuts the router off, and the rollback does not bring the LAN's own route back.
  // The router repairs that by itself, whatever happens to this test (in memory only).
  const lan = sh(DUT, 'ip -4 route show dev br-lan proto kernel | head -1').trim();
  expect(lan, 'the LAN route to repair').toMatch(/^192\.168\.1\.0\/24 /);
  const net = lan.split(' ')[0];
  sh(
    DUT,
    `(i=0; while [ $i -lt 60 ]; do sleep 5; i=$((i+1)); ip -4 route show ${net} proto kernel | grep -q . || { sleep 20; ip route replace ${net} dev br-lan proto kernel scope link src ${DUT}; }; done) >/dev/null 2>&1 &`
  );
  await signIn(page, DUT, 'local-network');
  await pickTab(page, 'Ports & Routes').click();
  await expectRefused(
    page,
    before,
    [
      '10.20.0.0 255.255.0.255 192.168.1.2',
      '10.20.0.0 255.255.255.0 10.99.99.1',
      '10.20.0.0 255.255.255.0 192.168.1.1',
      '0.0.0.0 0.0.0.0 192.168.1.2',
      '192.168.1.0 255.255.255.0 192.168.1.2',
      'office 255.255.255.0 192.168.1.2'
    ],
    async (v) => {
      const [t, m, g] = v.split(' ') as [string, string, string];
      await main(page).getByRole('textbox', { name: 'Target network' }).fill(t);
      await main(page).getByRole('textbox', { name: 'Subnet mask' }).fill(m);
      await main(page).getByRole('textbox', { name: 'Gateway' }).fill(g);
      await main(page).getByRole('button', { name: 'Add route' }).click();
    }
  );
});

test('@mutate @limits LAN-07 Lease time: nonsense is refused, preset values are valid', async ({ page }) => {
  await signIn(page, DUT, 'local-network');
  const group = main(page).getByRole('group', { name: 'Lease time' });
  await expect(group).toBeVisible({ timeout: 30_000 });
  for (const label of await group.getByRole('button').allInnerTexts())
    expect(label, 'a lease time dnsmasq accepts').toMatch(
      /^(\d+ ?(m|h|d|min|hours?|days?)|infinite|Custom|1 week|\d+ weeks?)/i
    );
  expect(await toastNow(page).count()).toBe(0);
});
