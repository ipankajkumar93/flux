// Software on the Gateway when something is wrong: feed not reachable and wrong signature (SW-03), another package
// job at the same time (SW-04), odd search input (SW-05), packages the router needs (SW-06). The only package that is
// installed and removed is `tree`; /etc/apk/world must be byte for byte the same at the end.
import { test, expect, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn, rowId } from './lib/dut';
import { AP, GW, reachable, sh, trySh, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { proof } from './lib/proof';
import { openRpc } from './lib/rpc';

test.skip(ON_AP, 'Gateway rows');

const PKG = 'tree';
const main = (page: Page) => page.locator('.main');
const world = () => sh(DUT, 'cat /etc/apk/world');
const has = (p: string) => trySh(DUT, `apk info -e ${p}`) === p;
const search = (page: Page) => main(page).getByRole('searchbox', { name: 'Search packages' });
let world0 = '';

test.beforeAll(() => {
  expectColumn();
  world0 = world();
  expect(has(PKG), `${PKG} is not one of the owner's packages`).toBe(false);
});
test.afterEach(() => {
  trySh(
    DUT,
    '[ -s /tmp/hil.hosts ] && cat /tmp/hil.hosts > /etc/hosts && /etc/init.d/dnsmasq reload; rm -f /tmp/hil.hosts'
  );
  trySh(DUT, 'rm -f /etc/apk/repositories.d/hil.list; rm -rf /tmp/hilrepo');
  // Installed, or only left in the list of wanted packages by a failed install (HW-78).
  if (has(PKG) || new RegExp(`^${PKG}$`, 'm').test(world())) {
    console.log(`software-more: removing ${PKG}`);
    trySh(DUT, `apk del ${PKG}`, 90_000);
  }
  expect(world(), '/etc/apk/world byte-exact').toBe(world0);
});

async function openSoftware(page: Page) {
  await signIn(page, DUT);
  await openRoute(page, 'software');
  await expect(search(page)).toBeVisible({ timeout: 60_000 });
}
const toast = (page: Page, text: RegExp) => page.locator('.toast').filter({ hasText: text }).first();

async function feedOffer(page: Page) {
  await search(page).fill(PKG);
  await main(page).getByRole('button', { name: 'Search feed' }).click();
  const row = main(page)
    .locator('.kv')
    .filter({ has: page.locator('b', { hasText: new RegExp(`^${PKG}$`) }) })
    .first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  return row.getByRole('button', { name: 'Install' });
}

test(`@mutate @swmore ${rowId('SW-03')} Feed not reachable, wrong signature: the reason in plain words, nothing installed`, async ({
  page
}) => {
  test.setTimeout(1_000_000);
  const installed0 = sh(DUT, 'apk list -I 2>/dev/null | sort');
  await openSoftware(page);
  const install = await feedOffer(page);
  sh(
    DUT,
    'cp /etc/hosts /tmp/hil.hosts; printf "240.0.0.1 downloads.openwrt.org\\n" >> /etc/hosts; /etc/init.d/dnsmasq reload; sleep 2'
  );
  await install.click();
  await expect(toast(page, /Install failed/i)).toBeVisible({ timeout: 120_000 });
  const log1 = (await main(page).locator('pre').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
  console.log(
    `SW-03 not reachable, the page says: ${(await page.locator('.toast').allInnerTexts()).join(' ')} | ${log1}`
  );
  expect(has(PKG)).toBe(false);
  expect(world()).toBe(world0);
  sh(DUT, 'cat /tmp/hil.hosts > /etc/hosts; rm -f /tmp/hil.hosts; /etc/init.d/dnsmasq reload; sleep 2');
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });

  // The install that got no answer still waits for the server and holds apk's lock.
  expect(await waitFor(() => trySh(DUT, 'pidof apk') === null, 400_000, 5000), 'apk has given up').toBe(true);
  // A real index with one byte changed: the signature no longer fits.
  sh(
    DUT,
    `mkdir -p /tmp/hilrepo && uclient-fetch -q -O /tmp/hilrepo/packages.adb "$(grep -h '/base/packages.adb' /etc/apk/repositories.d/distfeeds.list | head -1)" && printf X | dd of=/tmp/hilrepo/packages.adb bs=1 seek=4000 conv=notrunc 2>/dev/null; echo /tmp/hilrepo/packages.adb > /etc/apk/repositories.d/hil.list`,
    90_000
  );
  await main(page)
    .getByRole('button', { name: /Refresh|Update/ })
    .first()
    .click();
  await expect(toast(page, /package list/i)).toBeVisible({ timeout: 120_000 });
  const log2 = (await main(page).locator('pre').allInnerTexts()).join(' ').replace(/\s+/g, ' ');
  console.log(`SW-03 bad index, the page says: ${(await page.locator('.toast').allInnerTexts()).join(' ')} | ${log2}`);
  await expect(toast(page, /Could not refresh/i), 'not reported as a success').toBeVisible();
  expect(log1, 'the reason, not only "failed"').toMatch(/reach|resolve|connect|network|internet/i);
  expect(log1, 'which server').toContain('downloads.openwrt.org');
  proof('SW-03', "feed not reachable: said in plain words with the feed's name");
  expect(log2).toMatch(/signature|untrusted|damaged/i);
  proof('SW-03', 'an index with a wrong signature is refused and said so');
  expect(world()).toBe(world0);
  expect(sh(DUT, 'apk list -I 2>/dev/null | sort')).toBe(installed0);
  proof('SW-03', '/etc/apk/world and the installed packages are unchanged');
  sh(DUT, 'rm -f /etc/apk/repositories.d/hil.list; rm -rf /tmp/hilrepo');
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
  await main(page)
    .getByRole('button', { name: /^Refresh package feed/ })
    .click();
  await expect(toast(page, /^Package list refreshed/)).toBeVisible({ timeout: 120_000 });
  proof('SW-03', 'feed back: Refresh works again');
});

