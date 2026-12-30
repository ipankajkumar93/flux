// Local Network > IP & DHCP on the Gateway (R1): the controls L1/L4 do not cover. Every Apply goes
// through the rollback timer (Keep). R2's own dnsmasq is stopped (runtime only) so every DHCP answer
// a probe client gets comes from R1; it is started again afterwards.
//  LD1 Custom DHCP DNS (Option 6) 192.168.1.53 → dhcp.lan dhcp_option '6,192.168.1.53' + dnsmasq
//      dhcp-option; removed → gone.
//  LD2 Hand out addresses off → DHCPv4 + RA/DHCPv6 off in UCI, dnsmasq has no lan dhcp-range and a real
//      client gets no lease; on → a lease again.
//  LD3 Subnet mask 255.255.254.0 would overlap R1's Wi-Fi uplink (192.168.0.x): refused, nothing staged
//      or written. (Every wider mask overlaps it too, and a narrower one cuts the laptop at .132 off.)
// network + dhcp byte-exact at the end of each row.
// HIL_COLUMN=monitored re-runs LD2 only (tests/hil/lib/dut.ts; LD1/LD3 are Gateway rows). On R2 the
// switch starts OFF (dhcp.lan.ignore=1, every lease comes from R1), so the row runs the other way round:
//  - before: switch unchecked = R2's uci; R2's dnsmasq has no lan dhcp-range; a client on R2's Wi-Fi
//    (R1's radio, pinned to R2's BSSID) gets its lease from R1;
//  - on: since HW-57 (U-MON-DHCPOFF) Flux asks first ("Hand out addresses on this access point too?"):
//    Cancel leaves the switch off with nothing staged or written; "Turn on DHCP" then Apply + Keep →
//    dhcp.lan.ignore no longer 1 and R2's dnsmasq has a lan dhcp-range. No client is
//    probed while it is on: R1 and R2 would both answer (two DHCP servers on one LAN for ~1-2 min; the
//    lab's other clients keep their R1 leases, which they renew by unicast to R1);
//  - off → Apply + Keep: ignore=1, no lan range, the client's lease comes from R1 again; R2 network + dhcp
//    byte-exact. R1's dnsmasq is never stopped. User go-ahead given 2026-12-24 (DHCP change on the lab LAN).
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, configSnapshot, sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { askDhcp } from './lib/dhcpAsk';
import { expectRefused } from './lib/refused';
import { signIn, openRoute, keepChanges, clickIfShown } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.skip(COLUMN === 'adopted', 'DHCP is Managed by Gateway on an Adopted AP: LAN-LOCK-ADP');
test.beforeAll(expectColumn);

test.describe.configure({ mode: 'serial' });
const main = (page: Page) => page.locator('.main');
const dnsmasq = () => trySh(DUT, 'cat /var/etc/dnsmasq.conf.*') ?? '';
const snap = () => ({ network: sh(DUT, 'uci export network'), dhcp: sh(DUT, 'uci export dhcp') });
let s0 = { network: '', dhcp: '' };
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  s0 = snap();
  // Gateway column only: R2 must not answer DHCP. On an AP column the peer is R1, the lab's DHCP server.
  if (!ON_AP) sh(AP, '/etc/init.d/dnsmasq stop');
});
test.afterAll(() => {
  cleanupProbe(PEER);
  if (!ON_AP) trySh(AP, '/etc/init.d/dnsmasq start');
  const now = snap();
  for (const c of ['network', 'dhcp'] as const) {
    if (now[c] !== s0[c]) {
      console.log(`LD afterAll: restoring ${c}`);
      sh(DUT, `uci import ${c} <<'EOF'\n${s0[c]}\nEOF\nuci commit ${c}; true`);
    }
  }
  // Not `reload_config`: it sees nothing to do after a Flux apply.
  for (const c of ['network', 'dhcp'])
    sh(DUT, `ubus call service event '{"type":"config.change","data":{"package":"${c}"}}'`);
});

async function applyKeep(page: Page, risk = false) {
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  // The LAN-subnet risk dialog takes a moment to open (it reads the clients first).
  if (risk)
    await page
      .getByRole('dialog', { name: 'Confirm LAN connection change' })
      .getByRole('button', { name: 'Apply with rollback timer' })
      .click({ timeout: 30_000 });
  else await clickIfShown(page.getByRole('button', { name: /Apply with rollback|Apply anyway|Continue/ }));
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing staged').toBe(true);
}
/** Turning DHCP off is a risk: the page says so before the countdown. */
async function applyDhcpOff(page: Page) {
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  const ask = page
    .getByRole('dialog')
    .filter({ hasText: 'Disabling the LAN DHCP server stops automatic IP assignment' });
  await expect(ask).toBeVisible({ timeout: 30_000 });
  expect(uciGet(GW, 'dhcp.lan.ignore'), 'nothing written yet').not.toBe('1');
  proof('LD2', 'Apply warns before DHCP goes off');
  await ask.getByRole('button', { name: 'Apply with rollback timer' }).click();
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing staged').toBe(true);
}
/** BSSID of the DUT's 2.4 GHz vif on an AP column ('' on the Gateway: no pin, as before). */
const pin = () => (ON_AP ? sh(DUT, 'cat /sys/class/net/phy0-ap0/address').trim() : '');
const probe = () =>
  probeWifi(
    PEER,
    'phy0',
    uciGet(DUT, 'wireless.default_radio0.ssid'),
    uciGet(DUT, 'wireless.default_radio0.key'),
    'psk',
    true,
    pin()
  );
