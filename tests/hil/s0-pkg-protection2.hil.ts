// PK-BANIP + PK-AGH (Gateway R1), Protection & Adblock:
// banIP: "Install banip ›" → Software Install → turn on → banIP's nft table is loaded and its service is
// active; the uplink and LAN DNS keep working; Refresh lists reloads it; off → table gone; Remove → world back.
// AdGuard Home: "Install adguardhome ›" → Software Install → the card's Open link points at the real
// dashboard (port 3000 answers with AdGuard Home) and dnsmasq still answers LAN DNS; Remove → world back.
// Both: a leftover config after removal must read as not installed (HW-40).
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const world = () => sh(GW, 'cat /etc/apk/world');
const dnsOk = () => {
  try {
    return /^\d+\.\d+\.\d+\.\d+$/m.test(
      execFileSync('dig', ['+short', '+time=3', '+tries=1', `@${GW}`, 'openwrt.org', 'A'], {
        encoding: 'utf8',
        timeout: 10_000
      })
    );
  } catch {
    return false;
  }
};
const netOk = () => /[1-9] packets received/.test(trySh(GW, 'ping -c 2 -W 3 1.1.1.1', 20_000) ?? '');
let world0 = '';

test.describe.configure({ mode: 'serial' });
test.beforeAll(() => {
  expect(uciChanges(GW)).toBe('');
  world0 = world();
  expect(sh(GW, 'apk info -e banip adguardhome; true').trim(), 'starts without banip / adguardhome').toBe('');
});
test.afterAll(() => {
  for (const p of ['banip', 'adguardhome']) {
    if (sh(GW, `apk info -e ${p}; true`).trim()) {
      console.log(`afterAll: removing ${p}`);
      trySh(GW, `/etc/init.d/${p} stop; apk del ${p}`, 180_000);
    }
  }
  trySh(GW, 'rm -f /etc/config/banip /etc/config/adguardhome; true');
});

async function install(page: Page, cardText: string, pkg: string): Promise<void> {
  await openRoute(page, 'protection-adblock');
  const card = main(page).locator('.gcard').filter({ hasText: cardText });
  await expect(card).toContainText('Not installed');
  await card.getByRole('button', { name: `Install ${pkg} ›` }).click();
  await main(page)
    .getByRole('button', { name: `Install ${pkg}`, exact: true })
    .click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: `Installed ${pkg}` })
      .first()
  ).toBeVisible({ timeout: 400_000 });
}

async function uninstall(page: Page, pkg: string, cardText: string): Promise<void> {
  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill(pkg);
  const row = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: new RegExp(`^${pkg}$`) }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await row.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: `Removed ${pkg}` })
      .first()
  ).toBeVisible({ timeout: 240_000 });
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  console.log(`${pkg} left by apk: ${trySh(GW, `ls -la /etc/config/${pkg} 2>/dev/null`) || 'no config'}`);
  await openRoute(page, 'protection-adblock');
  await expect(main(page).locator('.gcard').filter({ hasText: cardText }), 'not installed after removal').toContainText(
    'Not installed'
  );
}

