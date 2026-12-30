// LAN > Interfaces on the Gateway (R1). The management interface is protected: Restart on lan is
// refused, Stop on lan asks first (cancelled here). On the Wi-Fi uplink wwan, Restart / Stop / Start
// are checked in netifd (uptime, up/down) and with the router's own ping. Nothing is staged.
// HIL_COLUMN=monitored runs IF1-MON on R2 (tests/hil/lib/dut.ts): lan is R2's only path (management and
// internet through R1), so only the protection is exercised there (Restart refused, Stop asks and is
// cancelled, lan never restarts); R2 has no uplink interface of its own to cycle. wan/wan6 rows are logged
// (IF2 decision). The Adopted column has IF1-ADP (s2-adopted-lan) and skips here. Unset = the Gateway.
import { test, expect, type Page } from '@playwright/test';
import { sh, trySh, uciChanges, waitFor, configSnapshot, changedConfigs } from './lib/router';
import { signIn, openRoute, toasts } from './lib/ui';
import { DUT, COLUMN, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.skip(COLUMN === 'adopted', 'Adopted AP: IF1-ADP (s2-adopted-lan)');

const main = (page: Page) => page.locator('.main');
const st = (i: string) =>
  JSON.parse(sh(DUT, `ubus call network.interface.${i} status`)) as { up: boolean; uptime?: number };
const online = () => /[1-9] packets received/.test(trySh(DUT, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');
const row = (page: Page, name: string) =>
  main(page)
    .locator('.tbl-desktop tbody tr')
    .filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });

/** Name, address and state of every row are what netifd says. */
async function sameAsNetifd(page: Page) {
  const real = (
    JSON.parse(sh(DUT, 'ubus call network.interface dump')) as {
      interface: { interface: string; up: boolean; 'ipv4-address'?: { address: string; mask: number }[] }[];
    }
  ).interface.filter((i) => i.interface !== 'loopback');
  await page.reload();
  await page
    .getByRole('tab', { name: /^Interfaces \(\d+\)$/ })
    .first()
    .click();
  for (const i of real) {
    await expect(row(page, i.interface), i.interface).toHaveCount(1, { timeout: 30_000 });
    for (const a of i['ipv4-address'] ?? [])
      await expect(row(page, i.interface)).toContainText(`${a.address}/${a.mask}`);
    await expect(
      row(page, i.interface).getByRole('button', { name: i.up ? 'Stop' : 'Start', exact: true })
    ).toHaveCount(1);
  }
}

test.beforeAll(expectColumn);
test.afterAll(() => {
  if (ON_AP) return; // R2 has no wwan; IF1-MON never stops anything
  if (!st('wwan').up) {
    console.log('IF1 afterAll: ifup wwan');
    sh(DUT, 'ifup wwan');
  }
});

test(`@mutate @if1 ${rowId('IF1')} Interfaces: lan protected (Restart refused, Stop asks), wwan Restart / Stop / Start in netifd`, async ({
  page
}) => {
  test.setTimeout(400_000);
  expect(uciChanges(DUT), 'start clean').toBe('');
  const cfg0 = ON_AP ? configSnapshot(DUT) : {};
  if (ON_AP) expect(online(), 'R2 online through R1').toBe(true);
  else expect(st('wwan').up && online(), 'R1 online').toBe(true);
  await signIn(page, DUT);
  await openRoute(page, 'local-network');
  await page
    .getByRole('tab', { name: /^Interfaces \(\d+\)$/ })
    .or(page.getByRole('button', { name: /^Interfaces \(\d+\)$/ }))
    .first()
    .click();

  const lanUp0 = st('lan').uptime ?? 0;
  await row(page, 'lan').getByRole('button', { name: 'Restart', exact: true }).click();
  await expect.poll(() => toasts(page), { timeout: 10_000 }).toContainEqual(expect.stringMatching(/lan/));
  await row(page, 'lan').getByRole('button', { name: 'Stop', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: "Stop 'lan' interface?" });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toBeHidden();
  const lan = st('lan');
  expect(lan.up && (lan.uptime ?? 0) >= lanUp0, 'lan never restarted').toBe(true);
  proof(rowId('IF1'), 'lan: Restart is refused, Stop asks; cancelled, it never stopped');
  if (ON_AP) {
    // R2: no uplink interface to cycle (lan carries management and internet). Log what the table offers
    // on wan/wan6 for the IF2 decision, and prove nothing changed.
    for (const name of ['wan', 'wan6']) {
      const r = row(page, name);
      const n = await r.count();
      console.log(
        `${rowId('IF1')} row ${name}: shown=${n}${n ? ` state="${(await r.locator('.statechip').first().innerText()).trim()}" buttons=${JSON.stringify(await r.getByRole('button').allInnerTexts())}` : ''}`
      );
    }
    console.log(
      `${rowId('IF1')} netifd:`,
      sh(
        DUT,
        "ubus list 'network.interface.*' | sed 's/network.interface.//' | while read i; do printf '%s=%s ' $i $(ubus call network.interface.$i status | jsonfilter -e @.up); done"
      )
    );
    expect(online(), 'R2 still online through R1').toBe(true);
    expect(uciChanges(DUT), 'nothing staged').toBe('');
    expect(changedConfigs(cfg0, configSnapshot(DUT)), 'R2 /etc/config unchanged').toEqual([]);
    await sameAsNetifd(page);
    proof('IF1-MON', "the list is netifd's: names, addresses, state");
    proof('IF1-MON', 'nothing is staged');
    return;
  }

  const up0 = st('wwan').uptime ?? 0;
  await row(page, 'wwan').getByRole('button', { name: 'Restart', exact: true }).click();
  await expect
    .poll(() => toasts(page), { timeout: 15_000 })
    .toContainEqual(expect.stringMatching(/Interface "wwan" updated/));
  expect(
    await waitFor(() => {
      const s = st('wwan');
      return s.up && (s.uptime ?? 1e9) < up0;
    }, 60_000),
    'wwan restarted and up'
  ).toBe(true);
  expect(await waitFor(() => online(), 30_000), 'online after Restart').toBe(true);
  proof('IF1', 'Restart of the uplink: up again with a new start time, online');

  // The list was read while wwan was still connecting (Start shown): read it again.
  await page.reload();
  await page
    .getByRole('tab', { name: /^Interfaces \(\d+\)$/ })
    .or(page.getByRole('button', { name: /^Interfaces \(\d+\)$/ }))
    .first()
    .click();
  await row(page, 'wwan').getByRole('button', { name: 'Stop', exact: true }).click();
  expect(await waitFor(() => !st('wwan').up, 30_000), 'netifd: wwan down').toBe(true);
  expect(online(), 'offline while stopped').toBe(false);
  await page.reload();
  await page
    .getByRole('tab', { name: /^Interfaces \(\d+\)$/ })
    .or(page.getByRole('button', { name: /^Interfaces \(\d+\)$/ }))
    .first()
    .click();
  await row(page, 'wwan').getByRole('button', { name: 'Start', exact: true }).click({ timeout: 30_000 });
  expect(await waitFor(() => st('wwan').up, 60_000), 'netifd: wwan up again').toBe(true);
  expect(await waitFor(() => online(), 30_000), 'online after Start').toBe(true);
  proof('IF1', 'Stop: down and offline; Start: up and online');
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  proof('IF1', 'nothing is staged');
});
