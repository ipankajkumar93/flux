// An access point that is removed while it is away (BCN-12), and one that lost its Flux settings while it is still in
// the list (BCN-13). Both routers are packed first and put back at the end; they do it alone after 40 minutes
// (lib/wayBack.ts). The cable is the Gateway's port, switched off and on again by the Gateway itself.
import { expect, test, type Page } from '@playwright/test';
import { apMode, apName, main, needMode } from './lib/manage';
import { proofBoth } from './lib/proof';
import { AP, GW, reachable, runningAps, sh, shIn, trySh, ubus, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { cutCable, forgetMesh, packRouter, plugCable, unpackRouter } from './lib/wayBack';

const NEW_PW = 'HilOwn-4t8Kp2cV!';
interface Node {
  ip: string;
  role: string;
  paired?: string;
  port?: string;
}
const nodes = () => ubus<{ nodes: Node[] }>(GW, 'flux.mesh', 'nodes', { refresh: true }).nodes;
const entry = () => nodes().find((n) => n.ip === AP);
const row = (page: Page) => main(page).locator('tr').filter({ hasText: AP });
let port = '';

test.beforeEach(async () => {
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is in the mesh').toBe('agent');
  port = entry()?.port ?? '';
  expect(port, 'R2 hangs on a LAN port of R1').toMatch(/^lan\d+$/);
  await packRouter(AP, 40);
  await packRouter(GW, 40);
});
test.afterEach(async () => {
  test.setTimeout(test.info().timeout + 600_000);
  plugCable(GW, port);
  await waitFor(() => reachable(AP), 60_000);
  await unpackRouter(AP);
  await unpackRouter(GW);
  expect(await waitFor(() => entry()?.paired === 'yes', 120_000, 5000), 'R2 is a member again').toBe(true);
});

async function openList(page: Page): Promise<void> {
  await openRoute(page, 'beacons');
  await expect(main(page).getByRole('heading', { name: /^Beacons in network/ })).toBeVisible({ timeout: 60_000 });
}
/** The Wi-Fi password of the network, looked up on R2 without showing it. */
function filesWithKey(): string[] {
  const key = sh(GW, `uci show wireless | sed -n "s/^wireless\\.[^.]*\\.key='\\(.*\\)'$/\\1/p" | head -1`);
  expect(key.length, 'the Gateway has a Wi-Fi password').toBeGreaterThan(7);
  return shIn(
    AP,
    'cat > /tmp/.hil-k; grep -rlF -f /tmp/.hil-k /etc /tmp /var/run 2>/dev/null | grep -v hil-k; rm -f /tmp/.hil-k; true',
    `${key}\n`
  )
    .split('\n')
    .filter(Boolean);
}

test('@mutate @risky @bcngone BCN-12 an access point is dropped while it is offline, and leaves by itself', async ({
  page,
  browser
}) => {
  test.setTimeout(1_500_000);
  const adopted = apMode() === 'adopt';
  const name = apName();
  await signIn(page, GW);
  await openList(page);

  // Online and not signed in: Remove alone does nothing.
  await row(page).getByRole('button', { name: 'Remove' }).click();
  const ask = page.getByRole('dialog', { name: `Remove ${name}?` });
  const only = ask.getByRole('checkbox', { name: /^Only drop it from this list/ });
  await expect(only).toBeVisible();
  await expect(only, 'not chosen in advance').not.toBeChecked();
  await ask.getByRole('button', { name: 'Remove Beacon' }).click();
  await expect(page.locator('form.asi'), 'asks to sign in').toBeVisible({ timeout: 30_000 });
  expect(entry()?.role, 'still in the list').toBe('agent');
  expect(uciGet(AP, 'flux.mesh.role')).toBe('agent');
  await page.locator('form.asi').getByRole('button', { name: 'Cancel' }).click();
  proofBoth('BCN-12', 'without that choice an online access point is not dropped: the page asks to sign in first');

  cutCable(GW, port, 900);
  expect(await waitFor(() => !reachable(AP), 60_000), 'R2 is away').toBe(true);
  await expect(async () => {
    const refresh = main(page).getByRole('button', { name: 'Refresh', exact: true }).first();
    if (await refresh.isEnabled()) await refresh.click();
    await expect(row(page)).toContainText('Offline', { timeout: 8000 });
  }).toPass({ timeout: 180_000 });
  await row(page).getByRole('button', { name: 'Remove' }).click();
  await ask.getByRole('button', { name: 'Remove Beacon' }).click();
  await expect(
    page.locator('.toast-msg').filter({ hasText: `Dropped ${name} from the Gateway beacon list` })
  ).toBeVisible({
    timeout: 60_000
  });
  await expect(page.locator('form.asi')).toHaveCount(0);
  proofBoth('BCN-12', 'an offline access point can be dropped from the list without a sign-in');

  await expect(row(page)).toHaveCount(0);
  await main(page).getByRole('button', { name: 'Refresh', exact: true }).first().click();
  await expect(row(page)).toHaveCount(0);
  plugCable(GW, port);
  expect(await waitFor(() => reachable(AP), 120_000), 'R2 is back on the cable').toBe(true);
  await page.reload();
  await openList(page);
  await main(page).getByRole('button', { name: 'Refresh', exact: true }).first().click();
  await page.waitForTimeout(20_000); // two looks of the Gateway at the network
  await expect(row(page), 'back online it is still not in the list').toHaveCount(0);
  expect(entry()).toBeUndefined();
  proofBoth('BCN-12', 'the entry is gone from the Gateway and stays gone after Refresh and a reload');

  const own = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  try {
    await signIn(own, AP);
    await openRoute(own, 'beacons');
    const banner = own.locator('.notice[role=alert]').filter({ hasText: 'Removed from the mesh:' });
    await expect(banner).toBeVisible({ timeout: 60_000 });
    await expect(banner).toContainText(GW);
    const leave = banner.getByRole('button', { name: 'Leave mesh' });
    await expect(leave).toBeVisible();
    proofBoth(
      'BCN-12',
      "back online, the access point's own page says that the Gateway removed it and offers Leave mesh"
    );

    if (adopted) expect(filesWithKey().length, 'the password is there before').toBeGreaterThan(0);
    await leave.click();
    const sure = own.getByRole('dialog', { name: 'Leave the mesh?' });
    await expect(sure.getByRole('checkbox', { name: /^Erase this network/ })).toBeChecked();
    await expect(sure.getByRole('button', { name: 'Leave mesh' }), 'a new password is asked for').toBeDisabled();
    await sure.locator('#erase-new-pw').fill(NEW_PW);
    await sure.getByRole('button', { name: 'Leave mesh' }).click();
    await expect(own.locator('.toast-msg').filter({ hasText: 'This router left the mesh' })).toBeVisible({
      timeout: 180_000
    });
    expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
    if (adopted) expect(await waitFor(() => filesWithKey().length === 0, 120_000, 5000), 'password erased').toBe(true);
    else expect(runningAps(AP), 'a Monitored AP keeps its own Wi-Fi').not.toBe('');
    proofBoth('BCN-12', 'Leave mesh works there: standalone, its Wi-Fi password of the network erased when chosen');
  } finally {
    await own.context().close();
  }
});

test('@mutate @risky @bcngone BCN-13 the access point lost its Flux settings while it is in the list', async ({
  page
}) => {
  needMode('adopt');
  test.setTimeout(1_200_000);
  const name = apName();
  await signIn(page, GW);
  await openList(page);
  await expect(row(page)).toContainText('Online', { timeout: 60_000 });
  const wifi = () => sh(AP, 'md5sum < /etc/config/wireless');
  const wifi0 = wifi();
  // What the Gateway sees after a reset: same name, address and MAC, no role and no pairing key.
  forgetMesh(AP);
  const sent: string[] = [];
  page.on('request', (r) => {
    const body = r.postData() ?? '';
    if (body.includes('flux.ap') && body.includes(AP) && /"login"|"set"/.test(body)) sent.push('write');
  });
  expect(await waitFor(() => (entry()?.paired ?? 'gone') !== 'yes', 60_000, 5000), 'not a member any more').toBe(true);
  await main(page).getByRole('button', { name: 'Refresh', exact: true }).first().click();
  await expect(main(page).locator('tr').filter({ hasText: AP }).getByText('In sync', { exact: true })).toHaveCount(0, {
    timeout: 60_000
  });
  await expect(main(page).locator('tr').filter({ hasText: AP }).getByRole('button', { name: 'Sync now' })).toHaveCount(
    0
  );
  await openRoute(page, 'mesh-wi-fi');
  await openRoute(page, 'beacons');
  expect(sent, 'no password and no setting is sent to it').toEqual([]);
  expect(wifi()).toBe(wifi0);
  proofBoth(
    'BCN-13',
    'after a reset the same router at the same address is no longer accepted by its name: not paired, no settings sent'
  );

  const card = page.locator('.ra-card');
  const add = card.getByRole('button', { name: `Add ${name}`, exact: true });
  await expect(async () => {
    const again = card.locator('.ra-refresh');
    if (await again.isEnabled()) await again.click();
    await expect(add).toBeVisible({ timeout: 20_000 });
  }).toPass({ timeout: 180_000 });
  proofBoth('BCN-13', 'it appears under Ready to add again');

  await add.click();
  await card.getByRole('button', { name: 'Adopted AP', exact: true }).click();
  await card.getByRole('button', { name: 'Add', exact: true }).click();
  expect(await waitFor(() => trySh(AP, 'uci -q get flux.mesh.mode') === 'adopt', 180_000, 4000), 'joined').toBe(true);
  expect(await waitFor(() => entry()?.paired === 'yes', 120_000, 5000), 'paired').toBe(true);
  expect(nodes().filter((n) => n.ip === AP).length, 'once in the list').toBe(1);
  await openList(page);
  await expect(row(page)).toHaveCount(1);
  await expect(row(page)).toContainText('In sync', { timeout: 120_000 });
  await expect(card.getByRole('button', { name: `Add ${name}`, exact: true })).toHaveCount(0);
  proofBoth('BCN-13', 'added again it is paired and in sync, and in the list once');
});