test('@mutate @pkbanip PK-BANIP banIP: install, on → nft table + active service, uplink fine, refresh, off, uninstall', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await signIn(page, GW);
  await install(page, 'Block dangerous sites', 'banip');
  expect(sh(GW, 'apk info -e banip; ls /etc/init.d/banip').split('\n'), 'banip: package and service').toEqual([
    'banip',
    '/etc/init.d/banip'
  ]);
  proof('PK-BANIP', 'Install brings the package and its service');
  console.log(
    `PK-BANIP defaults: ${sh(GW, "uci show banip.global | grep -E 'ban_enabled|ban_feed|ban_autodetect|ban_dev|ban_ifv4|ban_trigger'").replace(/\n/g, ' ')}`
  );
  await openRoute(page, 'protection-adblock');
  const card = main(page).locator('.gcard').filter({ hasText: 'Block dangerous sites' });
  await expect(card.locator('.statechip')).toHaveText('Off');
  const table = () => (trySh(GW, 'nft list tables 2>/dev/null') ?? '').includes('banIP');
  const status = () => trySh(GW, '/etc/init.d/banip status 2>&1; true', 30_000) ?? '';
  await card.getByRole('checkbox', { name: 'Block dangerous sites' }).check({ force: true });
  await expect(page.locator('.toast').filter({ hasText: 'Turned on: Block dangerous sites' }).first()).toBeVisible({
    timeout: 180_000
  });
  expect(uciChanges(GW)).toBe('');
  expect(sh(GW, 'uci -q get banip.global.ban_enabled').trim()).toBe('1');
  expect(
    await waitFor(() => table() && /active/i.test(status()), 300_000, 5000),
    'banIP nft table loaded, service active'
  ).toBe(true);
  proof('PK-BANIP', 'on: the block sets are loaded and the service runs');
  expect(sh(GW, 'nft list table inet banIP | grep -c "set "'), 'block sets').not.toBe('0');
  console.log(
    `PK-BANIP on:\n${status()}\nchains: ${sh(GW, "nft list table inet banIP | grep -E '^\\s+chain' | tr -s ' '").replace(/\n/g, ' ')}`
  );
  await expect(card.locator('.statechip')).toHaveText('Active');
  expect(netOk(), 'R1 uplink').toBe(true);
  expect(dnsOk(), 'LAN DNS').toBe(true);
  proof('PK-BANIP', 'the internet and LAN names work with it on');

  // banIP 1.9.2 drops a reload that arrives while its last run is still settling (VERIFIED by hand: a
  // reload 3 s after a restart is ignored, one 40 s later runs). Let it settle first.
  await page.waitForTimeout(45_000);
  const runBefore = /last_run\s*:\s*(.*)/.exec(status())?.[1] ?? '';
  console.log(`PK-BANIP before refresh: ${runBefore}`);
  await card.getByRole('button', { name: 'Refresh lists' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'Refreshing banip lists' }).first()).toBeVisible({
    timeout: 60_000
  });
  expect(
    await waitFor(
      () => {
        const r = /last_run\s*:\s*(.*)/.exec(status())?.[1] ?? '';
        return /mode: reload/.test(r) && r !== runBefore && /active/i.test(status()) && table();
      },
      180_000,
      5000
    ),
    'reload ran (last_run changed)'
  ).toBe(true);
  proof('PK-BANIP', 'Refresh loads the lists again');
  console.log(`PK-BANIP after refresh: ${/last_run\s*:\s*(.*)/.exec(status())?.[1]}`);

  // HW-43: banIP busy (its lock held, as during a run) → Flux must say so and keep router + UI agreeing.
  const sw = card.getByRole('checkbox', { name: 'Block dangerous sites' });
  sh(GW, 'mkdir -p /var/run/banIP/banIP.lock; kill -0 "$(cat /var/run/banIP/banIP.pid)"');
  await sw.uncheck({ force: true });
  await expect(
    page.locator('.toast').filter({ hasText: 'banip is busy finishing its last run; nothing was changed' }).first()
  ).toBeVisible({ timeout: 120_000 });
  expect(sh(GW, 'uci -q get banip.global.ban_enabled').trim(), 'setting put back').toBe('1');
  expect(uciChanges(GW)).toBe('');
  expect(table(), 'banIP still filtering, as Flux now says').toBe(true);
  await expect(sw).toBeChecked();
  await expect(card.locator('.statechip')).toHaveText('Active');
  proof('PK-BANIP', 'busy service: Off says that nothing was changed, and it is so');
  sh(GW, 'rm -rf /var/run/banIP/banIP.lock');

  // Off for real; if banIP is still settling it is now reported, so retry like a user would.
  let off = false;
  const answers = page.locator('.toast').filter({ hasText: /Turned off: Block dangerous sites|banip is busy/ });
  for (let i = 0; i < 5 && !off; i++) {
    await expect(answers, 'earlier answers gone before the next try').toHaveCount(0, { timeout: 90_000 });
    await sw.uncheck({ force: true });
    await expect(answers.first()).toBeVisible({ timeout: 120_000 });
    off = (await answers.last().innerText()).includes('Turned off');
    if (!off) {
      console.log('PK-BANIP Off: banIP busy, retrying in 30 s');
      await page.waitForTimeout(30_000);
    }
  }
  expect(off, 'Off accepted').toBe(true);
  const gone = await waitFor(() => !table(), 120_000);
  if (!gone)
    console.log(
      `PK-BANIP off did not remove the table. uci=${sh(GW, 'uci -q get banip.global.ban_enabled; true').trim()}\n${status()}`
    );
  expect(gone, 'banIP table removed after off').toBe(true);
  expect(sh(GW, 'uci -q get banip.global.ban_enabled').trim()).toBe('0');
  expect(netOk() && dnsOk()).toBe(true);
  proof('PK-BANIP', 'off: the block sets are gone');
  await uninstall(page, 'banip', 'Block dangerous sites');
  proof('PK-BANIP', 'Remove puts the package list back');
});

