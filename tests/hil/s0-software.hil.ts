// Software on the Gateway (R1, R2 adopted). Never presses any Update button (LuCI + firmware stay as they are).
//  SW1 Package updates > Check for updates: the add-on names Flux lists are exactly `apk list -u` on R1
//      (after the same feed refresh), minus the firmware/kernel group; Router → R2 needs R2's sign-in in
//      a fresh tab ("Sign in"), then lists R2's own `apk list -u`.
//  SW2 Check OpenWrt releases: names R1's /etc/openwrt_release version as the latest.
//  SW3 Fleet table: "Select <router> for update" / "Check all pending routers" follow the feed (enabled
//      only for routers with a newer Flux); toggling them never changes a router.
//  SW4 Install curl (feature apps) → apk has curl, /etc/apk/world has it; Remove → gone, world byte-exact.
// HIL_COLUMN=adopted|monitored re-runs SW1-SW4 on R2 (tests/hil/lib/dut.ts): R2's own add-on list vs
// R2's `apk list -u`, R2's release, and R2 has no fleet (no Router picker, no fleet rows: asserted);
// SW4 installs/removes curl on R2. SW5 is the Gateway's fleet table and skips there. Unset = the Gateway.
import { test, expect, type Locator, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, clickIfShown, useGatewayPassword } from './lib/ui';
import { DUT, PEER, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot } from './lib/router';

