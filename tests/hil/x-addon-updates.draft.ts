// Add-on updates on the Gateway and on the chosen access point (SW-09). These updates stay: the older versions are not
// in the feed any more. So it runs only with HIL_UPDATE_ADDONS=1, last, and the lists of packages of both routers have
// to be taken again afterwards. Each run needs at least two add-ons with an update on each router.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { ON_AP } from './lib/dut';
import { apMode } from './lib/manage';
import { proof, type Role } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, reachable, sh, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'started from the Gateway, for both');
test.skip(process.env.HIL_UPDATE_ADDONS !== '1', 'updates packages for good: needs HIL_UPDATE_ADDONS=1');

interface Update {
  name: string;
  from: string;
  to: string;
  base: boolean;
}
const LINE = /^(\S+?)-(\d\S*)\s+\S+\s+\{([^}]*)\}.*\[upgradable from:\s*(\S+?)\]/gm;
const offered = (ip: string): Update[] =>
  [...sh(ip, 'apk list -u 2>/dev/null', 60_000).matchAll(LINE)]
    .map((m) => ({
      name: m[1]!,
      to: m[2]!,
      from: m[4]!.slice(m[1]!.length + 1),
      base: m[3]!.startsWith('feeds/base/') || m[1]!.startsWith('kmod-')
    }))
    .filter((p) => !/^flux(-full|-mesh)?$/.test(p.name))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
const packages = (ip: string) => sh(ip, 'apk list -I 2>/dev/null | cut -d" " -f1 | sort').split('\n');
const world = (ip: string) => sh(ip, 'cat /etc/apk/world');
const panel = (page: Page) => page.locator('.main .pu-panel');
const addons = (page: Page) => panel(page).getByRole('region', { name: 'Add-on packages' });
const item = (page: Page, name: string) =>
  addons(page)
    .locator('.pu-list li')
    .filter({ has: page.locator('.pu-name', { hasText: new RegExp(`^${name}$`) }) });
const texts = async (l: Locator) => (await l.allTextContents()).map((s) => s.replace(/\s+/g, ' ').trim()).sort();

async function check(page: Page): Promise<void> {
  const button = panel(page).getByRole('button', { name: 'Check for updates' });
  await button.click();
  await expect(addons(page)).toBeVisible({ timeout: 180_000 });
  await expect(button).toBeEnabled({ timeout: 180_000 });
}
async function confirm(page: Page): Promise<void> {
  await page
    .getByRole('dialog', { name: 'Update packages' })
    .getByRole('button', { name: 'Update', exact: true })
    .click();
}

