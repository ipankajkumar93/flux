// The frame around the pages, the parts that need more than a page: the cable of this computer (SHELL-10), Escape in every
// dialog (SHELL-13), the Gateway without its mesh package (SHELL-20), motion (SHELL-22),
// loading (SHELL-23).
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { onLan } from './lib/laptop';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot, reachable, sh, trySh, uciChanges, waitFor } from './lib/router';
import { ALL_ROUTES } from './lib/routes';
import { openRoute, pageText, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
let before: Record<string, string> = {};
test.beforeAll(() => expectColumn());
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(async () => {
  expect(await waitFor(() => reachable(DUT), 120_000, 3000)).toBe(true);
  expect(changedConfigs(before, configSnapshot(DUT)), 'nothing written').toEqual([]);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
});

test('@mutate @shellrest SHELL-10 The LAN cable of this computer is out for 60 s: one notice, then it goes on', async ({
  page
}) => {
  test.setTimeout(400_000);
  const { mac } = onLan();
  // The table of the bridge: 6 bytes of address, then the number of the port.
  const nr = sh(DUT, `hexdump -v -e '16/1 "%02x " "\\n"' /sys/class/net/br-lan/brforward`)
    .split('\n')
    .find((l) => l.startsWith(mac.toLowerCase().replace(/:/g, ' ')))
    ?.split(' ')[6];
  const port = sh(
    DUT,
    `for p in /sys/class/net/br-lan/brif/*; do [ $(($(cat $p/port_no))) = ${parseInt(nr ?? '0', 16)} ] && basename $p; done; true`
  );
  expect(port, 'the port this computer is on').toMatch(/^lan\d$/);
  await signIn(page, DUT, 'overview');
  await expect(main(page).locator('table.clients tbody tr').first()).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => Object.assign(window, { hilSamePage: true }));
  // The router switches the port off and on again by itself: to this computer it is a pulled plug.
  sh(DUT, `(sleep 2; ip link set ${port} down; sleep 60; ip link set ${port} up) >/dev/null 2>&1 </dev/null & true`);
  const notice = page.getByText('Router unreachable.');
  await expect(notice).toBeVisible({ timeout: 60_000 });
  let most = 0;
  let toasts = 0;
  for (let i = 0; i < 20; i++) {
    most = Math.max(most, await notice.count());
    toasts = Math.max(toasts, await page.locator('.toast').count());
    await page.waitForTimeout(1000);
  }
  expect(most, 'one notice').toBe(1);
  expect(toasts, 'no storm of messages').toBeLessThanOrEqual(2);
  await expect(notice, 'gone by itself').toBeHidden({ timeout: 180_000 });
  await openRoute(page, 'devices');
  await expect(main(page).locator('tbody tr').first()).toBeVisible({ timeout: 30_000 });
  expect(await page.evaluate(() => 'hilSamePage' in window), 'without a reload').toBe(true);
  proof('SHELL-10', 'the real cable: out for 60 s and in again');
});

test('@shellrest SHELL-13 Every dialog of every page: Escape closes it and the focus returns', async ({ page }) => {
  test.setTimeout(3_600_000);
  // First what the pages call by themselves. Then every button is pressed, and any other call is refused before it
  // leaves the browser: nothing can be changed by this test.
  // Pre-seed idempotent session probes called during signIn before page.route installs (SHELL-13).
  const reads = new Set<string>(['session access', 'session get', 'session list']);
  let open = true;
  const calls = (body: string): string[] => {
    const all = JSON.parse(body) as { params?: unknown[] } | { params?: unknown[] }[];
    return (Array.isArray(all) ? all : [all]).map((c) => `${String(c.params?.[1])} ${String(c.params?.[2])}`);
  };
  await signIn(page, DUT, 'overview');
  await page.route('**/ubus*', async (r) => {
    const body = r.request().postData();
    if (!body) return r.continue();
    const names = calls(body);
    if (open) names.forEach((n) => reads.add(n));
    else if (names.some((n) => !reads.has(n))) return r.abort();
    return r.continue();
  });
  for (const id of ALL_ROUTES) await openRoute(page, id);
  open = false;
  for (const n of [...reads])
    if (
      / (set|add|add_list|delete|rename|apply|confirm|commit|revert|write|exec|remove|install|run|reboot|init)$/.test(n)
    )
      reads.delete(n);

  const dialog = page.locator('[role="dialog"]:visible, [role="alertdialog"]:visible');
  const bad: string[] = [];
  const opened: string[] = [];
  for (const id of ALL_ROUTES) {
    await openRoute(page, id);
    const buttons = main(page).locator('button:visible:not([role="tab"]):not([disabled])');
    const n = await buttons.count();
    for (let i = 0; i < n; i++) {
      const b = buttons.nth(i);
      if (!(await b.isVisible().catch(() => false))) continue;
      const name = ((await b.getAttribute('aria-label')) ?? (await b.innerText())).trim().split('\n')[0]!.slice(0, 50);
      const url = page.url();
      await b.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(250);
      if (await dialog.count()) {
        const title = ((await dialog.last().getAttribute('aria-label')) ?? (await dialog.last().innerText()))
          .split('\n')[0]!
          .slice(0, 50);
        opened.push(`#${id} ${name}: ${title}`);
        await page.keyboard.press('Escape');
        const shut = await expect(dialog)
          .toHaveCount(0, { timeout: 2000 })
          .then(
            () => true,
            () => false
          );
        if (!shut) bad.push(`#${id} "${name}": Escape does not close "${title}"`);
        else if (!(await b.evaluate((e) => e === document.activeElement).catch(() => false)))
          bad.push(`#${id} "${name}": the focus does not return after "${title}"`);
        if (shut && page.url() === url) continue;
      }
      if (page.url() !== url || (await dialog.count())) {
        await page.goto(url);
        await page.reload();
        await openRoute(page, id);
      }
    }
    // Typed or toggled things must not ask "unsaved changes" on the way to the next page.
    await page.reload();
  }
  console.log(`SHELL-13 ${opened.length} dialogs:\n  ${opened.join('\n  ')}`);
  expect(opened.length, 'the search found dialogs at all').toBeGreaterThan(20);
  expect(bad).toEqual([]);
  proof('SHELL-13', 'every other dialog: Escape closes, focus returns');
});

