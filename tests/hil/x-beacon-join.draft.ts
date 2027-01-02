// A new router joins the mesh: found by itself, with a taken address, over a cable that fails, with old, used and
// damaged codes, and one that only pretends (BCN-01..05, 11, 24). R2 plays the new router. It is taken out of the mesh
// without touching its network or Wi-Fi, so it stays reachable at its address. Both routers are packed first and put
// back at the end; they do it alone after an hour (lib/wayBack.ts).
import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { freeAddress, listOfflineAp } from './lib/apClient';
import { diffFlat, uciFlat } from './lib/diff';
import { gatewayCodes, joinOnAp, KEY_RE, LAB_PW, loginOk, type Codes } from './lib/join';
import { main } from './lib/manage';
import { proof, type Role } from './lib/proof';
import { AP, GW, reachable, sh, shIn, trySh, ubus, uciChanges, uciGet, waitFor } from './lib/router';
import { clickIfShown, keepChanges, openRoute, signIn } from './lib/ui';
import { cutCable, forgetMesh, guardAddress, packRouter, plugCable, unpackRouter } from './lib/wayBack';
import { probeWifi } from './lib/wifiClient';

interface Node {
  ip: string;
  name: string;
  role: string;
  mode?: string;
  paired?: string;
  port?: string;
}
const OWN = ['network', 'dhcp', 'firewall', 'wireless'];
const own = () => sh(AP, `cd /etc/config; md5sum ${OWN.join(' ')}`);
const nodes = () => ubus<{ nodes: Node[] }>(GW, 'flux.mesh', 'nodes', { refresh: true }).nodes;
const entries = (ip = AP) => nodes().filter((n) => n.ip === ip);
const role = () => trySh(AP, 'uci -q get flux.mesh.role || echo standalone');
const mode = () => trySh(AP, 'uci -q get flux.mesh.mode || echo none');
const passed = (row: string, what: string, ...roles: Role[]) => roles.forEach((r) => proof(row, what, r));
const NEW: Role[] = ['Gateway', 'Standalone'];
const toast = (page: Page, text: string | RegExp) => page.locator('.toast-msg').filter({ hasText: text }).first();
let port = '';

/** R2 as a router that this mesh does not know. */
async function newcomer(): Promise<void> {
  if (entries().length) ubus(GW, 'flux.mesh', 'remove_node', { ip: AP });
  forgetMesh(AP);
  expect(await waitFor(() => entries().length === 0, 60_000, 4000), 'the Gateway does not list R2').toBe(true);
}

test.beforeAll(() => {
  expect(uciGet(GW, 'flux.mesh.role'), 'R1 is the Gateway').toBe('controller');
  const mac = sh(AP, 'cat /sys/class/net/br-lan/address').trim();
  port = sh(GW, `bridge fdb show br br-lan 2>/dev/null | awk '$1=="${mac}" && $3 ~ /^lan/ {print $3; exit}'`).trim();
  if (!port) port = entries()[0]?.port ?? '';
  expect(port, 'R2 hangs on a LAN port of R1').toMatch(/^lan\d+$/);
});
test.beforeEach(async () => {
  await packRouter(AP, 60);
  await packRouter(GW, 60);
  await newcomer();
});
test.afterEach(async () => {
  test.setTimeout(test.info().timeout + 600_000);
  plugCable(GW, port);
  await waitFor(() => reachable(AP), 60_000);
  await unpackRouter(AP);
  await unpackRouter(GW);
});

const card = (page: Page) => page.locator('.ra-card');
const item = (page: Page) => card(page).locator('.ra-item').filter({ hasText: AP });
const openList = async (page: Page) => {
  await openRoute(page, 'beacons');
  await expect(card(page)).toBeVisible({ timeout: 60_000 });
};
async function refreshUntil(page: Page, check: () => Promise<void>, timeout = 180_000): Promise<void> {
  await expect(async () => {
    const again = card(page).locator('.ra-refresh');
    if (await again.isEnabled()) await again.click();
    await expect(card(page).locator('.ra-skel, .loading-box')).toHaveCount(0, { timeout: 30_000 });
    await check();
  }).toPass({ timeout });
}
/** Add from the card. The answer is not waited for. */
async function add(page: Page, as: 'Adopted AP' | 'Monitored AP', password = ''): Promise<void> {
  await item(page).getByRole('button', { name: /^Add / }).click();
  await item(page).getByRole('button', { name: as, exact: true }).click();
  if (password) await item(page).getByPlaceholder('Root password (blank if none)').fill(password);
  await item(page).getByRole('button', { name: 'Add', exact: true }).click();
}
const joined = (as: 'adopt' | 'monitor', ip = AP) =>
  waitFor(() => role() === 'agent' && mode() === as && entries(ip)[0]?.paired === 'yes', 150_000, 5000);

