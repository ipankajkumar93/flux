// Diagnostics & Logs > Config Health on the Gateway (R1, R2 adopted, both without a root password).
// Two real misconfigurations are made on R1 the way LuCI would (Allow-Ping disabled, DNS rebinding
// protection off) and applied. Then:
//  - Sign In All (1) with an empty password signs R2 in (HW-24); Rescan Fleet finds both issues on R1.
//  - Fix All → "Apply N fixes?" → fw4 accepts WAN ping again (Allow-Ping in nft) and dnsmasq runs with
//    stop-dns-rebind; a rescan shows no findings.
//  - Sign in › (after a reload, R2 signed out) opens R2's sign-in and comes back with R2 signed in.
// firewall + dhcp compared with the start.
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, uciChanges, waitFor, configSnapshot } from './lib/router';
import { signIn, openRoute, clickIfShown } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const pingSec = () => sh(GW, `uci show firewall | sed -n "s/^firewall\\.\\([^.]*\\)\\.name='Allow-Ping'$/\\1/p"`).trim();
const dnsSec = () => sh(GW, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)=dnsmasq$/\\1/p" | head -1`).trim();
const nftPing = () => /Allow-Ping/.test(sh(GW, 'nft list chain inet fw4 input_wan'));
const rebind = () => /^stop-dns-rebind$/m.test(sh(GW, 'cat /var/etc/dnsmasq.conf.* 2>/dev/null; true'));
let before: Record<string, string> = {};
test.beforeAll(() => {
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  expect(nftPing() && rebind(), 'baseline: Allow-Ping live, rebinding protection on').toBe(true);
});
test.afterAll(() => {
  const now = configSnapshot(GW);
  for (const c of ['firewall', 'dhcp']) {
    if (now[c] !== before[c]) {
      console.log(`A9 afterAll: restoring ${c}`);
      sh(GW, `uci import ${c} <<'EOF'\n${before[c]}\nEOF\nuci commit ${c}; true`);
    }
  }
  sh(GW, '/etc/init.d/firewall reload >/dev/null 2>&1; /etc/init.d/dnsmasq restart; true');
});

test('@mutate @a9 A9 Config Health: Sign In All (empty password), Rescan, Fix All → fw4 + dnsmasq fixed; Sign in ›', async ({ page }) => {
  test.setTimeout(900_000);
  sh(GW, `uci set firewall.${pingSec()}.enabled='0'; uci set dhcp.${dnsSec()}.rebind_protection='0'; uci commit firewall; uci commit dhcp; /etc/init.d/firewall reload >/dev/null 2>&1; /etc/init.d/dnsmasq restart`);
  expect(await waitFor(() => !nftPing() && !rebind(), 30_000), 'misconfigured: no Allow-Ping, no stop-dns-rebind').toBe(true);

  await signIn(page, GW);
  await openRoute(page, 'health');
  await main(page).getByRole('button', { name: /^Sign In All \(1\)$/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Sign in to all beacons' });
  await dlg.locator('#ch-signin-user').fill('root');
  await dlg.getByRole('button', { name: 'Sign In All' }).click();
  await expect(dlg).toBeHidden({ timeout: 60_000 });
  await expect(main(page).getByRole('button', { name: /^Sign In All/ }), 'no router left to sign in').toHaveCount(0, { timeout: 60_000 });
  await main(page).getByRole('button', { name: 'Rescan Fleet' }).click();
  await expect(main(page)).toContainText('Stock WAN rule "Allow-Ping" is disabled', { timeout: 90_000 });
  await expect(main(page)).toContainText('DNS rebinding protection is disabled');

  await main(page).getByRole('button', { name: 'Fix All' }).click();
  const plan = page.getByRole('dialog', { name: /^Apply \d+ fix/ });
  console.log(`A9 plan: ${(await plan.innerText()).replace(/\n+/g, ' | ')}`);
  await plan.getByRole('button', { name: 'Apply fixes' }).click();
  await clickIfShown(page.getByRole('button', { name: /Keep|Confirm/ }), 10_000);
  expect(await waitFor(() => nftPing() && rebind(), 120_000), 'fixed live: Allow-Ping in fw4, stop-dns-rebind in dnsmasq').toBe(true);
  expect(await waitFor(() => uciChanges(GW) === '', 60_000), 'nothing staged').toBe(true);
  await expect(main(page)).not.toContainText('DNS rebinding protection is disabled', { timeout: 90_000 });
  console.log(`A9 Allow-Ping now: ${sh(GW, `uci show firewall.${pingSec()}`).replace(/\n/g, ' | ')}; rebind_protection ${sh(GW, `uci get dhcp.${dnsSec()}.rebind_protection`)}`);

  // Sign in › in a fresh browser (no beacon session, R2 not yet confirmed there).
  const fresh = await page.context().browser()!.newContext({ ignoreHTTPSErrors: true });
  const p2 = await fresh.newPage();
  await signIn(p2, GW);
  await openRoute(p2, 'health');
  const card = (pg: Page) => main(pg).locator('.panel').filter({ hasText: '192.168.1.2' });
  await expect(card(p2)).toContainText('Gateway password', { timeout: 60_000 });
  console.log(`A9 fresh-tab R2 card: ${(await card(p2).innerText()).replace(/\n+/g, ' | ').slice(0, 300)}`);
  await card(p2).getByRole('button', { name: 'Sign in ›' }).click();
  await p2.getByRole('button', { name: 'Use my Gateway password' }).click();
  await clickIfShown(main(p2).getByRole('button', { name: 'Connect', exact: true }), 5000);
  await openRoute(p2, 'health');
  await expect(card(p2).getByRole('button', { name: 'Manage' }), 'R2 signed in after Sign in ›').toBeVisible({ timeout: 90_000 });
  await fresh.close();

  const after = configSnapshot(GW);
  for (const c of ['firewall', 'dhcp']) if (after[c] !== before[c]) console.log(`A9 ${c} differs:\n--- before\n${before[c]}\n--- after\n${after[c]}`);
  expect(['firewall', 'dhcp'].filter((c) => after[c] !== before[c]), 'firewall + dhcp as at the start').toEqual([]);
});