for (const who of ['Gateway', 'access point'] as const)
  test(`@mutate @risky @pkgup SW-09 add-on updates of the ${who}`, async ({ page }) => {
    test.setTimeout(3_000_000);
    const ip = who === 'Gateway' ? GW : AP;
    const other = ip === GW ? AP : GW;
    const role: Role = ip === GW ? 'Gateway' : apMode() === 'adopt' ? 'Adopted AP' : 'Monitored AP';
    const say = (what: string) => proof('SW-09', what, role);
    for (const r of [GW, AP]) expect(uciChanges(r)).toBe('');
    const conf = { [GW]: configSnapshot(GW), [AP]: configSnapshot(AP) };
    const world0 = world(ip);
    const other0 = { packages: packages(other), world: world(other) };

    await signIn(page, GW);
    if (ip === AP) await signInToAp(page);
    await openRoute(page, 'software');
    const pick = panel(page).getByRole('combobox', { name: 'Router' });
    await pick.selectOption(ip === AP ? AP : '');
    await check(page);
    const list = offered(ip);
    const mine = list.filter((p) => !p.base);
    expect(mine.length, 'at least two add-ons to update').toBeGreaterThan(1);
    const line = (p: Update) => `${p.name} ${p.from} → ${p.to}`;
    const shown = (await texts(addons(page).locator('.pu-list li'))).map((t) =>
      t.replace(/ ?(Not updated)? ?Update$/, '')
    );
    expect(shown).toEqual(mine.map(line).sort());
    const parts = panel(page).locator('details.adv');
    expect(await texts(parts.locator('.pu-list li'))).toEqual(
      list
        .filter((p) => p.base)
        .map(line)
        .sort()
    );
    say('the list equals apk list -u on the chosen router');

    // Firmware parts: core packages and kernel modules. Without one in the feed there is nothing to show.
    expect(
      list.some((p) => p.base),
      'a firmware part with an update'
    ).toBe(true);
    await parts.locator('summary').click();
    await expect(parts.locator('.pu-list li').first()).toBeVisible();
    await expect(parts.getByRole('button')).toHaveCount(0);
    say('kernel parts are listed but not offered');

    // One that no other waiting package needs in the same version, so it goes alone: the smallest plan wins.
    const size = (p: Update) =>
      [
        ...sh(ip, `apk add --simulate --upgrade ${p.name} 2>&1; true`, 60_000).matchAll(
          /^\(\s*\d+\/\d+\)\s+\S+\s+(\S+)/gm
        )
      ].length;
    const one = mine.map((p) => ({ p, n: size(p) })).sort((a, b) => a.n - b.n)[0]!.p;
    const had = packages(ip);
    await item(page, one.name).getByRole('button', { name: 'Update' }).click();
    await confirm(page);
    await expect(page.locator('.toast-msg').filter({ hasText: '1 package(s) updated.' })).toBeVisible({
      timeout: 300_000
    });
    expect(packages(ip)).toContain(`${one.name}-${one.to}`);
    await expect(item(page, one.name)).toHaveCount(0);
    expect(packages(other), 'the other router').toEqual(other0.packages);
    expect(world(other)).toBe(other0.world);
    expect(packages(ip).length, 'nothing came or went').toBe(had.length);
    say('an update changes only the chosen router');

    // One of the rest is pinned to its version: a real failure in the middle of the row.
    const rest = offered(ip).filter((p) => !p.base);
    expect(rest.length).toBeGreaterThan(1);
    const stuck = [...rest].reverse().find((p) => !world0.split('\n').includes(p.name))!;
    expect(stuck, 'an add-on that is only there for another one').toBeTruthy();
    try {
      sh(ip, `apk add '${stuck.name}=${stuck.from}' 2>&1 | tail -2`, 120_000);
      expect(packages(ip)).toContain(`${stuck.name}-${stuck.from}`);
      await check(page);
      const running: number[] = [];
      let open = 0;
      const isUpdate = (b: string | null) => /"--upgrade"/.test(b ?? '') && !/"--simulate"/.test(b ?? '');
      page.on('request', (r) => void (isUpdate(r.postData()) && running.push(++open)));
      page.on('requestfinished', (r) => void (isUpdate(r.postData()) && open--));
      await addons(page).getByRole('button', { name: 'Update all add-ons' }).click();
      await confirm(page);
      await expect(page.locator('.toast-msg').filter({ hasText: /package\(s\) updated/ })).toBeVisible({
        timeout: 1_800_000
      });
      expect(running.length, 'one command for each').toBeGreaterThan(1);
      expect(Math.max(...running), 'never two at once').toBe(1);
      await expect(item(page, stuck.name)).toContainText('Not updated');
      const reason = addons(page).getByRole('alert').filter({ hasText: stuck.name });
      await expect(reason).toBeVisible();
      console.log(`SW-09 ${ip}: ${(await texts(addons(page).getByRole('alert'))).join(' | ')}`);
      expect((await reason.innerText()).length, 'with a reason').toBeGreaterThan(stuck.name.length + 5);
      const left = offered(ip).filter((p) => !p.base);
      for (const p of left) await expect(item(page, p.name), `${p.name} is still offered`).toContainText('Not updated');
      expect(left.length, 'the others went through').toBeLessThan(rest.length);
    } finally {
      trySh(ip, `apk del '${stuck.name}'`, 120_000);
      expect(world(ip), 'the pin is gone again').toBe(world0);
      expect(
        packages(ip).some((p) => p.startsWith(`${stuck.name}-`)),
        `${stuck.name} is still there`
      ).toBe(true);
    }
    say('Update all add-ons goes through the list one by one and names a failure');

    for (const r of [GW, AP]) expect(changedConfigs(conf[r]!, configSnapshot(r)), `/etc/config of ${r}`).toEqual([]);
    say('the settings of the updated package are kept');
    expect(world(ip)).toBe(world0);
    for (const r of [GW, AP]) expect(await waitFor(() => reachable(r), 30_000)).toBe(true);
    expect(
      trySh(ip, 'wget -qO- http://127.0.0.1/cgi-bin/luci >/dev/null 2>&1; [ $? -ne 4 ] && echo answers'),
      'LuCI'
    ).toBe('answers');
  });