test('@mutate @shellrest SHELL-20 The Gateway without the mesh package: everything else works', async ({ page }) => {
  test.setTimeout(900_000);
  // A file that cannot run lies over the two services of the package, so rpcd does not offer them, as without it. Only in
  // memory; the router takes it away by itself.
  const files = ['flux.mesh', 'flux.ap'].map((f) => `/usr/libexec/rpcd/${f}`);
  const undo = `${files.map((f) => `umount ${f}`).join('; ')}; rm -f /tmp/hil-none; /etc/init.d/rpcd restart`;
  sh(
    DUT,
    `: > /tmp/hil-none; chmod 644 /tmp/hil-none; ${files.map((f) => `mount -o bind /tmp/hil-none ${f}`).join(' && ')}; /etc/init.d/rpcd restart; (sleep 600; [ ! -e /tmp/hil-none ] || { ${undo}; }) >/dev/null 2>&1 </dev/null & sleep 5; true`
  );
  try {
    expect(sh(DUT, "ubus list | grep -cE '^flux\\.(mesh|ap)$'; true"), 'the services are gone').toBe('0');
    // The package also brings the page plugins/mesh…: without it the list does not name it.
    await page.route('**/plugins/index.json*', async (r) => {
      const list = (await (await r.fetch()).json()) as { plugins?: unknown[] };
      await r.fulfill({
        json: { ...list, plugins: (list.plugins ?? []).filter((p) => !/mesh/.test(JSON.stringify(p))) }
      });
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`${new URL(page.url()).hash}: ${e.message}`));
    await signIn(page, DUT, 'overview');
    for (const id of ALL_ROUTES) {
      await openRoute(page, id);
      await page.waitForTimeout(500);
      expect((await pageText(page)).length, `#${id} has content`).toBeGreaterThan(40);
    }
    expect(errors, 'no page breaks').toEqual([]);
    await openRoute(page, 'devices');
    await expect(main(page).locator('tbody tr').first()).toBeVisible({ timeout: 30_000 });
    await openRoute(page, 'local-network');
    await expect(main(page).getByRole('textbox', { name: 'Router address' })).toHaveValue(DUT);
    proof('SHELL-20', 'without flux-mesh the rest works');
  } finally {
    trySh(DUT, `[ ! -e /tmp/hil-none ] || { ${undo}; }; true`, 60_000);
  }
  expect(await waitFor(() => trySh(DUT, "ubus list | grep -c '^flux.mesh$'") === '1', 30_000), 'back').toBe(true);
});

test('@shellrest SHELL-22 What opens comes in smoothly, closes at once, and stands still with less motion', async ({
  page,
  browser
}) => {
  test.setTimeout(400_000);
  await page.addInitScript(() => {
    const w = window as unknown as { hilMoves: number };
    w.hilMoves = 0;
    document.addEventListener(
      'animationstart',
      (e) => void (/^flux-(in|reveal)$/.test(e.animationName) && w.hilMoves++),
      true
    );
  });
  const moves = () =>
    page.evaluate(() => {
      const w = window as unknown as { hilMoves: number };
      const n = w.hilMoves;
      w.hilMoves = 0;
      return n;
    });
  await signIn(page, DUT, 'overview');
  const still: string[] = [];
  for (const route of ['main-wi-fi', 'devices', 'local-network', 'administration', 'beacons']) {
    await moves();
    await openRoute(page, route);
    await page.waitForTimeout(800);
    if (!(await moves())) still.push(route);
    const tab = main(page).locator('.seg[role=tablist] button:not(.active):not(:disabled)').first();
    if (!(await tab.count())) continue;
    await tab.click();
    await page.waitForTimeout(800);
    if (!(await moves())) still.push(`${route}: another tab`);
  }
  expect(still, 'appeared without coming in').toEqual([]);
  proof('SHELL-22', 'pages and tabs come in smoothly with the speed of the real router');

  const search = page.getByRole('dialog', { name: 'Search Flux' });
  await page.keyboard.press('Control+k');
  await expect(search).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search, 'gone for keyboard and screen reader').toHaveCount(0, { timeout: 500 });
  await expect(page.locator('.flux-closing'), 'no picture of it stays').toHaveCount(0);
  await page.keyboard.press('Control+k');
  await expect(search).toBeVisible();
  proof('SHELL-22', 'a window that closes is gone at once and opens again right away');

  const calm = await browser.newContext({ reducedMotion: 'reduce', ignoreHTTPSErrors: true });
  try {
    const quiet = await calm.newPage();
    await signIn(quiet, DUT, 'overview');
    await quiet.keyboard.press('Control+k');
    await expect(quiet.getByRole('dialog', { name: 'Search Flux' })).toBeVisible();
    const long = await quiet.evaluate(
      () =>
        document
          .getAnimations()
          .filter(
            (a) =>
              a instanceof CSSAnimation &&
              /^flux-(in|reveal)$/.test(a.animationName) &&
              Number(a.effect?.getTiming().duration) > 20
          ).length
    );
    expect(long).toBe(0);
  } finally {
    await calm.close();
  }
  proof('SHELL-22', 'with "less motion" set on the device nothing moves');
});

