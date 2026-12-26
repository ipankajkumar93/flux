// Software on the Gateway (R1, R2 adopted). Never presses any Update button (LuCI + firmware stay as they are).
//  SW1 Package updates > Check for updates: the add-on names Flux lists are exactly `apk list -u` on R1
//      (after the same feed refresh), minus the firmware/kernel group; Router → R2 needs R2's sign-in in
//      a fresh tab ("Sign in"), then lists R2's own `apk list -u`.
//  SW2 Check the latest OpenWrt release: names R1's /etc/openwrt_release version as the latest.
//  SW3 Fleet table: "Select <router> for update" / "Check all pending routers" follow the feed (enabled
//      only for routers with a newer Flux); toggling them never changes a router.
//  SW4 Install curl (feature apps) → apk has curl, /etc/apk/world has it; Remove → gone, world byte-exact.
// HIL_COLUMN=adopted|monitored re-runs SW1-SW4 on R2 (tests/hil/lib/dut.ts): R2's own add-on list vs
// R2's `apk list -u`, R2's release, and R2 has no fleet (no Router picker, no fleet rows: asserted);
// SW4 installs/removes curl on R2. SW5 is the Gateway's fleet table and skips there. Unset = the Gateway.
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { DUT, PEER, ON_AP, rowId, expectColumn } from './lib/dut';

