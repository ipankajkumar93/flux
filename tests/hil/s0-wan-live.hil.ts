// Internet > Connection & VLAN, the live panel (N4, WAN-ADP, N4-MON, WAN-15). Each button is checked on the router:
// Test internet runs the router's own ping, Reconnect restarts the uplink in netifd, Look up is the address the router
// itself reads from the same service. On an access point the page says that the internet comes through the LAN.
// HIL_COLUMN=adopted|monitored: the same on R2. The way to the internet is blocked only in the router's memory.
import { test, expect, type Page } from '@playwright/test';
import { COLUMN, DUT, ON_AP, expectColumn, uplinkOf } from './lib/dut';
import { proof } from './lib/proof';
import { GW, changedConfigs, configSnapshot, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

const ROW = COLUMN === 'adopted' ? 'WAN-ADP' : COLUMN === 'monitored' ? 'N4-MON' : 'N4';
const main = (page: Page) => page.locator('.main');
const button = (page: Page, name: string) => main(page).getByRole('button', { name, exact: true });
const fact = (page: Page, name: string) => main(page).locator(`dt:text-is("${name}") + dd`);
const result = (page: Page) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Connectivity test' }) });
const online = () => /[1-9] packets received/.test(trySh(DUT, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');
const publicIp = () =>
  (trySh(DUT, 'uclient-fetch -q -T 10 -O- https://api.ipify.org 2>/dev/null', 30_000) ?? '').trim();
const BLOCK = 'hil_noline';
const unblock = () => trySh(DUT, `rm -f /tmp/hil-noline; nft delete table inet ${BLOCK} 2>/dev/null; true`);

let before: Record<string, string> = {};
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  expect(online(), 'online at the start').toBe(true);
  before = configSnapshot(DUT);
});
test.afterAll(() => {
  unblock();
});
const nothingWritten = () => {
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(changedConfigs(before, configSnapshot(DUT)), 'configuration unchanged').toEqual([]);
};

/** Pings the router started itself while `act` ran: how many went to this address. */
async function pingsDuring(act: () => Promise<void>): Promise<number> {
  sh(
    DUT,
    `rm -f /tmp/hil-pings; (i=0; while [ $i -lt 60 ]; do for p in $(pidof ping); do tr '\\0' ' ' < /proc/$p/cmdline 2>/dev/null; echo; done >> /tmp/hil-pings; i=$((i+1)); usleep 200000 2>/dev/null || sleep 1; done) >/dev/null 2>&1 </dev/null &`
  );
  await act();
  return Number(sh(DUT, "grep -c '1\\.1\\.1\\.1' /tmp/hil-pings; rm -f /tmp/hil-pings; true").split('\n')[0]);
}

test(`@mutate @n4 ${ROW} WAN-15 Test internet and Look up are the router's own results; nothing written`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openRoute(page, 'connection-vlan');
  if (ON_AP) {
    const up = uplinkOf(DUT);
    expect(up.nexthop, 'R2 reaches the internet through R1').toBe(GW);
    await expect(main(page).getByRole('heading', { name: 'Internet via LAN' })).toBeVisible({ timeout: 30_000 });
    await expect(main(page)).toContainText(`gets its internet through the LAN from ${GW}`);
    await expect(fact(page, 'Gateway')).toHaveText(GW, { timeout: 30_000 });
    await expect(fact(page, 'IP address')).toContainText(DUT);
    proof(ROW, "shown as Internet via LAN from the Gateway, with the access point's own address");
    await expect(button(page, 'Reconnect')).toHaveCount(0);
    await expect(main(page).getByRole('combobox')).toHaveCount(0);
    await expect(button(page, 'Apply')).toHaveCount(0);
    proof(ROW, 'no Reconnect and no form');
    proof(
      'WAN-15',
      'Reconnect: the interface starts again and the router is online; an access point does not offer it'
    );
  }

  const pings = await pingsDuring(async () => {
    await button(page, 'Test internet').click();
    await expect(result(page).locator('.statechip')).toHaveText('Reachable', { timeout: 60_000 });
  });
  expect(pings, 'the router itself pinged').toBeGreaterThan(0);
  await expect(result(page)).toContainText(/3 packets transmitted, [1-3] packets received/);
  proof(
    ROW,
    ON_AP ? "Test internet is the access point's own ping" : "Test internet shows the router's own ping output"
  );
  proof('WAN-15', "Test internet: Reachable, with the router's own ping output");

  const own = publicIp();
  expect(own, 'the router reads its public address').toMatch(/^[0-9a-f.:]+$/i);
  await button(page, 'Look up').click();
  await expect(fact(page, 'Public IP')).toHaveText(own, { timeout: 30_000 });
  proof(
    ROW,
    ON_AP
      ? 'Look up is the public address the access point sees'
      : 'Look up shows the public address the router itself sees'
  );
  proof('WAN-15', 'Look up: the public address the router itself sees');

  // The way to the internet is blocked; the router lifts it by itself after two minutes.
  sh(
    DUT,
    `nft -f - <<'EOF' || exit 1
table inet ${BLOCK} {
  chain out {
    type filter hook output priority -5;
    ip daddr 1.1.1.1 drop
  }
}
EOF
touch /tmp/hil-noline; (sleep 120; [ ! -e /tmp/hil-noline ] || nft delete table inet ${BLOCK}) >/dev/null 2>&1 </dev/null &`
  );
  expect(online(), 'the block works').toBe(false);
  await button(page, 'Test internet').click();
  await expect(result(page).locator('.statechip')).toHaveText('Failed', { timeout: 60_000 });
  await expect(result(page), 'no numbers of the good test left').not.toContainText(/[1-9] packets received/);
  unblock();
  proof('WAN-15', 'Test internet with the line down: Failed, the result of before is gone');
  nothingWritten();
  proof('WAN-15', 'nothing is written to the router');
  if (ON_AP) proof(ROW, 'nothing is written');
});

