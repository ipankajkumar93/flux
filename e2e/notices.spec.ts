// One look for every important message (components/Notice.svelte), and lists whose states line up under each other.
import { expect, test, type Page } from '@playwright/test';
import { cardOverflow, signIn, squeezed, watchErrors } from './helpers';

const open = (page: Page, id: string) => page.evaluate((h) => (location.hash = h), id);

test('messages on different pages share one look', async ({ page }) => {
  const errors = watchErrors(page);
  await signIn(page);
  const looks = new Set<string>();
  for (const [id, text] of [
    ['devices', 'Not signed in to'],
    ['network-segments', 'Switch ports need VLAN mode enabled'],
    ['firmware-backup', "Flashing replaces the router's software."],
    ['dmz', "This removes the firewall's protection"]
  ] as const) {
    await open(page, id);
    const notice = page.locator('.main .notice').filter({ hasText: text });
    await expect(notice, id).toBeVisible();
    looks.add(
      await notice.evaluate((n) => {
        const s = getComputedStyle(n);
        return [s.borderColor, s.backgroundColor, s.padding, s.fontSize, s.borderRadius].join('|');
      })
    );
    await expect(notice.locator('.btn.primary'), `${id}: neutral button`).toHaveCount(0);
    expect([...(await cardOverflow(page)), ...(await squeezed(page))], id).toEqual([]);
  }
  expect([...looks]).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('states start in one column, whatever the length of the name', async ({ page }) => {
  // Signed in to the access points with the Gateway's password: only those have a state of their own.
  await page.addInitScript(() =>
    sessionStorage.setItem('flux-beacon-trusted', JSON.stringify(['192.168.1.2', '192.168.1.3', '192.168.1.5']))
  );
  await signIn(page);
  for (const [id, chips] of [
    ['wi-fi-schedule', '.wsa-state .statechip:first-child'],
    ['network-doctor', '.doc-title .statechip'],
    ['diagnostics', '.cc-head .statechip']
  ] as const) {
    await open(page, id);
    if (id === 'diagnostics')
      await page
        .getByRole('tab', { name: /Connection/ })
        .first()
        .click();
    const all = page.locator(`.main ${chips}`);
    await expect(all.first(), id).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => all.count(), id).toBeGreaterThan(1);
    const lefts = await all.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    expect(new Set(lefts).size, `${id}: ${lefts.join(', ')}`).toBe(1);
    expect(await cardOverflow(page), id).toEqual([]);
  }
});

test('Ping Test: the result area appears only with a result', async ({ page }) => {
  await signIn(page, '#ping-test');
  const out = page.locator('.pg-out');
  await expect(page.getByRole('button', { name: 'Ping', exact: true })).toBeVisible();
  await expect(out).toBeHidden();
  await page.getByRole('button', { name: 'Ping', exact: true }).click();
  await expect(out).toBeVisible();
  await expect(out).not.toBeEmpty();
});
