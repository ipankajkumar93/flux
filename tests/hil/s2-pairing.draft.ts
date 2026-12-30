// Pairing keys (U-PAIR) on R1 = Gateway and R2 = Adopted AP. Keys are never printed.
//   @pk0  R2 still runs a Flux without pairing: shown as Not paired, gets no Wi-Fi settings
//   @pk1  R2 joined before pairing existed: Not paired until the person signs in to it once
//   @pk2  paired in both directions, also after rpcd restarts; the status light follows a signed answer
//   @pk3  Remove withdraws the key: with it R2 is told "removed", with a new join id it is a stranger (Not paired)
//   @pk4  added again from the Gateway: paired at once (needs a standalone R2, so run it after @pk3)
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, uciGet, uciChanges, ubus, waitFor } from './lib/router';
import { signIn, openRoute, useGatewayPassword } from './lib/ui';
import { proofAs } from './lib/proofAs';

const paired = (): string => {
  const { nodes } = ubus<{ nodes: { ip: string; paired?: string }[] }>(GW, 'flux.mesh', 'nodes', {});
  return nodes.find((n) => n.ip === AP)?.paired ?? 'not listed';
};
const gatewayState = () => ubus<{ state: string }>(AP, 'flux.mesh', 'check_gateway').state;
const wifi = (ip: string) => sh(ip, 'md5sum < /etc/config/wireless').trim();
const row = (page: Page) => page.locator('.main tr').filter({ hasText: AP });
const mode = (ip: string, file: string) => sh(ip, `ls -l ${file} | cut -c1-10`).trim();
const forget = () => {
  sh(AP, 'rm -f /etc/flux/mesh-key');
  sh(GW, 'rm -f /etc/flux/mesh-keys.json /tmp/flux-mesh-peers.json');
};

test.beforeAll(() => {
  expect(uciGet(GW, 'flux.mesh.role')).toBe('controller');
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
});

