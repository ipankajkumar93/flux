// Diagnostics & Logs > Config Health on the Gateway (R1, R2 adopted, both without a root password).
// Two real misconfigurations are made on R1 the way LuCI would (Allow-Ping disabled, DNS rebinding
// protection off) and applied. Then:
//  - Sign in with an empty password signs R2 in (HW-24); Rescan Fleet finds both issues on R1.
//  - Fix All → "Apply N fixes?" → fw4 accepts WAN ping again (Allow-Ping in nft) and dnsmasq runs with
//    stop-dns-rebind; a rescan shows no findings.
//  - Sign in (after a reload, R2 signed out) opens R2's sign-in and comes back with R2 signed in.
// firewall + dhcp compared with the start.
import { test, expect, type Page } from '@playwright/test';
import { AP, GW, sh, uciChanges, waitFor, changedConfigs, configSnapshot, restoreConfigs } from './lib/router';
import { ON_AP, expectColumn } from './lib/dut';
import { proofBoth } from './lib/proof';
import { signIn, openRoute, clickIfShown, useGatewayPassword } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const pingSec = () =>
  sh(GW, `uci show firewall | sed -n "s/^firewall\\.\\([^.]*\\)\\.name='Allow-Ping'$/\\1/p"`).trim();
const dnsSec = () => sh(GW, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)=dnsmasq$/\\1/p" | head -1`).trim();
const nftPing = () => /Allow-Ping/.test(sh(GW, 'nft list chain inet fw4 input_wan'));
const rebind = () => /^stop-dns-rebind$/m.test(sh(GW, 'cat /var/etc/dnsmasq.conf.* 2>/dev/null; true'));
let before: Record<string, string> = {};
let beforeAp: Record<string, string> = {};
test.skip(ON_AP, 'driven from the Gateway');
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  beforeAp = configSnapshot(AP);
  expect(nftPing() && rebind(), 'baseline: Allow-Ping live, rebinding protection on').toBe(true);
});
test.afterAll(() => {
  restoreConfigs(AP, beforeAp);
  const now = configSnapshot(GW);
  for (const c of ['firewall', 'dhcp']) {
    if (now[c] !== before[c]) {
      console.log(`A9 afterAll: restoring ${c}`);
      sh(GW, `uci import ${c} <<'EOF'\n${before[c]}\nEOF\nuci commit ${c}; true`);
    }
  }
  sh(GW, '/etc/init.d/firewall reload >/dev/null 2>&1; /etc/init.d/dnsmasq restart; true');
});

