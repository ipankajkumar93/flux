// S0 lockout rows: changing the Gateway's LAN IP. Unconfirmed, the router must come back on its old
// address by itself (byte-exact); confirmed through Flux's hand-off, the new address is real (UCI, kernel,
// DHCP option 3) and Flux works there. The harness then restores 192.168.1.1 over SSH.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { execFileSync } from 'node:child_process';
import { test, expect } from '@playwright/test';
import {
  GW as GW_IP,
  sh,
  trySh,
  uciGet,
  uciChanges,
  configSnapshot,
  changedConfigs,
  reachable,
  waitFor
} from './lib/router';
import { signIn, openRoute, keepChanges, clickIfShown, base } from './lib/ui';
import { askDhcp } from './lib/dhcpAsk';
import { DUT, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

test.describe.configure({ mode: 'serial' });
const NEW_IP = '192.168.1.5';
/** network.lan.ipaddr without a /prefix (25.12 stores CIDR, e.g. 192.168.1.1/24). */
const lanHost = (ip: string) => uciGet(ip, 'network.lan.ipaddr').split('/')[0];

async function changeLanIp(page: import('@playwright/test').Page) {
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await page.locator('.main').getByRole('textbox', { name: 'Router address' }).fill(NEW_IP);
  await page.locator('.main').getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: /Apply with rollback timer/ }));
  await expect(page.locator('[role="dialog"][aria-labelledby="ca-title"]')).toBeVisible({ timeout: 60_000 });
}

// The temporary address belongs to whichever router this column moves (R1 or R2): forget its old host key,
// or ssh refuses the other router there and the move looks like it never went live.
test.beforeAll(() => {
  execFileSync('ssh-keygen', ['-R', NEW_IP, '-f', 'tests/hil/.results/known_hosts'], { stdio: 'ignore' });
});

test.afterAll(async () => {
  // Safety net: whatever happened, put the router back on its own address.
  if (!reachable(DUT) && reachable(NEW_IP)) {
    trySh(
      NEW_IP,
      `uci set network.lan.ipaddr='${DUT}/24'; uci commit network; (sleep 2; /etc/init.d/network reload) >/dev/null 2>&1 &`
    );
    await waitFor(() => reachable(DUT), 90_000, 3000);
  }
});

test(`@mutate @s0w ${rowId('L4-RB')} LAN IP change NOT confirmed: the router returns to its old address by itself, byte-exact`, async ({
  page
}) => {
  test.setTimeout(420_000);
  expect(lanHost(DUT)).toBe(DUT);
  expect(uciChanges(DUT)).toBe('');
  const before = configSnapshot(DUT);
  await changeLanIp(page);
  const dlg = await page.locator('[role="dialog"][aria-labelledby="ca-title"]').innerText();
  expect(dlg, 'the dialog points to the new address').toContain(NEW_IP);
  expect(await waitFor(() => reachable(NEW_IP), 60_000, 3000), 'the new address went live').toBe(true);
  proof(rowId('L4-RB'), 'the new address answers during the countdown');
  // Never open the new address: rpcd must roll back on its own.
  expect(await waitFor(() => reachable(DUT) && lanHost(DUT) === DUT, 240_000, 5000), 'back on the old address').toBe(
    true
  );
  proof(rowId('L4-RB'), 'not kept: the old address is back by itself');
  await page.waitForTimeout(5000);
  expect(changedConfigs(before, configSnapshot(DUT)), 'byte-exact after rollback').toEqual([]);
  proof(rowId('L4-RB'), 'every configuration file is byte for byte as before');
  expect(reachable(NEW_IP), 'the new address is gone').toBe(false);
  // rpcd puts the unconfirmed change back into this test's own (ended) session staging, as LuCI shows it:
  // remove exactly that leftover so the next row starts clean.
  const left = sh(DUT, `grep -l "network.lan.ipaddr='${NEW_IP}" /var/run/rpcd/uci-*/network 2>/dev/null; true`);
  console.log(`L4-RB rolled-back change left staged in: ${left || '(nothing)'}`);
  if (left) sh(DUT, `rm -f ${left.split('\n').join(' ')}`);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  // An AP is still in the mesh with the Gateway after the rollback.
  expectColumn();
  await signIn(page, DUT, 'local-network');
  await expect(page.locator('.main').getByRole('textbox', { name: 'Router address' })).toHaveValue(DUT, {
    timeout: 30_000
  });
  proof(rowId('L4-RB'), 'Flux and SSH work at the old address');
});