/** A page of its own for R2, so its sign-in is not mixed with the Gateway's. */
async function onAp(browser: Browser, run: (ctx: BrowserContext) => Promise<void>): Promise<void> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await run(ctx);
  } finally {
    await ctx.close();
  }
}
/** Types a code on R2 and expects the reason; nothing may change on R2. */
async function refusedWith(browser: Browser, c: Codes, reason: string): Promise<void> {
  const before = own();
  await onAp(browser, async (ctx) => {
    const ap = await joinOnAp(await ctx.newPage(), c.code, c.key);
    await expect(toast(ap, reason)).toBeVisible({ timeout: 60_000 });
    await expect(ap.getByRole('dialog', { name: 'Add router to mesh' })).toHaveCount(0);
  });
  expect(role(), 'still standalone').toBe('standalone');
  expect(own(), "R2's settings").toBe(before);
  expect(uciChanges(AP)).toBe('');
}
const stepDialog = (ap: Page): Locator => ap.getByRole('dialog', { name: 'Add router to mesh' });
async function joinMonitored(ap: Page): Promise<void> {
  await expect(stepDialog(ap)).toBeVisible({ timeout: 60_000 });
  await stepDialog(ap).getByRole('button', { name: 'Monitor', exact: true }).click();
}

test('@mutate @risky @bcnjoin BCN-01 a new router is found and added from the card', async ({ page }) => {
  test.setTimeout(2_400_000);
  const name = uciGet(AP, 'system.@system[0].hostname');
  const version = ubus<{ ver: string }>(AP, 'flux.mesh', 'identity', {}).ver;
  expect(version).toMatch(/^\d/);
  await signIn(page, GW);
  await openList(page);
  await refreshUntil(page, () => expect(item(page)).toBeVisible({ timeout: 5000 }));
  await expect(item(page).locator('.ra-name b')).toHaveText(name);
  await expect(item(page).locator('.ra-addr')).toContainText(AP);
  await expect(item(page)).toContainText(`Flux ${version}`);
  passed('BCN-01', 'the card shows its real name, address and Flux version', ...NEW);

  // Gone while it does not answer, there again without a click once it does.
  cutCable(GW, port, 1200);
  await refreshUntil(page, () => expect(item(page)).toHaveCount(0));
  plugCable(GW, port);
  expect(await waitFor(() => reachable(AP), 120_000)).toBe(true);
  await expect(item(page), 'found by itself').toBeVisible({ timeout: 700_000 });
  passed(
    'BCN-01',
    'a standalone router with Flux announces itself on the LAN and appears under Ready to add, by Refresh and without it within 10 minutes',
    ...NEW
  );

  const before = own();
  shIn(AP, 'passwd root >/dev/null 2>&1', `${LAB_PW}\n${LAB_PW}\n`);
  expect(loginOk(AP, LAB_PW) && !loginOk(AP, ''), 'R2 has a password now').toBe(true);
  await add(page, 'Adopted AP', `${LAB_PW}x`);
  await expect(toast(page, "Sign-in failed. Check that router's root password.")).toBeVisible({ timeout: 60_000 });
  expect(role()).toBe('standalone');
  expect(own()).toBe(before);
  expect(uciChanges(AP)).toBe('');
  await expect(item(page), 'still offered').toBeVisible();
  passed('BCN-01', 'a wrong password is refused with the reason; the router stays standalone and unchanged', ...NEW);

  for (const [as, m] of [
    ['Monitored AP', 'monitor'],
    ['Adopted AP', 'adopt']
  ] as const) {
    await page.reload();
    await openList(page);
    await refreshUntil(page, () => expect(item(page)).toBeVisible({ timeout: 5000 }));
    await add(page, as, LAB_PW);
    expect(await joined(m), `${as}: joined and paired`).toBe(true);
    await expect(item(page), `${as}: gone from Ready to add`).toHaveCount(0, { timeout: 120_000 });
    const row = main(page).locator('tr').filter({ hasText: AP });
    await expect(row).toContainText(as, { timeout: 90_000 });
    await expect(row, 'once in the list').toHaveCount(1);
    expect(entries().length).toBe(1);
    if (m === 'monitor') await newcomer();
  }
  passed('BCN-01', 'it can be added as Adopted AP and as Monitored AP from there', ...NEW);
  passed('BCN-01', 'after joining it is gone from Ready to add and is in the list once', ...NEW);
});

