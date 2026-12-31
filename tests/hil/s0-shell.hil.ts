// The frame around every page, on the Gateway: privacy eye, search, theme, addresses, unsaved changes, an unreachable
// router, two tabs, a closed browser, hostile names, keyboard, widths, no outside requests, a broken plugin.
// Nothing here leaves a change on the router: rows that apply something let it roll back, or put it back.
import { test, expect, type Page } from '@playwright/test';
import { cardOverflow, squeezed } from '../../e2e/helpers';
import { DUT, PEER, ON_AP, expectColumn } from './lib/dut';
import { changedConfigs, configSnapshot, dropLease, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { ALL_ROUTES } from './lib/routes';
import { proof } from './lib/proof';
import { readable } from './lib/private';
import { base, confirmPending, openRoute, pageText, sidewaysOverflow, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
test.beforeAll(() => expectColumn());

const main = (page: Page) => page.locator('.main');
const eye = (page: Page) => page.getByRole('button', { name: 'Hide private details' });
let before: Record<string, string> = {};
const unchanged = () => changedConfigs(before, configSnapshot(DUT)).length === 0;
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(() => {
  expect(changedConfigs(before, configSnapshot(DUT)), 'config files as before').toEqual([]);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});

/** Picks another lease time on the LAN page (a change with a rollback timer that nobody notices). */
async function changeLeaseTime(page: Page, nth = 0) {
  const g = main(page).getByRole('group', { name: 'Lease time' });
  await expect(g).toBeVisible({ timeout: 30_000 });
  await g.locator('button[aria-pressed="false"]').nth(nth).click();
}
const apply = (page: Page) => main(page).getByRole('button', { name: 'Apply', exact: true });

test('@shell SHELL-02 Hidden details stay hidden in windows opened later', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, DUT, 'devices');
  await expect(main(page).locator('tbody tr').first()).toBeVisible({ timeout: 30_000 });
  await eye(page).click();
  const leaks: string[] = [];
  const look = async (where: string) => {
    await page.waitForTimeout(1200);
    for (const l of await readable(page)) leaks.push(`${where}: ${l}`);
  };
  await look('Devices');
  await main(page).locator('tbody tr').first().getByRole('button').first().click();
  await look('device drawer');
  await page.keyboard.press('Escape');
  await page.locator('#cmdBtn').click();
  await page.getByRole('dialog', { name: 'Search Flux' }).locator('input').fill('192');
  await look('search');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await look('notifications');
  await page.keyboard.press('Escape');
  await openRoute(page, 'local-network');
  await main(page).locator('input[type="text"]').first().fill('192.168.1.9');
  await apply(page).click();
  await look('apply review');
  await page.keyboard.press('Escape');
  await openRoute(page, 'main-wi-fi');
  const qr = main(page).getByRole('button', { name: /QR/ }).first();
  await qr.click();
  await expect(page.locator('[data-private-content]').first()).toBeVisible({ timeout: 20_000 });
  expect(
    await page.locator('[data-private-content]').evaluateAll((l) => l.map((e) => getComputedStyle(e).filter)),
    'QR code blurred'
  ).not.toContain('none');
  await look('QR code');
  expect(await confirmPending(page), 'nothing applied yet').toBe(false);
  expect(leaks).toEqual([]);
  proof('SHELL-02', 'device drawer, search, notifications and apply review show nothing private');
  proof('SHELL-02', 'the QR code is blurred');
});

test('@mutate @shell SHELL-03 Editing while details are hidden saves the typed value', async ({ page }) => {
  test.setTimeout(180_000);
  const mac = '02:48:49:4C:03:01';
  const sec = () => sh(DUT, `uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.mac='${mac}'$/\\1/Ip"`).trim();
  try {
    await signIn(page, DUT, 'devices');
    await eye(page).click();
    await main(page).getByRole('button', { name: '+ Add static device' }).click();
    const dlg = page.getByRole('dialog', { name: 'Add static device' });
    await dlg.getByLabel('Name').fill('hil-hidden');
    await dlg.getByLabel('MAC address').fill(mac);
    await dlg.getByLabel('IPv4 address').fill('192.168.1.233');
    await dlg.getByRole('button', { name: 'Save Static device' }).click();
    expect(await waitFor(() => sec() !== '' && uciChanges(DUT) === '', 60_000), 'saved').toBe(true);
    expect(uciGet(DUT, `dhcp.${sec()}.ip`)).toBe('192.168.1.233');
    expect(uciGet(DUT, `dhcp.${sec()}.name`)).toBe('hil-hidden');
    proof('SHELL-03', 'the typed value is saved, not dots or blurred text');
    await eye(page).click();
    await expect(main(page).getByText('192.168.1.233').first(), 'shown again').toBeVisible({ timeout: 30_000 });
    proof('SHELL-03', 'correct after showing again');
  } finally {
    if (sec()) sh(DUT, `uci delete dhcp.${sec()}; uci commit dhcp; /etc/init.d/dnsmasq reload`);
  }
});

