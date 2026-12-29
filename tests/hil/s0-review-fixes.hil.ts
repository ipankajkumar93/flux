// Review fixes on the Gateway (2026-12-26): RF1 header role label | RF2 a session from a crafted link is not a
// sign-in (S-22) | RF3 an .ovpn file that runs commands is refused before anything is written (S-31) |
// RF4 a password change is reported only after the new password signs in (S-35), then /etc/shadow is put
// back byte-exact (the lab key keeps SSH open meanwhile).
import { test, expect, type Page } from '@playwright/test';
import { AP, GW, changedConfigs, configSnapshot, sh, uciChanges } from './lib/router';
import { base, openRoute, signIn } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const onSignIn = (page: Page) => page.locator('button.auth-submit');
/** A valid admin session made outside this browser, as the author of a crafted link would have. */
const foreignSession = () =>
  (
    JSON.parse(sh(GW, `ubus call session login '{"username":"root","password":"","timeout":300}'`)) as {
      ubus_rpc_session: string;
    }
  ).ubus_rpc_session;

test('@rf RF1 The header names the router role: Gateway on R1, Adopted AP on R2', async ({ browser }) => {
  for (const [ip, label] of [
    [GW, 'Gateway'],
    [AP, 'Adopted AP']
  ] as const) {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    await signIn(page, ip);
    await expect(page.locator('header').getByText(label, { exact: true }).first(), ip).toBeVisible({
      timeout: 30_000
    });
    await ctx.close();
  }
});

test('@mutate @rf RF2 A crafted sign-in link: ignored without a Keep/Revert question, signed out when the router refuses Keep', async ({
  page
}) => {
  const before = configSnapshot(GW);
  const sid = foreignSession();
  await page.goto(`${base(GW)}#flux_sid=${sid}`);
  await expect(onSignIn(page), 'no question: the link is ignored').toBeVisible({ timeout: 20_000 });
  expect(page.url()).not.toContain(sid);

  await page.goto('about:blank');
  await page.goto(`${base(GW)}?confirm=1#flux_sid=${sid}`);
  const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  await expect(dlg).toBeVisible({ timeout: 30_000 });
  const keep = dlg.getByRole('button', { name: /^Keep/ });
  await expect(keep).toBeEnabled({ timeout: 30_000 });
  await keep.click();
  await expect(onSignIn(page), 'nothing was pending: back to the sign-in screen').toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('alert')).toContainText('did not confirm this sign-in link');
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
});

test('@mutate @rf RF3 An .ovpn file with commands is refused; nothing is written', async ({ page }) => {
  const files = () => sh(GW, 'ls -la /etc/openvpn 2>/dev/null; true');
  const before = { cfg: configSnapshot(GW), files: files() };
  await signIn(page, GW, 'wireguard-openvpn');
  const box = main(page).locator('textarea');
  if (!(await box.isVisible()))
    await main(page)
      .getByRole('tab', { name: /^Client/ })
      .click();
  await expect(box).toBeVisible();
  await box.fill('client\ndev tun\nremote vpn.example.com 1194\nscript-security 2\n"up" "/bin/touch /tmp/hil-ovpn"');
  await main(page).getByRole('button', { name: 'Add connection' }).click();
  await expect(page.locator('.toast', { hasText: 'was not added' })).toContainText('(up)');
  expect(files()).toBe(before.files);
  expect(changedConfigs(before.cfg, configSnapshot(GW))).toEqual([]);
  expect(uciChanges(GW)).toBe('');
});

test('@mutate @rf RF4 Router password change: confirmed by a real sign-in; then the old one is put back', async ({
  page
}) => {
  const PW = 'hil-Pass-7391';
  const login = (pw: string) =>
    sh(
      GW,
      `ubus call session login '{"username":"root","password":"${pw}","timeout":5}' >/dev/null 2>&1 && echo yes || echo no`
    );
  const shadow = () => sh(GW, 'md5sum < /etc/shadow');
  const before = shadow();
  await signIn(page, GW);
  await openRoute(page, 'administration');
  sh(GW, 'umask 077; cp -p /etc/shadow /etc/shadow.hil && cmp /etc/shadow /etc/shadow.hil');
  try {
    const card = main(page)
      .locator('.panel')
      .filter({ has: page.getByRole('heading', { name: 'Router password' }) });
    const fields = card.locator('input');
    await fields.nth(0).fill(PW);
    await fields.nth(1).fill(PW);
    await card.getByRole('button', { name: 'Change password' }).click();
    await expect(page.locator('.toast', { hasText: 'Router password changed' })).toBeVisible({ timeout: 30_000 });
    expect(login(PW), 'the new password signs in').toBe('yes');
    expect(login(''), 'the blank one does not').toBe('no');
  } finally {
    sh(GW, '[ -s /etc/shadow.hil ] && mv /etc/shadow.hil /etc/shadow && sync');
  }
  expect(shadow(), '/etc/shadow byte-exact').toBe(before);
  expect(login(''), 'as before').toBe('yes');
});