test('@mutate @risky @bcnjoin BCN-02 the new router has an address that is taken', async ({ page, browser }) => {
  test.setTimeout(1_200_000);
  // Only written, not loaded: R2 keeps answering at its own address, and the guard keeps it from ever taking this one.
  const guard = guardAddress(AP, GW);
  try {
    sh(AP, `uci set network.lan.ipaddr=${GW}; uci commit network`);
    const taken = freeAddress();
    listOfflineAp('HilAway', taken, 'adopt');
    await signIn(page, GW);
    await openList(page);
    await refreshUntil(page, () => expect(item(page)).toBeVisible({ timeout: 5000 }));
    await add(page, 'Monitored AP');
    await expect(toast(page, 'That router uses an address another mesh router already has')).toBeVisible({
      timeout: 60_000
    });
    expect(role(), 'not taken in').toBe('standalone');
    const codes = await gatewayCodes(page);

    await onAp(browser, async (ctx) => {
      const ap = await joinOnAp(await ctx.newPage(), codes.code, codes.key);
      await joinMonitored(ap);
      const d = ap.getByRole('dialog', { name: 'Resolve Monitored AP IP conflict' });
      await expect(d).toContainText(GW, { timeout: 30_000 });
      await expect(d).toContainText('Matches the Gateway address');
      expect(role(), 'nothing joined yet').toBe('standalone');
      passed(
        'BCN-02',
        "a router with the Gateway's own address is not taken in with that address; the page says why",
        ...NEW
      );

      const field = d.locator('#beacon-monitor-ip');
      const free = await field.inputValue();
      expect(free.split('.').slice(0, 3)).toEqual(GW.split('.').slice(0, 3));
      expect([GW, taken]).not.toContain(free);
      const answers = sh(GW, `ping -c2 -W1 ${free} >/dev/null 2>&1 && echo yes || echo no`);
      expect(free === AP || answers === 'no', `nobody else has ${free}`).toBe(true);
      const go = d.getByRole('button', { name: 'Assign IP & Add Monitor' });
      await field.fill(taken);
      await expect(d).toContainText('Already used by another beacon on this network.');
      await expect(go).toBeDisabled();
      passed('BCN-02', 'an address another access point has is refused the same way', ...NEW);

      await field.fill(GW);
      await expect(go).toBeDisabled();
      await d.getByRole('button', { name: /^Auto-assign/ }).click();
      await expect(field).toHaveValue(free);
      await go.click();
      await keepChanges(ap, 150_000);
      expect(
        await waitFor(() => trySh(free, 'uci -q get network.lan.ipaddr') === free, 60_000),
        'the address is used'
      ).toBe(true);
      passed(
        'BCN-02',
        "the join page suggests a free address inside the Gateway's network, and that one is used",
        ...NEW
      );
      expect(await waitFor(() => entries(free).length === 1, 120_000, 5000), `listed at ${free}`).toBe(true);
      const name = uciGet(free, 'system.@system[0].hostname');
      expect(
        nodes()
          .filter((n) => n.name === name)
          .map((n) => n.ip)
      ).toEqual([free]);
      passed('BCN-02', 'after joining the Gateway lists it once, at the new address', ...NEW);
    });
    expect(guard.seen(), 'R2 never had the address of the Gateway').toBe('');
    passed('BCN-02', 'at no moment do two routers answer for one address', ...NEW);
  } finally {
    guard.stop();
  }
});

