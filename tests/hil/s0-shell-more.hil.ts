// The frame around every page, on each role: privacy eye on every page (SHELL-01), the bell (SHELL-05), pending changes
// (SHELL-19, Gateway), Help / Where to verify in LuCI / Back to top (SHELL-21).
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn, rowId } from './lib/dut';
import { proof } from './lib/proof';
import { readable } from './lib/private';
import { changedConfigs, configSnapshot, restoreConfigs, sh, uciChanges, uciGet, waitFor } from './lib/router';
import { ALL_ROUTES } from './lib/routes';
import { clickIfShown, keepChanges, openRoute, pageText, signIn } from './lib/ui';
import { addWired, dropWired } from './lib/wired';

const main = (page: Page) => page.locator('.main');
const eye = (page: Page) => page.getByRole('button', { name: 'Hide private details' });
let before: Record<string, string> = {};
test.beforeAll(() => expectColumn());
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(() => {
  const left = restoreConfigs(DUT, before);
  if (left.length) console.log(`shell-more: ${left.join(', ')} put back`);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});

test(`@shellmore ${rowId('SHELL-01')} The eye hides private details on every page and after a reload`, async ({
  page
}) => {
  test.setTimeout(900_000);
  // Names this home really has: device names from the leases, Wi-Fi names, this router's own name.
  const names = [
    ...sh(DUT, "awk '{print $4}' /tmp/dhcp.leases 2>/dev/null; true").split('\n'),
    ...sh(DUT, 'uci show wireless | sed -n "s/.*\\.ssid=\'\\(.*\\)\'$/\\1/p"').split('\n'),
    uciGet(DUT, 'system.@system[0].hostname')
  ]
    .map((n) => n.trim())
    .filter((n) => n.length > 3 && !/^(openwrt|flux|\*)$/i.test(n));
  await signIn(page, DUT, 'overview');
  const colour = () => eye(page).evaluate((e) => getComputedStyle(e).color.match(/\d+/g)!.map(Number));
  const [r1, g1] = await colour();
  expect(g1!, 'green while shown').toBeGreaterThan(r1!);
  await eye(page).click();
  await page.mouse.move(0, 400);
  await page.waitForTimeout(800);
  const [r2, g2] = await colour();
  expect(r2!, 'red while hidden').toBeGreaterThan(g2!);
  proof('SHELL-01', 'green when shown, red when hidden');
  await page.reload();
  await expect(main(page).locator('h1').first()).toBeVisible({ timeout: 30_000 });
  await expect(eye(page)).toHaveAttribute('aria-pressed', 'true');
  proof('SHELL-01', 'stays hidden after a reload');
  await expect(page.locator('.model-name')).toHaveAttribute('data-private', /.*/, { timeout: 20_000 });
  proof('SHELL-01', 'the router name is hidden');
  const leaks: string[] = [];
  for (const id of ALL_ROUTES) {
    await openRoute(page, id);
    await page.waitForTimeout(1500);
    for (const l of await readable(page)) leaks.push(`#${id}: ${l}`);
    const shown = await page.evaluate((list) => {
      const out: string[] = [];
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const p = n.parentElement;
        if (!p || p.closest('script,style,[data-private],[data-private-content],[data-private-always]')) continue;
        const hit = list.find((x) => n!.textContent!.includes(x));
        if (hit && p.checkVisibility())
          out.push(`${hit.slice(0, 2)}… in <${p.tagName.toLowerCase()} class="${p.className}">`);
      }
      return [...new Set(out)];
    }, names);
    for (const l of shown) leaks.push(`#${id}: name ${l}`);
  }
  expect(leaks).toEqual([]);
  proof('SHELL-01', 'nothing private is readable on any page');
  expect(changedConfigs(before, configSnapshot(DUT))).toEqual([]);
  proof('SHELL-01', 'nothing is written');
});