test(`@mutate @swmore ${rowId('SW-04')} Install while apk runs over ssh: Flux waits for it and then installs; Remove puts everything back`, async ({
  page
}) => {
  test.setTimeout(700_000);
  await openSoftware(page);
  const install = await feedOffer(page);
  // Real work for about 15 s that holds apk's lock.
  sh(DUT, '( i=0; while [ $i -lt 6 ]; do apk update; i=$((i+1)); done; touch /tmp/hil.apkdone ) >/dev/null 2>&1 &');
  expect(await waitFor(() => trySh(DUT, 'pidof apk') !== null, 10_000, 200), 'apk runs over ssh').toBe(true);
  await install.click();
  await expect(toast(page, /Installed tree/)).toBeVisible({ timeout: 150_000 });
  expect(has(PKG)).toBe(true);
  expect(await waitFor(() => trySh(DUT, '[ -e /tmp/hil.apkdone ] && echo y') === 'y', 90_000, 2000)).toBe(true);
  proof('SW-04', 'while apk is busy Install waits and then finishes');
  sh(DUT, 'rm -f /tmp/hil.apkdone');
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
  await search(page).fill(PKG);
  await main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: new RegExp(`^${PKG}$`) }) })
    .getByRole('button', { name: 'Remove' })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(toast(page, /Removed tree/)).toBeVisible({ timeout: 120_000 });
  expect(has(PKG)).toBe(false);

  // The lock itself, held for longer than Flux waits (30 s). First the proof that apk really cannot work meanwhile.
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 30_000 });
  const again = await feedOffer(page);
  sh(
    DUT,
    `ucode -e 'import { open } from "fs"; let f = open("/lib/apk/db/lock", "r+"); if (f && f.lock("x")) sleep(75000);' >/dev/null 2>&1 & echo $! > /tmp/hil.lockpid; sleep 1; true`
  );
  try {
    expect(sh(DUT, 'apk update 2>&1; true'), 'apk is locked out').toMatch(/Unable to lock database/i);
    await again.click();
    await expect(toast(page, /Install failed/i)).toBeVisible({ timeout: 70_000 });
    await expect(main(page).locator('pre')).toContainText('still busy with another package task');
  } finally {
    trySh(DUT, 'kill $(cat /tmp/hil.lockpid) 2>/dev/null; rm -f /tmp/hil.lockpid; true');
  }
  proof('SW-04', 'longer than the waiting time: says that another package task runs');
  expect(has(PKG)).toBe(false);
  expect(world()).toBe(world0);
  expect(
    sh(DUT, 'apk audit --system 2>&1 | grep -ci "^error"; true').split('\n')[0],
    'the package database is whole'
  ).toBe('0');
  proof('SW-04', 'nothing is half installed, /etc/apk/world as expected');
});