test('@mutate @risky @bcnjoin BCN-03 the cable fails while the router joins', async ({ page }) => {
  test.setTimeout(2_400_000);
  await signIn(page, GW);
  await openList(page);
  const before = own();
  const wifi = (ip: string) =>
    sh(
      ip,
      `for s in $(uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p'); do [ "$(uci -q get wireless.$s.mode)" = ap ] && [ "$(uci -q get wireless.$s.network)" = lan ] && echo "$(uci -q get wireless.$s.device) $(uci -q get wireless.$s.ssid) $(uci -q get wireless.$s.key | md5sum)"; done | sort`
    );
  const seen = new Set<string>();
  // Sign-in, reading the code and writing the settings: the cable goes at a different step each time.
  for (const [round, delay] of [300, 1500, 3000, 6000].entries()) {
    if (round) {
      await newcomer();
      await page.reload();
      await openList(page);
    }
    await refreshUntil(page, () => expect(item(page)).toBeVisible({ timeout: 5000 }));
    await add(page, 'Adopted AP');
    await page.waitForTimeout(delay);
    cutCable(GW, port, 300);
    const started = Date.now();
    await expect(page.locator('.toast-msg').first(), 'the page says what happened').toBeVisible({ timeout: 60_000 });
    console.log(`cable off after ${delay} ms: "${await page.locator('.toast-msg').first().innerText()}"`);
    expect(Date.now() - started, 'within a minute').toBeLessThan(60_000);
    await expect(card(page).getByRole('button', { name: 'Adding…' })).toHaveCount(0);
    await page.waitForTimeout(15_000); // R2 finishes or gives up alone
    plugCable(GW, port);
    expect(await waitFor(() => reachable(AP), 120_000), 'R2 is back').toBe(true);

    const state = role() ?? '';
    seen.add(state);
    if (state === 'agent') {
      expect(await joined('adopt'), `after ${delay} ms: fully joined`).toBe(true);
      expect(wifi(AP), 'all networks of the Gateway').toBe(wifi(GW));
      expect(uciGet(AP, 'flux.mesh.gateway_ip')).toBe(GW);
      const kept = sh(AP, `cd /etc/flux/pre-adopt && md5sum ${OWN.join(' ')}`);
      expect(kept, 'the settings from before are kept').toBe(before);
    } else {
      expect(state).toBe('standalone');
      expect(own(), `after ${delay} ms: untouched`).toBe(before);
      expect(sh(AP, 'ls /etc/flux/mesh-key /etc/flux/pre-adopt 2>/dev/null; true'), 'no rest of a join').toBe('');
    }
    expect(uciChanges(AP)).toBe('');
  }
  console.log(`states met: ${[...seen].join(', ')}`);
  passed(
    'BCN-03',
    'link lost while it joins: afterwards the router is either untouched or fully joined, never half',
    ...NEW
  );
  passed('BCN-03', 'the page says what happened within its time limit', ...NEW);

  await newcomer();
  await page.reload();
  await openList(page);
  await refreshUntil(page, () => expect(item(page)).toBeVisible({ timeout: 5000 }));
  await add(page, 'Adopted AP');
  await page.waitForTimeout(300);
  cutCable(GW, port, 300);
  await expect(page.locator('.toast-msg').first()).toBeVisible({ timeout: 60_000 });
  plugCable(GW, port);
  expect(await waitFor(() => reachable(AP), 120_000)).toBe(true);
  if (role() === 'standalone') {
    await refreshUntil(page, () => expect(item(page)).toBeVisible({ timeout: 5000 }));
    if (await item(page).getByRole('button', { name: 'Cancel' }).isVisible())
      await item(page).getByRole('button', { name: 'Cancel' }).click();
    await add(page, 'Adopted AP');
  }
  expect(await joined('adopt'), 'joined at the second try').toBe(true);
  passed('BCN-03', 'Add works again when the link is back, without a cleanup by hand', ...NEW);
  expect(sh(AP, `cd /etc/flux/pre-adopt && md5sum ${OWN.join(' ')}`)).toBe(before);
  passed('BCN-03', 'the backup from before is kept while it is joined', ...NEW);
});

