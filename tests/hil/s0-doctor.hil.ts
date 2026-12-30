// Diagnostics & Logs > Network Doctor on the Gateway (R1). Re-run is checked against real router state:
// double NAT with the uplink's own address and gateway, an error written to the router's log shows up,
// and wwan stopped on the router turns the WAN finding critical until it is started again.
// HIL_COLUMN=monitored runs ND1-MON on R2 (tests/hil/lib/dut.ts): R2's internet comes through its LAN from
// R1, so Re-run must say so (access point, no double-NAT row, no WAN-down critical), and an error written
// to R2's log shows up. Nothing is stopped on R2 (lan is its only path). The Adopted column has ND1-ADP
// (s2-adopted-lan) and skips here. Unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, trySh, uciChanges, waitFor, configSnapshot, changedConfigs } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, COLUMN, ON_AP, rowId, expectColumn, uplinkOf } from './lib/dut';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const st = () =>
  JSON.parse(sh(GW, 'ubus call network.interface.wwan status')) as {
    up: boolean;
    'ipv4-address'?: { address: string }[];
    route?: { target: string; nexthop: string }[];
  };
const online = () => /[1-9] packets received/.test(trySh(GW, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');
async function rerun(page: Page) {
  const b = main(page).getByRole('button', { name: 'Re-run', exact: true });
  await expect(b).toBeEnabled({ timeout: 60_000 });
  await b.click();
  await expect(b).toBeEnabled({ timeout: 60_000 });
}
const finding = (page: Page, text: string | RegExp) => main(page).locator('.doc-row').filter({ hasText: text });

test.beforeAll(expectColumn);
test.afterAll(() => {
  if (ON_AP) return; // ND1-MON stops nothing on R2
  if (!st().up) {
    console.log('ND1 afterAll: ifup wwan');
    sh(GW, 'ifup wwan');
  }
});

test(`@mutate @nd1 ${rowId('ND1')} Network Doctor Re-run: double NAT, a logged error, and WAN down/up match the router`, async ({
  page
}) => {
  test.setTimeout(400_000);
  test.skip(ON_AP, 'Gateway row (stops the uplink): on an AP column ND1-MON below');
  expect(uciChanges(GW), 'start clean').toBe('');
  const cfg0 = configSnapshot(GW);
  const s = st();
  const ip = s['ipv4-address']?.[0]?.address ?? '';
  const gw = s.route?.find((r) => r.target === '0.0.0.0')?.nexthop ?? '';
  expect(ip && gw, 'uplink address and gateway').toBeTruthy();
  await signIn(page, GW);
  await openRoute(page, 'network-doctor');
  await rerun(page);
  await expect(finding(page, 'Internet connection is up.')).toBeVisible();
  const nat = finding(page, 'This router is behind another router (double NAT).');
  await expect(nat).toBeVisible();
  await expect(nat).toContainText(`WAN address ${ip} comes from ${gw}`);

  const mark = `hilnd${Date.now()}`;
  sh(GW, `logger -t hil -p daemon.err "${mark} injected error"`);
  await page.waitForTimeout(3000);
  await expect(main(page), 'not before Re-run').not.toContainText(mark);
  proof('ND1', 'Re-run reads the router again');
  proof('ND1', 'an error in the log is quoted');
  await rerun(page);
  await expect(finding(page, /error-level events? in the recent system log/), 'logged error reported').toContainText(
    mark
  );

  sh(GW, 'ubus call network.interface.wwan down');
  expect(await waitFor(() => !st().up, 20_000)).toBe(true);
  await rerun(page);
  await expect(finding(page, 'Internet connection (WAN) is down.')).toBeVisible();
  await expect(finding(page, 'Internet connection (WAN) is down.')).toContainText('Critical');
  proof('ND1', 'the internet line stopped: critical');
  sh(GW, 'ubus call network.interface.wwan up');
  expect(await waitFor(() => st().up, 60_000), 'wwan up again').toBe(true);
  expect(await waitFor(() => online(), 30_000), 'online again').toBe(true);
  await rerun(page);
  await expect(finding(page, 'Internet connection is up.'), 'healthy again').toContainText('Healthy');
  proof('ND1', 'started: healthy');
  expect(uciChanges(GW), 'read-only').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(GW)), '/etc/config unchanged').toEqual([]);
  proof('ND1', 'nothing is written');
});

test(`@mutate @nd1 ${rowId('ND1')} AP Network Doctor Re-run: internet through the LAN from R1, no double NAT, a logged error shows; read-only`, async ({
  page
}) => {
  test.setTimeout(240_000);
  test.skip(!ON_AP, 'AP columns only (the Gateway column runs ND1 above)');
  expect(uciChanges(DUT), 'start clean').toBe('');
  const cfg0 = configSnapshot(DUT);
  const up = uplinkOf(DUT);
  expect(up, 'R2 routes via R1 on its LAN').toMatchObject({ iface: 'lan', nexthop: GW });
  await signIn(page, DUT);
  await openRoute(page, 'network-doctor');
  await rerun(page);
  await expect(finding(page, `Internet comes through the LAN from ${GW} (access point).`)).toBeVisible();
  await expect(finding(page, 'This router is behind another router (double NAT).'), 'an AP does no NAT').toHaveCount(0);
  await expect(
    finding(page, 'Internet connection (WAN) is down.'),
    'the turned-off WAN port is not reported as an outage'
  ).toHaveCount(0);
  if (COLUMN === 'adopted') {
    proof('ND1-ADP', 'internet through the main router: said so');
    proof('ND1-ADP', 'no word of another router in front');
  }
  const mark = `hilnd${Date.now()}`;
  sh(DUT, `logger -t hil -p daemon.err "${mark} injected error"`);
  await page.waitForTimeout(3000);
  await expect(main(page), 'not before Re-run').not.toContainText(mark);
  await rerun(page);
  await expect(finding(page, /error-level events? in the recent system log/), 'logged error reported').toContainText(
    mark
  );
  proof(rowId('ND1'), 'an error in the log is quoted');
  if (COLUMN === 'monitored') {
    proof('ND1-MON', 'Re-run reads the router again');
    // Its line to the internet stops: nothing leaves R2 except to the LAN. The rule removes itself after three minutes.
    sh(
      DUT,
      `nft add table inet hil_nd1; nft add chain inet hil_nd1 out '{ type filter hook output priority 0; }'; nft add rule inet hil_nd1 out oifname "br-lan" ip daddr != 192.168.0.0/16 drop; (sleep 180; nft delete table inet hil_nd1) >/dev/null 2>&1 </dev/null &`
    );
    try {
      await rerun(page);
      await expect(
        main(page)
          .locator('.doc-row')
          .filter({ hasText: 'Critical' })
          .filter({ hasText: /internet/i })
      ).toBeVisible();
      proof('ND1-MON', 'the internet line stopped: critical');
    } finally {
      trySh(DUT, 'nft delete table inet hil_nd1');
    }
    await rerun(page);
    await expect(finding(page, `Internet comes through the LAN from ${GW} (access point).`)).toContainText('Healthy');
    proof('ND1-MON', 'started: healthy');
  }
  console.log(
    `${rowId('ND1')} findings: ${(await main(page).locator('.doc-row').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 90)).join(' | ')}`
  );
  expect(uciChanges(DUT), 'read-only').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(DUT)), 'R2 /etc/config unchanged').toEqual([]);
  proof(rowId('ND1'), 'nothing is written');
});
