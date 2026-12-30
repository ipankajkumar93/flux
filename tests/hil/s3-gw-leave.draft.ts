// S3-GW Gateway + Adopted AP, "the Gateway leaves": Mesh Wi-Fi > Leave Mesh on R1 while R2 is still
// adopted. The popup must name R2 as about to be orphaned; R1 must end standalone with its mesh roaming
// removed (802.11r/k/v options gone, usteer local) and every other setting untouched, and keep its
// internet. R2 must then say "Gateway left the mesh" and leave from that banner. Afterwards run S1a + S1d
// to make R1 the Gateway and re-adopt R2 again.
import { test, expect } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { proofAs } from './lib/proofAs';
import { signIn, openRoute } from './lib/ui';
import { uciFlat, diffFlat, printDiff } from './lib/diff';

const ROAMING =
  /^wireless\.[^.]+\.(ieee80211r|mobility_domain|ft_over_ds|ft_psk_generate_local|ieee80211k|ieee80211v|bss_transition)$/;
const online = (ip: string) =>
  (trySh(ip, 'ping -c2 -W3 1.1.1.1 >/dev/null && echo ok || echo no', 20_000) ?? '').trim() === 'ok';

test('@mutate @s3gw S3-GW Gateway leaves the mesh with an Adopted AP online: orphan warning, R1 standalone, R2 told and leaves', async ({
  page
}) => {
  test.setTimeout(900_000);
  expect(uciGet(GW, 'flux.mesh.role'), 'R1 is the Gateway').toBe('controller');
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is adopted').toBe('agent');
  expect(uciChanges(GW)).toBe('');
  const gw0 = uciFlat(GW);
  const apWifi0 = sh(AP, 'uci export wireless');
  const apName = uciGet(AP, 'system.@system[0].hostname');

  await signIn(page, GW);
  await openRoute(page, 'mesh-wi-fi');
  await page.locator('.main').getByRole('button', { name: 'Leave Mesh' }).click();
  const dlg = page.getByRole('dialog', { name: 'Leave the mesh?' });
  await expect(dlg, 'the popup names the Adopted AP that will be orphaned').toContainText(/1 Adopted AP still online/);
  console.log(`S3-GW popup: ${(await dlg.innerText()).replace(/\s+/g, ' ')}`);
  expect(apName, 'R2 has a name').not.toBe('');
  if (apName) await expect(dlg).toContainText(apName);
  proofAs('S3-GW', 'the warning names the access point that stays behind', 'Gateway', 'Adopted AP');
  await dlg.getByRole('button', { name: 'Leave anyway' }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /Left the mesh/ })
      .first()
  ).toBeVisible({ timeout: 120_000 });

  // R1 backend: standalone, mesh state cleared, roaming removed, nothing else changed, internet back.
  expect(await waitFor(() => uciGet(GW, 'flux.mesh.role') === 'standalone', 60_000, 3000), 'R1 standalone').toBe(true);
  for (const k of ['mode', 'joined_at']) expect(uciGet(GW, `flux.mesh.${k}`), `flux.mesh.${k} cleared`).toBe('');
  expect(JSON.parse(sh(GW, 'ubus call flux.mesh status')).role).toBe('standalone');
  expect(uciChanges(GW)).toBe('');
  const d = diffFlat(gw0, uciFlat(GW));
  printDiff('R1 after Gateway leave', d);
  const allowed = (k: string) => k.startsWith('flux.mesh.') || k.startsWith('usteer.') || ROAMING.test(k);
  const other = [...d.added, ...d.removed, ...d.changed].map((x) => x.split(/[=:]/)[0]!).filter((k) => !allowed(k));
  expect(other, 'only mesh state, usteer and roaming options change on R1').toEqual([]);
  expect(
    sh(
      GW,
      "uci show wireless | grep -cE '\\.(ieee80211r|mobility_domain|ieee80211k|ieee80211v|bss_transition)=' || true"
    ).trim(),
    'no 802.11r/k/v left'
  ).toBe('0');
  proofAs('S3-GW', 'the Gateway is standalone, only mesh and roaming settings changed', 'Gateway', 'Adopted AP');
  if (trySh(GW, 'test -x /etc/init.d/usteer && echo y')?.trim() === 'y')
    expect(trySh(GW, 'uci -q get usteer.@usteer[0].local_mode')?.trim()).toBe('1');
  expect(await waitFor(() => online(GW), 180_000, 10_000), 'R1 internet back after the Wi-Fi reload').toBe(true);
  proofAs('S3-GW', 'the internet of the Gateway is back', 'Gateway', 'Adopted AP');
  console.log(`S3-GW R1 SSIDs on air: ${sh(GW, "iwinfo | grep ESSID | tr -s ' '").replace(/\n/g, ' | ')}`);

  // R2 backend: still an agent serving its Wi-Fi unchanged; it reports the Gateway left.
  expect(sh(AP, 'uci export wireless'), 'R2 Wi-Fi untouched by the Gateway leaving').toBe(apWifi0);
  expect(
    await waitFor(
      () => /gateway_left|removed/.test(trySh(AP, 'ubus call flux.mesh check_gateway', 30_000) ?? ''),
      120_000,
      10_000
    ),
    'R2 sees the Gateway left'
  ).toBe(true);
  console.log(`S3-GW R2 check_gateway: ${trySh(AP, 'ubus call flux.mesh check_gateway')?.replace(/\s+/g, ' ')}`);
  proofAs(
    'S3-GW',
    'the Wi-Fi of the access point is not changed and it learns that the Gateway left',
    'Gateway',
    'Adopted AP'
  );
});

test('@mutate @s3gw S3-GW-AP After the Gateway left: R2 (Wi-Fi & Mesh) says so and leaves from the banner', async ({
  page: p2
}) => {
  test.setTimeout(600_000);
  expect(uciGet(GW, 'flux.mesh.role'), 'R1 left (run S3-GW first)').toBe('standalone');
  expect(uciGet(AP, 'flux.mesh.role')).toBe('agent');
  await signIn(p2, AP);
  await openRoute(p2, 'main-wi-fi'); // the banner is on Wi-Fi & Mesh and Beacons
  const banner = p2.locator('.notice[role=alert]').filter({ hasText: /Gateway left the mesh|Removed from the mesh/ });
  await expect(banner).toBeVisible({ timeout: 60_000 });
  proofAs('S3-GW-AP', 'the page says that the Gateway left the mesh', 'Gateway', 'Adopted AP');
  await banner.getByRole('button', { name: 'Leave mesh' }).click();
  await p2.getByRole('dialog').getByRole('button', { name: 'Leave mesh' }).click();
  await expect(p2.locator('.toast').filter({ hasText: 'This router left the mesh' }).first()).toBeVisible({
    timeout: 120_000
  });
  expect(await waitFor(() => uciGet(AP, 'flux.mesh.role') === 'standalone', 60_000, 3000), 'R2 standalone').toBe(true);
  expect(uciChanges(AP)).toBe('');
  proofAs('S3-GW-AP', 'Leave mesh makes it standalone, nothing left staged', 'Gateway', 'Adopted AP');
  expect(sh(AP, 'ip route show default'), 'R2 still a Wired AP behind R1').toContain(`via ${GW}`);
  expect(await waitFor(() => online(AP), 120_000, 10_000), 'R2 internet').toBe(true);
  proofAs('S3-GW-AP', 'it keeps its internet through the main router', 'Gateway', 'Adopted AP');
});