test('@shellrest SHELL-23 What loads says so in the size of what comes, on every page', async ({ page }) => {
  test.setTimeout(900_000);
  // Looks at every frame: on a fast router "Loading…" is gone before a test could ask for it.
  await page.addInitScript(() => {
    type Seen = { empty: string[]; box: { x: number; w: number } | null };
    const w = window as unknown as { hilLoad: Seen };
    w.hilLoad = { empty: [], box: null };
    const look = () => {
      const all = document.querySelectorAll<HTMLElement>('.main .panel, .main .hcard, .main .tile, .main .skel');
      for (const el of all) {
        const r = el.getBoundingClientRect();
        const says = el.innerText.trim() || el.querySelector('svg, canvas, input, img, .spin');
        if (r.height >= 8 && r.width >= 8 && !says && !w.hilLoad.empty.includes(el.className)) w.hilLoad.empty.push(el.className);
      }
      const card = document.querySelector('.main .loading-card')?.getBoundingClientRect();
      if (card?.width) w.hilLoad.box = { x: Math.round(card.x), w: Math.round(card.width) };
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  type Seen = { empty: string[]; box: { x: number; w: number } | null };
  const taken = () =>
    page.evaluate(() => {
      const w = window as unknown as { hilLoad: unknown };
      const got = w.hilLoad;
      w.hilLoad = { empty: [], box: null };
      return got;
    }) as Promise<Seen>;
  await signIn(page, DUT, 'overview');
  const empty: string[] = [];
  const endless: string[] = [];
  for (const route of ALL_ROUTES) {
    await taken();
    await openRoute(page, route);
    await expect(main(page).locator('.loading-box'), route)
      .toHaveCount(0, { timeout: 45_000 })
      .catch(() => void endless.push(route));
    const got = await taken();
    if (got.empty.length) empty.push(`${route}: ${got.empty.join(', ')}`);
  }
  expect(empty).toEqual([]);
  proof('SHELL-23', 'no page shows an empty card while it reads from the router');
  expect(endless).toEqual([]);
  proof('SHELL-23', 'no page is left with Loading after the answers are there');

  const off: string[] = [];
  let compared = 0;
  for (const route of ['ipv6', 'administration', 'services-tasks', 'firewall-offload']) {
    await openRoute(page, route);
    await expect(main(page).locator('.loading-box')).toHaveCount(0, { timeout: 45_000 });
    await page.waitForTimeout(3000); // the size is remembered
    await openRoute(page, 'diagnostics');
    await taken();
    await openRoute(page, route);
    await expect(main(page).locator('.loading-box')).toHaveCount(0, { timeout: 45_000 });
    const { box } = await taken();
    if (!box) continue; // it was there at once
    compared++;
    const real = await main(page)
      .locator('.panel, .hcard')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ x: Math.round(r.x), w: Math.round(r.width) })));
    if (!real.some((r) => Math.abs(r.x - box.x) <= 6 && Math.abs(r.w - box.w) <= 20)) off.push(`${route}: ${JSON.stringify(box)}`);
  }
  expect(compared, 'pages that showed a loading card').toBeGreaterThan(0);
  expect(off).toEqual([]);
  proof('SHELL-23', 'on the second visit the loading card has the place and width of the real one');

  await openRoute(page, 'devices');
  await main(page).locator('.devtable tbody tr td').first().click({ position: { x: 12, y: 12 } }); // the name cell
  const drawer = page.getByRole('dialog', { name: 'Device details' });
  await expect(drawer).toBeVisible();
  // At once: the words or the device, not a bare title (the title alone has 16 letters).
  await expect.poll(async () => (await drawer.innerText()).trim().length, { timeout: 1000 }).toBeGreaterThan(22);
  await expect(drawer.locator('.loading-box')).toHaveCount(0, { timeout: 30_000 });
  expect((await drawer.innerText()).trim().length).toBeGreaterThan(40);
  proof('SHELL-23', 'the side window of a device is never empty and ends with the device');
});