const byteExact = (what: string) => {
  const now = snap();
  for (const c of ['network', 'dhcp'] as const)
    if (now[c] !== s0[c]) console.log(`${what} ${c} differs:\n--- start\n${s0[c]}\n--- now\n${now[c]}`);
  expect(now, `${what}: network + dhcp byte-exact`).toEqual(s0);
};

test('@mutate @ld1 LD1 Custom DHCP DNS (Option 6) → dhcp_option + dnsmasq; removed again', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(600_000);
  await signIn(page, GW);
  await openRoute(page, 'local-network');
  const row = main(page).locator('.form-row').filter({ hasText: 'Custom DHCP DNS (Option 6)' });
  sh(GW, "uci add_list dhcp.lan.dhcp_option='43,hil-other'; uci commit dhcp; /etc/init.d/dnsmasq reload");
  await page.reload();
  const start = configSnapshot(GW);
  await expectRefused(page, start, ['dns.example', '1.2.3', '300.1.1.1'], async (v) => {
    await page.reload();
    await row.getByRole('textbox').fill(v);
    await row.getByRole('textbox').press('Enter');
    await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  });
  proof('LD1', 'text that is no address is refused');
  await page.reload();
  await row.getByRole('textbox').fill('192.168.1.53');
  await row.getByRole('textbox').press('Enter');
  await applyKeep(page);
  expect(sh(GW, 'uci -q get dhcp.lan.dhcp_option || true')).toContain('6,192.168.1.53');
  expect(await waitFor(() => /dhcp-option=lan,6,192\.168\.1\.53/.test(dnsmasq()), 30_000), dnsmasq()).toBe(true);
  expect(sh(GW, 'uci -q get dhcp.lan.dhcp_option || true')).toContain('43,hil-other');
  proof('LD1', 'other DHCP options stay');
  expect(askDhcp()?.dns, 'what a device gets').toBe('192.168.1.53');
  proof('LD1', 'the typed server goes to devices as DNS (Option 6)');
  await openRoute(page, 'local-network');
  await main(page)
    .locator('.form-row')
    .filter({ hasText: 'Custom DHCP DNS (Option 6)' })
    .getByRole('button', { name: 'Remove 192.168.1.53' })
    .click();
  await applyKeep(page);
  expect(await waitFor(() => !/dhcp-option=lan,6,/.test(dnsmasq()), 30_000), 'dnsmasq without it').toBe(true);
  expect(askDhcp()?.dns, 'the router again').toBe(GW);
  sh(GW, "uci del_list dhcp.lan.dhcp_option='43,hil-other'; uci commit dhcp; /etc/init.d/dnsmasq reload");
  byteExact('LD1');
  proof('LD1', 'removed: devices get the router again, dhcp byte for byte as before');
});

test(`@mutate @ld2 ${rowId('LD2')} Hand out addresses (DHCP) off → no lease from R1; on → lease again`, async ({
  page
}) => {
  test.setTimeout(900_000);
  if (ON_AP) return monitoredLd2(page);
  await signIn(page, GW);
  await openRoute(page, 'local-network');
  const sw = main(page).getByRole('checkbox', { name: 'Hand out addresses (DHCP)' });
  await sw.uncheck({ force: true });
  await applyDhcpOff(page);
  console.log(`LD2 off: ${sh(GW, "uci show dhcp.lan | grep -E 'ignore|dhcpv4|dhcpv6|\\.ra='").replace(/\n/g, ' | ')}`);
  expect(uciGet(GW, 'dhcp.lan.ignore')).toBe('1');
  expect(await waitFor(() => !/dhcp-range=set:lan,/.test(dnsmasq()), 30_000), 'dnsmasq has no lan range').toBe(true);
  const off = probe();
  expect(off.joined, off.detail).toBe(true);
  expect(off.lease, `no lease while DHCP is off (${off.detail})`).toBe('');
  expect(askDhcp(), 'nobody answers on the cable either').toBeNull();
  expect(
    await waitFor(() => !/"br-lan"/.test(sh(GW, 'ubus call dhcp ipv6ra')), 30_000),
    'no router advertisements'
  ).toBe(true);
  proof('LD2', 'off: a device joins but gets no address, no IPv6 advertisements');
  await openRoute(page, 'local-network');
  await main(page).getByRole('checkbox', { name: 'Hand out addresses (DHCP)' }).check({ force: true });
  await applyKeep(page);
  expect(await waitFor(() => /dhcp-range=set:lan,/.test(dnsmasq()), 30_000), 'lan range back').toBe(true);
  const on = probe();
  expect(on.leaseServer, on.detail).toBe(GW);
  proof('LD2', 'on: a device gets an address from this router');
  byteExact('LD2');
  proof('LD2', 'dhcp is byte for byte as before');
});