test('@mutate @risky @bcncode BCN-04 damaged, foreign, expired and used join codes', async ({ page, browser }) => {
  test.setTimeout(2_400_000);
  const c = await gatewayCodes(page);
  const made = Date.now();
  // One changed character of the locked part; its frame stays readable.
  const frame = JSON.parse(Buffer.from(c.code.slice(4), 'base64').toString()) as { ct: string };
  frame.ct = `${frame.ct.startsWith('A') ? 'B' : 'A'}${frame.ct.slice(1)}`;
  const bad = `FM5.${Buffer.from(JSON.stringify(frame)).toString('base64')}`;
  const reasons = {
    damaged: 'Wrong one-time key, or the join code is damaged.',
    old: 'This join code comes from an older Flux version.',
    other: 'That is not a complete Flux join code.'
  };
  const before = own();
  await refusedWith(browser, { code: bad, key: c.key }, reasons.damaged);
  await refusedWith(browser, { code: `FM3.${c.code.slice(4)}`, key: c.key }, reasons.old);
  await refusedWith(browser, { code: 'WIFI:T:WPA;S:FluxHIL-x;;', key: c.key }, reasons.other);
  passed('BCN-04', 'a damaged code and a code of another kind are refused with their own reason', ...NEW);

  const notice = main(page).getByRole('alert').filter({ hasText: 'This join code has expired.' });
  await expect(notice).toBeVisible({ timeout: Math.max(1, 660_000 - (Date.now() - made)) });
  await expect(page.locator('#beacon-join-code'), 'the old code is gone').toHaveCount(0);
  await expect(notice.getByRole('button', { name: 'New join code' })).toBeEnabled();
  passed('BCN-04', 'the Gateway page marks the code as expired and offers a new one', ...NEW);
  await page.waitForTimeout(Math.max(0, 615_000 - (Date.now() - made)));
  await refusedWith(browser, c, 'This join code has expired');
  passed('BCN-04', 'a code older than 10 minutes is refused on the router that wants to join, with the reason', ...NEW);
  expect(own(), 'after every refused code').toBe(before);
  expect(sh(AP, 'ls /etc/flux/mesh-key 2>/dev/null; true')).toBe('');
  passed('BCN-04', "a refused code leaves the router's settings unchanged and nothing staged", ...NEW);

  await notice.getByRole('button', { name: 'New join code' }).click();
  await expect(page.locator('#beacon-join-code')).toHaveValue(/^FM5\./, { timeout: 30_000 });
  const second: Codes = {
    code: await page.locator('#beacon-join-code').inputValue(),
    key: await page.locator('#beacon-join-key').inputValue()
  };
  expect(second.code).not.toBe(c.code);
  await onAp(browser, async (ctx) => {
    const ap = await joinOnAp(await ctx.newPage(), second.code, second.key);
    await joinMonitored(ap);
  });
  expect(await joined('monitor'), 'the first use works').toBe(true);
  forgetMesh(AP); // another router, as far as the pairing goes: it never proved this key
  await onAp(browser, async (ctx) => {
    const ap = await joinOnAp(await ctx.newPage(), second.code, second.key);
    await clickIfShown(stepDialog(ap).getByRole('button', { name: 'Monitor', exact: true }), 30_000);
    await ap.waitForTimeout(15_000);
  });
  expect(
    entries().map((n) => n.paired),
    'no second member'
  ).not.toContain('yes');
  passed(
    'BCN-04',
    'a code that a router has used gives a second use no trusted membership: Not paired on the Gateway',
    ...NEW
  );
  // Fails while finding 2 is there: the second use is not refused.
  forgetMesh(AP);
  await refusedWith(browser, second, 'used');
  passed('BCN-04', 'the second use is refused and the page says that the code was used', ...NEW);
});