test(`@mutate @shellmore ${rowId('SHELL-05')} The bell: a new finding is counted, opens the right page, and goes after the fix`, async ({
  page
}) => {
  test.setTimeout(400_000);
  // Looks like SSH open to the internet, but only for an address no router has (TEST-NET): nothing is really opened.
  sh(
    DUT,
    `uci batch <<'E'
set firewall.hilssh=rule
set firewall.hilssh.name='hil ssh'
set firewall.hilssh.src='wan'
set firewall.hilssh.proto='tcp'
set firewall.hilssh.dest_ip='192.0.2.1'
set firewall.hilssh.dest_port='22'
set firewall.hilssh.target='ACCEPT'
commit firewall
E
/etc/init.d/firewall reload >/dev/null 2>&1`
  );
  await signIn(page, DUT, 'overview');
  const bell = page.getByRole('button', { name: /^Notifications/ });
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  const scan = async () => {
    if (!(await panel.isVisible())) await bell.click();
    await panel.getByRole('button', { name: /^Scan/ }).click();
    await expect(panel.getByRole('button', { name: 'Scan', exact: true })).toBeEnabled({ timeout: 120_000 });
  };
  const count = async () => Number((await bell.getAttribute('aria-label'))?.match(/\((\d+)\)/)?.[1] ?? 0);
  await scan();
  const rows = panel.locator('.notif-row');
  const listed = (await rows.locator('.statechip').allInnerTexts()).map((t) =>
    Number(t.match(/^(\d+) issue/)?.[1] ?? 1)
  );
  const n = await count();
  expect(n, `badge = sum of the list (${listed.join('+')})`).toBe(listed.reduce((a, b) => a + b, 0));
  await panel
    .getByRole('button', { name: /Software ›|Open Software/ })
    .first()
    .click();
  await expect(page).toHaveURL(/software/);
  proof('SHELL-05', 'Software opens Software');
  await bell.click();
  await rows
    .filter({ hasText: /issue|Out of sync/ })
    .first()
    .click();
  await expect(page).toHaveURL(/config-health/);
  proof('SHELL-05', 'the row opens Config Health');
  const card = main(page).locator(`[id="health-router-${DUT}"]`);
  await expect(card).toContainText('Admin port (22) open on WAN', { timeout: 60_000 });
  proof('SHELL-05', 'the finding is in the list and the badge counts it');
  await card.getByRole('button', { name: 'Disable WAN admin rule' }).click();
  await clickIfShown(
    page
      .getByRole('dialog')
      .getByRole('button', { name: /^(Apply|Fix)/ })
      .last(),
    10_000
  );
  if (await page.locator('[role="dialog"][aria-labelledby="ca-title"]').isVisible()) await keepChanges(page, 120_000);
  expect(await waitFor(() => uciGet(DUT, 'firewall.hilssh.enabled') === '0', 90_000), 'rule off on the router').toBe(
    true
  );
  await scan();
  await expect.poll(count, { timeout: 60_000 }).toBe(n - 1);
  await expect(card).not.toContainText('open on WAN');
  proof('SHELL-05', 'gone after the fix');
});

