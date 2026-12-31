// Sign-in on the Gateway: wrong password and waiting time, no root password, a session that ends, the read-only
// account, a foreign frame, LuCI next to Flux, a restarted rpcd, special characters, logout, http and https.
// Rows that set a root password keep a copy of /etc/shadow and put it back; the lab key keeps SSH open meanwhile.
import { createServer } from 'node:http';
import { test, expect, type Browser, type Page } from '@playwright/test';
import { DUT, expectColumn, rowId } from './lib/dut';
import { proof, proofBoth } from './lib/proof';
import { AP, changedConfigs, configSnapshot, GW, restoreConfigs, sh, uciChanges } from './lib/router';
import { base, confirmPending, keepChanges, openRoute, signIn, useGatewayPassword, watchErrors } from './lib/ui';
import { HUBS, nav } from '../../src/lib/nav';

const SPECIAL = 'aB3@#$%&+-_:=!' + 'x'.repeat(49); // 63 characters
const main = (page: Page) => page.locator('.main');
const onSignIn = (page: Page) => page.locator('button.auth-submit');
const login = (user: string, pw: string) =>
  sh(
    DUT,
    `ubus call session login '{"username":"${user}","password":"${pw}","timeout":5}' >/dev/null 2>&1 && echo yes || echo no`
  );
const sessions = () =>
  sh(DUT, `ubus call session list | sed -n 's/.*"ubus_rpc_session": "\\([0-9a-f]*\\)".*/\\1/p'`)
    .split(/\s+/)
    .filter(Boolean);

/** Runs `fn` while root has the password `pw`, then puts /etc/shadow back as it was. */
async function withPassword(pw: string, fn: () => Promise<void>) {
  const before = sh(DUT, 'md5sum < /etc/shadow');
  sh(DUT, 'umask 077; cp -p /etc/shadow /etc/shadow.hil && cmp /etc/shadow /etc/shadow.hil');
  try {
    sh(DUT, `p='${pw}'; printf '%s\\n%s\\n' "$p" "$p" | passwd root >/dev/null 2>&1`);
    expect(login('root', pw), 'the password is set').toBe('yes');
    await fn();
  } finally {
    sh(DUT, '[ -s /etc/shadow.hil ] && mv /etc/shadow.hil /etc/shadow && sync');
  }
  expect(sh(DUT, 'md5sum < /etc/shadow'), '/etc/shadow byte-exact').toBe(before);
}
async function tryLogin(page: Page, pw: string) {
  await page.locator('#p').fill(pw);
  await onSignIn(page).click();
}
const fresh = async (browser: Browser) => (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();

test.beforeAll(() => expectColumn());

test(`@mutate @login ${rowId('LOGIN-01')} Right password: opens the page asked for, 30 min session, no password in the log`, async ({
  page
}) => {
  await withPassword(SPECIAL, async () => {
    await page.goto(`${base(DUT)}#system-log`);
    await tryLogin(page, SPECIAL);
    await expect(main(page).locator('h1').first()).toContainText('System Log', { timeout: 30_000 });
    proof('LOGIN-01', 'opens the page named in the address');
    const sid = await page.evaluate(() => Object.values(sessionStorage).find((v) => /^[0-9a-f]{32}$/.test(v)) ?? '');
    expect(sid).toMatch(/^[0-9a-f]{32}$/);
    const s = JSON.parse(sh(DUT, `ubus call session list '{"ubus_rpc_session":"${sid}"}'`)) as { timeout: number };
    expect(s.timeout, '30 minutes idle').toBe(1800);
    proof('LOGIN-01', 'session ends after 30 minutes without use');
    expect(sh(DUT, `logread | grep -cF '${SPECIAL.slice(0, 14)}' || true`)).toBe('0');
    proof('LOGIN-01', 'the password is not in the system log');
  });
});

test(`@mutate @login ${rowId('LOGIN-02')} Wrong password five times: the wait grows, then the right one works`, async ({
  page
}) => {
  await withPassword(SPECIAL, async () => {
    const start = sessions();
    await page.goto(base(DUT));
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      await expect(onSignIn(page)).toBeEnabled({ timeout: 40_000 });
      await tryLogin(page, `wrong-${i}`);
      const alert = page.locator('.login-err');
      await expect(alert).toContainText('Wrong username or password', { timeout: 15_000 });
      waits.push(
        await page.evaluate(() => {
          const s = JSON.parse(sessionStorage.getItem('flux-login-backoff') ?? '{}') as { untilMs: number };
          return Math.round((s.untilMs - Date.now()) / 1000);
        })
      );
    }
    proof('LOGIN-02', 'clear message each time');
    [1, 2, 4, 8, 16].forEach((want, i) =>
      expect(Math.abs(waits[i]! - want), `wait ${i + 1}: ${waits.join(',')}`).toBeLessThanOrEqual(1)
    );
    proof('LOGIN-02', 'waits 1, 2, 4, 8, 16 s');
    expect(
      sessions().filter((x) => !start.includes(x)),
      'no session was made'
    ).toEqual([]);
    proof('LOGIN-02', 'no session is made');
    expect(sh(DUT, "logread | grep -c 'wrong-[0-4]' || true"), 'no typed password in the log').toBe('0');
    proof('LOGIN-02', 'no typed password in the system log');
    await expect(onSignIn(page)).toBeEnabled({ timeout: 40_000 });
    await tryLogin(page, SPECIAL);
    await expect(main(page).locator('h1').first()).toBeVisible({ timeout: 30_000 });
    proof('LOGIN-02', 'the right password works after the wait');
  });
});

