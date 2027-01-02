// D1 Devices on the Gateway (R1): rename + static IP for the lab laptop, verified in UCI dhcp, in
// dnsmasq's running config and through DNS on the router; then removed so dhcp is byte-exact again.
// The laptop keeps the address it already has, so the reservation changes nothing for it.
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';

test.describe.configure({ mode: 'serial' });

const LAPTOP_IF = process.env.HIL_LAPTOP_IF ?? 'enp2s0';
const MAC = execFileSync('cat', [`/sys/class/net/${LAPTOP_IF}/address`])
  .toString()
  .trim()
  .toUpperCase();
const IP =
  execFileSync('ip', ['-4', '-br', 'addr', 'show', LAPTOP_IF])
    .toString()
    .match(/(\d+\.\d+\.\d+\.\d+)\//)?.[1] ?? '';
const NAME = 'fluxhil-laptop';
const main = (page: Page) => page.locator('.main');
const hostSection = () =>
  sh(GW, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.mac='\\{0,1\\}${MAC}'\\{0,1\\}$/\\1/Ip"`)
    .trim()
    .split('\n')[0] ?? '';
const resolves = (name: string) => trySh(GW, `nslookup ${name} 127.0.0.1 2>/dev/null | sed -n '/^Name:/,$p'`) ?? '';

let dhcp0 = '';
test.beforeAll(() => {
  expect(IP, `laptop address on ${LAPTOP_IF}`).toMatch(/^192\.168\.1\./);
  expect(uciChanges(GW), 'start clean').toBe('');
  dhcp0 = sh(GW, 'uci export dhcp');
  expect(hostSection(), 'no host entry for the laptop yet').toBe('');
});
test.afterAll(() => {
  if (sh(GW, 'uci export dhcp') !== dhcp0) {
    console.log('D1 afterAll: dhcp differs; removing the laptop host entry over ssh');
    const sec = hostSection();
    if (sec) sh(GW, `uci delete dhcp.${sec}; uci commit dhcp; /etc/init.d/dnsmasq reload`);
  }
});

async function openLaptop(page: Page) {
  await openRoute(page, 'devices');
  const row = main(page).locator('tr').filter({ hasText: IP }).first();
  await expect(row, `laptop ${IP} listed`).toBeVisible({ timeout: 60_000 });
  await row
    .locator('td')
    .first()
    .click({ position: { x: 12, y: 12 } }); // the name cell (the row's middle holds "Reserve <ip>")
  await expect(page.locator('#dr-ip')).toBeVisible({ timeout: 15_000 });
}

test('@mutate @d1 D1 Devices: rename + static IP for the laptop land in dhcp + dnsmasq + DNS; delete leaves dhcp byte-exact', async ({
  page
}) => {
  test.setTimeout(400_000);
  await signIn(page, GW);
  await openLaptop(page);

  // Rename.
  await page.locator('#dr-name').fill(NAME);
  await page.locator('#dr-name').locator('xpath=..').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Device renamed' }).first()).toBeVisible({ timeout: 60_000 });
  expect(await waitFor(() => hostSection() !== '' && uciChanges(GW) === '', 60_000), 'committed host entry').toBe(true);
  const sec = hostSection();
  expect(sh(GW, `uci -q get dhcp.${sec}.name`).trim()).toBe(NAME);

  // Static IP = the address it already has.
  await page.locator('#dr-ip').fill(IP);
  await expect(page.locator('#dr-ip').locator('xpath=..').getByRole('button', { name: 'Save' }))
    .toBeEnabled()
    .catch(() => {});
  if (await page.locator('#dr-ip').locator('xpath=..').getByRole('button', { name: 'Save' }).isEnabled()) {
    await page.locator('#dr-ip').locator('xpath=..').getByRole('button', { name: 'Save' }).click();
    await expect(
      page
        .locator('.toast')
        .filter({ hasText: `Static IP ${IP} saved` })
        .first()
    ).toBeVisible({ timeout: 60_000 });
  }
  expect(
    await waitFor(() => (trySh(GW, `uci -q get dhcp.${sec}.ip`) ?? '').trim() === IP && uciChanges(GW) === '', 60_000),
    'UCI ip'
  ).toBe(true);
  expect(sh(GW, `uci -q get dhcp.${sec}.mac`).trim().toUpperCase()).toBe(MAC);
  // dnsmasq runs it: dhcp-host line + the name answers on the router.
  expect(
    await waitFor(
      () =>
        new RegExp(`dhcp-host=${MAC.toLowerCase()},${IP.replace(/\./g, '\\.')},${NAME}`, 'i').test(
          sh(GW, 'cat /var/etc/dnsmasq.conf.* 2>/dev/null')
        ),
      30_000
    ),
    'dnsmasq dhcp-host'
  ).toBe(true);
  expect(await waitFor(() => resolves(`${NAME}.lan`).includes(IP), 30_000), `${NAME}.lan resolves to ${IP}`).toBe(true);
  proof('D1', 'the name and the reserved address are in dhcp and dnsmasq uses them', 'Gateway');
  proof('D1', "the new name is answered by the router's DNS", 'Gateway');
  await page.reload();
  await openLaptop(page);
  await expect(page.locator('#dr-name')).toHaveValue(NAME, { timeout: 30_000 });
  proof('D1', 'the drawer shows the saved name after a reload', 'Gateway');
  // The laptop still has its address and reaches the router.
  expect(execFileSync('ip', ['-4', '-br', 'addr', 'show', LAPTOP_IF]).toString()).toContain(`${IP}/`);

  // Delete static IP (confirm dialog), then clear the name: dhcp byte-exact as before.
  await page.getByRole('button', { name: new RegExp(`^Delete static IP \\(${IP.replace(/\./g, '\\.')}\\)`) }).click();
  await page
    .getByRole('dialog', { name: /^Delete static IP for / })
    .getByRole('button', { name: /^Delete/ })
    .click();
  await expect(page.locator('.toast').filter({ hasText: 'Static IP removed' }).first()).toBeVisible({
    timeout: 60_000
  });
  expect(
    await waitFor(() => uciChanges(GW) === '' && !(trySh(GW, `uci -q get dhcp.${sec}.ip`) ?? '').trim(), 60_000),
    'ip removed'
  ).toBe(true);
  const left = hostSection();
  console.log(
    `D1 after Delete static IP: host entry ${left ? `kept (${sh(GW, `uci show dhcp.${left}`).replace(/\n/g, ' ')})` : 'removed'}`
  );
  if (left) {
    // The device panel stays open after the delete.
    if (!(await page.locator('#dr-name').isVisible())) await openLaptop(page);
    // Save is off while nothing changed and while the panel still saves (HW-72): type first, the text stays.
    await page.locator('#dr-name').fill('');
    await expect(page.locator('#dr-name').locator('xpath=..').getByRole('button', { name: 'Save' })).toBeEnabled({
      timeout: 40_000
    });
    await page.locator('#dr-name').locator('xpath=..').getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Device renamed' }).first()).toBeVisible({ timeout: 60_000 });
    await waitFor(() => uciChanges(GW) === '', 60_000);
    console.log(
      `D1 after clearing the name: ${hostSection() ? sh(GW, `uci show dhcp.${hostSection()}`).replace(/\n/g, ' ') : 'host entry removed'}`
    );
  }
  // dnsmasq wrote the reserved name into the live lease and keeps answering it from there: a renewal
  // without a client hostname keeps it, until the lease expires (dnsmasq behaviour, LuCI alike). The
  // router's config no longer has it; record what DNS still says.
  expect(sh(GW, 'cat /var/etc/dnsmasq.conf.* 2>/dev/null').toLowerCase(), 'no dhcp-host for the laptop').not.toContain(
    MAC.toLowerCase()
  );
  console.log(
    `D1 NOTE lease keeps the name until it expires: ${sh(GW, `grep -i '${MAC}' /tmp/dhcp.leases || true`)} | resolves: ${resolves(`${NAME}.lan`).includes(IP)}`
  );
  expect(sh(GW, 'uci export dhcp'), 'dhcp byte-exact as before').toBe(dhcp0);
  proof('D1', 'Delete static IP in the drawer removes the reservation; dhcp is byte-identical to before', 'Gateway');
});
