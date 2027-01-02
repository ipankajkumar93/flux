// ER: "Erase this network's passwords" when R2 leaves (S-13). Every key and password R1 has is searched in every
// file of R2, on flash and in RAM; the values themselves are never printed.
// ER1 adopted R2, Remove from the Gateway | ER2 joined with the Gateway's admin password: R2 gets a new one |
// ER3 leave from R2's own Beacons page, with the settings from before | ER4 Monitored R2 keeps its own Wi-Fi.
// Needs R1 = Gateway; ER1 and ER3 need R2 = Adopted AP, ER2 a standalone R2, ER4 a Monitored R2.
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, shIn, trySh, uciGet, uciChanges, waitFor, ubus } from './lib/router';
import { signIn, openRoute, toasts, useGatewayPassword } from './lib/ui';
import { LAB_PW, clearPasswords, gatewayCodesWithPassword, joinOnAp, loginOk, setGatewayPassword } from './lib/join';
import { proofAs } from './lib/proofAs';

const NEW_PW = 'HilOwn-4xT8vK2n!';
type Section = Record<string, string>;
const wifi = (ip: string) =>
  Object.values(ubus<{ values: Record<string, Section> }>(ip, 'uci', 'get', { config: 'wireless' }).values);

/** The passwords of R1's own networks (not of the Wi-Fi it gets its internet from). */
const gatewayKeys = () => [
  ...new Set(
    wifi(GW)
      .filter((s) => s['.type'] === 'wifi-iface' && s.mode === 'ap' && s.key)
      .map((s) => s.key!)
  )
];

/** Files on R2 that contain one of `secrets`. */
function filesWith(secrets: string[]): string[] {
  const cmd =
    'cat > /tmp/.hil-secrets; grep -rlF -f /tmp/.hil-secrets /etc /tmp /var /root /overlay/upper /www /usr/libexec 2>/dev/null | grep -v hil-secrets | sort -u; rm -f /tmp/.hil-secrets';
  return shIn(AP, cmd, secrets.join('\n') + '\n')
    .split('\n')
    .filter(Boolean);
}
const mainSsids = (ip: string) =>
  wifi(ip)
    .filter((s) => s['.type'] === 'wifi-iface' && s.mode === 'ap' && s.network === 'lan')
    .map((s) => s.ssid);
const listed = () =>
  ubus<{ nodes: { ip: string; role: string }[] }>(GW, 'flux.mesh', 'nodes', { refresh: true }).nodes.some(
    (n) => n.ip === AP && n.role === 'agent'
  );

async function removeDialog(page: Page, pw = '') {
  // A fresh sign-in: Flux keeps the Gateway password in memory only, so a reloaded page no longer has it for the button below.
  await page.goto(`http://${GW}/flux/`);
  await page.evaluate(() => sessionStorage.clear());
  await signIn(page, GW, '', pw);
  await openRoute(page, 'beacons');
  const row = page.locator('.main tr').filter({ hasText: AP });
  await expect(row).toBeVisible({ timeout: 90_000 });
  await row.getByRole('button', { name: 'Manage' }).click();
  expect(await useGatewayPassword(page), 'sign-in form shown').toBe(true);
  await expect(page.locator('.main').getByRole('button', { name: 'Reboot' }).first()).toBeEnabled({ timeout: 30_000 });
  await page.locator('.main').getByRole('button', { name: 'Remove', exact: true }).first().click();
  const dlg = page.getByRole('dialog', { name: /Remove/ });
  await expect(dlg.getByRole('checkbox', { name: /Erase this network/ }), 'offered and ticked').toBeChecked();
  return dlg;
}