test(`@mutate @s0w ${rowId('L4')} LAN IP change confirmed at the new address: UCI, kernel, DHCP option 3, Flux works there`, async ({
  page
}) => {
  // On R2 the Gateway reaches its AP at this address (flux.mesh nodes): a kept move is a separate,
  // user-approved row (PLAN-AP-COLUMNS.md, LAN-MOVE-ADP), never a re-run of this one.
  test.skip(ON_AP, 'AP columns: proven by LAN-MOVE below');
  test.setTimeout(420_000);
  expect(lanHost(DUT)).toBe(DUT);
  await changeLanIp(page);
  await page
    .locator('[role="dialog"][aria-labelledby="ca-title"]')
    .getByRole('link', { name: new RegExp(NEW_IP) })
    .click();
  await page.waitForURL(new RegExp(`^https://${NEW_IP.replace(/\./g, '\\.')}/`), { timeout: 60_000 });
  await keepChanges(page, 120_000);
  await page.waitForTimeout(140_000 - 120_000);
  // S-22: the handed-over session became a normal sign-in once the router accepted Keep.
  await expect(page.locator('button.auth-submit'), 'still signed in at the new address').toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('flux-handoff-pending'))).toBeNull();
  proof('L4', 'the page moves to the new address and asks there to keep');

  // Flux keeps 25.12's CIDR form (no stray netmask option next to it).
  expect(uciGet(NEW_IP, 'network.lan.ipaddr')).toBe(`${NEW_IP}/24`);
  expect(uciGet(NEW_IP, 'network.lan.netmask')).toBe('');
  expect(uciChanges(NEW_IP)).toBe('');
  expect(sh(NEW_IP, 'ip -4 addr show br-lan')).toContain(`inet ${NEW_IP}/24`);
  expect(sh(NEW_IP, 'cat /var/etc/dnsmasq.conf.*'), 'dnsmasq still serves the LAN').toContain('dhcp-range=set:lan,');
  expect(reachable(DUT), 'old address gone').toBe(false);
  expect(askDhcp()?.server, 'a device gets its address from the new one').toBe(NEW_IP);
  proof('L4', 'new address live, dnsmasq serves it');
  expect(askDhcp()?.router).toBe(NEW_IP);
  proof('L4', 'a device that renews gets the new gateway');
  await page.goto(base(NEW_IP) + '#local-network');
  await signIn(page, NEW_IP, 'local-network');
  await expect(page.locator('.main').getByRole('textbox', { name: 'Router address' })).toHaveValue(NEW_IP);
  proof('L4', 'kept: address and mask in the configuration, Flux works there');

  // Restore for the next rows.
  sh(
    NEW_IP,
    `uci set network.lan.ipaddr='${DUT}/24'; uci commit network; (sleep 2; /etc/init.d/network reload) >/dev/null 2>&1 &`
  );
  expect(await waitFor(() => reachable(DUT), 90_000, 3000), `restored to ${DUT}`).toBe(true);
});

// LAN-MOVE-ADP / -MON (user-approved 2026-12-24): a KEPT LAN address change on the AP, confirmed at the new
// address; the Gateway must still find and manage it there; then moved back the same way through Flux.
async function moveKept(page: import('@playwright/test').Page, from: string, to: string) {
  await signIn(page, from);
  await openRoute(page, 'local-network');
  const addr = page.locator('.main').getByRole('textbox', { name: 'Router address' });
  await expect(addr).toHaveValue(from);
  await expect(
    page.locator('.main').getByRole('textbox', { name: 'Subnet mask' }),
    "mask = the router's /24"
  ).toHaveValue('255.255.255.0');
  await addr.fill(to);
  await page.locator('.main').getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: /Apply with rollback timer/ }));
  const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  await expect(dlg).toBeVisible({ timeout: 60_000 });
  await dlg.getByRole('link', { name: new RegExp(to.replace(/\./g, '\\.')) }).click();
  await page.waitForURL(new RegExp(`^https?://${to.replace(/\./g, '\\.')}/`), { timeout: 60_000 });
  await keepChanges(page, 150_000);
  expect(await waitFor(() => reachable(to) && uciChanges(to) === '', 60_000, 3000), `kept at ${to}`).toBe(true);
}
const gwNodes = () =>
  (
    JSON.parse(sh(GW_IP, `ubus call flux.mesh nodes '{"refresh":true}'`, 60_000)) as {
      nodes: { ip: string; mac: string; role: string; mode: string; online: boolean; self: boolean }[];
    }
  ).nodes;