const main = (page: Page) => page.locator('.main');
const upgradable = (ip: string) =>
  [...(trySh(ip, 'apk list -u 2>/dev/null', 60_000) ?? '').matchAll(/^(\S+?)-\d\S*\s.*\[upgradable from/gm)].map((m) => m[1]!).sort();
let world0 = '';
test.beforeAll(expectColumn);
test.beforeAll(() => {
  if (ON_AP) expect(uciChanges(DUT), 'start clean').toBe('');
  world0 = sh(DUT, 'cat /etc/apk/world');
});
test.afterAll(() => {
  for (const pkg of ['curl', 'iperf3']) {
    if (sh(DUT, 'cat /etc/apk/world') !== world0 && !new RegExp(`^${pkg}$`, 'm').test(world0) && new RegExp(`^${pkg}$`, 'm').test(sh(DUT, 'cat /etc/apk/world'))) {
      console.log(`SW afterAll: removing ${pkg}`);
      trySh(DUT, `apk del ${pkg}`, 60_000);
    }
  }
  if (ON_AP) expect(sh(DUT, 'cat /etc/apk/world'), 'R2 /etc/apk/world byte-exact').toBe(world0);
});

async function addonNames(page: Page): Promise<string[]> {
  const panel = main(page).locator('.pu-panel');
  await panel.getByRole('button', { name: 'Check for updates' }).click();
  await expect(panel.getByRole('button', { name: 'Check for updates' })).toBeEnabled({ timeout: 180_000 });
  // textContent: the Firmware parts list sits in a closed <details>, where innerText reads "".
  return (await panel.locator('.pu-list .pu-name').allTextContents()).map((s) => s.trim()).sort();
}

test(`@sw @sw1 ${rowId('SW1-SW3')} Software checks: add-on updates = apk list -u (R1 and R2), latest release, fleet selection`, async ({ browser }) => {
  test.setTimeout(900_000);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await signIn(page, DUT);
  await openRoute(page, 'software');
  const panel = main(page).locator('.pu-panel');

  const ui1 = await addonNames(page);
  const be1 = upgradable(DUT);
  console.log(`SW1 ${DUT} Flux lists ${ui1.length}: ${ui1.join(' ')}\nSW1 ${DUT} apk list -u ${be1.length}: ${be1.join(' ')}`);
  // An AP may have nothing newer; then the list must be empty too (checked by the subset rule below).
  if (!ON_AP) expect(ui1.length, 'something to compare').toBeGreaterThan(0);
  for (const n of ui1) expect(be1, `${n} is upgradable on ${DUT}`).toContain(n);
  const missing1 = be1.filter((n) => !ui1.includes(n));
  console.log(`SW1 R1 not listed as add-ons (firmware group): ${missing1.join(' ') || '-'}`);
  // Flux's own packages are offered in the Flux table above this list, not as add-ons.
  if (missing1.includes('flux')) await expect(main(page).getByRole('checkbox', { name: /^Select .+ for update$/ }).first(), 'the newer Flux is offered in its own table').toBeVisible();
  expect(missing1.every((n) => /^(flux(-full|-mesh)?$|kernel|kmod-|base-files|libc|apk-|busybox|procd|ubus|netifd|fw4|mtd|uboot|opkg|firewall4|wpad|hostapd|mt76|mt79|jsonfilter|libubox|libuci|uci|ucode|rpcd|uhttpd|dnsmasq|odhcp|ppp|urandom|fstools|logd|libjson|libnl|libblobmsg)/.test(n)), 'only base/firmware packages are left out').toBe(true);

  // Router → R2: a fresh tab is not signed in to it, so Check first asks for R2's sign-in (the
  // Gateway password, empty here), then the check reads R2 itself. An AP has no fleet: no Router picker.
  if (ON_AP) {
    await expect(panel.getByRole('combobox', { name: 'Router' }), 'no Router picker on an AP').toHaveCount(0);
  } else {
    await panel.getByRole('combobox', { name: 'Router' }).selectOption({ index: 1 });
    await panel.getByRole('button', { name: 'Check for updates' }).click();
    await clickIfShown(panel.getByRole('button', { name: 'Use my Gateway password' }), 5000);
    await clickIfShown(panel.getByRole('button', { name: 'Connect', exact: true }), 5000);
    const ui2 = await addonNames(page);
    const be2 = upgradable(AP);
    console.log(`SW1 R2 Flux lists ${ui2.length}; apk list -u ${be2.length}`);
    expect(ui2.length).toBeGreaterThan(0);
    for (const n of ui2) expect(be2, `${n} is upgradable on R2`).toContain(n);
  }

  // SW2
  if (!ON_AP) await panel.getByRole('combobox', { name: 'Router' }).selectOption({ index: 0 });
  await panel.getByRole('button', { name: 'Check the latest OpenWrt release' }).click();
  const rel = sh(DUT, ". /etc/openwrt_release; echo $DISTRIB_RELEASE").trim();
  await expect(panel.locator('.pu-rel')).toContainText(new RegExp(`runs OpenWrt ${rel.replace(/\./g, '\\.')}`), { timeout: 60_000 });
  console.log('SW2:', (await panel.locator('.pu-rel').innerText()).replace(/\s+/g, ' '));

  // SW3: selection only.
  const all = main(page).getByRole('checkbox', { name: /^(Check|Uncheck) all pending routers$/ });
  const rows = main(page).getByRole('checkbox', { name: /^Select .+ for update$/ });
  const n = await rows.count();
  if (ON_AP) {
    // R2 manages only itself: no fleet table, nothing to pick.
    console.log(`SW3 ${DUT}: fleet rows=${n}`);
    expect(n, 'no fleet rows on an AP').toBe(0);
    await expect(all, 'no fleet selection on an AP').toHaveCount(0);
  } else {
    expect(n, 'a row per router (R1 + R2)').toBeGreaterThanOrEqual(2);
    const enabled: string[] = [];
    for (let i = 0; i < n; i++) if (await rows.nth(i).isEnabled()) enabled.push((await rows.nth(i).getAttribute('aria-label')) ?? '');
    console.log(`SW3 rows=${n} with a newer Flux: ${enabled.join(', ') || 'none'}`);
    if (enabled.length) {
      await all.check();
      for (let i = 0; i < n; i++) if (await rows.nth(i).isEnabled()) await expect(rows.nth(i)).toBeChecked();
      await all.uncheck();
      for (let i = 0; i < n; i++) await expect(rows.nth(i)).not.toBeChecked();
    } else {
      await expect(all, 'nothing to pick when the feed has nothing newer').toBeDisabled();
      expect(await all.getAttribute('title')).toContain('No routers currently have a newer version');
    }
  }
  expect(uciChanges(DUT)).toBe('');
  expect(uciChanges(PEER)).toBe('');
  expect(sh(DUT, 'cat /etc/apk/world'), 'no package changed').toBe(world0);
  await ctx.close();
});

test(`@mutate @sw @sw4 ${rowId('SW4')} Install curl → apk has it; Remove → gone, /etc/apk/world byte-exact`, async ({ page }) => {
  test.setTimeout(600_000);
  expect(world0, 'curl not installed at the start').not.toMatch(/^curl$/m);
  await signIn(page, DUT);
  await openRoute(page, 'software');
  // HW-32: pressed right away, while the page's own update check may still hold the apk lock.
  await main(page).getByRole('button', { name: 'Install curl', exact: true }).click();
  const done = page.locator('.toast').filter({ hasText: /Installed curl|Install failed/ }).first();
  await expect(done).toBeVisible({ timeout: 180_000 });
  console.log(`SW4 toast: ${await done.innerText()}\nSW4 log: ${(await main(page).locator('pre').last().innerText().catch(() => '')).slice(0, 800)}`);
  await expect(done).toContainText('Installed curl');
  expect(sh(DUT, 'apk info -e curl; true').trim()).toBe('curl');
  expect(sh(DUT, 'cat /etc/apk/world')).toMatch(/^curl$/m);
  expect(sh(DUT, 'curl -sS -o /dev/null -w "%{http_code}" https://downloads.openwrt.org/ 2>&1; true').trim(), 'curl works').toMatch(/^[23]\d\d$/);

  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('curl');
  const row = main(page).locator('tr').filter({ has: page.locator('b', { hasText: /^curl$/ }) }).filter({ has: page.getByRole('button', { name: 'Remove' }) }).first();
  await row.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed curl' }).first()).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => sh(DUT, 'apk info -e curl; true').trim() === '', 30_000)).toBe(true);
  expect(sh(DUT, 'cat /etc/apk/world'), '/etc/apk/world as before').toBe(world0);
});

// SW5 (HW-31): in a fresh tab the up-to-date Adopted AP shows "Sign in" in the fleet table; it opens the
// dialog, signs that router in (one login on R2) and queues nothing for update.
test('@sw @sw5 SW5 Fleet table "Sign in" on an up-to-date Adopted AP signs it in; nothing queued', async ({ browser }) => {
  test.skip(ON_AP, 'Gateway only: the fleet table of the Gateway');
  test.setTimeout(300_000);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  const logins: string[] = [];
  page.on('request', (r) => {
    const b = r.postData() ?? '';
    // A beacon login is relayed by the Gateway: flux.ap call {ip: <beacon>, body: session login}.
    if (r.url().includes('/ubus') && b.includes('"session","login"')) logins.push(b.match(/"flux\.ap","call",\{"ip":"([^"]+)"/)?.[1] ?? 'gateway');
  });
  await signIn(page, GW);
  await openRoute(page, 'software');
  const row = main(page).locator('tr').filter({ hasText: AP });
  const btn = row.getByRole('button', { name: 'Sign in', exact: true });
  if (upgradable(AP).includes('flux')) {
    // Not the state this row is about: a newer Flux is out, so the row offers Update and says what it needs.
    await expect(row).toContainText('Sign in needed', { timeout: 60_000 });
    await expect(row.getByRole('button', { name: 'Update', exact: true })).toBeVisible();
    await ctx.close();
    test.skip(true, 'R2 has a newer Flux to install: checked "Sign in needed" + Update; SW5 needs an up-to-date AP');
  }
  await expect(btn).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(15_000); // a stale "Sign in" stays after the page's own auto sign-in?
  console.log(`SW5 Sign in still shown 15 s after load: ${await btn.isVisible()}`);
  const before = logins.length;
  await btn.click();
  const dlg = page.getByRole('dialog', { name: 'Sign in to Beacons' });
  await dlg.getByRole('button', { name: 'Sign in & Continue' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Signed in to 1 router(s).' }).first()).toBeVisible({ timeout: 60_000 });
  console.log(`SW5 logins before click: ${logins.slice(0, before).join(', ')}; after: ${logins.slice(before).join(', ') || '-'}`);
  expect(logins, 'R2 really signed in (a login on R2 itself)').toContain(AP);
  await expect(btn, 'R2 signed in: no Sign in left').toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByRole('dialog'), 'nothing queued for update').toHaveCount(0);
  expect(uciChanges(AP)).toBe('');
  await ctx.close();
});

// SW6: Refresh package feed = a real `apk update` (the router's index files renew); Search feed = `apk search`
// on the router; the featured "Install iperf3" installs it (binary runs) and Remove takes it out, world byte-exact.
test(`@mutate @sw @sw6 ${rowId('SW6')} Refresh feed, Search feed = apk search, Install iperf3 / Remove; world byte-exact`, async ({ page }) => {
  test.setTimeout(600_000);
  expect(world0, 'iperf3 not installed at the start').not.toMatch(/^iperf3$/m);
  sh(DUT, 'touch /tmp/hil-sw6.mark');
  await signIn(page, DUT);
  await openRoute(page, 'software');
  await main(page).getByRole('button', { name: /^Refresh package feed/ }).click();
  expect(await waitFor(() => sh(DUT, 'find /tmp/cache/apk -newer /tmp/hil-sw6.mark -type f | wc -l').trim() !== '0', 120_000, 3000), 'apk index renewed on the router').toBe(true);
  console.log(`SW6 apk log: ${sh(DUT, 'tail -1 /tmp/log/apk.log; true')}`);

  const box = main(page).getByRole('searchbox', { name: 'Search packages' });
  await box.fill('iperf3');
  await main(page).getByRole('button', { name: 'Search feed', exact: true }).click();
  const hint = main(page).getByText('Available in feed for “iperf3”:');
  await expect(hint).toBeVisible({ timeout: 60_000 });
  const ui = (await main(page).locator('.kv .l b').allInnerTexts()).map((x) => x.trim());
  const cli = sh(DUT, 'apk search iperf3').split('\n').map((l) => l.trim().replace(/-[^-]+-r\d+$/, '')).filter(Boolean);
  console.log(`SW6 feed UI: ${ui.join(' ')} | apk search: ${cli.join(' ')}`);
  for (const n of ui) expect(cli, `${n} is what apk search lists`).toContain(n);
  expect(ui).toContain('iperf3');

  const row = main(page).locator('.kv').filter({ has: page.locator('b', { hasText: /^iperf3$/ }) }).first();
  const seen: string[] = [];
  const tick = setInterval(() => { void page.locator('.toast').allInnerTexts().then((t) => { for (const x of t) if (!seen.includes(x)) seen.push(x); }).catch(() => {}); }, 500);
  await row.getByRole('button', { name: 'Install' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^Install/ }), 5000);
  await waitFor(() => sh(DUT, 'apk info -e iperf3; true').trim() === 'iperf3', 180_000, 3000);
  await page.waitForTimeout(8000);
  clearInterval(tick);
  console.log(`SW6 toasts during install: ${JSON.stringify(seen)}; log: ${(await main(page).locator('pre').last().innerText().catch(() => '')).slice(-300)}`);
  expect(seen, 'Flux said it installed iperf3').toContain('Installed iperf3');
  expect(sh(DUT, 'apk info -e iperf3; true').trim(), 'apk has iperf3').toBe('iperf3');
  expect(sh(DUT, 'iperf3 --version 2>&1 | head -1; true'), 'iperf3 runs').toMatch(/^iperf 3\./);

  await box.fill('iperf3');
  const inst = main(page).locator('tr').filter({ has: page.locator('b', { hasText: /^iperf3$/ }) }).filter({ has: page.getByRole('button', { name: 'Remove' }) }).first();
  await inst.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed iperf3' }).first()).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => sh(DUT, 'apk info -e iperf3; true').trim() === '', 30_000)).toBe(true);
  expect(sh(DUT, 'cat /etc/apk/world'), '/etc/apk/world as before').toBe(world0);
  trySh(DUT, 'rm -f /tmp/hil-sw6.mark');
});