test(`@mutate @login ${rowId('LOGIN-03')} No root password: said on Overview, in the bell and in Config Health, until one is set`, async ({
  page,
  browser
}) => {
  expect(login('root', ''), 'precondition: no root password').toBe('yes');
  await signIn(page, DUT, 'overview');
  proof('LOGIN-03', 'signs in with an empty password');
  // Not just any "password" on the page: "Weak Wi-Fi password" let this pass while Flux had no such warning (HW-85).
  const said = /No router password is set/;
  const banner = main(page).locator('.notice').filter({ hasText: said });
  await expect(banner).toBeVisible({ timeout: 60_000 });
  const [top, head] = [await banner.boundingBox(), await main(page).locator('h1').first().boundingBox()];
  expect(top!.y, 'above everything on Overview').toBeLessThan(head!.y);
  await expect(banner.getByRole('button'), 'nothing to close it').toHaveCount(1);
  proof('LOGIN-03', 'a banner at the top of Overview that cannot be closed');
  const bell = page.getByRole('button', { name: /^Notifications/ });
  const row = page.getByRole('dialog', { name: 'Notifications' }).locator('.notif-row').filter({ hasText: said });
  await bell.click();
  await expect(row.first()).toBeVisible({ timeout: 30_000 });
  proof('LOGIN-03', 'a notification in the bell');
  const card = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Router password' }) });
  await row.first().click();
  await expect(card).toBeFocused({ timeout: 30_000 });
  await expect(card.locator('input[type="password"]').first()).toBeInViewport();
  await openRoute(page, 'overview');
  await banner.getByRole('button', { name: 'Set password' }).click();
  await expect(card).toBeFocused({ timeout: 30_000 });
  await expect(card.locator('input[type="password"]').first()).toBeInViewport();
  proof('LOGIN-03', 'the banner and the notification open Administration at the password card');
  await openRoute(page, 'config-health');
  const finding = main(page)
    .locator('.statechip', { hasText: 'CRITICAL' })
    .locator('..')
    .filter({ hasText: said })
    .first();
  await expect(finding).toBeVisible({ timeout: 90_000 });
  proof('LOGIN-03', 'Config Health warns that there is no password');
  await openRoute(page, 'overview');
  await expect(banner).toBeVisible();
  // Set outside Flux, with the page open: no reload.
  await withPassword(SPECIAL, async () => {
    await expect(banner, 'gone by itself').toHaveCount(0, { timeout: 25_000 });
    await bell.click();
    // R2 has no password either and keeps its own row: this router's name must be gone.
    const own = sh(DUT, 'uci get system.@system[0].hostname');
    await expect(row.filter({ hasText: own })).toHaveCount(0);
    await page.keyboard.press('Escape');
    const other = await fresh(browser);
    await other.goto(`${base(DUT)}#overview`);
    await tryLogin(other, SPECIAL);
    await expect(main(other).locator('h1').first()).toBeVisible({ timeout: 30_000 });
    await other.waitForTimeout(8000);
    await expect(main(other).getByText(said)).toHaveCount(0);
    await other.context().close();
  });
  proof('LOGIN-03', 'banner and notification go by themselves once a password is set over SSH');
});