test('@shell SHELL-04 Search with the keyboard opens the exact page or tab', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, DUT, 'overview');
  const box = page.getByRole('dialog', { name: 'Search Flux' });
  const wrong: string[] = [];
  for (const [q, want] of [
    ['dhcp', /#(local-network|ip-dhcp)/],
    ['channel scanner', /channel-scanner/],
    ['port forwarding', /port-forwarding/],
    ['dmz', /dmz/],
    ['system log', /system-log/],
    ['wifi', /wi-fi/]
  ] as const) {
    await page.evaluate(() => (location.hash = 'overview'));
    await page.keyboard.press('Control+k');
    await expect(box).toBeVisible();
    await expect(box.locator('input')).toBeFocused();
    await page.keyboard.type(q);
    await expect(box.locator('.cmd-item').first()).toBeVisible({ timeout: 10_000 });
    const first = await box.locator('.cmd-item').first().innerText();
    await page.keyboard.press('Enter');
    await expect(box).toBeHidden();
    await page.waitForTimeout(800);
    const hash = await page.evaluate(() => location.hash);
    if (!want.test(hash)) wrong.push(`"${q}": first hit "${first.replace(/\n/g, ' / ')}" opened ${hash}`);
  }
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Escape');
  await expect(box).toBeHidden();
  expect(wrong).toEqual([]);
  proof('SHELL-04', 'page, tab and card names open the exact place');
  proof('SHELL-04', 'works with the keyboard only');
});

