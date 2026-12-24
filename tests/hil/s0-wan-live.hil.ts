// Internet > Connection & VLAN, live panel on the Gateway (R1, Wi-Fi uplink wwan). Each button is
// checked on the router: Test internet runs the router's own ping; Reconnect restarts wwan in netifd
// (uptime resets, a new DHCP client) and the router is online again; Look up matches the address the
// router itself sees from the same service (compared, never printed).
// HIL_COLUMN=monitored runs N4-MON on R2 instead (tests/hil/lib/dut.ts): R2's WAN is off, so the panel
// must say "Internet via LAN" with the LAN gateway = R2's default route (R1) and no Reconnect; Test
// internet = R2's own ping through R1; Look up = the public address R2 itself reads. Read-only. The
// Adopted column has its own row (WAN-ADP in s2-adopted-sys) and skips here. Unset = the Gateway.
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, trySh, uciGet, uciChanges, waitFor, configSnapshot, changedConfigs } from './lib/router';
import { signIn, openRoute, toasts } from './lib/ui';
import { DUT, COLUMN, ON_AP, rowId, expectColumn, uplinkOf } from './lib/dut';

test.skip(COLUMN === 'adopted', 'Adopted AP: WAN-ADP (s2-adopted-sys)');

const main = (page: Page) => page.locator('.main');
const st = () => JSON.parse(sh(GW, 'ubus call network.interface.wwan status')) as { up: boolean; uptime?: number };
const online = (ip = GW) => /[1-9] packets received/.test(trySh(ip, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');

test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
  if (ON_AP) return;
  expect(st().up && online(), 'R1 online at the start').toBe(true);
});

test(`@mutate @n4 ${rowId('N4')} WAN live panel: Test internet, Reconnect, Look up public IP`, async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(ON_AP, 'Gateway row (Reconnect restarts the uplink): on an AP column N4-MON below');
  const net0 = sh(GW, 'uci export network');
  await signIn(page, GW);
  await openRoute(page, 'wan');

  // Test internet: the result panel shows the router's ping summary.
  const mark = `hil-n4-${Date.now()}`;
  sh(GW, `logger -t hil ${mark}`);
  await main(page).getByRole('button', { name: 'Test internet', exact: true }).click();
  await expect(main(page).getByText(/packets? (transmitted|received)|round-trip|0% packet loss|Reachable/i).first()).toBeVisible({ timeout: 30_000 });

  // Look up public IP (shown because the uplink address is private): same address the router sees.
  const look = main(page).getByRole('button', { name: 'Look up', exact: true });
  if (await look.isVisible()) {
    await look.click();
    const routerIp = sh(GW, 'uclient-fetch -q -T 10 -O- "https://api.ipify.org" 2>/dev/null; true').trim();
    expect(routerIp, 'router got its public address').toMatch(/^[0-9a-f.:]+$/i);
    await expect(main(page).locator('.ro-val.mono').filter({ hasText: routerIp }), 'UI shows the same public IP').toBeVisible({ timeout: 20_000 });
    console.log('N4: Look up matched the router-side address');
  } else {
    console.log('N4: Look up not offered (public IP already known)');
  }
  // Reconnect: netifd restarts wwan (uptime starts again, a new udhcpc) and the router is online again.
  const up0 = st().uptime ?? 0;
  const dhcp0 = sh(GW, 'for p in $(pidof udhcpc); do grep -q phy1-sta0 /proc/$p/cmdline && echo $p; done; true').trim();
  expect(up0, 'wwan has been up a while').toBeGreaterThan(20);
  await main(page).getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect.poll(() => toasts(page), { timeout: 15_000 }).toContainEqual(expect.stringMatching(/Reconnecting wwan/));
  expect(await waitFor(() => { const s = st(); return s.up && (s.uptime ?? 1e9) < up0; }, 60_000), 'wwan restarted and up again').toBe(true);
  const dhcp1 = sh(GW, 'for p in $(pidof udhcpc); do grep -q phy1-sta0 /proc/$p/cmdline && echo $p; done; true').trim();
  expect(dhcp1 && dhcp1 !== dhcp0, 'a new DHCP client on the uplink').toBe(true);
  expect(await waitFor(() => online(), 30_000), 'online after Reconnect').toBe(true);

  expect(uciChanges(GW), 'nothing staged').toBe('');
  expect(sh(GW, 'uci export network'), 'network unchanged').toBe(net0);
});