test(`@mutate @login ${rowId('LOGIN-04')} Session ends while a page is open: sign-in window, typed value kept, nothing written`, async ({
  page
}) => {
  const before = configSnapshot(DUT);
  await signIn(page, DUT, 'administration');
  const name = main(page).getByRole('textbox', { name: 'Hostname' });
  await expect(name).toBeVisible({ timeout: 30_000 });
  await name.fill('hil-typed-name');
  const sid = await page.evaluate(() => Object.values(sessionStorage).find((v) => /^[0-9a-f]{32}$/.test(v)) ?? '');
  sh(DUT, `ubus call session destroy '{"ubus_rpc_session":"${sid}"}'`);
  await main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'General' }) })
    .getByRole('button', { name: 'Apply' })
    .click();
  const dlg = page.getByRole('dialog').filter({ hasText: 'Session expired' });
  await expect(dlg).toBeVisible({ timeout: 30_000 });
  expect(changedConfigs(before, configSnapshot(DUT)), 'nothing without a session').toEqual([]);
  proof('LOGIN-04', 'sign-in window over the page');
  await dlg.getByRole('button', { name: 'Resume session' }).click();
  await expect(dlg).toBeHidden({ timeout: 30_000 });
  await expect(name).toHaveValue('hil-typed-name');
  proof('LOGIN-04', 'typed value is still there after signing in');
  expect(uciChanges(DUT)).toBe('');
  expect(changedConfigs(before, configSnapshot(DUT))).toEqual([]);
  proof('LOGIN-04', 'nothing is written without a session');
});

test(`@mutate @login ${rowId('LOGIN-05')} Read-only account: every write refused by the router, marked in the page, no secrets`, async ({
  browser
}) => {
  const before = configSnapshot(DUT);
  sh(
    DUT,
    `cp -p /etc/config/rpcd /tmp/rpcd.hil && uci -q batch <<'X'
set rpcd.hilro=login
set rpcd.hilro.username='hilviewer'
add_list rpcd.hilro.read='flux-readonly'
X
h=$(uhttpd -m 'hil-View-1'); uci set rpcd.hilro.password="$h"; uci commit rpcd; /etc/init.d/rpcd reload; sleep 2`
  );
  try {
    expect(login('hilviewer', 'hil-View-1')).toBe('yes');
    const page = await fresh(browser);
    await page.goto(base(DUT));
    await page.locator('#u').fill('hilviewer');
    await tryLogin(page, 'hil-View-1');
    await expect(main(page).locator('h1').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('header, .topbar').getByText('Read-only', { exact: true }).first()).toBeVisible();
    proof('LOGIN-05', 'marked Read-only');
    const refused = await page.evaluate(async () => {
      const sid = Object.values(sessionStorage).find((v) => /^[0-9a-f]{32}$/.test(v));
      const call = async (o: string, m: string, a: object) => {
        const r = await fetch('/ubus', {
          method: 'POST',
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [sid, o, m, a] })
        });
        const j = (await r.json()) as { result?: unknown[]; error?: { code: number } };
        return j.error ? j.error.code : (j.result?.[0] ?? 0);
      };
      return {
        set: await call('uci', 'set', { config: 'system', section: '@system[0]', values: { hostname: 'x' } }),
        apply: await call('uci', 'apply', { rollback: true, timeout: 30 }),
        commit: await call('uci', 'commit', { config: 'system' }),
        write: await call('file', 'write', { path: '/tmp/hil-ro', data: 'x' }),
        exec: await call('file', 'exec', { command: '/bin/id' }),
        wifi: await call('uci', 'get', { config: 'wireless' }),
        shadow: await call('file', 'read', { path: '/etc/shadow' }),
        alertSecret: await call('file', 'read', { path: '/etc/flux/alerts.secret' }),
        alertWrite: await call('flux.alerts', 'set_secret', { ntfy_topic: 'x' }),
        reboot: await call('rc', 'init', { name: 'cron', action: 'stop' })
      };
    });
    for (const [what, code] of Object.entries(refused)) expect(code, `${what} must be refused`).toBeTruthy();
    proof('LOGIN-05', 'router refuses uci, file, service and alert writes');
    await openRoute(page, 'main-wi-fi');
    const key = sh(DUT, 'uci -q get wireless.default_radio0.key || true');
    if (key) expect(await page.content(), 'Wi-Fi password not in the page').not.toContain(key);
    proof('LOGIN-05', 'secrets cannot be read');
    // Every page and hub tab: a button that saves, applies, adds or removes is missing or off.
    const pages = nav.flatMap((g) => g.items).flatMap((i) => HUBS[i.id]?.tabs.map((t) => t.id) ?? [i.id]);
    const live: string[] = [];
    for (const id of pages) {
      await openRoute(page, id);
      const names = await main(page)
        .getByRole('button', {
          name: /^(\+ ?)?(save|apply|add|remove|delete|install|restart|reboot|stop|start|enable|block|pause|kick)\b/i
        })
        .evaluateAll((l) =>
          l.filter((b) => !(b as HTMLButtonElement).disabled && !b.closest('[inert]')).map((b) => b.textContent?.trim())
        );
      live.push(...names.map((n) => `${id}: ${n}`));
    }
    expect(live, 'write buttons that can be pressed').toEqual([]);
    proof('LOGIN-05', 'no page has a write button that works');
    await page.context().close();
  } finally {
    sh(
      DUT,
      '[ -s /tmp/rpcd.hil ] && cp -p /tmp/rpcd.hil /etc/config/rpcd && rm -f /tmp/rpcd.hil; /etc/init.d/rpcd reload; sleep 2'
    );
  }
  expect(changedConfigs(before, configSnapshot(DUT))).toEqual([]);
});

