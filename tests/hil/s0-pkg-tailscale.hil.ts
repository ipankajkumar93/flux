// PK-TAILSCALE (Gateway R1): Tailscale without the package → not-installed card → Software Install
// tailscale → tailscaled runs on the router; Flux leaves the not-installed state and its state chip
// matches `tailscale status --json` BackendState → Connect (no auth key exists in the lab, so this
// never logs in) → Flux shows the login link and the router reports NeedsLogin with the same AuthURL
// → R1's internet unaffected → Software Remove → tailscaled gone, world back, not-installed again.
// Never completes a login; nothing is advertised (subnet router / exit node stay untouched).
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const world = () => sh(GW, 'cat /etc/apk/world');
const configs = () => sh(GW, 'ls /etc/config');
const netOk = () => /[1-9] packets received/.test(trySh(GW, 'ping -c 2 -W 3 1.1.1.1', 20_000) ?? '');
const daemon = () => (trySh(GW, 'pidof tailscaled') ?? '').trim() !== '';
const tsJson = (): { BackendState?: string; AuthURL?: string } => {
  const out = trySh(GW, 'tailscale status --json 2>/dev/null', 30_000);
  try {
    return out ? (JSON.parse(out) as { BackendState?: string; AuthURL?: string }) : {};
  } catch {
    return {};
  }
};
/** Flux's chip for a BackendState (Tailscale.svelte stateLabel; anything else is Unknown). */
const chipFor = (b = '') =>
  ({ running: 'Connected', stopped: 'Disconnected', needslogin: 'Needs login' })[b.toLowerCase()] ?? 'Unknown';
let world0 = '';
let configs0 = '';
let stateDir0 = false;

test.beforeAll(() => {
  expect(uciChanges(GW)).toBe('');
  world0 = world();
  configs0 = configs();
  stateDir0 = trySh(GW, 'test -e /etc/tailscale') !== null;
  expect(sh(GW, 'apk info -e tailscale; true').trim(), 'starts without tailscale').toBe('');
  expect(netOk(), 'R1 internet before the test').toBe(true);
});
test.afterAll(() => {
  if (sh(GW, 'apk info -e tailscale; true').trim()) {
    console.log('PK-TAILSCALE afterAll: logging out, stopping + removing tailscale');
    trySh(GW, 'tailscale logout 2>/dev/null; /etc/init.d/tailscale stop; apk del tailscale', 180_000);
  }
  if (configs() !== configs0) trySh(GW, 'rm -f /etc/config/tailscale');
  if (!stateDir0) trySh(GW, 'rm -rf /etc/tailscale');
});