test('@mutate @n4 N4 WAN-15 Reconnect restarts the uplink; the facts are the ones of the router', async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(ON_AP, 'an access point has no uplink of its own');
  const up = uplinkOf(GW);
  const state = () =>
    JSON.parse(sh(GW, `ubus call network.interface.${up.iface} status`)) as {
      up: boolean;
      uptime?: number;
      l3_device: string;
      'dns-server': string[];
      'ipv4-address': { address: string; mask: number }[];
    };
  const s = state();
  const client = () =>
    sh(GW, `for p in $(pidof udhcpc); do grep -q ${s.l3_device} /proc/$p/cmdline && echo $p; done; true`).trim();
  await signIn(page, GW);
  await openRoute(page, 'connection-vlan');
  const addr = s['ipv4-address'][0]!;
  await expect(fact(page, 'IP address')).toHaveText(`${addr.address}/${addr.mask}`, { timeout: 30_000 });
  await expect(fact(page, 'Subnet')).toContainText(`/${addr.mask}`);
  await expect(fact(page, 'Gateway')).toHaveText(up.nexthop);
  await expect(fact(page, 'Active DNS')).toHaveText(s['dns-server'].join(', '));
  const secs = (t: string) =>
    [...t.matchAll(/(\d+)\s*([dhms])/g)].reduce(
      (n, m) => n + Number(m[1]) * { d: 86400, h: 3600, m: 60, s: 1 }[m[2] as 'd'],
      0
    );
  const shown = secs(await fact(page, 'Uptime').innerText());
  expect(Math.abs(shown - state().uptime!), `uptime shown ${shown} s, router ${state().uptime} s`).toBeLessThan(3700);
  if (state().uptime! < 3600) expect(Math.abs(shown - state().uptime!)).toBeLessThan(90);
  proof('N4', "address, subnet, gateway, DNS and uptime are the router's");

  if (s.uptime! < 20) await page.waitForTimeout(20_000);
  const up0 = state().uptime!;
  const pid0 = client();
  expect(pid0, 'a DHCP client runs on the uplink').not.toBe('');
  await button(page, 'Reconnect').click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: `Reconnecting ${up.iface}` })
      .first()
  ).toBeVisible();
  expect(await waitFor(() => state().up && state().uptime! < up0, 60_000), 'restarted and up').toBe(true);
  expect(client()).not.toBe(pid0);
  expect(client()).not.toBe('');
  expect(await waitFor(online, 45_000), 'online after Reconnect').toBe(true);
  proof('N4', 'Reconnect: the uplink starts again with a new DHCP client, online after it');
  proof('WAN-15', 'Reconnect: the interface starts again and the router is online; an access point does not offer it');
  nothingWritten();
  proof('N4', 'network unchanged, nothing staged');
  expect(uciGet(GW, `network.${up.iface}.proto`)).toBe('dhcp');
});