test(`@login ${rowId('LOGIN-06')} Flux in a frame of another site shows no sign-in form`, async ({ page }) => {
  const srv = createServer((_q, r) =>
    r.setHeader('content-type', 'text/html').end(`<iframe src="${base(DUT)}" width="900" height="700"></iframe>`)
  );
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  try {
    await page.goto(`http://127.0.0.1:${(srv.address() as { port: number }).port}/`);
    await page.waitForTimeout(4000);
    const frame = page.frames()[1];
    expect(
      (await frame
        ?.locator('input')
        .count()
        .catch(() => 0)) ?? 0
    ).toBe(0);
    proof('LOGIN-06', 'no sign-in form in a foreign frame');
    await expect(page.frameLocator('iframe').getByRole('link').first(), 'a way to the real page').toBeVisible();
    proof('LOGIN-06', 'notice with a link instead');
  } finally {
    srv.close();
  }
});

test(`@mutate @login ${rowId('LOGIN-07')} Logging out of Flux leaves LuCI signed in`, async ({ page }) => {
  await page.goto(`https://${DUT}/cgi-bin/luci/`);
  await page.locator('#luci_password').fill('');
  await page.locator('button.btn, .cbi-button-apply, input[type=submit]').first().click();
  await expect(page.locator('#menubar, header .nav, #topmenu').first()).toBeVisible({ timeout: 30_000 });
  const luci = (await page.context().cookies()).find((c) => c.name.startsWith('sysauth'))?.value ?? '';
  expect(luci, 'LuCI session cookie').toMatch(/^[0-9a-f]{32}$/);
  await signIn(page, DUT);
  await page.getByRole('button', { name: 'Logout' }).click();
  await expect(onSignIn(page)).toBeVisible({ timeout: 20_000 });
  expect(sessions(), "LuCI's session").toContain(luci);
  proof('LOGIN-07', 'LuCI session still exists on the router');
  await page.goto(`https://${DUT}/cgi-bin/luci/admin/status/overview`);
  await expect(page.locator('#luci_password'), 'LuCI does not ask again').toHaveCount(0);
  await expect(page.locator('#menubar, header .nav, #topmenu').first()).toBeVisible({ timeout: 30_000 });
  proof('LOGIN-07', 'LuCI page opens without signing in');
});