test('@mutate @risky @bcnrogue BCN-05 a router that only pretends to be an access point of the mesh', async ({
  page
}) => {
  test.setTimeout(900_000);
  // It copies everything that is public: name, address, mesh name, role and a join id. The key it has to make up.
  const keyFile = '/etc/flux/mesh-key';
  const mesh = uciGet(GW, 'flux.mesh.mesh_id') || 'flux';
  shIn(
    AP,
    `umask 077; mkdir -p /etc/flux; cat > ${keyFile}; uci set flux.mesh=mesh; uci set flux.mesh.role=agent; uci set flux.mesh.mode=adopt; uci set flux.mesh.mesh_id='${mesh}'; uci set flux.mesh.gateway_ip=${GW}; uci set flux.mesh.join_id=${randomBytes(8).toString('hex')}; uci commit flux; /etc/init.d/rpcd restart; sleep 2; ubus call flux.mesh status >/dev/null; [ ! -x /etc/init.d/umdns ] || /etc/init.d/umdns restart; true`,
    JSON.stringify({ kid: randomBytes(8).toString('hex'), key: randomBytes(32).toString('hex') })
  );
  expect(role()).toBe('agent');
  const wifi0 = sh(AP, 'md5sum < /etc/config/wireless');
  const logins = () => Number(sh(AP, `ubus call session list | grep -c '"username": "root"'; true`).split('\n')[0]);
  const logins0 = logins();
  const sent: string[] = [];
  page.on('request', (r) => {
    const body = r.postData() ?? '';
    if (body.includes('flux.ap') && body.includes(AP)) sent.push(body.slice(0, 200).replace(/"password":"[^"]*"/, ''));
  });
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  const row = main(page).locator('tr').filter({ hasText: AP });
  await expect(row).toContainText('Not paired', { timeout: 120_000 });
  expect(entries()[0]?.paired).toBe('no');
  await expect(row).not.toContainText('In sync');
  passed(
    'BCN-05',
    'a router that claims to be an access point of this mesh without the pairing key is not accepted as one',
    ...NEW
  );

  const name0 = uciGet(AP, 'system.@system[0].hostname');
  // The name of a member that exists, and the Gateway's own.
  for (const name of ['HilOther', uciGet(GW, 'system.@system[0].hostname')]) {
    sh(
      AP,
      `uci set system.@system[0].hostname='${name}'; uci commit system; /etc/init.d/system reload; /etc/init.d/umdns restart; true`
    );
    expect(await waitFor(() => entries()[0]?.name === name, 90_000, 5000), `it calls itself ${name}`).toBe(true);
    expect(entries()[0]?.paired).toBe('no');
    await main(page).getByRole('button', { name: 'Refresh', exact: true }).first().click();
    await expect(row.filter({ hasText: 'Not paired' })).toHaveCount(1, { timeout: 60_000 });
  }
  sh(AP, `uci set system.@system[0].hostname='${name0}'; uci commit system; /etc/init.d/system reload; true`);
  passed('BCN-05', 'it is marked as Not paired, whatever name it uses', ...NEW);

  // Everything that would reach a real member by itself: the list, Mesh Wi-Fi, and a full round of the background poll.
  await openRoute(page, 'mesh-wi-fi');
  await openRoute(page, 'devices');
  await openRoute(page, 'beacons');
  await expect(row.getByRole('button', { name: 'Sync now' })).toHaveCount(0);
  await page.waitForTimeout(70_000);
  expect(
    sent.filter((b) => /"(login|set|sync_wifi|password)"/.test(b)),
    'nothing secret was sent'
  ).toEqual([]);
  expect(logins(), 'no sign-in reached it').toBe(logins0);
  expect(sh(AP, 'md5sum < /etc/config/wireless')).toBe(wifi0);
  expect(uciChanges(AP)).toBe('');
  passed('BCN-05', 'no password and no Wi-Fi setting is sent to it, also not by Sync or an automatic sign-in', ...NEW);

  // A true member answers one question. The same answer to the next question must not count.
  forgetMesh(AP);
  await openList(page);
  await refreshUntil(page, () => expect(item(page)).toBeVisible({ timeout: 5000 }));
  await add(page, 'Monitored AP');
  expect(await joined('monitor')).toBe(true);
  const nonce = () => randomBytes(16).toString('hex');
  const check = (n: string, reply: unknown) =>
    JSON.parse(
      shIn(GW, 'ucode /usr/libexec/flux/mesh-pair.uc check', JSON.stringify({ nonce: n, idents: { [AP]: reply } }))
    ) as Record<string, { paired: string }>;
  const n1 = nonce();
  const real = ubus<Record<string, unknown>>(AP, 'flux.mesh', 'identity', { nonce: n1, at: AP });
  expect(check(n1, { ...real })[AP]?.paired, 'the real answer counts').toBe('yes');
  expect(check(nonce(), { ...real })[AP]?.paired, 'the copied answer does not').toBe('no');
  const moved = freeAddress();
  const elsewhere = JSON.parse(
    shIn(GW, 'ucode /usr/libexec/flux/mesh-pair.uc check', JSON.stringify({ nonce: n1, idents: { [moved]: real } }))
  ) as Record<string, { paired: string }>;
  expect(elsewhere[moved]?.paired, 'nor from another address').toBe('no');
  passed('BCN-05', 'an answer copied from the real access point is refused', ...NEW);
});

test('@mutate @risky @bcnguest BCN-11 a Monitored AP keeps its own guest network, DHCP and firewall', async ({
  page,
  browser
}) => {
  test.setTimeout(1_200_000);
  const both: Role[] = ['Gateway', 'Monitored AP'];
  const net = '10.244.61';
  const [ssid, key] = ['FluxHIL-own-guest', randomBytes(9).toString('hex')];
  const enabled = (s: string) => sh(AP, `/etc/init.d/${s} enabled && echo on || echo off`);
  const services = { dnsmasq: enabled('dnsmasq'), firewall: enabled('firewall') };
  // What an owner has set up on this router before it joins.
  sh(
    AP,
    `uci -q batch <<'X'
set network.hilguest=interface
set network.hilguest.proto='static'
set network.hilguest.ipaddr='${net}.1'
set network.hilguest.netmask='255.255.255.0'
set dhcp.hilguest=dhcp
set dhcp.hilguest.interface='hilguest'
set dhcp.hilguest.start='100'
set dhcp.hilguest.limit='50'
set dhcp.hilguest.leasetime='1h'
set wireless.hilguest=wifi-iface
set wireless.hilguest.device='radio0'
set wireless.hilguest.mode='ap'
set wireless.hilguest.network='hilguest'
set wireless.hilguest.ssid='${ssid}'
set wireless.hilguest.encryption='psk2'
set wireless.hilguest.key='${key}'
set firewall.hilguest=zone
set firewall.hilguest.name='hilguest'
set firewall.hilguest.network='hilguest'
set firewall.hilguest.input='REJECT'
set firewall.hilguest.output='ACCEPT'
set firewall.hilguest.forward='REJECT'
set firewall.hilrule=rule
set firewall.hilrule.name='HIL own rule'
set firewall.hilrule.src='hilguest'
set firewall.hilrule.proto='udp'
set firewall.hilrule.dest_port='53 67'
set firewall.hilrule.target='ACCEPT'
commit
X
/etc/init.d/network reload; sleep 3; for s in dnsmasq firewall; do /etc/init.d/$s enable; /etc/init.d/$s restart; done; wifi reload; sleep 10; true`,
    90_000
  );
  console.log(`services of R2 before: ${JSON.stringify(services)}`);
  const client = () => {
    const got = probeWifi(GW, 'phy0', ssid, key, 'psk', true);
    return got.joined && got.lease.startsWith(`${net}.`);
  };
  const rule = () => sh(AP, `nft list ruleset | grep -c 'HIL own rule'; true`).split('\n')[0] !== '0';
  expect(await waitFor(client, 180_000, 10_000), 'the guest network works before joining').toBe(true);
  expect(rule()).toBe(true);
  const files0 = own();
  const flat0 = uciFlat(AP, OWN);
  const flux0 = uciFlat(AP, ['flux']);
  const country0 = uciGet(AP, 'wireless.radio0.country');

  const codes = await gatewayCodes(page);
  await onAp(browser, async (ctx) => {
    const ap = await joinOnAp(await ctx.newPage(), codes.code, codes.key);
    await joinMonitored(ap);
    await expect(toast(ap, /Monitored AP/)).toBeVisible({ timeout: 90_000 });
  });
  expect(await joined('monitor')).toBe(true);
  if (country0) expect(own(), 'byte for byte').toBe(files0);
  else {
    const d = diffFlat(flat0, uciFlat(AP, OWN));
    expect(d.removed).toEqual([]);
    expect(d.changed).toEqual([]);
    for (const l of d.added) expect(l, 'only a missing country is filled in').toMatch(/^wireless\.radio\d+\.country=/);
  }
  passed(
    'BCN-11',
    'after joining as Monitored AP its network, dhcp, firewall and wireless files are as before, except a missing Wi-Fi country',
    ...both
  );
  expect(client(), 'a client gets an address of the guest network').toBe(true);
  passed('BCN-11', 'its own guest network still gives addresses to a client', ...both);
  expect(rule()).toBe(true);
  passed('BCN-11', 'its own firewall rule is still loaded in nftables', ...both);

  const files1 = own();
  await onAp(browser, async (ctx) => {
    const ap = await ctx.newPage();
    await signIn(ap, AP);
    await openRoute(ap, 'beacons');
    await main(ap)
      .getByRole('button', { name: /^Leave( mesh)?/ })
      .first()
      .click();
    const sure = ap.getByRole('dialog').filter({ hasText: /Leave/ });
    // Nothing of the Gateway is on a Monitored AP, so nothing is erased and its password stays.
    const erase = sure.getByRole('checkbox', { name: /^Erase/ });
    if (await erase.count()) await erase.uncheck();
    await sure.getByRole('button', { name: /^Leave/ }).click();
    expect(await waitFor(() => role() === 'standalone', 120_000, 4000), 'left').toBe(true);
  });
  expect(own(), 'leaving changes none of them either').toBe(files1);
  const flux = diffFlat(flux0, uciFlat(AP, ['flux']));
  for (const l of [...flux.added, ...flux.removed, ...flux.changed])
    expect(l, 'only the mesh part').toMatch(/^flux\.mesh([.=:]|$)/);
  expect(uciGet(AP, 'flux.mesh.gateway_ip')).toBe('');
  passed('BCN-11', 'only its flux settings hold the new role; leaving brings them back', ...both);
});

test('@mutate @risky @bcncode BCN-24 Make this the Gateway, and the join code with its key', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const say = (what: string) => proof('BCN-24', what, 'Standalone');
  await onAp(browser, async (ctx) => {
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `https://${AP}` });
    const ap = await ctx.newPage();
    await signIn(ap, AP);
    await openRoute(ap, 'beacons');
    const box = main(ap);
    await box.getByRole('button', { name: 'Add', exact: true }).first().click();
    await box.getByRole('button', { name: 'Make this the Gateway' }).click();
    await expect(toast(ap, 'This router is now the mesh Gateway')).toBeVisible({ timeout: 90_000 });
    expect(uciGet(AP, 'flux.mesh.role')).toBe('controller');
    expect(await waitFor(() => sh(AP, 'cat /etc/umdns/flux.json').includes('role=controller'), 60_000)).toBe(true);
    const heard = () =>
      sh(GW, 'ubus call umdns update; sleep 3; ubus call umdns browse')
        .replace(/\s+/g, ' ')
        .includes('role=controller');
    expect(await waitFor(heard, 90_000, 5000), 'R1 hears it').toBe(true);
    say('Make this the Gateway sets the role in the flux settings and the router announces itself as Gateway');

    const code = ap.locator('#beacon-join-code');
    const key = ap.locator('#beacon-join-key');
    if (!(await box.getByRole('radio', { name: /^Without the password/ }).isVisible()))
      await box.getByRole('button', { name: 'Add', exact: true }).first().click();
    await box.getByRole('radio', { name: /^Without the password/ }).check();
    await expect(code).toHaveValue(/^FM5\./, { timeout: 30_000 });
    const first = { code: await code.inputValue(), key: await key.inputValue() };
    await box.getByRole('button', { name: 'New join code and key' }).click();
    await expect(code).not.toHaveValue(first.code, { timeout: 30_000 });
    const made = Date.now();
    const now = { code: await code.inputValue(), key: await key.inputValue() };
    expect(now.key).toMatch(KEY_RE);
    expect(now.key).not.toBe(first.key);
    say('a new code and key replace the ones on the page and are different');

    const copied = () => ap.evaluate(() => navigator.clipboard.readText());
    for (const [n, value] of [now.code, now.key].entries()) {
      await box.getByRole('button', { name: 'Copy', exact: true }).nth(n).click();
      await expect.poll(copied).toBe(value);
    }
    say('Copy puts exactly the shown code and key on the clipboard');

    await expect(key).toHaveAttribute('type', 'password');
    await box.getByRole('button', { name: 'Show one-time key' }).click();
    await expect(key).toHaveAttribute('type', 'text');
    await box.getByRole('button', { name: 'Hide one-time key' }).click();
    await expect(key).toHaveAttribute('type', 'password');
    say('the key is hidden until Show and hidden again with Hide');

    const plain = now.key.replace(/-/g, '');
    const files = shIn(
      AP,
      'cat > /tmp/.hil-k; grep -rlF -f /tmp/.hil-k /etc /tmp /root /var/log 2>/dev/null | grep -v hil-k; logread | grep -cF -f /tmp/.hil-k; rm -f /tmp/.hil-k; true',
      `${now.key}\n${plain}\n`
    );
    expect(files.trim(), 'no file and no log line').toBe('0');
    const stored = await ap.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie])
    );
    expect(stored.includes(now.key) || stored.includes(plain)).toBe(false);
    say("the key is in no file of the router and not in the browser's storage");

    const chip = box.locator('.statechip').filter({ hasText: 'Code valid for' });
    const left = async () => {
      const m = /(\d+):(\d\d)/.exec(await chip.innerText());
      expect(m, 'a time in minutes and seconds').not.toBeNull();
      return Number(m![1]) * 60 + Number(m![2]);
    };
    const [a, at] = [await left(), Date.now()];
    expect(Math.abs(600 - (at - made) / 1000 - a), 'ten minutes from the click').toBeLessThan(4);
    await ap.waitForTimeout(30_000);
    expect(Math.abs(a - (await left()) - (Date.now() - at) / 1000), 'it counts seconds').toBeLessThan(3);
    await expect(box.getByRole('alert').filter({ hasText: 'This join code has expired.' })).toBeVisible({
      timeout: 600_000
    });
    expect(Math.abs((Date.now() - made) / 1000 - 600), 'expired after ten minutes').toBeLessThan(15);
    await expect(code).toHaveCount(0);
    say('the page counts down 10 minutes and then marks the code as expired');
  });

  forgetMesh(AP);
  sh(
    AP,
    `uci set flux.mesh=mesh; uci set flux.mesh.role=agent; uci set flux.mesh.mode=monitor; uci set flux.mesh.gateway_ip=${GW}; uci commit flux; /etc/init.d/rpcd restart; sleep 2; true`
  );
  const r = ubus<{ ok: boolean | number; code?: string; message?: string }>(AP, 'flux.mesh', 'new_join_code', {});
  expect(Boolean(r.ok)).toBe(false);
  expect(r.code ?? '').toBe('');
  expect(r.message).toContain('Only the mesh Gateway makes join codes');
  await onAp(browser, async (ctx) => {
    const ap = await ctx.newPage();
    await signIn(ap, AP);
    await openRoute(ap, 'beacons');
    await expect(
      main(ap)
        .getByRole('heading', { name: /Beacons/ })
        .first()
    ).toBeVisible({ timeout: 60_000 });
    await expect(main(ap).getByRole('heading', { name: 'Add another router' })).toHaveCount(0);
    await expect(ap.locator('#beacon-join-code')).toHaveCount(0);
  });
  say('on an access point no code can be made');
});