test('@mutate @a9 A9 Config Health: Sign in (empty password), Rescan, Fix All → fw4 + dnsmasq fixed; sign in again', async ({
  page
}) => {
  test.setTimeout(900_000);
  sh(
    GW,
    `uci set firewall.${pingSec()}.enabled='0'; uci set dhcp.${dnsSec()}.rebind_protection='0'; uci commit firewall; uci commit dhcp; /etc/init.d/firewall reload >/dev/null 2>&1; /etc/init.d/dnsmasq restart`
  );
  sh(AP, "uci set uhttpd.main.redirect_https='0'; uci commit uhttpd");
  const misOk = await waitFor(() => !nftPing() && !rebind(), 30_000);
  if (!misOk) console.log(`A9 misconfigured diag: nftPing=${nftPing()} rebind=${rebind()} pingSec=${pingSec()} dnsSec=${dnsSec()}`);
  expect(misOk, 'misconfigured: no Allow-Ping, no stop-dns-rebind').toBe(true);

  await signIn(page, GW);
  await openRoute(page, 'config-health');
  await main(page)
    .getByRole('button', { name: /^Sign in to / })
    .first()
    .click();
  expect(await useGatewayPassword(page), 'sign-in window shown').toBe(true);
  await expect(main(page).getByRole('button', { name: /^Sign in to / }), 'no router left to sign in').toHaveCount(0, {
    timeout: 60_000
  });
  await main(page).getByRole('button', { name: 'Rescan Fleet' }).click();
  await expect(main(page)).toContainText('Stock WAN rule "Allow-Ping" is disabled', { timeout: 90_000 });
  await expect(main(page)).toContainText('DNS rebinding protection is disabled');
  const cardOf = (ip: string) => main(page).locator(`[id="health-router-${ip}"]`);
  await expect(cardOf(GW)).toContainText('Stock WAN rule "Allow-Ping" is disabled');
  await expect(cardOf(AP).getByRole('button', { name: 'Manage' }), 'the access point is signed in').toBeVisible();
  proofBoth('A9', 'one password signs in all access points');
  await expect(cardOf(AP).getByText('Web UI allows unencrypted HTTP'), 'a finding of its own').toBeVisible();
  await expect(cardOf(GW).getByText('Web UI allows unencrypted HTTP')).toHaveCount(0);
  proofBoth('A9', 'the findings of both routers are shown');

  await main(page).getByRole('button', { name: 'Fix All' }).click();
  const plan = page.getByRole('dialog', { name: /^Apply \d+ fix/ });
  console.log(`A9 plan: ${(await plan.innerText()).replace(/\n+/g, ' | ')}`);
  await plan.getByRole('button', { name: 'Apply fixes' }).click();
  await clickIfShown(page.getByRole('button', { name: /Keep|Confirm/ }), 10_000);
  expect(
    await waitFor(() => nftPing() && rebind(), 120_000),
    'fixed live: Allow-Ping in fw4, stop-dns-rebind in dnsmasq'
  ).toBe(true);
  expect(await waitFor(() => uciChanges(GW) === '', 60_000), 'nothing staged').toBe(true);
  expect(
    await waitFor(() => sh(AP, 'uci -q get uhttpd.main.redirect_https; true') === '1' && uciChanges(AP) === '', 90_000),
    'the access point is repaired too'
  ).toBe(true);
  proofBoth('A9', 'Fix All repairs them on the router');
  await expect(main(page)).not.toContainText('DNS rebinding protection is disabled', { timeout: 90_000 });
  await expect(
    main(page).getByText(/Stock WAN rule "Allow-Ping" is disabled|Web UI allows unencrypted HTTP/)
  ).toHaveCount(0);
  proofBoth('A9', 'the findings are gone after it');
  console.log(
    `A9 Allow-Ping now: ${sh(GW, `uci show firewall.${pingSec()}`).replace(/\n/g, ' | ')}; rebind_protection ${sh(GW, `uci get dhcp.${dnsSec()}.rebind_protection`)}`
  );

  // Sign in in a fresh browser (no beacon session, R2 not yet confirmed there).
  const fresh = await page.context().browser()!.newContext({ ignoreHTTPSErrors: true });
  const p2 = await fresh.newPage();
  await signIn(p2, GW);
  await openRoute(p2, 'config-health');
  const card = (pg: Page) => main(pg).locator('.panel').filter({ hasText: '192.168.1.2' });
  // The note names R2; R2 has no card of its own before the sign-in, unless it is out of sync.
  await expect(main(p2).locator('.ap-note')).toContainText('Not signed in to', { timeout: 60_000 });
  await expect(card(p2).filter({ hasNotText: 'Out of sync' })).toHaveCount(0);
  await main(p2)
    .getByRole('button', { name: /^Sign in to / })
    .click();
  expect(await useGatewayPassword(p2), 'sign-in form shown').toBe(true);
  await openRoute(p2, 'config-health');
  await expect(card(p2).getByRole('button', { name: 'Manage' }), 'R2 signed in').toBeVisible({ timeout: 90_000 });
  await fresh.close();

  const after = configSnapshot(GW);
  for (const c of ['firewall', 'dhcp'])
    if (after[c] !== before[c]) console.log(`A9 ${c} differs:\n--- before\n${before[c]}\n--- after\n${after[c]}`);
  expect(
    ['firewall', 'dhcp'].filter((c) => after[c] !== before[c]),
    'firewall + dhcp as at the start'
  ).toEqual([]);
  expect(changedConfigs(before, after), 'every file of the Gateway').toEqual([]);
  expect(changedConfigs(beforeAp, configSnapshot(AP)), 'every file of the access point').toEqual([]);
  proofBoth('A9', 'settings as before');
});
