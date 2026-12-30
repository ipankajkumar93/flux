// Wi-Fi & Mesh > Extend Wi-Fi, step by step, and what the router's uplink (wwan) really does.
import { expect, type Locator, type Page } from '@playwright/test';
import { sh, trySh } from './router';
import { openRoute, signIn } from './ui';

const main = (page: Page): Locator => page.locator('.main');
export const rollback = (page: Page): Locator => page.locator('[role="dialog"][aria-labelledby="ca-title"]');

export function networkRow(page: Page, ssid: string, band?: string): Locator {
  const rows = main(page)
    .locator('button.devrow2')
    .filter({ has: page.locator('b').getByText(ssid, { exact: true }) });
  return (band ? rows.filter({ has: page.locator('small', { hasText: new RegExp(`^${band.replace('.', '\\.')}`) }) }) : rows).first();
}

/** Scans until the network is in the list (one scan can miss a beacon). */
export async function findNetwork(page: Page, ip: string, ssid: string, band?: string): Promise<Locator> {
  await signIn(page, ip);
  await openRoute(page, 'extend-wi-fi');
  const row = networkRow(page, ssid, band);
  for (let i = 0; i < 4; i++) {
    await main(page)
      .getByRole('button', { name: /^(Scan|Rescan)$/ })
      .click({ timeout: 90_000 });
    await expect(main(page).getByRole('button', { name: 'Rescan', exact: true })).toBeEnabled({ timeout: 90_000 });
    if (await row.count()) break;
  }
  await expect(row, 'the network is listed').toBeVisible();
  return row;
}

/** Chooses the network, types the password and waits for the Keep window. Returns its text. */
export async function join(page: Page, row: Locator, key: string | null): Promise<string> {
  await row.click();
  if (key !== null) {
    await main(page).getByPlaceholder('Wi-Fi password').fill(key);
    await main(page).getByRole('button', { name: 'Connect', exact: true }).click();
  }
  await expect(rollback(page)).toBeVisible({ timeout: 120_000 });
  return (await rollback(page).innerText()).replace(/\s+/g, ' ');
}

export interface Uplink {
  up: boolean;
  l3_device?: string;
  'ipv4-address'?: { address: string }[];
  route?: { target: string; mask: number; nexthop: string }[];
}
export const wwan = (ip: string): Uplink =>
  JSON.parse(trySh(ip, 'ubus call network.interface.wwan status') ?? '{"up":false}') as Uplink;
export const wwanAddress = (ip: string): string => {
  const s = wwan(ip);
  return s.up ? (s['ipv4-address']?.[0]?.address ?? '') : '';
};
/** New connections that leave over this device only. */
export const onlineOver = (ip: string, dev: string): boolean =>
  sh(ip, `ping -c 2 -W 3 -I ${dev} 1.1.1.1 >/dev/null 2>&1 && echo ok || echo no`) === 'ok';
/** The section of the uplink's client and its device. */
export const uplinkSection = (ip: string): string =>
  sh(
    ip,
    `for s in $(uci show wireless | sed -n "s/^wireless\\.\\([^.]*\\)\\.mode='sta'$/\\1/p"); do [ "$(uci -q get wireless.$s.network)" = wwan ] && echo $s; done; true`
  ).split('\n')[0]!;