test('@mutate @pktailscale PK-TAILSCALE Tailscale: install, tailscaled runs, Flux state = router state, Connect → needs-login link, uninstall', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  const freeKb = Number(sh(GW, "df -k /overlay | awk 'NR==2{print $4}'").trim());
  console.log(`PK-TAILSCALE overlay free: ${freeKb} KiB`);
  test.skip(freeKb < 40_000, `PK-TAILSCALE: only ${freeKb} KiB free on /overlay, tailscale needs ~30 MB`);
  await signIn(page, GW);
  await openRoute(page, 'tailscale');
  const card = main(page).locator('.not-installed');
  await expect(card).toContainText("Tailscale isn't installed yet.");
  await card.getByRole('button', { name: 'Open Software ›' }).click();
  await main(page).getByRole('button', { name: 'Install tailscale', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Installed tailscale' }).first()).toBeVisible({
    timeout: 600_000
  });
  console.log(
    `PK-TAILSCALE files: ${sh(GW, 'apk info -L tailscale | grep -E "bin/|init.d|config"').replace(/\n/g, ' ')}`
  );
  expect(
    sh(GW, 'ls /usr/sbin/tailscale /usr/bin/tailscale 2>/dev/null; true').trim(),
    'the CLI is where the rpcd ACL grants it'
  ).toMatch(/\/usr\/s?bin\/tailscale/);
  expect(await waitFor(daemon, 60_000), 'tailscaled running after install').toBe(true);
  proof('PK-TAILSCALE', 'Install brings the package and its service');
  console.log(
    `PK-TAILSCALE init: enabled=${trySh(GW, '/etc/init.d/tailscale enabled') !== null}; state=${tsJson().BackendState ?? '?'}`
  );
  expect(netOk(), 'R1 internet with tailscaled running').toBe(true);

  const chip = () => main(page).locator('.statechip').first();
  await expect
    .poll(
      async () => {
        await openRoute(page, 'tailscale');
        if (await main(page).locator('.not-installed').isVisible())
          return `not-installed: ${await main(page).locator('.not-installed').innerText()}`;
        const shown = (await chip().innerText()).trim();
        const want = chipFor(tsJson().BackendState);
        return shown === want ? 'match' : `Flux "${shown}" vs router "${want}"`;
      },
      { timeout: 90_000, intervals: [3000] }
    )
    .toBe('match');
  proof('PK-TAILSCALE', 'the page says Needs login, as the service does');
  await expect(chip()).toHaveText('Needs login');
  console.log(`PK-TAILSCALE before Connect: router ${tsJson().BackendState}, Flux "${await chip().innerText()}"`);
  await expect(main(page).getByRole('heading', { name: 'Machines' })).toBeVisible();
  await expect(
    main(page).getByRole('heading', { name: 'Subnet Router & Exit Node' }),
    'no exit-node/subnet options before login'
  ).toHaveCount(0);

  await main(page).getByRole('button', { name: 'Connect' }).click();
  const linkToast = page
    .locator('.toast')
    .filter({ hasText: /Open the login link to finish connecting|Tailscale connecting|Could not start Tailscale/ })
    .first();
  await expect(linkToast).toBeVisible({ timeout: 120_000 });
  console.log(`PK-TAILSCALE Connect toast: "${await linkToast.innerText()}"`);
  expect(await waitFor(() => tsJson().BackendState === 'NeedsLogin', 60_000), 'router: NeedsLogin after up').toBe(true);
  const routerUrl = (await waitFor(() => tsJson().AuthURL ?? '', 60_000)) || '';
  await openRoute(page, 'tailscale');
  await expect(chip()).toHaveText('Needs login', { timeout: 30_000 });
  const link = main(page).locator('a[href^="https://login.tailscale.com/"]');
  await expect(link, 'Flux shows the login link').toBeVisible({ timeout: 30_000 });
  const fluxUrl = (await link.getAttribute('href')) ?? '';
  console.log(`PK-TAILSCALE login link: Flux ${fluxUrl} · router ${routerUrl}`);
  expect(fluxUrl, "the link is the router's AuthURL").toBe(routerUrl);
  proof('PK-TAILSCALE', 'Connect shows the sign-in link of the service');
  expect(
    sh(GW, 'ip -4 route show table 52 2>/dev/null | wc -l; true').trim(),
    'no tailnet routes without a login'
  ).toBe('0');
  expect(netOk(), 'R1 internet after Connect').toBe(true);
  expect(uciChanges(GW)).toBe('');
  proof('PK-TAILSCALE', 'nothing is staged');

  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill('tailscale');
  const pkgRow = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: /^tailscale$/ }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await pkgRow.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed tailscale' }).first()).toBeVisible({
    timeout: 240_000
  });
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  proof('PK-TAILSCALE', 'Remove puts the package list back');
  expect(await waitFor(() => !daemon(), 60_000), 'tailscaled stopped by the removal').toBe(true);
  expect(trySh(GW, 'ip link show tailscale0 2>/dev/null'), 'tailscale0 gone').toBeNull();
  expect(netOk(), 'R1 internet after removal').toBe(true);
  console.log(
    `PK-TAILSCALE left by apk: config ${configs() !== configs0 ? sh(GW, 'ls -la /etc/config/tailscale') : 'none'}; state dir ${trySh(GW, 'ls -la /etc/tailscale 2>/dev/null') ?? 'none'}`
  );
  await openRoute(page, 'tailscale');
  await expect(main(page).locator('.not-installed'), 'not installed after removal').toContainText(
    "Tailscale isn't installed yet."
  );
});