async function expectGone(secrets: string[]) {
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.role') === 'standalone', 90_000, 3000), 'R2 left').toBe(true);
  // OpenWrt keeps the Wi-Fi configuration from before in RAM (hostapd-*.conf.prev); it goes once the Wi-Fi restarted.
  let files: string[] = [];
  await waitFor(() => (files = filesWith(secrets)).length === 0, 90_000, 5000);
  console.log(`files on R2 with a password of R1: ${files.join(' ') || 'none'}`);
  expect(files).toEqual([]);
  expect(uciChanges(AP)).toBe('');
  expect(sh(AP, 'ping -c2 -W3 1.0.0.1 >/dev/null && echo ok || echo no'), 'R2 still works as a wired router').toBe(
    'ok'
  );
  expect(await waitFor(() => !listed(), 60_000, 5000), 'R1 no longer lists it').toBe(true);
}

test('@mutate @er1 ER1 Remove an Adopted AP from the Gateway: its Wi-Fi password is in no file of R2 any more', async ({
  page
}) => {
  test.setTimeout(420_000);
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  const keys = gatewayKeys();
  expect(keys.length, 'R1 has a Wi-Fi password').toBeGreaterThan(0);
  console.log(`before: ${filesWith(keys).join(' ')}`);
  expect(filesWith(keys).length, 'the search finds it before').toBeGreaterThan(1);
  const gw0 = sh(GW, 'md5sum /etc/config/wireless /etc/config/network /etc/config/dhcp /etc/config/firewall');
  const dlg = await removeDialog(page);
  await dlg.getByRole('button', { name: 'Remove Beacon' }).click();
  await expect(page.locator('.toast').filter({ hasText: /were erased from it/ })).toBeVisible({ timeout: 180_000 });
  console.log('ER1 toast:', (await toasts(page)).join(' | '));
  await expectGone(keys);
  proofAs(
    'ER1',
    "no file on the access point holds the Gateway's Wi-Fi password, on flash or in memory",
    'Gateway',
    'Adopted AP'
  );
  proofAs('ER1', 'it still works as a wired router', 'Gateway', 'Adopted AP');
  expect(mainSsids(AP), 'no main Wi-Fi left on R2').toEqual([]);
  proofAs('ER1', 'it is standalone, its main Wi-Fi is off, nothing is staged', 'Gateway', 'Adopted AP');
  expect(
    sh(GW, 'md5sum /etc/config/wireless /etc/config/network /etc/config/dhcp /etc/config/firewall'),
    'R1 untouched'
  ).toBe(gw0);
  proofAs('ER1', "the Gateway's settings are unchanged", 'Gateway', 'Adopted AP');
});