test('@shell SHELL-06 The theme is kept after a reload, without a flash of the other one', async ({ page }) => {
  await signIn(page, DUT, 'overview');
  const theme = () => page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  const first = await theme();
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  const second = await theme();
  expect(second).not.toBe(first);
  await page.addInitScript(() => {
    const seen: (string | null)[] = ((window as unknown as { hilThemes: (string | null)[] }).hilThemes = []);
    const tick = () => {
      if (document.body) seen.push(document.documentElement.getAttribute('data-theme'));
      if (seen.length < 60) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.reload();
  await expect(main(page).locator('h1').first()).toBeVisible({ timeout: 30_000 });
  const seen = await page.evaluate(() => (window as unknown as { hilThemes: (string | null)[] }).hilThemes);
  expect([...new Set(seen)], 'themes painted during the reload').toEqual([second]);
  proof('SHELL-06', 'kept after a reload, no flash of the other theme');
});

test('@shell SHELL-07 Every tab and sub tab has its own address: reload, Back and Forward', async ({ page }) => {
  test.skip(test.info().project.name === 'mobile', 'sets its own widths / same addresses: desktop run only');
  test.setTimeout(1_200_000);
  await signIn(page, DUT, 'overview');
  const bad: string[] = [];
  const hash = () => page.evaluate(() => location.hash);
  const selected = () => main(page).locator('[role="tab"][aria-selected="true"]').allInnerTexts();
  for (const id of ALL_ROUTES) {
    await openRoute(page, id);
    const lists = await main(page).getByRole('tablist').count();
    for (let l = 0; l < lists; l++) {
      const tabs = main(page).getByRole('tablist').nth(l).getByRole('tab');
      const names = await tabs.allInnerTexts();
      const seen = new Map<string, string>();
      for (const [i, name] of names.entries()) {
        const tab = tabs.nth(i);
        if (!(await tab.isVisible().catch(() => false)) || (await tab.isDisabled().catch(() => true))) continue;
        await tab.click();
        await page.waitForTimeout(250);
        const h = await hash();
        const now = await selected();
        if (seen.has(h)) bad.push(`#${id}: "${name.trim()}" and "${seen.get(h)}" share the address ${h}`);
        seen.set(h, name.trim());
        await page.reload();
        await expect(main(page).locator('h1').first()).toBeVisible({ timeout: 30_000 });
        const same = await expect
          .poll(async () => JSON.stringify(await selected()), { timeout: 10_000 })
          .toBe(JSON.stringify(now))
          .then(
            () => true,
            () => false
          );
        if (!same) bad.push(`#${id} "${name.trim()}": after a reload ${h} shows ${(await selected()).join(' > ')}`);
        if (id !== ALL_ROUTES[0] && l === 0 && i > 0 && (await tabs.count()) <= i) break; // the first list led to another page
      }
    }
  }
  await openRoute(page, 'dmz');
  await openRoute(page, 'system-log');
  await page.goBack();
  if (!/dmz/.test(await hash())) bad.push('Back does not return to the page before');
  await page.goForward();
  if (!/system-log/.test(await hash())) bad.push('Forward does not return');
  expect(bad).toEqual([]);
  proof('SHELL-07', 'every tab and sub tab has its own address that opens it again');
  proof('SHELL-07', 'Back and Forward');
});

test('@shell SHELL-08 Unknown and old addresses show a way out, never a blank page', async ({ page }) => {
  await signIn(page, DUT, 'nonsense');
  await expect(main(page).getByRole('button', { name: 'Go to Overview' })).toBeVisible();
  await main(page).getByRole('button', { name: 'Go to Overview' }).click();
  await expect.poll(() => page.evaluate(() => location.hash)).toContain('overview');
  await openRoute(page, 'lan');
  expect((await pageText(page)).length, '#lan is not blank').toBeGreaterThan(40);
  proof('SHELL-08', 'unknown address: way to Overview');
  proof('SHELL-08', 'old address is not blank');
});

test('@shell SHELL-09 Leaving a page with unsaved changes asks first', async ({ page }) => {
  await signIn(page, DUT, 'overview');
  await openRoute(page, 'local-network');
  const field = main(page).locator('input[type="text"]').first();
  await expect(field).toHaveValue(DUT, { timeout: 30_000 });
  await field.fill('192.168.1.9');
  const ask = page.getByRole('dialog', { name: 'Unsaved changes' });
  await page.locator('aside, nav').getByText('Overview', { exact: true }).first().click();
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(field, 'Cancel keeps the value').toHaveValue('192.168.1.9');
  await page.goBack();
  await expect(ask, 'Back asks too').toBeVisible();
  await ask.getByRole('button', { name: 'Discard' }).click();
  await expect.poll(() => page.evaluate(() => location.hash)).not.toContain('local-network');
  await openRoute(page, 'local-network');
  await expect(field, 'Discard drops the value').toHaveValue(DUT, { timeout: 30_000 });
  await field.fill('192.168.1.9');
  const asked = page.waitForEvent('dialog', { timeout: 10_000 });
  await page.close({ runBeforeUnload: true });
  const d = await asked;
  expect(d.type(), 'closing the tab asks').toBe('beforeunload');
  await d.accept();
  expect(unchanged(), 'nothing written').toBe(true);
  proof('SHELL-09', 'menu entry and Back ask; Cancel keeps, Discard drops');
  proof('SHELL-09', 'closing the tab asks');
  proof('SHELL-09', 'nothing is written');
});

test('@mutate @shell SHELL-10 Router unreachable for 40 s: one notice, then it works again by itself', async ({
  page
}) => {
  test.setTimeout(240_000);
  await signIn(page, DUT, 'overview');
  // Only the web ports, only in memory, and the router removes it itself even if this test dies.
  sh(
    DUT,
    "(nft add table inet hil10; nft 'add chain inet hil10 in { type filter hook input priority -300; }'; nft add rule inet hil10 in tcp dport '{ 80, 443 }' drop; sleep 40; nft delete table inet hil10) >/dev/null 2>&1 &"
  );
  try {
    const notice = page.getByText('Router unreachable.');
    await expect(notice).toBeVisible({ timeout: 38_000 });
    expect(await notice.count(), 'one notice').toBe(1);
    expect(await page.locator('.toast').count(), 'no storm of messages').toBeLessThanOrEqual(2);
    await expect(notice, 'gone by itself').toBeHidden({ timeout: 90_000 });
    await openRoute(page, 'devices');
    await expect(main(page).locator('tbody tr').first()).toBeVisible({ timeout: 30_000 });
    proof('SHELL-10', 'one notice, no storm of messages');
    proof('SHELL-10', 'works again by itself');
  } finally {
    trySh(DUT, 'nft delete table inet hil10 2>/dev/null; true');
  }
});

test('@mutate @shell SHELL-11 A change staged by LuCI is shown as someone else’s, and a Flux apply leaves it alone', async ({
  page
}) => {
  test.setTimeout(240_000);
  // LuCI stages in its own rpcd session, a terminal in /tmp/.uci.
  const sid = sh(DUT, `ubus call session create '{"timeout":300}' | jsonfilter -e '@.ubus_rpc_session'`).trim();
  expect(sid).toMatch(/^[0-9a-f]{32}$/);
  try {
    sh(
      DUT,
      `ubus call session grant '{"ubus_rpc_session":"${sid}","scope":"uci","objects":[["*","read"],["*","write"]]}'; ubus call uci set '{"config":"system","section":"@system[0]","values":{"notes":"hil-luci"},"ubus_rpc_session":"${sid}"}'`
    );
    sh(DUT, "uci set dhcp.lan.hilnote='terminal'");
    await signIn(page, DUT, 'local-network');
    await page.waitForTimeout(3000);
    const bar = page.getByRole('region', { name: 'Uncommitted external UCI changes' });
    const said = (await bar.count()) ? await bar.innerText() : '(no bar)';
    console.log('SHELL-11 bar:', said);
    expect(said, 'names the config with the outside change').toContain('dhcp');
    await changeLeaseTime(page);
    await apply(page).click();
    await page.waitForTimeout(4000);
    const asked = (await page.getByRole('dialog').allInnerTexts()).join('\n');
    console.log('SHELL-11 on Apply:', asked.slice(0, 500) || '(nothing asked)');
    if (await confirmPending(page))
      await page
        .getByRole('dialog')
        .getByRole('button', { name: /^Revert/ })
        .click();
    await waitFor(unchanged, 90_000);
    expect(sh(DUT, 'cat /etc/config/dhcp /etc/config/system'), 'not committed').not.toMatch(/hilnote|hil-luci/);
    expect(uciChanges(DUT), 'not dropped').toContain('hilnote');
    proof('SHELL-11', 'shown with its config name');
    proof('SHELL-11', 'a Flux apply neither commits nor drops it');
  } finally {
    sh(DUT, `uci -q revert dhcp.lan.hilnote; ubus call session destroy '{"ubus_rpc_session":"${sid}"}'; true`);
  }
});

const WIDTH_CASES = {
  light: [
    'light: no sideways scrolling at 320, 375, 1024 and 1440 px',
    'light: touch targets at least 44 px'
  ],
  dark: ['dark: no sideways scrolling at 320, 375, 1024 and 1440 px', 'dark: touch targets at least 44 px']
};
for (const theme of ['light', 'dark'] as const) {
  test(`@shell SHELL-12 Every page at 320, 375, 1024 and 1440 px, ${theme}: no sideways scrolling, touch targets`, async ({
    browser
  }) => {
    test.skip(test.info().project.name === 'mobile', 'sets its own widths / same addresses: desktop run only');
    test.setTimeout(1_200_000);
    const bad: string[] = [];
    for (const width of [320, 375, 1024, 1440]) {
      const touch = width < 1024;
      const ctx = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width, height: 848 },
        hasTouch: touch,
        isMobile: touch
      });
      await ctx.addInitScript((t) => localStorage.setItem('flux-theme', t), theme);
      const page = await ctx.newPage();
      await signIn(page, DUT, 'overview');
      for (const id of ALL_ROUTES) {
        await openRoute(page, id);
        await page.waitForTimeout(400);
        const over = await sidewaysOverflow(page);
        if (over > 1) bad.push(`${width} px #${id}: scrolls sideways by ${over} px`);
        for (const cut of [...(await cardOverflow(page)), ...(await squeezed(page))])
          bad.push(`${width} px #${id}: cut off: ${cut}`);
        if (!touch) continue;
        const small = await page.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLElement>(
              '.main .btn, .main [role="tab"], .main select, .main input[type="text"]'
            )
          ]
            .filter(
              (e) =>
                e.checkVisibility() && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().height < 43.5
            )
            .map(
              (e) =>
                `${(e.innerText || e.getAttribute('aria-label') || e.tagName).trim().slice(0, 30)} ${Math.round(e.getBoundingClientRect().height)} px`
            )
        );
        for (const s of new Set(small)) bad.push(`${width} px #${id}: small target ${s}`);
      }
      await ctx.close();
    }
    expect(bad).toEqual([]);
    for (const c of WIDTH_CASES[theme]) proof('SHELL-12', c);
    proof('SHELL-12', 'nothing is cut off');
  });
}

