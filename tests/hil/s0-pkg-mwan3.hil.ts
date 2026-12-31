// PK-MWAN3 (Gateway R1): Dual WAN without mwan3 → not-installed card → Software Install mwan3 → the
// screen leaves the not-installed state and must be honest about R1 having ONE uplink (wwan) → the
// only save this lab can do safely is Mode "Off (single connection)": Flux replaces mwan3's stock
// members/policies/rules (after its consent dialog) and disables every mwan3 interface → uci shows
// exactly that, network untouched, R1's default route and internet unchanged → Software Remove →
// world back, no mwan3 rules left; a leftover /etc/config/mwan3 must read as not installed (HW-36).
//
// ┌───────────────────────────────────────────────────────────────────────────────────────────────┐
// │ SAFETY — R1 HAS ONE REAL UPLINK (wwan on phy1-sta0). NEVER select Failover or Load balance,   │
// │ never pick a primary/backup, never let Flux write network.*.metric, never add mwan3 members/  │
// │ policies/rules. Any of those can move or blackhole R1's only default route and cut the uplink │
// │ another session depends on. If a future version of this row needs failover, it needs a real  │
// │ second WAN first. Any step that risks the uplink stays OUT of this spec.                      │
// └───────────────────────────────────────────────────────────────────────────────────────────────┘
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const world = () => sh(GW, 'cat /etc/apk/world');
const configs = () => sh(GW, 'ls /etc/config');
const netOk = () => /[1-9] packets received/.test(trySh(GW, 'ping -c 2 -W 3 1.1.1.1', 20_000) ?? '');
const row = (page: Page, label: string) => main(page).locator('.form-row').filter({ hasText: label });
let world0 = '';
let configs0 = '';
let network0 = '';
let route0 = '';
// Same gateway, device and source; mwan3's hotplug re-adds the route tagged `proto static`.
const defRoute = () =>
  sh(GW, 'ip -4 route show default')
    .replace(/\s+proto \w+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
let rules0 = '';

test.beforeAll(() => {
  expect(uciChanges(GW)).toBe('');
  world0 = world();
  configs0 = configs();
  network0 = sh(GW, 'uci export network');
  route0 = defRoute();
  rules0 = sh(GW, 'ip rule show');
  expect(sh(GW, 'apk info -e mwan3; true').trim(), 'starts without mwan3').toBe('');
  expect(route0, 'one default route, via the Wi-Fi uplink').toMatch(/dev phy1-sta0/);
  expect(netOk(), 'R1 internet before the test').toBe(true);
});
test.afterAll(() => {
  if (sh(GW, 'apk info -e mwan3; true').trim()) {
    console.log('PK-MWAN3 afterAll: stopping + removing mwan3');
    trySh(GW, '/etc/init.d/mwan3 stop; apk del mwan3', 180_000);
  }
  if (configs() !== configs0) trySh(GW, 'rm -f /etc/config/mwan3');
  if (sh(GW, 'uci export network') !== network0)
    console.log('PK-MWAN3 afterAll: WARNING network config differs from the start (not restored automatically)');
  // iptables-nft leaves its mangle tables behind, empty: away with them, but never with one that holds a rule.
  trySh(
    GW,
    'for f in ip ip6; do nft list table $f mangle 2>/dev/null | grep -qvE "^table|chain|hook|^[[:space:]]*}|^$" || nft delete table $f mangle 2>/dev/null; done; true'
  );
  trySh(GW, 'fw4 reload >/dev/null 2>&1; true');
});

test('@mutate @pkmwan3 PK-MWAN3 Dual WAN: install, honest one-uplink state, Off save (uci, route + internet unchanged), uninstall', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await signIn(page, GW);
  await openRoute(page, 'dual-wan');
  const card = main(page).locator('.not-installed');
  await expect(card).toContainText("Dual WAN isn't installed yet.");
  await card.getByRole('button', { name: 'Open Software ›' }).click();
  await main(page).getByRole('button', { name: 'Install mwan3', exact: true }).click();
  // HW-46: mwan3 ships an rpcd plugin, so apk restarts rpcd and the session can end mid-install; Flux
  // then says so (and wrote an inert /etc/config/mwan3 first, so the internet stays up either way).
  const installed = page
    .locator('.toast')
    .filter({ hasText: /Installed mwan3|signed you out/ })
    .first();
  await expect(installed).toBeVisible({ timeout: 300_000 });
  const signedOut = /signed you out/.test(await installed.innerText());
  console.log(`PK-MWAN3 install result: "${(await installed.innerText()).replace(/\s+/g, ' ')}"`);
  console.log(
    `PK-MWAN3 config after install: ${sh(GW, 'uci -q show mwan3 | tr "\\n" " "; ls /etc/config | grep mwan3 | tr "\\n" " "')}`
  );
  expect(
    sh(GW, "uci -q show mwan3 | grep -cE '=(interface|member|policy|rule)$' || true").trim(),
    'mwan3 has nothing to route'
  ).toBe('0');
  if (signedOut) await signIn(page, GW);
  // Stock mwan3 tracks interfaces named wan/wanb, not R1's wwan. If the install alone cuts the uplink
  // (e.g. a stock rule whose policy has no live member → last_resort unreachable), stop mwan3 at once.
  const upAfterInstall = await waitFor(netOk, 30_000, 5000);
  if (!upAfterInstall) {
    trySh(GW, '/etc/init.d/mwan3 stop', 60_000);
    console.log(`PK-MWAN3 install cut R1's internet; ip rule was:\n${trySh(GW, 'ip rule show') ?? '?'}`);
  }
  expect(upAfterInstall, 'installing mwan3 (stock config) keeps R1 online').toBe(true);
  // HW-46: Flux keeps mwan3 stopped and off at boot until a Dual WAN setup is saved, and says so.
  if (!signedOut) {
    await expect(page.locator('.toast').filter({ hasText: 'kept off until you set up Dual WAN' }).first()).toBeVisible({
      timeout: 30_000
    });
    expect(trySh(GW, '/etc/init.d/mwan3 enabled && echo on || echo off')?.trim(), 'mwan3 off at boot').toBe('off');
  }
  console.log(
    `PK-MWAN3 after install: boot ${trySh(GW, '/etc/init.d/mwan3 enabled && echo on || echo off')?.trim()}, rules ${sh(GW, 'ip rule show | wc -l').trim()}, online ${netOk()}`
  );
  const stock = sh(GW, 'uci export mwan3');
  console.log(
    `PK-MWAN3 stock sections: ${sh(GW, "uci show mwan3 | grep -E '=(interface|member|policy|rule)$'; true").replace(/\n/g, ' ')}`
  );
  console.log(
    `PK-MWAN3 stock interfaces enabled: ${sh(GW, "uci show mwan3 | grep '\\.enabled='; true").replace(/\n/g, ' ')}`
  );
  console.log(`PK-MWAN3 mwan3 status:\n${trySh(GW, 'mwan3 status 2>&1 | head -40', 30_000) ?? '?'}`);
  expect(defRoute(), 'default route unchanged by the install').toBe(route0);
  proof('PK-MWAN3', 'installed from the page: the router stays online');

  await openRoute(page, 'dual-wan');
  await expect(main(page).getByRole('heading', { name: 'Failover & Load Balancing' })).toBeVisible({ timeout: 30_000 });
  const chip = (await main(page).locator('.panel-h .statechip').innerText()).trim();
  const mode = await row(page, 'Mode').first().getByRole('combobox').inputValue();
  // Uplinks that really carry a default route right now (what "one uplink" means to a user).
  const liveNames = sh(
    GW,
    "for i in $(ubus list 'network.interface.*' | sed 's/network.interface.//'); do ubus call network.interface.$i status 2>/dev/null | jsonfilter -e '@.route[@.target=\"0.0.0.0\"].nexthop' >/dev/null && echo $i; done; true"
  )
    .split('\n')
    .filter(Boolean);
  const hint = main(page).getByText('Only one internet-type interface is configured.', { exact: false });
  console.log(
    `PK-MWAN3 screen: chip "${chip}", mode ${mode}, one-uplink hint shown: ${await hint.isVisible()}; router uplinks with a default route: ${liveNames.join(', ') || 'none'}`
  );
  // Honest state: with one live uplink and mwan3's untouched stock config, nothing is failing over.
  expect.soft(chip, 'stock mwan3 on a one-uplink router is not "Failover Active"').toBe('Off');
  expect.soft(mode, 'Mode reads Off').toBe('off');
  // FINDING (TECH_DEBT, 2026-12-23): the hint counts configured WAN-type interfaces (wan, wan6, wwan),
  // not live ones, so it stays hidden on R1 with one live uplink. Logged, not a failure.
  if (liveNames.length === 1 && !(await hint.isVisible()))
    console.log('PK-MWAN3 FINDING: one live uplink but the one-uplink hint is hidden');

  // The only save allowed here: Off. Shows the consent dialog for mwan3's stock sections first.
  await row(page, 'Mode').first().getByRole('combobox').selectOption('off');
  await expect(main(page).getByRole('combobox'), 'Off shows no primary/backup pickers').toHaveCount(1);
  const apply = main(page).getByRole('button', { name: 'Apply' });
  // HW-46: Flux installs mwan3 with an inert config that already reads Off, so there is nothing to save.
  if (!(await apply.isEnabled())) {
    console.log('PK-MWAN3 Off: already Off after install (inert config), Apply disabled: nothing to save');
    expect(sh(GW, 'uci show mwan3'), 'still nothing to route').not.toMatch(/=(member|policy|rule|interface)$/m);
    expect(await waitFor(netOk, 30_000, 5000), 'R1 internet').toBe(true);
  } else {
    await apply.click();
    const dlg = page.getByRole('dialog').filter({ hasText: 'Replace the existing Dual WAN setup?' });
    const done = page
      .locator('.toast')
      .filter({ hasText: /Dual WAN turned off|Could not|did not (restart|stop|disable)/ })
      .first();
    await expect(dlg.or(done)).toBeVisible({ timeout: 120_000 });
    if (await dlg.isVisible()) {
      console.log(`PK-MWAN3 consent dialog: ${(await dlg.innerText()).replace(/\s+/g, ' ')}`);
      await dlg.getByRole('button', { name: 'Replace and apply' }).click();
    }
    await expect(page.locator('.toast').filter({ hasText: 'Dual WAN turned off' }).first()).toBeVisible({
      timeout: 240_000
    });
    await expect(page.locator('.toast').filter({ hasText: /mwan3 did not/ }), 'mwan3 stopped + disabled').toHaveCount(
      0
    );
    expect(uciChanges(GW)).toBe('');
    // HW-46: Off keeps mwan3 stopped and off at boot.
    expect(trySh(GW, '/etc/init.d/mwan3 enabled && echo on || echo off')?.trim(), 'mwan3 off at boot after Off').toBe(
      'off'
    );
    expect(trySh(GW, "ps w | grep -c '[m]wan3track'; true")?.trim(), 'no mwan3track running').toBe('0');
    const u = sh(GW, 'uci show mwan3');
    console.log(`PK-MWAN3 uci after Off:\n${u}`);
    expect(u, 'no members/policies/rules left').not.toMatch(/=(member|policy|rule)$/m);
    expect(u, 'no mwan3 interface enabled').not.toMatch(/\.enabled='1'/);
    expect(sh(GW, 'uci export network'), 'network untouched (no metrics written)').toBe(network0);
    expect(defRoute(), 'default route unchanged').toBe(route0);
    expect(await waitFor(netOk, 30_000, 5000), 'R1 internet after Off').toBe(true);
    console.log(`PK-MWAN3 ip rule after Off:\n${sh(GW, 'ip rule show')}`);
    await expect(main(page).locator('.panel-h .statechip')).toHaveText('Off');
  }

  expect(trySh(GW, '/etc/init.d/mwan3 enabled && echo on || echo off')?.trim(), 'off at boot').toBe('off');
  expect(trySh(GW, "ps w | grep -c '[m]wan3track'; true")?.trim(), 'and not running').toBe('0');
  expect(defRoute()).toBe(route0);
  expect(sh(GW, 'uci export network')).toBe(network0);
  proof('PK-MWAN3', 'Off keeps mwan3 stopped, also at boot, and changes no route');

  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('mwan3');
  const pkgRow = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^mwan3$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await pkgRow.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  // HW-46: removing mwan3 drops its rpcd plugin, so rpcd restarts and may sign Flux out; Flux says so.
  const removed = page
    .locator('.toast')
    .filter({ hasText: /Removed mwan3|while removing mwan3, which signed you out/ })
    .first();
  await expect(removed).toBeVisible({ timeout: 180_000 });
  console.log(`PK-MWAN3 remove result: "${(await removed.innerText()).replace(/\s+/g, ' ')}"`);
  if (/signed you out/.test(await removed.innerText())) await signIn(page, GW);
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  expect(
    await waitFor(() => sh(GW, 'ip rule show') === rules0, 60_000),
    `ip rule as at the start:\n${sh(GW, 'ip rule show')}`
  ).toBe(true);
  expect(defRoute(), 'default route as at the start').toBe(route0);
  expect(netOk(), 'R1 internet after removal').toBe(true);
  console.log(
    `PK-MWAN3 config left by apk: ${configs() !== configs0 ? `${sh(GW, 'ls -la /etc/config/mwan3')} (stock was ${stock.split('\n').length} lines)` : 'none'}`
  );
  await openRoute(page, 'dual-wan');
  await expect(main(page).locator('.not-installed'), 'not installed after removal').toContainText(
    "Dual WAN isn't installed yet."
  );
  proof('PK-MWAN3', 'removed: the not-installed card is back, packages as before');
});