async function syncRefused(page: Page) {
  const before = wifi(AP);
  await openRoute(page, 'mesh-wi-fi');
  await openRoute(page, 'beacons');
  await expect(row(page).getByText('Not paired', { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(row(page).getByText('In sync', { exact: true })).toHaveCount(0);
  await expect(row(page).getByRole('button', { name: 'Sync now' })).toHaveCount(0);
  expect(wifi(AP), 'its Wi-Fi settings are untouched').toBe(before);
}

test('@pk0 PK0 An access point with an older Flux is shown as Not paired', async ({ page }) => {
  test.setTimeout(240_000);
  expect(paired()).toBe('old');
  await signIn(page, GW);
  await syncRefused(page);
  await expect(row(page).getByText('Not paired', { exact: true })).toHaveAttribute('title', /update Flux/);
  proofAs(
    'PK0',
    'an access point with a Flux from before pairing is listed as Not paired with the hint to update',
    'Gateway',
    'Adopted AP'
  );
  proofAs('PK0', 'its wireless settings are untouched', 'Gateway', 'Adopted AP');
});

test('@mutate @pk1 PK1 An access point from before pairing: one sign-in pairs it', async ({ page }) => {
  test.setTimeout(300_000);
  forget();
  expect(paired()).toBe('no');
  await signIn(page, GW);
  await syncRefused(page);
  await page
    .locator('.main')
    .getByRole('button', { name: /^Sign in/ })
    .first()
    .click();
  const form = page.locator('form.asi');
  await expect(form).toContainText('has not proved that it belongs to your network');
  expect(paired(), 'opening the window changes nothing').toBe('no');
  proofAs('PK1', 'before the sign-in it is Not paired and gets no sync', 'Gateway', 'Adopted AP');
  await form.locator('.asi-go').click();
  await expect(form).toHaveCount(0, { timeout: 40_000 });
  await expect(row(page).getByText('Not paired', { exact: true })).toHaveCount(0, { timeout: 60_000 });
  expect(paired()).toBe('yes');
  expect(mode(GW, '/etc/flux/mesh-keys.json')).toBe('-rw-------');
  expect(mode(AP, '/etc/flux/mesh-key')).toBe('-rw-------');
  expect(
    sh(GW, 'jsonfilter -i /etc/flux/mesh-keys.json -e "@[*].key"').includes(
      sh(AP, 'jsonfilter -i /etc/flux/mesh-key -e @.key').trim()
    ),
    'the same key on both'
  ).toBe(true);
  proofAs(
    'PK1',
    'one sign-in pairs it: both routers hold the key, files readable by root only',
    'Gateway',
    'Adopted AP'
  );
  const key = sh(AP, 'jsonfilter -i /etc/flux/mesh-key -e @.key').trim();
  expect(key.length).toBe(64);
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(stored.includes(key), 'the browser does not have the key').toBe(false);
  proofAs('PK1', 'the key never reaches the browser', 'Gateway', 'Adopted AP');
});

test('@mutate @pk2 PK2 Both sides prove themselves, also after a restart of their services; the light follows', async () => {
  test.setTimeout(300_000);
  expect(paired()).toBe('yes');
  expect(gatewayState()).toBe('member');
  for (const ip of [GW, AP]) sh(ip, 'rm -f /tmp/flux-mesh-peers.json; /etc/init.d/rpcd restart');
  expect(await waitFor(() => paired() === 'yes', 40_000), 'paired again without doing anything').toBe(true);
  proofAs(
    'PK2',
    'the Gateway accepts the access point only with the right proof, also after both services restarted',
    'Gateway',
    'Adopted AP'
  );
  expect(gatewayState()).toBe('member');

  const flux = sh(GW, 'cat /etc/config/flux | md5sum').trim();
  const lights = () => sh(AP, 'jsonfilter -i /tmp/flux-netled.json -e @.shows').trim();
  sh(GW, 'cp /etc/config/flux /tmp/hil-flux');
  try {
    expect(await waitFor(() => lights() === 'colour', 60_000), 'R2 shows the light').toBe(true);
    sh(GW, 'uci set flux.netled=netled; uci set flux.netled.enabled=0; uci commit flux');
    expect(await waitFor(() => lights() === 'off', 90_000), 'a signed "off" is followed').toBe(true);
    // Without its key R1 is just some router at that address: R2 keeps what it had.
    sh(GW, 'mv /etc/flux/mesh-keys.json /tmp/hil-keys; uci set flux.netled.enabled=1; uci commit flux');
    await new Promise((r) => setTimeout(r, 70_000));
    expect(lights(), 'an unsigned "on" is ignored').toBe('off');
    expect(gatewayState()).toBe('unproven');
    proofAs('PK2', 'the access point accepts the Gateway only with the right proof', 'Gateway', 'Adopted AP');
  } finally {
    sh(
      GW,
      '[ -e /tmp/hil-keys ] && mv /tmp/hil-keys /etc/flux/mesh-keys.json; cp /tmp/hil-flux /etc/config/flux; rm -f /tmp/hil-flux; /etc/init.d/flux-netled restart 2>/dev/null; true'
    );
  }
  expect(sh(GW, 'cat /etc/config/flux | md5sum').trim(), 'R1 settings as before').toBe(flux);
  expect(await waitFor(() => lights() === 'colour', 90_000), 'on again with a signed answer').toBe(true);
  proofAs('PK2', 'the light follows a signed answer and ignores an unsigned one', 'Gateway', 'Adopted AP');
  expect(paired()).toBe('yes');
});

test('@mutate @pk3 PK3 Remove withdraws the key', async ({ page }) => {
  test.setTimeout(600_000);
  expect(paired()).toBe('yes');
  sh(AP, 'cp /etc/flux/mesh-key /tmp/hil-key; uci -q get flux.mesh.join_id > /tmp/hil-jid');
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  await row(page).getByRole('button', { name: 'Manage' }).click({ timeout: 90_000 });
  await useGatewayPassword(page);
  await expect(page.locator('.main').getByRole('button', { name: 'Reboot' }).first()).toBeEnabled({ timeout: 30_000 });
  await page.locator('.main').getByRole('button', { name: 'Remove', exact: true }).first().click();
  await page
    .getByRole('dialog', { name: /Remove/ })
    .getByRole('button', { name: 'Remove Beacon' })
    .click();
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.role') === 'standalone', 180_000, 3000), 'R2 left').toBe(true);
  await page.waitForTimeout(20_000);
  expect(sh(AP, '[ -e /etc/flux/mesh-key ] && echo there || echo gone').trim(), 'R2 deleted its key').toBe('gone');
  proofAs('PK3', 'Remove deletes the key on the access point', 'Gateway', 'Adopted AP');

  // R2 pretends it never left: first with everything it had, then with a new join id.
  sh(
    AP,
    'cp /etc/config/flux /tmp/hil-flux; cp /tmp/hil-key /etc/flux/mesh-key; uci set flux.mesh.role=agent; uci set flux.mesh.mode=adopt; uci set flux.mesh.mesh_id=flux; uci set flux.mesh.gateway_ip=' +
      GW +
      '; uci set flux.mesh.join_id=$(cat /tmp/hil-jid); uci commit flux'
  );
  try {
    expect(paired(), 'its old key').toBe('not listed');
    expect(gatewayState(), 'and it is told so').toBe('removed');
    proofAs('PK3', 'with the old key it is told that it was removed and is not listed', 'Gateway', 'Adopted AP');
    sh(AP, 'uci set flux.mesh.join_id=0123456789abcdef; uci commit flux');
    // It really left, so its address is free again; without a valid key it is a stranger: visible, never paired.
    expect(paired(), 'a new join id with the withdrawn key').toBe('no');
    expect(gatewayState(), 'R1 does not call it a member').not.toBe('member');
    proofAs('PK3', 'with a new join id it is a stranger, never a member', 'Gateway', 'Adopted AP');
  } finally {
    sh(AP, 'cp /tmp/hil-flux /etc/config/flux; rm -f /etc/flux/mesh-key /tmp/hil-flux /tmp/hil-key /tmp/hil-jid');
  }
});

test('@mutate @pk4 PK4 Added again from the Gateway it is paired at once', async ({ page }) => {
  test.setTimeout(420_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  await signIn(page, GW);
  await openRoute(page, 'overview');
  await openRoute(page, 'beacons');
  await page.locator('.ra-card').getByRole('button', { name: /^Add / }).first().click({ timeout: 90_000 });
  const main = page.locator('.main');
  await main.getByRole('button', { name: 'Adopted AP', exact: true }).click();
  await main.getByPlaceholder(/Root password/).fill('');
  await main.getByRole('button', { name: 'Add', exact: true }).last().click();
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.mode') === 'adopt', 180_000, 3000), 'R2 joined again').toBe(true);
  expect(await waitFor(() => paired() === 'yes', 120_000, 5000), 'paired without a further step').toBe(true);
  proofAs('PK4', 'added again it is paired without a further step', 'Gateway', 'Adopted AP');
  expect(gatewayState()).toBe('member');
  proofAs('PK4', 'the access point recognises its Gateway', 'Gateway', 'Adopted AP');
});