test('@shell SHELL-13 Every control has a name, focus is visible, Escape closes and focus returns', async ({
  page
}) => {
  test.setTimeout(600_000);
  await signIn(page, DUT, 'overview');
  const bad: string[] = [];
  for (const id of ALL_ROUTES) {
    await openRoute(page, id);
    await page.waitForTimeout(400);
    const nameless = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          'button, a[href], input:not([type="hidden"]), select, textarea, [role="tab"], [role="switch"]'
        )
      ]
        .filter((e) => e.checkVisibility())
        .filter((e) => {
          const by = (e.getAttribute('aria-labelledby') ?? '')
            .split(/\s+/)
            .map((i) => document.getElementById(i)?.textContent ?? '')
            .join('');
          const labels = [...((e as HTMLInputElement).labels ?? [])].map((l) => l.textContent ?? '').join('');
          const field = /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName);
          return !(e.getAttribute('aria-label') || by || labels || e.title || (!field && e.textContent) || '').trim();
        })
        .map((e) => e.outerHTML.slice(0, 110))
    );
    for (const n of nameless) bad.push(`#${id}: no name: ${n}`);
  }
  await openRoute(page, 'local-network');
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    const f = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null;
      if (!e || e === document.body) return '';
      const mark = (x: Element | null) => {
        const s = x && getComputedStyle(x);
        return Boolean(s && ((s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none'));
      };
      return mark(e) || mark(e.parentElement) || mark(e.nextElementSibling) ? '' : e.outerHTML.slice(0, 110);
    });
    if (f) bad.push(`focus not visible: ${f}`);
  }
  const opener = page.locator('#cmdBtn');
  await opener.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Search Flux' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Search Flux' })).toBeHidden();
  if (!(await opener.evaluate((e) => e === document.activeElement)))
    bad.push('focus does not return to Search after Escape');
  expect(bad).toEqual([]);
  proof('SHELL-13', 'every control has a name');
  proof('SHELL-13', 'focus is visible on Local Network');
  proof('SHELL-13', 'search: Escape closes, focus returns');
});