test('@mutate @er2 ER2 R2 joined with the Gateway password: Remove gives it a new one, the old one no longer opens it', async ({
  page
}) => {
  test.setTimeout(900_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  try {
    await setGatewayPassword(page, LAB_PW);
    const { code, key } = await gatewayCodesWithPassword(page, LAB_PW);
    const ap = await joinOnAp(page, code, key);
    const join = ap.getByRole('dialog');
    await expect(join).toContainText('Choose how this router should join', { timeout: 60_000 });
    await join.getByRole('button', { name: 'Adopt', exact: true }).click();
    await join.getByRole('button', { name: /^(Add to Mesh|Continue with existing)$/ }).click({ timeout: 30_000 });
    expect(await waitFor(() => uciGet(AP, 'flux.mesh.mode') === 'adopt' && uciChanges(AP) === '', 180_000, 3000)).toBe(
      true
    );
    expect(await waitFor(() => loginOk(AP, LAB_PW), 60_000), 'R2 took the Gateway password').toBe(true);
    await ap.close();
    await page.waitForTimeout(25_000);

    const keys = gatewayKeys();
    const dlg = await removeDialog(page, LAB_PW);
    await expect(dlg).toContainText('It uses the Gateway’s admin password now');
    const go = dlg.getByRole('button', { name: 'Remove Beacon' });
    await expect(go, 'a new password is required').toBeDisabled();
    await dlg.locator('#erase-new-pw').fill(LAB_PW);
    await expect(go, 'the same password is refused').toBeDisabled();
    proofAs(
      'ER2',
      "an access point with the Gateway's password: a new one is required and the same is refused",
      'Gateway',
      'Adopted AP'
    );
    await dlg.locator('#erase-new-pw').fill(NEW_PW);
    await go.click();
    await expect(
      page.locator('.toast').filter({ hasText: /were erased from it.*admin password is the new one/ })
    ).toBeVisible({ timeout: 180_000 });
    expect(loginOk(AP, LAB_PW), 'the Gateway password no longer opens R2').toBe(false);
    expect(loginOk(AP, NEW_PW), 'the new one does').toBe(true);
    proofAs('ER2', 'afterwards the old password does not open it, the new one does', 'Gateway', 'Adopted AP');
    expect(loginOk(GW, LAB_PW), 'R1 keeps its password').toBe(true);
    proofAs('ER2', 'the Gateway keeps its own password', 'Gateway', 'Adopted AP');
    await expectGone([...keys, LAB_PW]);
  } finally {
    clearPasswords();
  }
  for (const ip of [GW, AP]) expect(loginOk(ip, ''), `${ip}: blank root login works again`).toBe(true);
});

test('@mutate @er3 ER3 Leave from R2 itself with the settings from before: they are back, without a password of R1', async ({
  page
}) => {
  test.setTimeout(420_000);
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  const keys = gatewayKeys();
  const own = trySh(AP, 'uci -q -c /etc/flux/pre-adopt show network.lan | sort') ?? '';
  await signIn(page, AP);
  await openRoute(page, 'beacons');
  await page
    .locator('.main')
    .getByRole('button', { name: /^Leave/ })
    .first()
    .click();
  const dlg = page.getByRole('dialog', { name: 'Leave the network?' });
  await expect(dlg.getByRole('checkbox', { name: /Erase this network/ })).toBeChecked();
  await dlg.getByRole('checkbox', { name: /pre-Adopt backup/ }).check({ force: true });
  await expect(dlg).toContainText('Its own Wi-Fi from before the mesh comes back');
  await dlg.getByRole('button', { name: 'Leave network' }).click();
  await expect(page.locator('.toast').filter({ hasText: /erased|did not answer/ })).toBeVisible({ timeout: 180_000 });
  console.log('ER3 toast:', (await toasts(page)).join(' | '));
  await expectGone(keys);
  proofAs('ER3', 'no file holds a password of the Gateway', 'Gateway', 'Adopted AP');
  expect(sh(AP, 'uci -q show network.lan | sort')).toBe(own);
  proofAs('ER3', 'leaving from the access point itself brings its earlier network back', 'Gateway', 'Adopted AP');
});

test('@mutate @er4 ER4 Remove a Monitored AP: its own settings stay, no copies of other routers', async ({ page }) => {
  test.setTimeout(420_000);
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('monitor');
  const own = sh(AP, 'cd /etc/config; md5sum network dhcp firewall wireless');
  sh(AP, 'mkdir -p /etc/flux/snapshots/peers; echo x > /etc/flux/snapshots/peers/hil-test.json');
  const dlg = await removeDialog(page);
  await expect(dlg).toContainText('Its own Wi-Fi stays as it is');
  await dlg.getByRole('button', { name: 'Remove Beacon' }).click();
  await expect(page.locator('.toast').filter({ hasText: /were erased from it/ })).toBeVisible({ timeout: 180_000 });
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.role') === 'standalone', 60_000, 3000)).toBe(true);
  expect(sh(AP, 'cd /etc/config; md5sum network dhcp firewall wireless'), 'its own settings are untouched').toBe(own);
  proofAs('ER4', 'a Monitored AP keeps its own network, dhcp, firewall and wireless settings', 'Gateway', 'Adopted AP');
  expect(sh(AP, 'ls /etc/flux/snapshots/peers 2>/dev/null | wc -l').trim()).toBe('0');
  proofAs('ER4', 'saved copies of other routers are gone from it', 'Gateway', 'Adopted AP');
});