test(`@mutate @s0w ${rowId('LAN-MOVE')} AP LAN address change kept: R2 at the new address, Gateway still manages it; moved back`, async ({
  page
}) => {
  test.skip(!ON_AP, 'AP columns only (the Gateway column has L4)');
  test.setTimeout(900_000);
  const before = configSnapshot(DUT);
  const mac = sh(DUT, 'cat /sys/class/net/br-lan/address').trim().toUpperCase();
  const ip0 = uciGet(DUT, 'network.lan.ipaddr');
  try {
    await moveKept(page, DUT, NEW_IP);
    proof(rowId('L4'), 'the page moves to the new address and asks there to keep');
    // Flux keeps the router's own form: CIDR stays CIDR, ipaddr + netmask stays that way.
    expect(uciGet(NEW_IP, 'network.lan.ipaddr')).toBe(ip0.includes('/') ? `${NEW_IP}/${ip0.split('/')[1]}` : NEW_IP);
    expect(sh(NEW_IP, 'ip -4 addr show br-lan')).toContain(`inet ${NEW_IP}/24`);
    expect(reachable(DUT), 'old address gone').toBe(false);
    proof(rowId('L4'), 'new address live, the old one gone');
    await signIn(page, NEW_IP, 'local-network');
    await expect(page.locator('.main').getByRole('textbox', { name: 'Router address' })).toHaveValue(NEW_IP, {
      timeout: 30_000
    });
    proof(rowId('L4'), 'kept: address and mask in the configuration, Flux works there');
    proof(rowId('LAN-MOVE'), 'kept: the access point answers at the new address only');
    expect(uciGet(NEW_IP, 'flux.mesh.role'), 'still in the mesh').toBe('agent');
    expect(
      sh(NEW_IP, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo ok || echo down').trim(),
      'internet through the Gateway'
    ).toBe('ok');
    proof(rowId('L4'), 'still in the mesh, internet through the Gateway');
    let me: ReturnType<typeof gwNodes>[number] | undefined;
    expect(
      await waitFor(
        () => (me = gwNodes().find((n) => n.mac.toUpperCase() === mac && n.ip === NEW_IP)) !== undefined,
        180_000,
        10_000
      ),
      `Gateway finds the AP at ${NEW_IP}`
    ).toBe(true);
    console.log(`LAN-MOVE Gateway sees: ${JSON.stringify(me)}`);
    expect(me!.online, 'online on the Gateway').toBe(true);
    expect(
      gwNodes().filter((n) => n.mac.toUpperCase() === mac),
      'listed once'
    ).toHaveLength(1);
    proof(rowId('LAN-MOVE'), 'the Gateway finds it there and still manages it, listed once');
    await moveKept(page, NEW_IP, DUT);
  } finally {
    if (!reachable(DUT) && reachable(NEW_IP)) {
      console.log('LAN-MOVE: restoring the address over ssh');
      trySh(
        NEW_IP,
        `uci set network.lan.ipaddr='${ip0}'; uci commit network; (sleep 2; /etc/init.d/network reload) >/dev/null 2>&1 &`
      );
      await waitFor(() => reachable(DUT), 120_000, 3000);
    }
  }
  expect(changedConfigs(before, configSnapshot(DUT)), 'byte-exact after moving back').toEqual([]);
  expect(
    await waitFor(
      () => gwNodes().some((n) => n.mac.toUpperCase() === mac && n.ip === DUT && n.online),
      180_000,
      10_000
    ),
    'Gateway sees it back at its address'
  ).toBe(true);
  proof(rowId('LAN-MOVE'), 'moved back: the old address answers, configuration as before');
  expectColumn();
});