test('@mutate @shellmore SHELL-19 Pending changes: read in plain words, secrets hidden, dropped, then applied', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(400_000);
  const name0 = uciGet(DUT, 'system.@system[0].hostname');
  await signIn(page, DUT, 'administration');
  const general = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'General' }) });
  await general.getByRole('textbox', { name: 'Hostname' }).fill('hil-pending');
  await general.getByRole('button', { name: 'Apply' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Keep|Confirm/ }), 5000);
  expect(await waitFor(() => uciGet(DUT, 'system.@system[0].hostname') === 'hil-pending', 60_000)).toBe(true);
  const sid = await page.evaluate(() => Object.values(sessionStorage).find((v) => /^[0-9a-f]{32}$/.test(v)) ?? '');
  const staged = () => sh(DUT, `ubus call uci changes '{"ubus_rpc_session":"${sid}"}'`);
  const bar = page.getByRole('region', { name: 'Unsaved router changes' });
  const review = page.getByRole('dialog', { name: 'Review pending changes' });
  const undo = async () => {
    await openRoute(page, 'change-history');
    await main(page).locator('.ch-item').first().getByRole('button', { name: 'Undo', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stage undo' }).click();
    await expect(bar).toBeVisible({ timeout: 30_000 });
  };
  await undo();
  // A Wi-Fi password in the same session: staged only, dropped again below.
  const iface = sh(DUT, "uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p' | head -1");
  sh(
    DUT,
    `ubus call uci set '{"config":"wireless","section":"${iface}","values":{"key":"hil-secret-key-1"},"ubus_rpc_session":"${sid}"}'`
  );
  await bar.getByRole('button', { name: 'Review' }).click();
  await expect(review.locator('.diff-card').first()).toBeVisible({ timeout: 30_000 });
  await review.getByRole('checkbox', { name: 'Show technical UCI keys' }).check();
  const said = await review.innerText();
  console.log('SHELL-19 review:', said.replace(/\s+/g, ' ').slice(0, 600));
  expect(said, 'names the setting and the new value').toContain(name0);
  expect(await review.locator('.diff-card').count(), 'both changes listed').toBeGreaterThanOrEqual(2);
  proof('SHELL-19', 'the bar and the review list what is staged, in plain words');
  expect(said, 'password hidden').not.toContain('hil-secret-key-1');
  proof('SHELL-19', 'a password is not readable');
  await review.getByRole('button', { name: 'Discard all' }).click();
  await expect(bar).toBeHidden({ timeout: 30_000 });
  expect(staged(), 'nothing staged').not.toMatch(/hostname|hil-secret/);
  expect(uciGet(DUT, 'system.@system[0].hostname')).toBe('hil-pending');
  expect(configSnapshot(DUT).wireless).toBe(before.wireless);
  proof('SHELL-19', 'Discard leaves nothing staged and changes nothing');
  await undo();
  await bar.getByRole('button', { name: 'Apply' }).click();
  await clickIfShown(
    page
      .getByRole('dialog')
      .getByRole('button', { name: /^Apply/ })
      .last(),
    5000
  );
  const keep = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  if (
    await keep.waitFor({ state: 'visible', timeout: 15_000 }).then(
      () => true,
      () => false
    )
  )
    await keepChanges(page, 120_000);
  expect(await waitFor(() => uciGet(DUT, 'system.@system[0].hostname') === name0, 60_000)).toBe(true);
  expect(sh(DUT, 'cat /proc/sys/kernel/hostname'), 'the running name too').toBe(name0);
  proof('SHELL-19', 'Apply changes the router');
});