test(`@n4 ${rowId('N4')} AP Internet via LAN: gateway = R2's route, no Reconnect, Test internet = R2 ping, Look up = R2's public IP; read-only`, async ({ page }) => {
  test.setTimeout(240_000);
  test.skip(!ON_AP, 'AP columns only (the Gateway column runs N4 above)');
  const cfg0 = configSnapshot(DUT);
  const up = uplinkOf(DUT);
  console.log(`${rowId('N4')} R2 uplink ${JSON.stringify(up)}; wan.disabled=${uciGet(DUT, 'network.wan.disabled') || '-'}`);
  expect(up.nexthop, 'R2 reaches the internet through R1').toBe(GW);
  expect(uciGet(DUT, 'network.wan.disabled'), 'precondition: R2\'s WAN is off (Wired AP)').toBe('1');
  await signIn(page, DUT);
  await openRoute(page, 'wan');
  await expect(main(page).getByRole('heading', { name: 'Internet via LAN' })).toBeVisible({ timeout: 30_000 });
  await expect(main(page)).toContainText('The WAN port is turned off on this router.');
  await expect(main(page)).toContainText(`It works as an access point and gets its internet through the LAN from ${GW}.`);
  await expect(main(page).getByRole('button', { name: 'Reconnect', exact: true }), 'no Reconnect on an AP').toHaveCount(0);
  const row = (tag: string) => main(page).locator('.ro-row').filter({ has: page.locator('.ro-tag', { hasText: new RegExp(`^${tag}$`) }) }).locator('.ro-val');
  await expect(row('Gateway'), 'Gateway = R2\'s default route').toHaveText(up.nexthop, { timeout: 30_000 });
  if (up.address) await expect(row('IP address')).toContainText(up.address);

  // Test internet: the result follows R2's own ping (its route goes through R1).
  const r2Online = online(DUT);
  await main(page).getByRole('button', { name: 'Test internet', exact: true }).click();
  const result = main(page).locator('.panel').filter({ has: page.getByRole('heading', { name: 'Connectivity test' }) });
  await expect(result).toBeVisible({ timeout: 60_000 });
  await expect(result.locator('.statechip')).toHaveText(r2Online ? 'Reachable' : 'Failed');
  console.log(`${rowId('N4')} Test internet: R2 ping online=${r2Online}; UI: ${(await result.innerText()).replace(/\s+/g, ' ').slice(0, 200)}`);

  // Look up (offered while the shown address is private): the address R2 itself reads (compared, never printed).
  const look = main(page).getByRole('button', { name: 'Look up', exact: true });
  const r2Public = (trySh(DUT, 'uclient-fetch -q -T 10 -O- "https://api.ipify.org" 2>/dev/null; true', 30_000) ?? '').trim();
  expect(r2Public, 'R2 got its public address').toMatch(/^[0-9a-f.:]+$/i);
  if (await look.isVisible()) {
    await look.click();
    await expect(row('Public IP'), 'UI shows the public IP R2 reads').toHaveText(r2Public, { timeout: 30_000 });
    console.log(`${rowId('N4')} Look up matched the address R2 reads`);
  } else {
    const shown = await row('Public IP').innerText().catch(() => '');
    console.log(`${rowId('N4')} Look up not offered; Public IP row ${shown ? 'shown' : 'absent'}`);
    if (shown) expect(shown.trim(), 'cached Public IP = what R2 reads').toBe(r2Public);
  }
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(DUT)), 'R2 /etc/config unchanged').toEqual([]);
});