test('@shell SHELL-14 The browser talks to the router only', async ({ page }) => {
  test.setTimeout(400_000);
  const outside = new Set<string>();
  await page.route('**/*', (r) => {
    const u = new URL(r.request().url());
    if (/^https?:$/.test(u.protocol) && u.hostname !== DUT) {
      outside.add(`${u.hostname} from ${new URL(page.url()).hash}`);
      return r.abort();
    }
    return r.continue();
  });
  await signIn(page, DUT, 'overview');
  for (const id of ALL_ROUTES) {
    await openRoute(page, id);
    expect((await pageText(page)).length, `#${id} has content`).toBeGreaterThan(20);
  }
  // The Adopted AP is on the home network: Flux may ask it, nobody else.
  expect([...outside].filter((h) => !h.startsWith(`${PEER} `))).toEqual([]);
  proof('SHELL-14', 'no request to an outside host from any page');
});

test('@mutate @shell SHELL-15 Apply in two tabs at once: one rollback timer, the other one is refused', async ({
  context
}) => {
  test.setTimeout(300_000);
  const [a, b] = [await context.newPage(), await context.newPage()];
  for (const [p, nth] of [
    [a, 0],
    [b, 1]
  ] as const) {
    await signIn(p, DUT, 'local-network');
    await changeLeaseTime(p, nth);
  }
  await Promise.all([apply(a).click(), apply(b).click()]);
  await a.waitForTimeout(6000);
  const open = [await confirmPending(a), await confirmPending(b)];
  const said = [await a.locator('body').innerText(), await b.locator('body').innerText()].map(
    (t) => t.match(/[^\n]*(still waiting|could not|refused|another)[^\n]*/i)?.[0] ?? ''
  );
  console.log('SHELL-15 timers:', open.join(','), '| messages:', said.join(' | '));
  for (const [i, p] of [a, b].entries())
    if (open[i])
      await p
        .getByRole('dialog')
        .getByRole('button', { name: /^Revert/ })
        .click()
        .catch(() => {});
  expect(await waitFor(unchanged, 150_000), 'back to the start').toBe(true);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'the refused change is taken back').toBe(true);
  proof('SHELL-15', 'the refused change is taken back: the next save does not carry it');
  expect(open.filter(Boolean).length, 'exactly one rollback timer').toBe(1);
  expect(said[open.indexOf(false)], 'the other tab says why').not.toBe('');
  proof('SHELL-15', 'exactly one rollback timer');
  proof('SHELL-15', 'the other tab says why');
  proof('SHELL-15', 'nothing half applied');
});

