// Gateway + Adopted AP, "joined" stage, on R2's own Flux: Local Network and Diagnostics, read-only.
//  LAN-LOCK-ADP IP & DHCP: "Hand out addresses (DHCP)" is off, locked and says Managed by Gateway, as R2's
//               dhcp.lan.ignore=1 and the dnsmasq config (no lan dhcp-range); Router address / Subnet mask
//               = R2's lan; Active Leases = what R2's own luci-rpc reports (logged: an AP hands out none, so
//               any row there is a stale lease). Nothing written.
//  IF1-ADP      (desktop only: the table is the desktop view) Interfaces: lan (the management path to R2 and the Gateway's path to it) is protected:
//               Restart refused, Stop asks and is cancelled; lan never restarts; nothing staged.
//  ND1-ADP      Network Doctor Re-run: internet comes through the LAN from the Gateway (access point), no
//               double-NAT finding; an error written to R2's log shows up. Nothing written.
// Needs R2 adopted (s1-adopt S1d).
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, uciChanges, configSnapshot, changedConfigs } from './lib/router';
import { signIn, openRoute, toasts, pickTab } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
let cfg0: Record<string, string> = {};
test.beforeAll(() => {
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is adopted (run s1 first)').toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  expect(uciChanges(AP), 'R2 starts clean').toBe('');
  cfg0 = configSnapshot(AP);
});
test.afterEach(() => {
  expect(uciChanges(AP), 'nothing staged on R2').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(AP)), 'R2 /etc/config unchanged').toEqual([]);
});

test("@adplan LAN-LOCK-ADP Adopted AP IP & DHCP: DHCP off + Managed by Gateway like R2's config; leases = R2's own", async ({
  page
}) => {
  test.setTimeout(240_000);
  expect(uciGet(AP, 'dhcp.lan.ignore'), 'R2 hands out no addresses').toBe('1');
  expect(
    trySh(AP, 'cat /var/etc/dnsmasq.conf.* 2>/dev/null | grep -c "^dhcp-range=set:lan" || true'),
    'no lan dhcp-range on R2'
  ).toBe('0');
  await signIn(page, AP);
  await openRoute(page, 'local-network');
  const dhcpRow = main(page).locator('.form-row').filter({ hasText: 'Hand out addresses (DHCP)' }).first();
  const dhcp = dhcpRow.locator('input[type="checkbox"]');
  await expect(dhcp).not.toBeChecked();
  await expect(dhcp, 'cannot be turned on here').toBeDisabled();
  await expect(dhcpRow).toContainText('Managed by Gateway');
  proof('LAN-LOCK-ADP', 'Hand out addresses is off and locked, marked Managed by Gateway');
  const lanIp = uciGet(AP, 'network.lan.ipaddr').split('/')[0];
  expect(lanIp).toBe(AP);
  await expect(main(page).getByRole('textbox', { name: 'Router address' })).toHaveValue(AP);

  const leases =
    (
      JSON.parse(sh(AP, 'ubus call luci-rpc getDHCPLeases')) as {
        dhcp_leases?: { macaddr: string; ipaddr: string; hostname?: string }[];
      }
    ).dhcp_leases ?? [];
  const tab = main(page)
    .getByRole('tab', { name: /^Active Leases \(\s*\d+\s*\)$/ })
    .or(main(page).getByRole('button', { name: /^Active Leases \(\s*\d+\s*\)$/ }))
    .first();
  const shown = Number(/\(\s*(\d+)\s*\)/.exec(await tab.innerText())?.[1]);
  console.log(
    `LAN-LOCK-ADP R2 leases (luci-rpc): ${JSON.stringify(leases)}; /tmp/dhcp.leases: ${trySh(AP, 'cat /tmp/dhcp.leases') ?? '-'}`
  );
  expect(shown, "Active Leases count = R2's own lease list").toBe(leases.length);
  await tab.click();
  for (const l of leases) await expect(main(page)).toContainText(l.ipaddr);
  // HW-50: no Make static on an Adopted AP; the Gateway link instead. DNS & Local Names = Managed by Gateway.
  await expect(main(page).getByRole('button', { name: 'Make static' }), 'no Make static').toHaveCount(0);
  await expect(
    main(page)
      .getByRole('link', { name: /Static addresses are set on the Gateway/ })
      .first()
  ).toBeVisible();
  proof('LAN-LOCK-ADP', "Active Leases are the access point's own and point to the Gateway for static addresses");
  await pickTab(page, 'DNS & Local Names').click();
  await expect(main(page)).toContainText('Managed by Gateway');
  await expect(main(page).getByRole('link', { name: /Open the Gateway \(192\.168\.1\.1\)/ })).toBeVisible();
  await expect(main(page).getByRole('textbox'), 'nothing editable on the DNS tab').toHaveCount(0);
  proof('LAN-LOCK-ADP', 'DNS & Local Names is managed by the Gateway, with a link to it');
});

