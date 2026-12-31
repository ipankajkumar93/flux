// BW6 A download limit of a device that uses IPv4 and IPv6. The provider on R2 (lib/ispLine.ts, lib/isp6.ts) has a big
// file for both; this computer is the device on the LAN, so every byte really passes the limit on R1.
import { spawn } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import {
  OTHER,
  SITE,
  SITE_PORT,
  laptopWay,
  WIDE,
  connect6,
  inside,
  isp6Stop,
  lanPrefix,
  myAddresses,
  type Isp6
} from './lib/isp6';
import { LINE, PUBLIC_NET, closeLine, openLine } from './lib/ispLine';
import { onLan } from './lib/laptop';
import { laptopBehindGateway } from './lib/outside';
import { proof } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, restoreConfigs, sh, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway row');
const PORT4 = 18_081;
const LIMIT = 5;
const main = (page: Page) => page.locator('.main');
let start: Record<string, string> = {};
let peer: Record<string, string> = {};
let cron = '';

test.beforeAll(async () => {
  test.setTimeout(600_000);
  expectColumn();
  for (const ip of [GW, AP]) expect(uciChanges(ip), `start clean ${ip}`).toBe('');
  start = configSnapshot(GW);
  peer = configSnapshot(AP);
  cron = sh(GW, 'cat /etc/crontabs/root');
  await openLine();
});
const stopFiles = () =>
  trySh(AP, '[ ! -s /tmp/hil-w4 ] || kill $(cat /tmp/hil-w4); rm -f /tmp/hil-w4 /tmp/hil6/www/big; true');
test.afterAll(async () => {
  test.setTimeout(600_000);
  laptopBehindGateway(false);
  stopFiles();
  isp6Stop();
  trySh(GW, `ip addr del ${PUBLIC_NET.from}/24 dev ${LINE}`);
  await closeLine();
  restoreConfigs(GW, start);
  sh(GW, '/etc/init.d/odhcpd restart; /etc/init.d/firewall reload >/dev/null 2>&1; ifup wan6; true', 60_000);
  expect(changedConfigs(start, configSnapshot(GW))).toEqual([]);
  expect(changedConfigs(peer, configSnapshot(AP))).toEqual([]);
  expect(sh(GW, 'cat /etc/crontabs/root'), 'crontab as before').toBe(cron);
  expect(await waitFor(() => lanPrefix() === '', 60_000), 'the test network has left the LAN').toBe(true);
});

/** The provider with this prefix and the big file; returns this computer's new address out of it. */
async function provider(i: Isp6): Promise<string> {
  stopFiles();
  await connect6(i);
  // Next to the IPv6 address of the line (ispAddress() would take that one away).
  sh(
    AP,
    `ip addr show dev hilisp | grep -q ${PUBLIC_NET.ip}/ || ip addr add ${PUBLIC_NET.ip}/${PUBLIC_NET.prefix} dev hilisp`
  );
  sh(
    AP,
    `dd if=/dev/zero of=/tmp/hil6/www/big bs=1M count=120 2>/dev/null; (uhttpd -f -p ${PUBLIC_NET.ip}:${PORT4} -h /tmp/hil6/www >/dev/null 2>&1 & echo $! > /tmp/hil-w4); sleep 1; kill -0 $(cat /tmp/hil-w4)`
  );
  sh(GW, `ip addr show dev ${LINE} | grep -q ${PUBLIC_NET.from} || ip addr add ${PUBLIC_NET.from}/24 dev ${LINE}`);
  const own = () => myAddresses().find((a) => !a.old && inside(i, a.address))?.address ?? '';
  expect(await waitFor(() => own() !== '', 90_000), 'this computer has an address from it').toBe(true);
  await laptopWay(own());
  return own();
}
/** Megabits a second over `sec` seconds, from the given address of this computer. */
const speed = (url: string, from: string, sec = 12) =>
  new Promise<number>((done, fail) => {
    const p = spawn('curl', [
      '-s',
      '-g',
      '-m',
      String(sec),
      '-o',
      '/dev/null',
      '-w',
      '%{size_download} %{time_total}',
      '--interface',
      from,
      url
    ]);
    let out = '';
    p.stdout.on('data', (d: Buffer) => (out += d.toString()));
    p.on('error', fail);
    p.on('close', () => {
      const [size = 0, time = 0] = out.split(' ').map(Number);
      done(time > 0 ? (size * 8) / time / 1e6 : 0);
    });
  });
const V6 = () => `http://[${SITE}]:${SITE_PORT}/big`;
const V4 = `http://${PUBLIC_NET.ip}:${PORT4}/big`;
const near = (mbps: number, what: string) => {
  console.log(`BW6 ${what}: ${mbps.toFixed(1)} Mbit/s`);
  expect(mbps, `${what}: something arrives`).toBeGreaterThan(LIMIT * 0.4);
  expect(mbps, `${what}: near the limit`).toBeLessThan(LIMIT * 1.5);
};

test('@mutate @bw6 BW6 One limit for IPv4 and IPv6', async ({ page }) => {
  test.setTimeout(1_200_000);
  const me = onLan();
  laptopBehindGateway(true);
  const first = await provider(WIDE);
  const [free6, free4] = [await speed(V6(), first, 8), await speed(V4, me.name, 8)];
  console.log(`BW6 without a limit: IPv6 ${free6.toFixed(0)}, IPv4 ${free4.toFixed(0)} Mbit/s`);
  expect(Math.min(free6, free4), 'control: both are fast without a limit').toBeGreaterThan(LIMIT * 4);

  // A download limit is only offered for a device with a static address.
  sh(
    GW,
    `uci show dhcp | grep -qi "'${me.mac}'" || uci batch <<'X'\nset dhcp.hil_bw6=host\nset dhcp.hil_bw6.mac='${me.mac}'\nset dhcp.hil_bw6.ip='${me.address}'\ncommit dhcp\nX\n/etc/init.d/dnsmasq reload; sleep 2`
  );
  await signIn(page, DUT);
  await openRoute(page, 'parental-controls');
  const row = main(page)
    .locator('.devrow2')
    .filter({ hasText: new RegExp(`${me.address.replace(/\./g, '\\.')}(?!\\d)`) });
  await row.first().click({ timeout: 60_000 });
  const box = main(page).getByRole('checkbox', { name: 'Enable bandwidth limit' });
  await box.check({ force: true });
  await main(page).locator('#pc-bw-down').fill(String(LIMIT));
  await main(page).locator('.pc-bw').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.toast').first(), 'the page answers').toBeVisible({ timeout: 150_000 });
  await expect(page.locator('.toast').first()).toContainText('Bandwidth limit saved');
  expect(uciChanges(GW)).toBe('');

  near(await speed(V6(), first), 'IPv6 alone');
  proof('BW6', 'an IPv6 download stays near the limit');
  near(await speed(V4, me.name), 'IPv4 alone');
  const [a, b] = await Promise.all([speed(V6(), first), speed(V4, me.name)]);
  near(a + b, `both at once (${a.toFixed(1)} + ${b.toFixed(1)})`);
  proof('BW6', 'one limit for IPv4 and IPv6 together');

  // The provider changes the prefix: an address nobody has seen before, while the limit is on.
  const second = await provider(OTHER);
  expect(second).not.toBe(first);
  near(await speed(V6(), second), 'IPv6 from the new address');
  expect(sh(GW, 'nft list table inet flux'), 'the new address was noted').toContain(second);
  proof('BW6', 'a new IPv6 address of the device is limited too');
  expect(await speed(V4, me.name, 6), 'control: the server is still there').toBeGreaterThan(1);
});
