// FIRM-09 and LIFE-01 in one go, because both need an empty router: the Gateway is erased through the page, the first
// installation of Flux is done on it by the commands of the README, then lib/rescue.ts puts every file back.
// The laptop's cable is the only way in between. A run that was cut off: HIL_RESCUE=1 … --grep @rescue.
import { expect, test, type Page } from '@playwright/test';
import { addFeed, goOnline, uplinkLines } from './lib/cleanRouter';
import { diffFlat, printDiff, uciFlat } from './lib/diff';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { bootId, hasInternet, installedNames, nextBoot, rebuild, takeRescue, type Rescue } from './lib/rescue';
import { sh, shIn, trySh, uciGet, waitFor } from './lib/router';
import { openRoute, signIn, sidewaysOverflow } from './lib/ui';

test.beforeAll(expectColumn);
const main = (page: Page) => page.locator('.main');
/** Files outside the firmware image, with their sums. */
const added = () =>
  new Map(
    sh(DUT, "cd /overlay/upper; find . -type f -exec md5sum {} + | sed 's#  \\./#  #'", 120_000)
      .split('\n')
      .map((l) => [l.slice(l.indexOf('  ') + 2), l.slice(0, 32)] as const)
  );
const packageFiles = (names: string[]) =>
  sh(DUT, `apk info -qL ${names.join(' ')} 2>/dev/null; true`, 120_000)
    .split('\n')
    .filter(Boolean);
const NETWORK = ['network', 'wireless', 'dhcp', 'firewall'];