test(`@shellmore ${rowId('SHELL-21')} Help, Where to verify in LuCI and Back to top on every page`, async ({
  page,
  hasTouch
}) => {
  test.setTimeout(900_000);
  const titles = sh(DUT, "for f in /usr/share/luci/menu.d/*.json; do jsonfilter -i $f -e '@[*].title'; done").split(
    '\n'
  );
  const configs = sh(DUT, 'ls /etc/config').split('\n');
  // Pages of packages this router does not have name the entry the package brings.
  const absent = /^(adblock|banIP|https-dns-proxy|HTTPS DNS Proxy|miniDLNA|ksmbd|samba4|minidlna|fstab|Traffic Monitor)$/i; // Traffic Monitor: luci-app-vnstat2
  const elsewhere = /^(That AP's LuCI|Not in LuCI|Flux only|—)/;
  const needsPackage = new Set<string>();
  const noMenu: string[] = [];
  const noConfig: string[] = [];
  const help: string[] = [];
  await signIn(page, DUT, 'overview');
  for (const id of ALL_ROUTES) {
    await openRoute(page, id);
    await page.waitForTimeout(600);
    for (const row of await main(page)
      .locator('.luci-row')
      .evaluateAll((l) =>
        l.map((e) => [
          e.querySelector('.luci-path')?.textContent ?? '',
          e.querySelector('.luci-cfg')?.textContent ?? ''
        ])
      )) {
      for (const part of row[0]!
        .split('→')
        .slice(0, 2)
        .map((x) => x.trim()))
        if (absent.test(part)) needsPackage.add(part);
        else if (!elsewhere.test(part) && !titles.some((t) => t && part.startsWith(t)))
          noMenu.push(`#${id}: "${part}" in "${row[0]}"`);
      for (const c of row[1]!.match(/\/etc\/config\/[\w-]+/g) ?? [])
        if (configs.includes(c.slice(12))) continue;
        else if (absent.test(c.slice(12))) needsPackage.add(c);
        else noConfig.push(`#${id}: ${c}`);
    }
    const q = main(page).getByRole('button', { name: 'Help', exact: true }).and(page.locator(':visible')).first();
    if (!(await q.count())) continue;
    await q.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    if (hasTouch) await q.tap();
    else {
      await page.keyboard.press('Escape'); // the focus of a keyboard user, not the one a mouse click leaves
      await q.focus();
    }
    const tip = page.locator('.help-float');
    if (!((await tip.count()) && (await tip.innerText()).trim())) help.push(`#${id}: Help shows nothing`);
    await page.keyboard.press('Escape');
    if (await tip.count()) help.push(`#${id}: Escape does not close Help`);
  }
  console.log('SHELL-21 only checkable with the package installed:', [...needsPackage].join(', '));
  expect.soft(help).toEqual([]);
  if (!help.length) proof('SHELL-21', 'Help opens, Escape closes it');
  expect.soft(noMenu, 'LuCI menu entries that do not exist').toEqual([]);
  if (!noMenu.length) proof('SHELL-21', 'the LuCI menu entry named on each page exists');
  expect.soft(noConfig, 'config files that do not exist').toEqual([]);
  if (!noConfig.length) proof('SHELL-21', 'the config file named on each page exists');
  await openRoute(page, 'software');
  const scroller = () => page.evaluate(() => Math.max(scrollY, document.querySelector('.main')!.scrollTop));
  await main(page).hover();
  await page.mouse.wheel(0, 3000);
  await page.getByRole('button', { name: 'Back to top' }).click();
  await expect.poll(scroller, { timeout: 10_000 }).toBe(0);
  proof('SHELL-21', 'Back to top');
});

test('@mutate @shellmore SHELL-02 SHELL-20 Toasts while hidden; plugin pages open from the search', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(240_000);
  await signIn(page, DUT, 'administration');
  await eye(page).click();
  // Every toast from here on, with what a person could read in it.
  await page.evaluate(() => {
    const seen: string[] = ((window as unknown as { hilToasts: string[] }).hilToasts = []);
    new MutationObserver(() => {
      for (const t of document.querySelectorAll('.toast')) {
        const open = [...t.querySelectorAll('*'), t].filter((e) => !e.closest('[data-private]'));
        const text = open
          .flatMap((e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent))
          .join(' ');
        if (!seen.includes(text)) seen.push(text);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  const general = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'General' }) });
  await general.getByRole('textbox', { name: 'Hostname' }).fill('hil-private-name');
  await general.getByRole('button', { name: 'Apply' }).click();
  expect(await waitFor(() => uciGet(DUT, 'system.@system[0].hostname') === 'hil-private-name', 60_000)).toBe(true);
  await page.waitForTimeout(4000);
  const toasts = await page.evaluate(() => (window as unknown as { hilToasts: string[] }).hilToasts);
  console.log('SHELL-02 toasts:', toasts.join(' | '));
  expect(toasts.length, 'a toast was shown').toBeGreaterThan(0);
  expect(await readable(page)).toEqual([]);
  expect(toasts.join(' ')).not.toMatch(/hil-private-name|(\d{1,3}\.){3}\d{1,3}/);
  proof('SHELL-02', 'toasts show nothing private');

  for (const [q, want] of [
    ['ping test', /ping/i],
    ['open mesh', /mesh/i]
  ] as const) {
    await page.keyboard.press('Control+k');
    const box = page.getByRole('dialog', { name: 'Search Flux' });
    await box.locator('input').fill(q);
    await expect(box.locator('.cmd-item').first()).toContainText(want, { timeout: 10_000 });
    await page.keyboard.press('Enter');
    await expect(box).toBeHidden();
    await expect(main(page).locator('h1').first(), q).toContainText(want, { timeout: 20_000 });
  }
  proof('SHELL-20', 'Ping Test and Open Mesh Wi-Fi open from the search');
});

test('@mutate @shellmore SHELL-14 The router has no internet: every page still loads', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(900_000);
  // Only in memory and only what leaves by the uplink; the router removes it itself after 10 minutes.
  const up = sh(DUT, "ip route show default | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p' | head -1");
  expect(up).toMatch(/^[\w.-]+$/);
  sh(
    DUT,
    `(nft add table inet hil14; nft 'add chain inet hil14 out { type filter hook output priority -300; }'; nft 'add chain inet hil14 fwd { type filter hook forward priority -300; }'; nft add rule inet hil14 out oifname ${up} drop; nft add rule inet hil14 fwd oifname ${up} drop; sleep 613; nft delete table inet hil14) >/dev/null 2>&1 &`
  );
  try {
    expect(
      await waitFor(() => sh(DUT, 'ping -c1 -W2 1.1.1.1 >/dev/null 2>&1 && echo up || echo down') === 'down', 30_000),
      'the router is offline'
    ).toBe(true);
    await signIn(page, DUT, 'overview');
    const bad: string[] = [];
    for (const id of ALL_ROUTES) {
      await openRoute(page, id);
      await page.waitForTimeout(700);
      if ((await pageText(page)).length < 40) bad.push(`#${id}: empty`);
    }
    expect(bad).toEqual([]);
    proof('SHELL-14', 'router without internet: every page still loads');
  } finally {
    sh(DUT, "nft delete table inet hil14 2>/dev/null; pkill -f 'sleep 613' 2>/dev/null; true");
  }
  expect(
    await waitFor(() => sh(DUT, 'ping -c1 -W2 1.1.1.1 >/dev/null 2>&1 && echo up || echo down') === 'up', 30_000)
  ).toBe(true);
});

test('@mutate @shellmore SHELL-18 A hostile device name in the exported list is plain text', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(180_000);
  const mac = '02:48:49:4c:18:02';
  const name = '=1+1<img/src=x>';
  addWired(DUT, [{ mac, ip: '192.168.1.199', name }]);
  try {
    await signIn(page, DUT, 'devices');
    await main(page)
      .getByRole('searchbox')
      .or(main(page).getByPlaceholder(/Search|Filter/))
      .first()
      .fill('1+1');
    await expect(main(page).getByText(name).first()).toBeVisible({ timeout: 30_000 });
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      main(page)
        .getByRole('button', { name: /^(Export|CSV)/ })
        .first()
        .click()
    ]);
    const csv = readFileSync(await file.path(), 'utf8');
    const line = csv.split('\n').find((l) => l.toLowerCase().includes(mac)) ?? '';
    console.log('SHELL-18 export:', line);
    expect(line).toContain('1+1<img/src=x>');
    // A cell that starts with "=" is run as a formula by spreadsheet programs.
    expect(line, 'no cell starts a formula').not.toMatch(/(^|,)"?=/);
    proof('SHELL-18', 'exports hold it as plain text');
  } finally {
    dropWired(DUT, mac);
  }
});
