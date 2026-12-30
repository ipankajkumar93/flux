// S0 writes, LAN on the standalone Gateway: DHCP pool/lease time, local DNS names and static leases
// reach dnsmasq, and real clients get the result. R2's own dnsmasq is stopped (runtime only) for these
// rows so every DHCP answer comes from R1; it is started again afterwards.
// HIL_COLUMN=adopted|monitored re-runs L3 only (tests/hil/lib/dut.ts; L1/L2 are Gateway DHCP rows): the
// name lands in R2's dhcp, R2's dnsmasq answers it when R1 asks R2 directly (nslookup <name> 192.168.1.2),
// R2's dhcp is byte-exact afterwards. R2's dnsmasq keeps running on an AP column. Note: R2's Wi-Fi clients
// get their DNS server from R1's lease, so the name is not what they resolve (product question).
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { GW, AP, sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, keepChanges, clickIfShown, pickTab } from './lib/ui';
import { probeWifi, cleanupProbe } from './lib/wifiClient';
import { DUT, PEER, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.describe.configure({ mode: 'serial' });
test.beforeAll(expectColumn);
test.beforeAll(() => {
  if (!ON_AP) sh(AP, '/etc/init.d/dnsmasq stop');
});
/** AP column: R2's dhcp before L3, put back if the row stopped half-way. */
let dhcp0 = '';
test.afterAll(() => {
  if (ON_AP) {
    if (dhcp0 && sh(DUT, 'uci export dhcp') !== dhcp0) {
      console.log('L3 afterAll: restoring R2 dhcp');
      sh(DUT, `uci import dhcp <<'EOF'\n${dhcp0}\nEOF\nuci commit dhcp; /etc/init.d/dnsmasq reload; true`);
    }
    return;
  }
  cleanupProbe(AP);
  trySh(AP, '/etc/init.d/dnsmasq start');
});

// The owner's own Wi-Fi, read when the rows run.
let SSID = '';
let KEY = '';
test.beforeAll(() => {
  if (ON_AP) return;
  SSID = uciGet(GW, 'wireless.default_radio0.ssid');
  KEY = uciGet(GW, 'wireless.default_radio0.key');
});
const dnsmasqConf = () => sh(GW, 'cat /var/etc/dnsmasq.conf.*');

async function applyAndKeep(page: import('@playwright/test').Page) {
  await page.locator('.main').getByRole('button', { name: 'Apply', exact: true }).click();
  const risk = page.getByRole('button', { name: /Apply with rollback|Apply anyway|Continue/ });
  await clickIfShown(risk);
  await keepChanges(page, 120_000);
}

test('@mutate @s0w L1 DHCP pool 120-199 + lease 1h: UCI, dnsmasq dhcp-range, a real lease from the new pool', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row (R2 hands out no addresses)');
  expect(uciChanges(GW)).toBe('');
  sh(
    GW,
    `uci set dhcp.lan.start='100'; uci set dhcp.lan.limit='150'; uci set dhcp.lan.leasetime='12h'; uci commit dhcp; /etc/init.d/dnsmasq reload`
  );
  const start = sh(GW, 'uci export dhcp');
  await signIn(page, GW);
  await openRoute(page, 'local-network');
  const main = page.locator('.main');
  await main.getByRole('textbox', { name: /DHCP pool From/ }).fill('120');
  await main.getByRole('textbox', { name: /DHCP pool To/ }).fill('199');
  await main.getByRole('group', { name: 'Lease time' }).getByRole('button', { name: '1h' }).click();
  await applyAndKeep(page);

  expect(uciGet(GW, 'dhcp.lan.start')).toBe('120');
  expect(uciGet(GW, 'dhcp.lan.limit')).toBe('80');
  expect(uciGet(GW, 'dhcp.lan.leasetime')).toBe('1h');
  expect(uciChanges(GW)).toBe('');
  expect(
    await waitFor(
      () => dnsmasqConf().includes('dhcp-range=set:lan,192.168.1.120,192.168.1.199,255.255.255.0,1h'),
      30_000
    ),
    dnsmasqConf()
  ).toBe(true);
  const j = probeWifi(AP, 'phy0', SSID, KEY, 'psk', true);
  expect(j.leaseServer, j.detail).toBe(GW);
  const last = Number(j.lease.split('.')[3]);
  expect(last >= 120 && last <= 199, `lease ${j.lease} inside 120-199`).toBe(true);
  const left = Number(sh(GW, `echo $(( $(awk '$3 == "${j.lease}" { print $1 }' /tmp/dhcp.leases) - $(date +%s) ))`));
  expect(left > 3300 && left <= 3600, `the lease runs ${left} s more`).toBe(true);
  proof('L1', 'a new device gets an address inside the pool with that time');
  proof('L1', 'pool and lease time reach dnsmasq');
  await page.reload();
  await expect(main.getByRole('textbox', { name: /DHCP pool From/ })).toHaveValue('120', { timeout: 30_000 });
  await expect(main.getByRole('textbox', { name: /DHCP pool To/ })).toHaveValue('199');
  await expect(main.getByRole('group', { name: 'Lease time' }).getByRole('button', { name: '1h' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  proof('L1', 'a reload shows them');
  // Back to the lab baseline pool (set at the start of this row).
  sh(
    GW,
    `uci set dhcp.lan.start='100'; uci set dhcp.lan.limit='150'; uci set dhcp.lan.leasetime='12h'; uci commit dhcp; /etc/init.d/dnsmasq reload`
  );
  expect(sh(GW, 'uci export dhcp'), 'dhcp as before').toBe(start);
  proof('L1', 'back: dhcp as before');
});

test(`@mutate @s0w ${rowId('L3')} Local hostname: dhcp domain section, dnsmasq answers it on ${ON_AP ? 'R2' : 'R1'}`, async ({
  page
}) => {
  const NAME = 'hiltest.lan';
  const IP = '192.168.1.77';
  // AP column: R2 must be clean before (and is compared byte-exact after); the Gateway column clears leftovers as before.
  if (ON_AP) expect(uciChanges(DUT), 'start clean').toBe('');
  if (ON_AP) dhcp0 = sh(DUT, 'uci export dhcp');
  else
    sh(
      GW,
      `for s in $(uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.name='${NAME}'$/\\1/p"); do uci delete dhcp.$s; done; uci commit dhcp; /etc/init.d/dnsmasq reload`
    );
  if (ON_AP)
    expect(sh(DUT, `uci show dhcp | grep -c "\\.name='${NAME}'$" || true`).trim(), `${NAME} not on R2 yet`).toBe('0');
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  const main = page.locator('.main');
  await pickTab(main, 'DNS & Local Names').click();
  await main.getByRole('textbox', { name: 'Hostname', exact: true }).first().fill(NAME); // aria-label, not the placeholder
  await main.getByRole('textbox', { name: 'IP address', exact: true }).first().fill(IP);
  await main.getByRole('button', { name: 'Add hostname' }).click();
  if (
    await page
      .locator('[role="dialog"][aria-labelledby="ca-title"]')
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(
        () => true,
        () => false
      )
  )
    await keepChanges(page, 120_000);
  await page.waitForTimeout(3000);

  const sec = sh(DUT, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.name='${NAME}'$/\\1/p"`);
  expect(sec, 'a dhcp section for the name').not.toBe('');
  expect(uciGet(DUT, `dhcp.${sec}.ip`)).toBe(IP);
  expect(uciChanges(DUT)).toBe('');
  const ans = await waitFor(() => trySh(PEER, `nslookup ${NAME} ${DUT} 2>&1`) ?? '', 30_000);
  expect(ans, 'the DUT DNS answers the new name').toContain(IP);
  expect(sh(DUT, `uci show dhcp | grep -c "\\.name='${NAME}'"`), 'written once').toBe('1');
  proof(rowId('L3'), 'a host name is written once and answered by the router');
  await expect(main).toContainText(NAME);
  // This row's own record: removed again, on the page.
  await main.getByRole('button', { name: `Remove ${NAME}`, exact: true }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^(Remove|Delete)/ }), 3000);
  if (
    await page
      .locator('[role="dialog"][aria-labelledby="ca-title"]')
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(
        () => true,
        () => false
      )
  )
    await keepChanges(page, 120_000);
  expect(await waitFor(() => trySh(DUT, `uci -q get dhcp.${sec}`) === null, 20_000), 'no section left').toBe(true);
  expect(uciChanges(DUT)).toBe('');
  expect(trySh(PEER, `nslookup ${NAME} ${DUT} 2>&1`) ?? '', 'name gone again').not.toContain(IP);
  proof(rowId('L3'), 'removed: no answer and no section left');
  if (ON_AP) {
    expect(sh(DUT, 'uci export dhcp'), 'R2 dhcp byte-exact').toBe(dhcp0);
    expect(uciChanges(DUT), 'nothing staged on R2').toBe('');
  }
});

/** Renews the laptop's wired lease (R2's DHCP is stopped, so R1 answers); returns its IPv4. */
function renewLaptopLease(): string {
  execFileSync('nmcli', ['connection', 'up', 'Wired connection 1'], { timeout: 45_000 }); // fresh DISCOVER (reapply keeps the old lease)
  execFileSync('sleep', ['6']);
  return execFileSync('sh', ['-c', "ip -4 -o addr show enp2s0 | awk '{print $4}' | cut -d/ -f1"], {
    encoding: 'utf8'
  }).trim();
}
const LAPTOP_MAC = execFileSync('cat', ['/sys/class/net/enp2s0/address'], { encoding: 'utf8' }).trim().toLowerCase();

test('@mutate @s0w L2 Active lease -> Make static: dhcp host + dnsmasq dhcp-host; the client keeps the reserved IP', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row (the laptop lease comes from R1)');
  sh(
    GW,
    `for s in $(uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.mac='.*${LAPTOP_MAC}.*'$/\\1/Ip"); do uci delete dhcp.$s; done; uci commit dhcp; /etc/init.d/dnsmasq reload`
  );
  const ip1 = renewLaptopLease();
  expect(
    await waitFor(() => sh(GW, 'cat /tmp/dhcp.leases').toLowerCase().includes(LAPTOP_MAC), 20_000),
    'R1 leased the laptop'
  ).toBe(true);
  await signIn(page, GW);
  await openRoute(page, 'local-network');
  const main = page.locator('.main');
  await main.getByRole('tab', { name: /^Active Leases/ }).click();
  const row = main.getByRole('row').filter({ hasText: new RegExp(LAPTOP_MAC, 'i') });
  await row.getByRole('button', { name: 'Make static' }).click();
  // An optional review/confirm step lives in a dialog; never click another table row's button.
  await clickIfShown(
    page.getByRole('dialog').getByRole('button', { name: /Apply with rollback|Make static|Save|Reserve/ }),
    8000
  );
  if (
    await page
      .locator('[role="dialog"][aria-labelledby="ca-title"]')
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(
        () => true,
        () => false
      )
  )
    await keepChanges(page, 120_000);
  await page.waitForTimeout(3000);

  const sec = sh(GW, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.mac='.*${LAPTOP_MAC}.*'$/\\1/Ip"`);
  expect(sec, 'a dhcp host for the laptop').not.toBe('');
  expect(uciGet(GW, `dhcp.${sec}.ip`)).toBe(ip1);
  expect(uciChanges(GW)).toBe('');
  expect(
    await waitFor(
      () => new RegExp(`dhcp-host=.*${LAPTOP_MAC}.*${ip1.replace(/\./g, '\\.')}`, 'i').test(dnsmasqConf()),
      20_000
    ),
    dnsmasqConf()
  ).toBe(true);
  expect(renewLaptopLease(), 'laptop keeps the reserved address').toBe(ip1);
  proof('L2', 'the device gets the reserved address');
  await openRoute(page, 'devices/static-ip');
  await expect(main).toContainText(new RegExp(LAPTOP_MAC, 'i'), { timeout: 30_000 });
  proof('L2', 'the reservation is in Devices on Static IP');
  // Put dhcp back: the reservation is this row's own (it was missing from the lab baseline before).
  sh(GW, `uci delete dhcp.${sec}; uci commit dhcp; /etc/init.d/dnsmasq reload`);
  expect(sh(GW, 'uci show dhcp').toLowerCase().includes(LAPTOP_MAC), 'reservation removed again').toBe(false);
  expect(
    await waitFor(() => !new RegExp(`dhcp-host=.*${LAPTOP_MAC}`, 'i').test(dnsmasqConf()), 20_000),
    'dnsmasq without it'
  ).toBe(true);
  proof('L2', 'removed: gone from the configuration and from dnsmasq');
});