test('@mutate @risky @factory FIRM-09 + LIFE-01 erase the Gateway, install Flux for the first time, put it back', async ({
  page,
  browser
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(5_400_000);
  expect(uciGet(DUT, 'network.lan.ipaddr').split('/')[0], 'the address of a reset router is this one').toBe(
    '192.168.1.1'
  );
  const online = hasInternet(DUT);
  expect(online, 'internet for the installation').toBe(true);
  const uplink = uplinkLines();
  const names = installedNames(DUT);
  const kept: Rescue = takeRescue(DUT);
  try {
    await signIn(page, DUT);
    await openRoute(page, 'firmware-backup');
    await main(page).getByRole('button', { name: 'Factory reset…' }).click();
    const ask = page.getByRole('dialog', { name: 'Factory Reset Router?' });
    const erase = ask.getByRole('button', { name: 'Erase & Reset' });
    await expect(erase).toBeDisabled();
    for (const w of ['reset', 'RESE', 'RESET1']) {
      await ask.getByRole('textbox').fill(w);
      await expect(erase, w).toBeDisabled();
    }
    await expect(ask).toContainText('The router will reboot to 192.168.1.1.');
    await ask.getByRole('textbox').fill('RESET');
    await expect(erase).toBeEnabled();
    proof('FIRM-09', 'the word must be typed exactly before the button works');
    const before = bootId(DUT);
    await erase.click();
    await expect(page.getByText('Resetting router to factory defaults…')).toBeVisible({ timeout: 30_000 });
    proof('FIRM-09', 'the page says at which address to go on');
    await nextBoot(DUT, before, 12);

    await expect
      .poll(() => trySh(DUT, "sed -n 's/^root:\\([^:]*\\):.*/[\\1]/p' /etc/shadow"), { timeout: 60_000 })
      .toBe('[]');
    expect(uciGet(DUT, 'network.lan.ipaddr')).toContain('192.168.1.1');
    expect(trySh(DUT, 'ls -d /etc/config/flux /etc/flux /www/flux 2>/dev/null; true'), 'nothing of Flux').toBe('');
    const clean = installedNames(DUT);
    for (const n of ['flux', 'flux-mesh', 'sqm-scripts', 'nlbwmon']) expect(clean, n).not.toContain(n);
    expect(uciGet(DUT, 'system.@system[0].hostname')).toBe('OpenWrt');
    proof('FIRM-09', 'the router starts empty at 192.168.1.1 without a password');

    await goOnline(uplink);

    const files0 = added();
    const configs0 = uciFlat(DUT, NETWORK);
    const web0 = uciFlat(DUT, ['uhttpd', 'luci', 'rpcd']);
    const luci = clean.filter((n) => /luci/.test(n));
    const luciSums = () =>
      shIn(
        DUT,
        'while read -r f; do [ -f "/$f" ] && md5sum "/$f"; done; true',
        `${packageFiles(luci).join('\n')}\n`,
        180_000
      );
    const luci0 = luciSums();
    expect(luci0.length, 'files of LuCI').toBeGreaterThan(1000);
    addFeed();
    sh(DUT, 'apk add flux >/tmp/hil-add.log 2>&1', 300_000);
    expect(installedNames(DUT)).toContain('flux');
    expect(installedNames(DUT)).not.toContain('flux-mesh');
    for (const scheme of ['http', 'https']) {
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
      const p = await ctx.newPage();
      await p.goto(`${scheme}://${DUT}/flux/`);
      expect(new URL(p.url()).protocol, 'opened as asked').toBe(`${scheme}:`);
      await expect(p.getByRole('button', { name: /^Sign in$/ })).toBeVisible({ timeout: 60_000 });
      expect(await sidewaysOverflow(p)).toBeLessThanOrEqual(1);
      await ctx.close();
    }
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const p = await ctx.newPage();
    await signIn(p, DUT);
    await expect(main(p)).toBeVisible();
    proof(
      'LIFE-01',
      'flux alone installs from the signed feed on a clean router and the page opens over http and https',
      'Standalone'
    );

    sh(DUT, 'apk add flux-mesh >>/tmp/hil-add.log 2>&1', 300_000);
    expect(await waitFor(() => trySh(DUT, 'ubus list flux.mesh') === 'flux.mesh', 60_000), 'its methods').toBe(true);
    await p.reload();
    await signIn(p, DUT);
    await openRoute(p, 'beacons');
    await expect(main(p)).toContainText('This router is currently standalone.', { timeout: 60_000 });
    const early = installedNames(DUT);
    sh(DUT, 'apk add flux-full >>/tmp/hil-add.log 2>&1', 300_000);
    const all = installedNames(DUT);
    const needs = sh(DUT, "apk info -qR flux-full 2>/dev/null | sed 's/[<>=~].*//'").split('\n').filter(Boolean);
    expect(needs.length, 'packages flux-full asks for').toBeGreaterThan(4);
    for (const n of needs.filter((x) => !x.includes(':'))) expect(all, n).toContain(n);
    console.log(`LIFE-01 flux-full added: ${all.filter((n) => !early.includes(n)).join(' ')}`);
    proof('LIFE-01', 'with flux-mesh the Beacons page works; flux-full brings its helper packages', 'Standalone');

    const owned = new Set(packageFiles(all.filter((n) => !clean.includes(n))));
    const now = added();
    const fresh = [...now].filter(([f, sum]) => files0.get(f) !== sum).map(([f]) => f);
    // What an installation writes besides the files of the packages: apk's own lists, and the settings of Flux.
    const OWN =
      /^(lib\/apk\/|var\/|tmp\/|etc\/apk\/(world|keys\/flux\.pem|repositories\.d\/flux\.list)|etc\/flux\/|etc\/umdns\/flux\.json|etc\/crontabs\/root|etc\/config\/(flux|firewall|uhttpd|usteer|umdns|etherwake)$)/;
    expect(
      fresh.filter((f) => !owned.has(f) && !OWN.test(f)),
      'files nobody expects'
    ).toEqual([]);
    expect(luciSums() === luci0, 'every file of LuCI is the same').toBe(true);
    const web = diffFlat(web0, uciFlat(DUT, ['uhttpd', 'luci', 'rpcd']));
    printDiff('LIFE-01 web server settings', web);
    expect(
      [...web.added, ...web.changed, ...web.removed].filter(
        (l) => !/^uhttpd\.main\.(ubus_prefix|redirect_https)\b/.test(l)
      ),
      'only the two settings Flux needs'
    ).toEqual([]);
    proof('LIFE-01', 'only files of Flux are added; no file of LuCI changes', 'Standalone');
    const diff = diffFlat(configs0, uciFlat(DUT, NETWORK));
    expect([...diff.removed, ...diff.changed]).toEqual([]);
    expect(diff.added.filter((l) => !/^firewall\.flux_fw[.=]/.test(l))).toEqual([]);
    expect(diff.added.length, "Flux's own include").toBeGreaterThan(0);
    proof('LIFE-01', "network, wireless, dhcp and firewall are as before, except Flux's own include", 'Standalone');
    await ctx.close();
  } finally {
    await rebuild(kept);
  }
  expect(installedNames(DUT), 'the packages of before').toEqual(names);
  const last = await browser.newContext({ ignoreHTTPSErrors: true });
  const p2 = await last.newPage();
  await signIn(p2, DUT);
  await expect(main(p2)).toBeVisible();
  await last.close();
  proof('FIRM-09', 'installed again from the rescue copy it is as before');
});