test('@mutate @shell SHELL-16 Browser closed during the countdown: the router restores itself', async ({ browser }) => {
  test.setTimeout(300_000);
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await signIn(page, DUT, 'local-network');
  await changeLeaseTime(page);
  await apply(page).click();
  await expect.poll(() => confirmPending(page), { timeout: 60_000 }).toBe(true);
  expect(unchanged(), 'the change is active').toBe(false);
  await ctx.close();
  expect(await waitFor(unchanged, 180_000), '/etc/config byte-identical after the window').toBe(true);
  expect(sh(DUT, 'pidof dnsmasq >/dev/null && echo up || echo down')).toBe('up');
  proof('SHELL-16', 'config byte-identical after the window');
  proof('SHELL-16', 'the service runs again');
});

test('@mutate @shell SHELL-18 Hostile names from devices are shown as text', async ({ page }) => {
  test.setTimeout(300_000);
  const name = '<img/src=x/onerror=window.hil=1>';
  sh(
    DUT,
    `echo "$(( $(date +%s) + 3600 )) 02:48:49:4c:18:01 192.168.1.198 ${name} *" >> /tmp/dhcp.leases; logger -t hil '${name} "quoted" 😀'`
  );
  try {
    await signIn(page, DUT, 'devices');
    await expect(main(page).getByText(name).first(), 'Devices shows it as text').toBeVisible({ timeout: 30_000 });
    for (const id of [
      'overview',
      'local-network',
      'system-log',
      'channel-scanner',
      'parental-controls',
      'port-forwarding'
    ]) {
      await openRoute(page, id);
      await page.waitForTimeout(1500);
      expect(await page.locator('img[src="x"]').count(), `#${id} makes no element of it`).toBe(0);
    }
    await page.keyboard.press('Control+k');
    await page.keyboard.type(name);
    await page.waitForTimeout(500);
    expect(await page.locator('img[src="x"]').count(), 'search').toBe(0);
    expect(await page.evaluate(() => (window as unknown as { hil?: number }).hil), 'no script ran').toBeUndefined();
    proof('SHELL-18', 'hostname: text on every page that shows it, in the log and in search');
  } finally {
    dropLease(DUT, '02:48:49:4c:18:01');
  }
});

test('@shell SHELL-20 A broken or missing plugin never stops Flux', async ({ page }) => {
  // The file is replaced on its way to the browser: the router's plugin folder stays as it is.
  await page.route('**/plugins/index.json*', (r) =>
    r.fulfill({ json: { plugins: ['hil-missing.js', { entry: 'hil-broken.js' }, null, { entry: 5 }] } })
  );
  await page.route('**/plugins/hil-broken.js*', (r) =>
    r.fulfill({ contentType: 'text/javascript', body: 'export default {' })
  );
  await signIn(page, DUT, 'overview');
  for (const id of ['devices', 'main-wi-fi', 'local-network', 'software']) {
    await openRoute(page, id);
    expect((await pageText(page)).length).toBeGreaterThan(40);
  }
  expect(page.url()).toContain(base(DUT));
  proof('SHELL-20', 'a broken or missing plugin file does not stop Flux');
});