const main = (page: Page) => page.locator('.main');
const upgradable = (ip: string) =>
  [...(trySh(ip, 'apk list -u 2>/dev/null', 60_000) ?? '').matchAll(/^(\S+?)-\d\S*\s.*\[upgradable from/gm)]
    .map((m) => m[1]!)
    .sort();
/** Name and origin of everything `apk list -u` offers, without Flux's own packages (they have their own table). */
const offered = (ip: string) =>
  [
    ...(trySh(ip, 'apk list -u 2>/dev/null', 60_000) ?? '').matchAll(
      /^(\S+?)-\d\S*\s+\S+\s+\{([^}]*)\}.*\[upgradable from/gm
    )
  ]
    .map((m) => ({ name: m[1]!, base: m[2]!.startsWith('feeds/base/') || m[1]!.startsWith('kmod-') }))
    .filter((p) => !/^flux(-full|-mesh)?$/.test(p.name))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
/** The list on the page: add-ons with a button, firmware parts without one. */
async function shownLists(page: Page) {
  const panel = main(page).locator('.pu-panel');
  const names = async (l: Locator) => (await l.locator('.pu-name').allTextContents()).map((s) => s.trim()).sort();
  const addons = panel.getByRole('region', { name: 'Add-on packages' });
  return { addons: await names(addons), firmware: await names(panel.locator('details.adv .pu-list')) };
}
async function sameLists(page: Page, ip: string) {
  const [ui, be] = [await shownLists(page), offered(ip)];
  expect([...ui.addons, ...ui.firmware].sort(), `everything apk offers on ${ip}`).toEqual(be.map((x) => x.name).sort());
  for (const n of ui.addons) expect(be.find((x) => x.name === n)?.base, `${n} is an add-on`).toBe(false);
}
let world0 = '';
test.beforeAll(expectColumn);
test.beforeAll(() => {
  if (ON_AP) expect(uciChanges(DUT), 'start clean').toBe('');
  world0 = sh(DUT, 'cat /etc/apk/world');
});
test.afterAll(() => {
  for (const pkg of ['curl', 'iperf3']) {
    if (
      sh(DUT, 'cat /etc/apk/world') !== world0 &&
      !new RegExp(`^${pkg}$`, 'm').test(world0) &&
      new RegExp(`^${pkg}$`, 'm').test(sh(DUT, 'cat /etc/apk/world'))
    ) {
      console.log(`SW afterAll: removing ${pkg}`);
      trySh(DUT, `apk del ${pkg}`, 60_000);
    }
  }
  if (ON_AP) expect(sh(DUT, 'cat /etc/apk/world'), 'R2 /etc/apk/world byte-exact').toBe(world0);
});

/** The box of one router: "Select … for update" in the table, its name and address on a phone. */
const ROUTER_BOX = /^Select .+ for update$| ?\d+\.\d+\.\d+\.\d+$/;

async function addonNames(page: Page): Promise<string[]> {
  const panel = main(page).locator('.pu-panel');
  // A check that runs already (after the sign-in to an access point) shows "Checking…" until it ends.
  await panel.getByRole('button', { name: 'Check for updates' }).click({ timeout: 180_000 });
  await expect(panel.getByRole('button', { name: 'Check for updates' })).toBeEnabled({ timeout: 180_000 });
  // textContent: the Firmware parts list sits in a closed <details>, where innerText reads "".
  return (await panel.locator('.pu-list .pu-name').allTextContents()).map((s) => s.trim()).sort();
}

test(`@sw @sw1 ${rowId('SW1-SW3')} Software checks: add-on updates = apk list -u (R1 and R2), latest release, fleet selection`, async ({
  browser
}) => {
  test.setTimeout(900_000);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await signIn(page, DUT);
  await openRoute(page, 'software');
  const panel = main(page).locator('.pu-panel');

  const ui1 = await addonNames(page);
  const be1 = upgradable(DUT);
  console.log(
    `SW1 ${DUT} Flux lists ${ui1.length}: ${ui1.join(' ')}\nSW1 ${DUT} apk list -u ${be1.length}: ${be1.join(' ')}`
  );
  // An AP may have nothing newer; then the list must be empty too (checked by the subset rule below).
  if (!ON_AP) expect(ui1.length, 'something to compare').toBeGreaterThan(0);
  for (const n of ui1) expect(be1, `${n} is upgradable on ${DUT}`).toContain(n);
  const missing1 = be1.filter((n) => !ui1.includes(n));
  console.log(`SW1 R1 not listed as add-ons (firmware group): ${missing1.join(' ') || '-'}`);
  // Flux's own packages are offered in the Flux table above this list, not as add-ons.
  await sameLists(page, DUT);
  proof(
    ON_AP ? rowId('SW1-SW3') : 'SW1',
    ON_AP
      ? 'the add-on updates shown equal apk list -u on this router'
      : 'the add-on updates shown equal apk list -u on the Gateway'
  );
  if (missing1.includes('flux'))
    await expect(
      main(page).getByRole('checkbox', { name: ROUTER_BOX }).first(),
      'the newer Flux is offered in its own table'
    ).toBeVisible({ timeout: 60_000 });
  expect(
    missing1.every((n) =>
      /^(flux(-full|-mesh)?$|kernel|kmod-|base-files|libc|apk-|busybox|procd|ubus|netifd|fw4|mtd|uboot|opkg|firewall4|wpad|hostapd|mt76|mt79|jsonfilter|libubox|libuci|uci|ucode|rpcd|uhttpd|dnsmasq|odhcp|ppp|urandom|fstools|logd|libjson|libnl|libblobmsg)/.test(
        n
      )
    ),
    'only base/firmware packages are left out'
  ).toBe(true);

  // Router → R2: a fresh tab is not signed in to it, so Check first asks for R2's sign-in (the
  // Gateway password, empty here), then the check reads R2 itself. An AP has no fleet: no Router picker.
  if (ON_AP) {
    await expect(panel.getByRole('combobox', { name: 'Router' }), 'no Router picker on an AP').toHaveCount(0);
  } else {
    await panel.getByRole('combobox', { name: 'Router' }).selectOption({ index: 1 });
    await panel.getByRole('button', { name: 'Check for updates' }).click();
    await useGatewayPassword(page, 5000);
    const ui2 = await addonNames(page);
    const be2 = upgradable(AP);
    console.log(`SW1 R2 Flux lists ${ui2.length}; apk list -u ${be2.length}`);
    expect(ui2.length).toBeGreaterThan(0);
    for (const n of ui2) expect(be2, `${n} is upgradable on R2`).toContain(n);
    await sameLists(page, AP);
    proof('SW1', "the access point's list equals its own apk list -u");
  }

  // SW2
  if (!ON_AP) await panel.getByRole('combobox', { name: 'Router' }).selectOption({ index: 0 });
  await panel.getByRole('button', { name: 'Check OpenWrt releases' }).click();
  const rel = sh(DUT, '. /etc/openwrt_release; echo $DISTRIB_RELEASE').trim();
  await expect(panel.locator('.pu-rel')).toContainText(new RegExp(`runs OpenWrt ${rel.replace(/\./g, '\\.')}`), {
    timeout: 60_000
  });
  console.log('SW2:', (await panel.locator('.pu-rel').innerText()).replace(/\s+/g, ' '));
  // The page asks the firmware selector; the download server says the same on its own.
  const site = (await (await fetch('https://downloads.openwrt.org/.versions.json')).json()) as {
    stable_version: string;
  };
  expect(site.stable_version).toMatch(/^\d+\.\d+\.\d+$/);
  const said = (await panel.locator('.pu-rel').innerText()).replace(/\s+/g, ' ');
  expect(said).toContain(
    site.stable_version === rel ? `runs OpenWrt ${rel}, the latest release` : `OpenWrt ${site.stable_version} is out`
  );
  proof(
    ON_AP ? rowId('SW1-SW3') : 'SW2',
    ON_AP ? 'the newest OpenWrt release is named' : 'the newest OpenWrt release shown is the one openwrt.org names'
  );

  // SW3: selection only.
  const state0 = [GW, AP].map((ip) => ({ ip, conf: configSnapshot(ip), world: sh(ip, 'cat /etc/apk/world') }));
  const all = main(page).getByRole('checkbox', { name: /^(Check|Uncheck) all pending routers$/ });
  const rows = main(page).getByRole('checkbox', { name: ROUTER_BOX });
  const n = await rows.count();
  if (ON_AP) {
    // R2 manages only itself: no fleet table, nothing to pick.
    console.log(`SW3 ${DUT}: fleet rows=${n}`);
    expect(n, 'no fleet rows on an AP').toBe(0);
    await expect(all, 'no fleet selection on an AP').toHaveCount(0);
  } else {
    expect(n, 'a row per router (R1 + R2)').toBeGreaterThanOrEqual(2);
    const enabled: string[] = [];
    for (let i = 0; i < n; i++)
      if (await rows.nth(i).isEnabled()) enabled.push((await rows.nth(i).getAttribute('aria-label')) ?? '');
    console.log(`SW3 rows=${n} with a newer Flux: ${enabled.join(', ') || 'none'}`);
    if (enabled.length && (page.viewportSize()?.width ?? 0) < 700) {
      // On a phone the rows are cards and a button takes the place of the box in the table header.
      await main(page).getByRole('button', { name: 'Check all', exact: true }).click();
      for (let i = 0; i < n; i++) if (await rows.nth(i).isEnabled()) await expect(rows.nth(i)).toBeChecked();
      await main(page).getByRole('button', { name: 'Uncheck all', exact: true }).click();
      for (let i = 0; i < n; i++) await expect(rows.nth(i)).not.toBeChecked();
    } else if (enabled.length) {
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
  if (!ON_AP) {
    for (const s of state0) {
      expect(changedConfigs(s.conf, configSnapshot(s.ip)), `${s.ip}: ticking wrote nothing`).toEqual([]);
      expect(sh(s.ip, 'cat /etc/apk/world')).toBe(s.world);
    }
    let off = 0;
    for (let i = 0; i < n; i++) {
      if (await rows.nth(i).isEnabled()) continue;
      off++;
      await expect(rows.nth(i)).toHaveAttribute('title', 'Already on latest package feed version');
    }
    if (n > off) {
      await rows.nth(0).click();
      await rows.nth(0).click();
      proof('SW3', 'ticking changes nothing on either router');
    }
    // Only a router without a newer Flux in the feed can show this: x-older-flux.draft.ts makes one when none is here.
    if (off) proof('SW3', 'the box of a router without an update is off and says why');
  }
  expect(uciChanges(PEER)).toBe('');
  expect(sh(DUT, 'cat /etc/apk/world'), 'no package changed').toBe(world0);
  await ctx.close();
});

// Not curl: flux-mesh needs it, so it is always installed and may not be removed.
test(`@mutate @sw @sw4 ${rowId('SW4')} Install iperf3 → apk has it; Remove → gone, /etc/apk/world byte-exact`, async ({
  page
}) => {
  test.setTimeout(600_000);
  expect(world0, 'iperf3 not installed at the start').not.toMatch(/^iperf3$/m);
  await signIn(page, DUT);
  await openRoute(page, 'software');
  const checks = { sent: 0, open: 0 };
  const isCheck = (b: string | null) => /"apk"/.test(b ?? '') && /\["update"\]/.test(b ?? '');
  page.on('request', (r) => {
    if (!isCheck(r.postData())) return;
    checks.sent++;
    checks.open++;
  });
  page.on('requestfinished', (r) => void (isCheck(r.postData()) && checks.open--));
  page.on('requestfailed', (r) => void (isCheck(r.postData()) && checks.open--));
  await page.reload();
  // The page checks by itself only when the last check is old: if it does not, the button starts the same check.
  if (!(await waitFor(() => checks.sent > 0, 8000)))
    await main(page)
      .locator('.panel:not(.pu-panel)')
      .getByRole('button', { name: 'Check for updates' })
      .first()
      .click({ timeout: 60_000 });
  await expect.poll(() => checks.sent, { timeout: 60_000 }).toBeGreaterThan(0);
  // HW-32: pressed right away, while the page's own update check may still hold the apk lock.
  await main(page).getByRole('button', { name: 'Install iperf3', exact: true }).click();
  expect(checks.open, "pressed while the page's own check runs").toBeGreaterThan(0);
  const done = page
    .locator('.toast')
    .filter({ hasText: /Installed iperf3|Install failed/ })
    .first();
  await expect(done).toBeVisible({ timeout: 180_000 });
  console.log(
    `SW4 toast: ${await done.innerText()}\nSW4 log: ${(
      await main(page)
        .locator('pre')
        .last()
        .innerText()
        .catch(() => '')
    ).slice(0, 800)}`
  );
  await expect(done).toContainText('Installed iperf3');
  expect(sh(DUT, 'apk info -e iperf3; true').trim()).toBe('iperf3');
  expect(
    sh(DUT, 'cat /etc/apk/world')
      .split('\n')
      .filter((l) => !world0.split('\n').includes(l))
  ).toEqual(['iperf3']);
  expect(sh(DUT, 'iperf3 --version 2>&1 | head -1; true'), 'iperf3 runs').toMatch(/^iperf 3\./);
  proof(rowId('SW4'), 'Install puts exactly this package into apk and world, and it runs');
  if (!ON_AP) proof('SW4', 'pressed right after the page opened it waits for the running check (HW-32)');

  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('iperf3');
  const row = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^iperf3$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await row.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed iperf3' }).first()).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => sh(DUT, 'apk info -e iperf3; true').trim() === '', 30_000)).toBe(true);
  expect(sh(DUT, 'cat /etc/apk/world'), '/etc/apk/world as before').toBe(world0);
  proof(rowId('SW4'), 'Remove takes it away; /etc/apk/world is byte-identical');
});

// SW5 (HW-31): in a fresh tab the sign-in notice above the fleet table names the up-to-date Adopted AP; it opens the
// dialog, signs that router in (one login on R2) and queues nothing for update.
test('@sw @sw5 SW5 Fleet table "Sign in" on an up-to-date Adopted AP signs it in; nothing queued', async ({
  browser
}) => {
  test.skip(ON_AP, 'Gateway only: the fleet table of the Gateway');
  test.setTimeout(300_000);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  const logins: string[] = [];
  page.on('request', (r) => {
    const b = r.postData() ?? '';
    // A beacon login is relayed by the Gateway: flux.ap call {ip: <beacon>, body: session login}.
    if (r.url().includes('/ubus') && b.includes('"session","login"'))
      logins.push(b.match(/"flux\.ap","call",\{"ip":"([^"]+)"/)?.[1] ?? 'gateway');
  });
  await signIn(page, GW);
  await openRoute(page, 'software');
  const btn = main(page).getByRole('button', { name: /^Sign in to / });
  await expect(btn).toBeVisible({ timeout: 60_000 });
  const apName = sh(AP, 'uci -q get system.@system[0].hostname').trim();
  await expect(main(page).locator('.ap-note')).toContainText(apName);
  proof('SW5', 'the notice names the access point that is not signed in');
  // Old sessions end while this runs, so a new one is found by its id, not by the number of them.
  const sessions = () =>
    sh(AP, `ubus call session list | sed -n 's/.*"ubus_rpc_session": "\\([0-9a-f]*\\)".*/\\1/p'`).split('\n');
  const had = new Set(sessions());
  const flux0 = [GW, AP].map((ip) => sh(ip, 'apk list -I 2>/dev/null | md5sum'));
  const started: string[] = [];
  page.on('request', (r) => {
    if (/"add"/.test(r.postData() ?? '') && /apk/.test(r.postData() ?? '')) started.push('apk add');
  });
  await page.waitForTimeout(15_000); // a stale "Sign in" stays after the page's own auto sign-in?
  console.log(`SW5 Sign in still shown 15 s after load: ${await btn.isVisible()}`);
  const before = logins.length;
  await btn.click();
  expect(await useGatewayPassword(page), 'sign-in window shown').toBe(true);
  await expect(page.locator('.toast').filter({ hasText: 'Signed in to ' }).first()).toBeVisible({ timeout: 60_000 });
  console.log(
    `SW5 logins before click: ${logins.slice(0, before).join(', ')}; after: ${logins.slice(before).join(', ') || '-'}`
  );
  expect(logins, 'R2 really signed in (a login on R2 itself)').toContain(AP);
  await expect(btn, 'R2 signed in: no Sign in left').toHaveCount(0, { timeout: 60_000 });
  expect(sessions().filter((id) => !had.has(id)).length, 'a new session on R2').toBeGreaterThan(0);
  proof('SW5', 'after signing in a session exists on the access point and the notice is gone');
  await expect(page.getByRole('dialog'), 'nothing queued for update').toHaveCount(0);
  await page.waitForTimeout(10_000);
  expect(started, 'no install asked for').toEqual([]);
  expect([GW, AP].map((ip) => sh(ip, 'apk list -I 2>/dev/null | md5sum'))).toEqual(flux0);
  proof('SW5', 'no update was started');
  expect(uciChanges(AP)).toBe('');
  await ctx.close();
});

// SW6: Refresh package feed = a real `apk update` (the router's index files renew); Search feed = `apk search`
// on the router; the featured "Install iperf3" installs it (binary runs) and Remove takes it out, world byte-exact.
test(`@mutate @sw @sw6 ${rowId('SW6')} Refresh feed, Search feed = apk search, Install iperf3 / Remove; world byte-exact`, async ({
  page
}) => {
  test.setTimeout(600_000);
  expect(world0, 'iperf3 not installed at the start').not.toMatch(/^iperf3$/m);
  const installed0 = sh(DUT, 'apk list -I 2>/dev/null | sort');
  sh(DUT, 'touch /tmp/hil-sw6.mark');
  await signIn(page, DUT);
  await openRoute(page, 'software');
  if (!ON_AP) {
    const listed = sh(DUT, 'apk info 2>/dev/null').split('\n').filter(Boolean);
    await expect(main(page).getByRole('heading', { name: /^All Packages/ })).toContainText(String(listed.length), {
      timeout: 60_000
    });
    for (const n of listed) {
      await main(page).getByRole('searchbox', { name: 'Search packages' }).fill(n);
      await expect(
        main(page).locator('.tbl-desktop tr b', { hasText: new RegExp(`^${n.replace(/[.+]/g, '\\$&')}$`) }),
        n
      ).toHaveCount(1);
    }
    await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('');
    proof('A7', 'the installed list equals apk list -I');
  }
  await main(page)
    .getByRole('button', { name: /^Refresh package feed/ })
    .click();
  expect(
    await waitFor(
      () => sh(DUT, 'find /tmp/cache/apk -newer /tmp/hil-sw6.mark -type f | wc -l').trim() !== '0',
      120_000,
      3000
    ),
    'apk index renewed on the router'
  ).toBe(true);
  console.log(`SW6 apk log: ${sh(DUT, 'tail -1 /tmp/log/apk.log; true')}`);
  await expect(page.locator('.toast').filter({ hasText: 'Package list refreshed' }).first()).toBeVisible({
    timeout: 60_000
  });
  // Not while the page's own check holds the package lock.
  const failed = sh(
    DUT,
    'for i in $(seq 30); do apk update >/tmp/hil.apk 2>&1; grep -q "lock database" /tmp/hil.apk || break; sleep 2; done; grep -cE "^(WARNING|ERROR)" /tmp/hil.apk; rm -f /tmp/hil.apk; true',
    120_000
  ).split('\n')[0];
  expect(failed, 'every feed answers').toBe('0');
  // One feed that does not answer: no success is reported.
  sh(DUT, 'printf "https://downloads.openwrt.org/hil-no-such-feed/packages.adb\\n" > /etc/apk/repositories.d/hil.list');
  try {
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
    await main(page)
      .getByRole('button', { name: /^Refresh package feed/ })
      .click();
    await expect(page.locator('.toast').filter({ hasText: 'Could not refresh package list' }).first()).toBeVisible({
      timeout: 120_000
    });
    await expect(main(page).locator('pre')).toContainText('hil-no-such-feed');
  } finally {
    sh(DUT, 'rm -f /etc/apk/repositories.d/hil.list; apk update >/dev/null 2>&1; true', 90_000);
  }
  proof(rowId('SW6'), 'Refresh feed reports success only when every feed answered');

  const box = main(page).getByRole('searchbox', { name: 'Search packages' });
  await box.fill('iperf3');
  await main(page).getByRole('button', { name: 'Search feed', exact: true }).click();
  const hint = main(page).getByText('Available in feed for “iperf3”:');
  await expect(hint).toBeVisible({ timeout: 60_000 });
  const ui = (await main(page).locator('.kv .l b').allInnerTexts()).map((x) => x.trim());
  const cli = sh(DUT, 'apk search iperf3')
    .split('\n')
    .map((l) => l.trim().replace(/-[^-]+-r\d+$/, ''))
    .filter(Boolean);
  console.log(`SW6 feed UI: ${ui.join(' ')} | apk search: ${cli.join(' ')}`);
  for (const n of ui) expect(cli, `${n} is what apk search lists`).toContain(n);
  expect(ui).toContain('iperf3');
  expect(ui.sort(), 'the same list').toEqual([...new Set(cli)].sort().slice(0, 15));
  proof(rowId('SW6'), 'Search feed lists what apk search finds');

  const row = main(page)
    .locator('.kv')
    .filter({ has: page.locator('b', { hasText: /^iperf3$/ }) })
    .first();
  const seen: string[] = [];
  const tick = setInterval(() => {
    void page
      .locator('.toast')
      .allInnerTexts()
      .then((t) => {
        for (const x of t) if (!seen.includes(x)) seen.push(x);
      })
      .catch(() => {});
  }, 500);
  await row.getByRole('button', { name: 'Install' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^Install/ }), 5000);
  await waitFor(() => sh(DUT, 'apk info -e iperf3; true').trim() === 'iperf3', 180_000, 3000);
  await page.waitForTimeout(8000);
  clearInterval(tick);
  console.log(
    `SW6 toasts during install: ${JSON.stringify(seen)}; log: ${(
      await main(page)
        .locator('pre')
        .last()
        .innerText()
        .catch(() => '')
    ).slice(-300)}`
  );
  expect(seen, 'Flux said it installed iperf3').toContain('Installed iperf3');
  expect(sh(DUT, 'apk info -e iperf3; true').trim(), 'apk has iperf3').toBe('iperf3');
  if (!ON_AP) {
    expect(sh(DUT, 'cat /etc/apk/world')).toMatch(/^iperf3$/m);
    proof('A7', 'after Install the package is in apk and world');
  }
  expect(sh(DUT, 'iperf3 --version 2>&1 | head -1; true'), 'iperf3 runs').toMatch(/^iperf 3\./);

  await box.fill('iperf3');
  const inst = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^iperf3$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await inst.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed iperf3' }).first()).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => sh(DUT, 'apk info -e iperf3; true').trim() === '', 30_000)).toBe(true);
  expect(sh(DUT, 'cat /etc/apk/world'), '/etc/apk/world as before').toBe(world0);
  proof(rowId('SW6'), 'Install and Remove from the search result; world byte-identical after');
  expect(sh(DUT, 'apk list -I 2>/dev/null | sort')).toBe(installed0);
  if (!ON_AP) proof('A7', 'after Remove world and the installed list are as before');
  trySh(DUT, 'rm -f /tmp/hil-sw6.mark');
});
