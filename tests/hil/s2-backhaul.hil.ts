// BH1 Wi-Fi & Mesh > Mesh Wi-Fi > Wireless Backhaul on the Gateway (R1) with its Adopted AP (R2):
//  Set up in the UI (Flux switches R2's cable port off for a moment and must keep the link), then the cable port
//  goes down for 90 s: R2 stays reachable and online over Wi-Fi, both routers keep their internet, nothing loops
//  when the cable is back. Remove is refused without the cable. Removing puts both routers back as they were.
//  A safety timer on R2 brings the port back whatever happens. R1 is the only possible parent here; choosing
//  between parents and 2.4 GHz as the last resort are covered in the virtual lab (AUDIT/CHANGELOG_AUDIT.md, U-BH).
import { test, expect, type Page } from '@playwright/test';
import { sh, trySh, uciChanges, waitFor, ubus, GW, AP } from './lib/router';
import { proofBoth } from './lib/proof';
import { signIn, openRoute, useGatewayPassword } from './lib/ui';

interface Status {
  cable: boolean;
  children: number;
  link: { phase: string; band: string; connected: boolean; signal: number | null } | null;
}
const CONFIGS = ['wireless', 'network', 'flux'];
const exported = (ip: string) => Object.fromEntries(CONFIGS.map((c) => [c, sh(ip, `uci export ${c}`)]));
const status = (ip: string) => ubus<Status>(ip, 'flux.backhaul', 'status');
const online = (ip: string) => trySh(ip, 'ping -c1 -W2 1.1.1.1 >/dev/null && echo ok') === 'ok';
/** Wired bridge ports with a cable in them. */
const cabled = (ip: string) =>
  sh(
    ip,
    `for p in /sys/class/net/br-lan/brif/*; do p=\${p##*/}; [ -e /sys/class/net/$p/phy80211 ] || { [ "$(cat /sys/class/net/$p/carrier 2>/dev/null)" = 1 ] && echo $p; }; done; true`
  )
    .split('\n')
    .filter(Boolean);

const before: Record<string, Record<string, string>> = {};
test.beforeAll(() => {
  for (const ip of [GW, AP]) {
    expect(uciChanges(ip), `${ip} starts clean`).toBe('');
    before[ip] = exported(ip);
  }
});
test.afterAll(async () => {
  for (const ip of [AP, GW]) {
    await waitFor(() => trySh(ip, 'echo ok') === 'ok', 120_000);
    const now = exported(ip);
    const changed = CONFIGS.filter((c) => now[c] !== before[ip]![c]);
    if (!changed.length) continue;
    console.log(`BH1 afterAll: restoring ${changed.join(', ')} on ${ip}`);
    for (const c of changed) sh(ip, `uci import ${c} <<'EOF'\n${before[ip]![c]}\nEOF\nuci commit ${c}`);
    // Not `reload_config`: it compares with the state before the setup (rpcd's apply does not update that).
    for (const c of changed) sh(ip, `ubus call service event '{"type":"config.change","data":{"package":"${c}"}}'`);
  }
});

async function openCard(page: Page) {
  await openRoute(page, 'mesh-wi-fi');
  const row = page.locator('.bh-row', { hasNotText: 'Monitored AP' }).first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  return row;
}

test('@mutate @bh1 BH1 Wireless Backhaul: set up, 90 s without the cable, remove', async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, GW);
  await openRoute(page, 'devices');
  await page
    .locator('.main')
    .getByRole('button', { name: /^Sign in to / })
    .first()
    .click();
  expect(await useGatewayPassword(page), 'sign-in window shown').toBe(true);

  let row = await openCard(page);
  await expect(row).toContainText('Network cable only');
  await row.getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Set up' }).click();
  await expect(row).toContainText('is ready', { timeout: 240_000 });
  expect(uciChanges(AP)).toBe('');
  const s = status(AP);
  console.log('BH1 link', JSON.stringify(s.link));
  expect(s.link).toMatchObject({ phase: 'linked', band: '5', connected: true });
  expect(status(GW).children).toBe(1);
  proofBoth('BH1', 'set up in the page: linked on 5 GHz, one child at the Gateway');

  // Without the cable. The timer on R2 brings the port back on its own.
  const [port, ...more] = cabled(AP);
  expect(port, 'R2 has one cable in its LAN').toMatch(/^[\w.-]+$/);
  expect(more, 'only the cable to the Gateway').toEqual([]);
  sh(
    AP,
    `( sleep 1; ip link set dev ${port} down; sleep 90; ip link set dev ${port} up ) </dev/null >/dev/null 2>&1 &`
  );
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 5000));
  await waitFor(() => trySh(AP, 'echo ok', 5000) === 'ok', 60_000);
  console.log(`BH1 reachable over Wi-Fi after ${Math.round((Date.now() - t0) / 1000)} s`);
  expect(cabled(AP), 'the cable port is really off').toEqual([]);
  expect(status(AP).cable).toBe(false);
  expect(online(AP), 'R2 internet over the link').toBe(true);
  expect(online(GW), 'R1 internet').toBe(true);
  row = await openCard(page);
  await page.locator('.bh-panel').getByRole('button', { name: 'Refresh' }).click(); // the card may still show the cable
  await expect(row).not.toContainText('On the cable', { timeout: 30_000 });
  await expect(row).toContainText('5 GHz link to');
  const way = () =>
    ubus<{ nodes: { ip: string; backhaul: string }[] }>(GW, 'flux.mesh', 'nodes').nodes.find((n) => n.ip === AP)
      ?.backhaul;
  // It tells the Gateway with its next sign of life; the port stays off for 90 s.
  await waitFor(() => way() === 'wireless', 40_000, 2000);
  expect(way(), 'the router list says how it is connected').toBe('wireless');
  proofBoth('BH1', '90 s without the cable: reachable and online, shown as wireless');
  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('connected over Wi-Fi only')).toBeVisible();
  proofBoth('BH1', 'Remove is refused without the cable');

  // The cable is back: it carries the traffic again, and there is no loop.
  await waitFor(() => trySh(AP, 'echo ok', 5000) === 'ok' && status(AP).cable, 180_000);
  const loss = sh(GW, `ping -c 15 -q ${AP} | grep -o '[0-9]*% packet loss'`);
  expect(loss).toBe('0% packet loss');
  proofBoth('BH1', 'the cable is back: no packet lost');

  row = await openCard(page);
  await expect(row).toContainText('is ready', { timeout: 60_000 });
  await row.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(row).toContainText('Network cable only', { timeout: 120_000 });
  // It comes by itself, once the Gateway no longer counts the access point (HW-140).
  await page.locator('.bh-panel').getByRole('button', { name: 'Turn off' }).click({ timeout: 90_000 });
  await page.getByRole('dialog').getByRole('button', { name: 'Turn off' }).click();
  await expect(page.locator('.bh-panel').getByRole('button', { name: 'Turn off' })).toBeHidden({ timeout: 120_000 });
  for (const ip of [AP, GW]) {
    expect(uciChanges(ip)).toBe('');
    expect(exported(ip), `${ip} as before`).toEqual(before[ip]);
    expect(trySh(ip, `pgrep -f 'flux/[b]ackhaul.uc'; true`), `${ip} service stopped`).toBe('');
  }
  proofBoth('BH1', 'removed and turned off: settings as before, service stopped');
});