test(`@mutate @swmore ${rowId('SW-05')} Odd search input never reaches apk`, async ({ page }) => {
  test.setTimeout(240_000);
  await openSoftware(page);
  const sent: string[] = [];
  page.on('request', (r) => {
    const b = r.postData() ?? '';
    if (/"apk"/.test(b) && /"search"/.test(b)) sent.push(b);
  });
  const up = Number(sh(DUT, 'cut -d. -f1 /proc/uptime'));
  for (const bad of [
    '; reboot',
    '--allow-untrusted',
    '../../etc/passwd',
    '$(touch /tmp/hil.x)',
    '`id`',
    'a b',
    '<img src=x>'
  ]) {
    await search(page).fill(bad);
    await main(page).getByRole('button', { name: 'Search feed' }).click();
    await page.waitForTimeout(700);
  }
  expect(sent, 'nothing sent').toEqual([]);
  proof('SW-05', 'a name with ; or $() or ../ or a leading -- never reaches apk');
  await expect(main(page).locator('img[src="x"]')).toHaveCount(0);
  await expect(search(page)).toHaveValue('<img src=x>');
  proof('SW-05', 'a search text with markup is shown as text');
  expect(trySh(DUT, 'ls /tmp/hil.x')).toBeNull();
  expect(Number(sh(DUT, 'cut -d. -f1 /proc/uptime')), 'not restarted').toBeGreaterThan(up);

  // The same without the page, with an admin session. Options in front of a name would be the dangerous part.
  const installed0 = sh(DUT, 'apk list -I 2>/dev/null | sort');
  const rpc = await openRpc(DUT);
  try {
    for (const params of [
      ['add', '--allow-untrusted', PKG],
      ['--allow-untrusted', 'add', PKG],
      ['del', '--purge', PKG]
    ]) {
      const r = await rpc.call('file', 'exec', { command: '/usr/bin/apk', params });
      expect(r.code, `not allowed: apk ${params.join(' ')}`).toBe(6);
    }
    for (const name of ['; touch /tmp/hil.x', '$(touch /tmp/hil.x)', '../../tmp/hil.x']) {
      const r = await rpc.call('file', 'exec', { command: '/usr/bin/apk', params: ['add', name] });
      expect(r.code === 6 || Number(r.data.code) > 0, `apk add ${name}: refused`).toBe(true);
    }
  } finally {
    await rpc.end();
  }
  expect(trySh(DUT, 'ls /tmp/hil.x')).toBeNull();
  expect(world()).toBe(world0);
  expect(sh(DUT, 'apk list -I 2>/dev/null | sort')).toBe(installed0);
  proof('SW-05', 'the router refuses such a call without the page too');

  // Fails while the page stays silent (findings: the search with an invalid name).
  await search(page).fill('--allow-untrusted');
  await main(page).getByRole('button', { name: 'Search feed' }).click();
  await expect(
    page.getByText(/not a (valid )?package name|name is not valid|invalid package name/i).first()
  ).toBeVisible({ timeout: 10_000 });
  proof('SW-05', 'the page says that the name is not valid');
});

test(`@mutate @swmore ${rowId('SW-06')} Packages the router needs: Remove is off for them, a warning for those that take something away`, async ({
  page
}) => {
  test.setTimeout(400_000);
  const installed0 = sh(DUT, 'apk list -I 2>/dev/null | sort');
  await openSoftware(page);
  const row = (p: string) =>
    main(page)
      .locator('.tbl-desktop tr')
      .filter({ has: page.locator('b', { hasText: new RegExp(`^${p.replace(/[.+]/g, '\\$&')}$`) }) });
  for (const p of ['flux', 'rpcd', 'uhttpd', 'netifd', 'firewall4', 'dropbear', 'dnsmasq']) {
    if (!has(p)) continue;
    await search(page).fill(p);
    await expect(row(p).getByRole('button', { name: 'Remove' }), p).toBeDisabled({ timeout: 20_000 });
    await expect(row(p).getByRole('button', { name: 'Remove' }), p).toHaveAttribute(
      'title',
      new RegExp(`${p}.*reachable`)
    );
  }
  // The Wi-Fi service: without it every wireless device, and this router's own internet over Wi-Fi, is gone.
  const wpad = sh(DUT, "apk list -I 2>/dev/null | sed -n 's/^\\(wpad[a-z-]*\\)-[0-9].*/\\1/p' | head -1");
  await search(page).fill(wpad);
  const btn = row(wpad).getByRole('button', { name: 'Remove' });
  await expect(btn).toBeVisible({ timeout: 20_000 });
  let said = 'refused (button off)';
  if (await btn.isEnabled()) {
    await btn.click();
    const dlg = page.getByRole('dialog');
    said = (await dlg.innerText()).replace(/\s+/g, ' ');
    await dlg.getByRole('button', { name: 'Cancel' }).click(); // never really removed here
  }
  console.log(`SW-06 ${wpad}: ${said}`);
  expect(said, 'refused, or the dialog says that Wi-Fi stops').toMatch(/refused|Wi-Fi/);
  proof('SW-06', 'Remove is off for packages the router needs, with the reason');

  // A library that an installed program needs: apk only takes it off the wish list and keeps it.
  const lib = sh(DUT, "apk info 2>/dev/null | grep -E '^libcurl' | head -1").trim();
  expect(lib, 'curl brought its library').not.toBe('');
  expect(world0.split('\n'), 'only there because another package needs it').not.toContain(lib);
  await search(page).fill(lib);
  await row(lib).getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(main(page).locator('pre')).toContainText(/curl/, { timeout: 90_000 });
  await expect(page.locator('.toast').first()).toBeVisible();
  const words = `${(await page.locator('.toast').allInnerTexts()).join(' ')} ${await main(page).locator('pre').innerText()}`;
  console.log(`SW-06 ${lib}: ${words.replace(/\s+/g, ' ')}`);
  expect(has(lib), 'still installed').toBe(true);
  expect(words, 'not reported as removed').not.toMatch(new RegExp(`Removed ${lib}`));
  expect(words).toMatch(/not removed|needed by|required by|due to/i);
  proof('SW-06', "a library another package needs cannot be removed alone; apk's reason is shown");
  expect(sh(DUT, 'apk list -I 2>/dev/null | sort')).toBe(installed0);
  expect(world()).toBe(world0);
  for (const ip of [GW, AP]) expect(reachable(ip), ip).toBe(true);
  proof('SW-06', 'both routers stay reachable, nothing is removed');
});