test('@mutate @ld3 LD3 Subnet mask 255.255.254.0 overlaps the Wi-Fi uplink → refused, nothing written', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row (R1 Wi-Fi uplink)');
  test.setTimeout(600_000);
  const wwan = sh(GW, "ip -4 addr show phy1-sta0 | sed -n 's/.*inet \\([0-9.]*\\).*/\\1/p'").trim();
  expect(wwan.startsWith('192.168.0.'), `uplink ${wwan} is inside 192.168.0.0/23`).toBe(true);
  await signIn(page, GW);
  await openRoute(page, 'local-network');
  await main(page)
    .locator('.form-row')
    .filter({ hasText: /^\s*Subnet mask/ })
    .getByRole('textbox')
    .fill('255.255.254.0');
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Confirm LAN connection change' })
    .getByRole('button', { name: 'Apply with rollback timer' })
    .click({ timeout: 30_000 });
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /overlaps active interface wwan/ })
      .first()
  ).toBeVisible({ timeout: 30_000 });
  proof('LD3', "a mask that takes in the uplink's network is refused and names it");
  await page.waitForTimeout(5000);
  expect(uciChanges(GW), 'nothing staged').toBe('');
  expect(sh(GW, 'ip -4 addr show br-lan'), 'kernel still /24').toContain('192.168.1.1/24');
  expect(await page.locator('[role="dialog"][aria-labelledby="ca-title"]').count(), 'no rollback started').toBe(0);
  byteExact('LD3');
  proof('LD3', 'the address stays as it was, nothing staged');
});

/** LD2 on a Monitored AP (R2 = DUT, DHCP off at the start): off is checked, on then off, byte-exact. */
async function monitoredLd2(page: Page) {
  expect(uciGet(DUT, 'dhcp.lan.ignore'), 'precondition: R2 hands out no addresses').toBe('1');
  expect(dnsmasq(), 'R2 dnsmasq has no lan range').not.toMatch(/dhcp-range=set:lan,/);
  const before = probe();
  expect(before.joined, before.detail).toBe(true);
  expect(before.leaseServer, `off: the lease comes from R1 (${before.detail})`).toBe(PEER);
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  const sw = () => main(page).getByRole('checkbox', { name: 'Hand out addresses (DHCP)' });
  await expect(sw(), 'switch = R2 uci (off)').not.toBeChecked();
  await expect(sw(), 'editable on a Monitored AP').toBeEnabled();

  // HW-57: turning it on asks first (the Gateway already hands out addresses). Cancel: still off, nothing staged.
  const ask = page.getByRole('dialog', { name: 'Hand out addresses on this access point too?' });
  await sw().click({ force: true });
  await expect(ask, 'confirm before a second DHCP server').toBeVisible();
  await expect(ask).toContainText(`The Gateway (${PEER}) already hands out addresses on this network`);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toBeHidden();
  await expect(sw(), 'Cancel leaves it off').not.toBeChecked();
  await expect(main(page).getByRole('button', { name: 'Apply', exact: true }), 'nothing to apply').toBeDisabled();
  expect(uciChanges(DUT), 'Cancel staged nothing').toBe('');
  expect(snap(), 'Cancel wrote nothing').toEqual(s0);
  proof('LD2-MON', 'turning it on asks first and names the Gateway as the other server');

  await sw().click({ force: true });
  await ask.getByRole('button', { name: 'Turn on DHCP' }).click();
  await expect(sw()).toBeChecked();
  await applyKeep(page);
  console.log(
    `LD2-MON on: ${sh(DUT, "uci show dhcp.lan | grep -E 'ignore|dhcpv4|dhcpv6|\\.ra='; true").replace(/\n/g, ' | ')}`
  );
  expect(uciGet(DUT, 'dhcp.lan.ignore'), 'on: ignore cleared').not.toBe('1');
  expect(await waitFor(() => /dhcp-range=set:lan,/.test(dnsmasq()), 30_000), 'on: R2 dnsmasq has a lan range').toBe(
    true
  );
  // Asked from R1: its question does not reach its own server, only R2's.
  const own = askDhcp({ via: PEER });
  expect(own?.server, 'the access point itself answers').toBe(DUT);
  proof('LD2-MON', "on: the access point's own server answers");

  await openRoute(page, 'local-network');
  await sw().uncheck({ force: true });
  await applyKeep(page);
  expect(uciGet(DUT, 'dhcp.lan.ignore')).toBe('1');
  expect(await waitFor(() => !/dhcp-range=set:lan,/.test(dnsmasq()), 30_000), 'off: no lan range again').toBe(true);
  const after = probe();
  expect(after.leaseServer, `off again: the lease comes from R1 (${after.detail})`).toBe(PEER);
  byteExact(rowId('LD2'));
  proof('LD2-MON', 'off again: no address from it, configuration as before');
}