test('@mutate @adplan IF1-ADP Adopted AP Interfaces: lan protected (Restart refused, Stop asks); lan never restarts', async ({
  page
}) => {
  test.setTimeout(240_000);
  const st = (i: string) =>
    JSON.parse(sh(AP, `ubus call network.interface.${i} status`)) as { up: boolean; uptime?: number };
  const row = (name: string) =>
    main(page)
      .locator('.tbl-desktop tbody tr')
      .filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
  await signIn(page, AP);
  await openRoute(page, 'local-network');
  await main(page)
    .getByRole('tab', { name: /^Interfaces \(\d+\)$/ })
    .or(main(page).getByRole('button', { name: /^Interfaces \(\d+\)$/ }))
    .first()
    .click();
  const lanUp0 = st('lan').uptime ?? 0;
  await row('lan').getByRole('button', { name: 'Restart', exact: true }).click();
  await expect.poll(() => toasts(page), { timeout: 10_000 }).toContainEqual(expect.stringMatching(/lan/));
  await row('lan').getByRole('button', { name: 'Stop', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: "Stop 'lan' interface?" });
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toBeHidden();
  const lan = st('lan');
  expect(lan.up && (lan.uptime ?? 0) >= lanUp0, 'lan never restarted').toBe(true);
  proof('IF1-ADP', 'lan: Restart is refused, Stop asks; cancelled, it never stopped');
  const real = (
    JSON.parse(sh(AP, 'ubus call network.interface dump')) as {
      interface: { interface: string; up: boolean; 'ipv4-address'?: { address: string; mask: number }[] }[];
    }
  ).interface.filter((i) => i.interface !== 'loopback');
  for (const i of real) {
    for (const a of i['ipv4-address'] ?? []) await expect(row(i.interface)).toContainText(`${a.address}/${a.mask}`);
    await expect(row(i.interface).getByRole('button', { name: i.up ? 'Stop' : 'Start', exact: true })).toHaveCount(1);
  }
  proof('IF1-ADP', "the list is netifd's: names, addresses, state");
  expect(uciChanges(AP), 'nothing staged').toBe('');
  proof('IF1-ADP', 'nothing is staged');
  // Every interface row shows netifd's state (logged for the plan's IF2-ADP decision on wan/wan6).
  console.log(
    'IF1-ADP netifd:',
    sh(
      AP,
      "ubus list 'network.interface.*' | sed 's/network.interface.//' | while read i; do printf '%s=%s ' $i $(ubus call network.interface.$i status | jsonfilter -e @.up); done"
    )
  );
});

test('@adplan ND1-ADP Adopted AP Network Doctor: internet through the Gateway, no double NAT, a logged error shows', async ({
  page
}) => {
  test.setTimeout(240_000);
  const finding = (text: string | RegExp) => main(page).locator('.doc-row').filter({ hasText: text });
  const rerun = async () => {
    const b = main(page).getByRole('button', { name: 'Re-run', exact: true });
    await expect(b).toBeEnabled({ timeout: 60_000 });
    await b.click();
    await expect(b).toBeEnabled({ timeout: 60_000 });
  };
  expect(sh(AP, 'ip route show default'), 'R2 routes via the Gateway').toContain(`via ${GW}`);
  await signIn(page, AP);
  await openRoute(page, 'network-doctor');
  await rerun();
  await expect(finding(`Internet comes through the LAN from ${GW} (access point).`)).toBeVisible();
  await expect(finding('This router is behind another router (double NAT).'), 'an AP does no NAT').toHaveCount(0);
  const mark = `hilnd${Date.now()}`;
  sh(AP, `logger -t hil -p daemon.err "${mark} injected error"`);
  await rerun();
  await expect(finding(/error-level events? in the recent system log/), 'logged error reported').toContainText(mark);
});

test('@mutate @adplan LAN-LOCK-ADP The router refuses DHCP on an Adopted AP, also when the switch is unlocked by hand', async ({
  page
}) => {
  test.setTimeout(240_000);
  await signIn(page, AP);
  await openRoute(page, 'local-network');
  const box = main(page)
    .locator('.form-row')
    .filter({ hasText: 'Hand out addresses (DHCP)' })
    .first()
    .locator('input[type="checkbox"]');
  await expect(box).toBeDisabled();
  await box.evaluate((el: HTMLInputElement) => {
    el.disabled = false;
    el.click();
  });
  await expect(box).toBeChecked();
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(
    page.locator('.toast').filter({ hasText: 'This router is an Adopted AP: the Gateway hands out addresses' }).first()
  ).toBeVisible({
    timeout: 60_000
  });
  await expect(page.locator('[role="dialog"][aria-labelledby="ca-title"]')).toHaveCount(0);
  expect(uciGet(AP, 'dhcp.lan.ignore')).toBe('1');
  expect(trySh(AP, 'cat /var/etc/dnsmasq.conf.* 2>/dev/null | grep -c "^dhcp-range=set:lan" || true')).toBe('0');
  proof('LAN-LOCK-ADP', 'the router refuses to turn it on, also when the switch is unlocked by hand');
});