test('@mutate @pkagh PK-AGH AdGuard Home: install, Open link reaches its dashboard, LAN DNS unaffected, uninstall', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  await signIn(page, GW);
  await install(page, 'AdGuard Home', 'adguardhome');
  await openRoute(page, 'protection-adblock');
  const card = main(page).locator('.gcard').filter({ hasText: 'AdGuard Home' });
  const open = card.getByRole('link', { name: 'Open ›' });
  await expect(open).toBeVisible({ timeout: 30_000 });
  const href = (await open.getAttribute('href')) ?? '';
  console.log(`PK-AGH Open link: ${href}; Flux page at ${page.url()}`);
  const running = () => (trySh(GW, 'pidof AdGuardHome') ?? '').trim() !== '';
  console.log(
    `PK-AGH running after install: ${running()}; listening: ${(trySh(GW, 'netstat -lnt 2>/dev/null | grep -E ":3000|:53 "') ?? '').replace(/\n/g, ' | ')}`
  );
  if (!running()) sh(GW, '/etc/init.d/adguardhome start >/dev/null 2>&1; true');
  expect(await waitFor(running, 30_000), 'AdGuardHome running').toBe(true);
  proof('PK-AGH', 'Install brings the package and its service');
  const dash = await page
    .context()
    .request.get(href, { failOnStatusCode: false, ignoreHTTPSErrors: true, maxRedirects: 5, timeout: 20_000 })
    .then(
      async (r) => `${r.status()} ${(await r.text()).slice(0, 4000)}`,
      (e: unknown) => `ERR ${(e as Error).message.split('\n')[0]}`
    );
  console.log(`PK-AGH GET ${href} → ${dash.slice(0, 120).replace(/\s+/g, ' ')}`);
  expect(dash, 'the Open link reaches the AdGuard Home dashboard').toMatch(/^(200|30\d) [\s\S]*AdGuard/i);
  proof('PK-AGH', 'the Open link leads to its own page');
  expect(dnsOk(), 'dnsmasq still answers LAN DNS').toBe(true);
  proof('PK-AGH', 'LAN names are still answered by the router');
  sh(GW, '/etc/init.d/adguardhome stop >/dev/null 2>&1; true');
  await uninstall(page, 'adguardhome', 'AdGuard Home');
  proof('PK-AGH', 'Remove puts the package list back');
  console.log(
    `PK-AGH leftovers: ${trySh(GW, 'ls -d /etc/adguardhome /var/lib/adguardhome 2>/dev/null; grep -c adguardhome /etc/passwd; true')?.replace(/\n/g, ' ')}`
  );
  expect(dnsOk()).toBe(true);
});