test(`@mutate @login ${rowId('LOGIN-08')} Two browsers: the second sees the new hostname and does not write the old one back`, async ({
  browser
}) => {
  const before = configSnapshot(DUT);
  const old = sh(DUT, 'uci get system.@system[0].hostname');
  const [a, b] = [await fresh(browser), await fresh(browser)];
  try {
    await signIn(a, DUT, 'administration');
    await signIn(b, DUT, 'administration');
    const field = (p: Page) => main(p).getByRole('textbox', { name: 'Hostname' });
    await expect(field(b)).toHaveValue(old, { timeout: 30_000 });
    sh(DUT, "uci set system.@system[0].hostname='hil-two'; uci commit system");
    // Administration has no Refresh button: opening the page again reads it again.
    await openRoute(b, 'overview');
    await openRoute(b, 'administration');
    await expect(field(b)).toHaveValue('hil-two', { timeout: 30_000 });
    proof('LOGIN-08', 'second browser shows the new name after reading again');
    await expect(field(a), 'the other browser still shows what it read').toHaveValue(old);
    // The first browser saves another field of the same card with the old name still on its screen.
    const card = main(a)
      .locator('.panel')
      .filter({ has: a.getByRole('heading', { name: 'General' }) });
    const zone =
      sh(DUT, 'uci -q get system.@system[0].zonename') === 'Europe/Berlin' ? 'Europe/Paris' : 'Europe/Berlin';
    await card.locator('select').first().selectOption(zone);
    await card.getByRole('button', { name: 'Apply' }).click();
    await expect
      .poll(
        async () => {
          if (await confirmPending(a)) await keepChanges(a);
          return sh(DUT, 'uci -q get system.@system[0].zonename');
        },
        { timeout: 60_000 }
      )
      .toBe(zone);
    expect(uciChanges(DUT)).toBe('');
    expect(sh(DUT, 'uci get system.@system[0].hostname'), 'the newer name stays').toBe('hil-two');
    proof('LOGIN-08', 'saving something else does not write the old name back');
  } finally {
    restoreConfigs(DUT, before); // byte for byte
    sh(DUT, '/etc/init.d/system reload');
    expect(changedConfigs(before, configSnapshot(DUT))).toEqual([]);
    await a.context().close();
    await b.context().close();
  }
  expect(changedConfigs(before, configSnapshot(DUT))).toEqual([]);
});

test(`@mutate @login ${rowId('LOGIN-09')} rpcd restarted while signed in: asks to sign in again, then works`, async ({
  page
}) => {
  await signIn(page, DUT, 'administration');
  const pid = sh(DUT, 'pidof rpcd');
  sh(DUT, '/etc/init.d/rpcd restart; sleep 3');
  expect(sh(DUT, 'pidof rpcd')).not.toBe(pid);
  const errors = watchErrors(page);
  await openRoute(page, 'devices');
  const dlg = page.getByRole('dialog').filter({ hasText: 'Session expired' });
  await expect(dlg).toBeVisible({ timeout: 30_000 });
  proof('LOGIN-09', 'new rpcd process, sign-in window');
  const seen = errors.length;
  await page.waitForTimeout(15_000);
  expect(errors.length - seen, `calls refused while it waits: ${errors.slice(seen).join('; ')}`).toBeLessThanOrEqual(5);
  proof('LOGIN-09', 'no error storm while it waits');
  await dlg.getByRole('button', { name: 'Resume session' }).click();
  await expect(dlg).toBeHidden({ timeout: 30_000 });
  await openRoute(page, 'system-log');
  await expect(main(page).locator('h1').first()).toContainText('System Log');
  proof('LOGIN-09', 'works again after signing in');
});

test(`@mutate @login ${rowId('LOGIN-10')} A 63 character password with special characters signs in to Flux`, async ({
  page
}) => {
  await withPassword(SPECIAL, async () => {
    expect(SPECIAL).toHaveLength(63);
    await page.goto(base(DUT));
    await tryLogin(page, SPECIAL);
    await expect(main(page).locator('h1').first()).toBeVisible({ timeout: 30_000 });
    proof('LOGIN-10', 'Flux accepts it');
    expect(login('root', SPECIAL)).toBe('yes');
    expect(login('root', SPECIAL.slice(0, 62)), 'one character less is wrong').toBe('no');
    proof('LOGIN-10', 'the router itself accepts it');
    await page.goto(`https://${DUT}/cgi-bin/luci/`);
    await page.locator('#luci_password').fill(SPECIAL);
    await page.locator('button.btn, .cbi-button-apply, input[type=submit]').first().click();
    await expect(page.locator('#menubar, header .nav, #topmenu').first()).toBeVisible({ timeout: 30_000 });
    proof('LOGIN-10', 'LuCI accepts it');
  });
});

test(`@login ${rowId('LOGIN-11')} Logout ends the session on the router; Back does not bring it back`, async ({
  page
}) => {
  await signIn(page, DUT, 'administration');
  const sid = await page.evaluate(() => Object.values(sessionStorage).find((v) => /^[0-9a-f]{32}$/.test(v)) ?? '');
  await page.getByRole('button', { name: 'Logout' }).click();
  await expect(onSignIn(page)).toBeVisible({ timeout: 20_000 });
  expect(sh(DUT, `ubus call session list '{"ubus_rpc_session":"${sid}"}' 2>&1 || true`)).not.toContain('"username"');
  proof('LOGIN-11', 'session is gone from the router');
  expect(
    await page.evaluate(() => [...Object.values(sessionStorage), ...Object.values(localStorage)].join(' ')),
    'no session id kept'
  ).not.toContain(sid);
  proof('LOGIN-11', 'no session id left in the browser');
  await page.goBack().catch(() => null);
  await page.waitForTimeout(1500);
  await expect(main(page).locator('h1')).toHaveCount(0);
  proof('LOGIN-11', 'Back shows no router page');
});

test(`@login ${rowId('LOGIN-12')} http and https both lead to a sign-in; https has no plain-http warning`, async ({
  page
}) => {
  await page.goto(`http://${DUT}/flux/`);
  await expect(onSignIn(page)).toBeVisible({ timeout: 20_000 });
  if (sh(DUT, 'uci -q get uhttpd.main.redirect_https || true') === '1') expect(page.url()).toMatch(/^https:/);
  else await expect(page.locator('.auth-http')).toBeVisible();
  proof('LOGIN-12', 'http warns or moves to https');
  await page.goto(base(DUT));
  await expect(onSignIn(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.auth-http')).toHaveCount(0);
  proof('LOGIN-12', 'https shows no such warning');
});

test('@mutate @login LOGIN-13 Access point without a root password: named on its card, the button opens its own page', async ({
  page
}) => {
  const empty =
    'ubus call session login \'{"username":"root","password":"","timeout":2}\' >/dev/null 2>&1 && echo yes || echo no';
  expect(sh(AP, empty), 'precondition: R2 has no password').toBe('yes');
  const before = { gw: configSnapshot(GW), ap: configSnapshot(AP) };
  await signIn(page, GW, 'config-health');
  const all = main(page).getByRole('button', { name: /^Sign in to / });
  if (
    await all.waitFor({ state: 'visible', timeout: 45_000 }).then(
      () => true,
      () => false
    )
  ) {
    await all.click();
    expect(await useGatewayPassword(page), 'sign-in window shown').toBe(true);
  }
  const card = main(page).locator(`[id="health-router-${AP}"]`);
  await expect(card).toContainText('No router password is set', { timeout: 90_000 });
  proofBoth('LOGIN-13', "the finding is on the access point's card");
  await page.getByRole('button', { name: /^Notifications/ }).click();
  const apName = sh(AP, 'uci get system.@system[0].hostname');
  await expect(
    page
      .getByRole('dialog', { name: 'Notifications' })
      .locator('.notif-row')
      .filter({ hasText: /No router password is set/ })
      .filter({ hasText: apName })
  ).toBeVisible();
  proofBoth('LOGIN-13', 'a notification in the bell names the access point');
  await page.keyboard.press('Escape');
  await card.getByRole('button', { name: 'Set password' }).click();
  await expect(page).toHaveURL(/#beacons/, { timeout: 30_000 });
  await expect(main(page)).toContainText(AP, { timeout: 30_000 });
  await expect(main(page).getByRole('tab').or(main(page).locator('.seg button')).first()).toBeVisible();
  proofBoth('LOGIN-13', "Set password opens the access point's page");
  const pwCard = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Beacon Login Password' }) })
    .last(); // the page itself is a panel too: the card is the inner one
  await expect(pwCard).toBeFocused({ timeout: 30_000 });
  await expect(pwCard.locator('input[type="password"]').first()).toBeInViewport();
  proofBoth('LOGIN-13', 'once signed in there, it goes on to the password card');
  expect([uciChanges(GW), uciChanges(AP)]).toEqual(['', '']);
  expect(changedConfigs(before.gw, configSnapshot(GW))).toEqual([]);
  expect(changedConfigs(before.ap, configSnapshot(AP))).toEqual([]);
  proofBoth('LOGIN-13', 'nothing is written');
});
