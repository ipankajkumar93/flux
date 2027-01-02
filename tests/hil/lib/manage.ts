// The Manage window of the Gateway's Beacons page (Beacons > Manage) for the lab's access point R2.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signInToAp } from './apSignIn';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  restoreConfigs,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './router';
import { openRoute, signIn } from './ui';

const LABEL = {
  overview: 'Overview',
  clients: 'Clients',
  'wi-fi': /^(Wi-Fi|Radio Tuning)$/,
  'lan-wan': 'LAN & WAN',
  firewall: 'Firewall',
  vpn: 'VPN',
  software: 'Software',
  admin: 'Admin',
  'logs-clock': 'Logs & Clock'
} as const;
export type ManageTab = keyof typeof LABEL;

export const main = (page: Page): Locator => page.locator('.main');
export const apMode = (): string => uciGet(AP, 'flux.mesh.mode');
export const apName = (): string => uciGet(AP, 'system.@system[0].hostname');

/** Skips the test when R2 is in the other mode: the runner may drive this file in both. */
export function needMode(mode: 'adopt' | 'monitor'): void {
  test.skip(apMode() !== mode, `R2 must be ${mode === 'adopt' ? 'an Adopted' : 'a Monitored'} AP`);
}

/** Signed in to both routers, with one tab of Manage open. */
export async function openManage(page: Page, tab: ManageTab, password = ''): Promise<void> {
  await signIn(page, GW, '', password);
  await signInToAp(page);
  await manageTab(page, tab);
}

export async function manageTab(page: Page, tab: ManageTab): Promise<void> {
  await openRoute(page, `beacons/${AP}/${tab}`);
  const t = main(page).getByRole('tab', { name: LABEL[tab], exact: typeof LABEL[tab] === 'string' });
  await expect(t, `Manage > ${tab}`).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
  await expect(main(page).locator('.skel, .loading-box')).toHaveCount(0, { timeout: 60_000 });
}

/** One band's panel on the Wi-Fi / Radio Tuning tab. */
export async function manageBand(page: Page, band: '2.4 GHz' | '5 GHz'): Promise<void> {
  await manageTab(page, 'wi-fi');
  await main(page)
    .getByRole('tablist', { name: 'Wireless bands' })
    .getByRole('tab', { name: band, exact: true })
    .click();
  await expect(main(page).getByRole('checkbox', { name: `Enable ${band} radio` })).toBeAttached({ timeout: 30_000 });
}

export const rollbackDialog = (page: Page): Locator => page.locator('[role="dialog"][aria-labelledby="ca-title"]');

/** Leaves the countdown alone: the router must go back by itself. */
export async function letItExpire(page: Page, before: Record<string, string>, ip = AP): Promise<void> {
  await expect(rollbackDialog(page)).toBeVisible({ timeout: 60_000 });
  expect(changedConfigs(before, configSnapshot(ip)).length, 'the change is active while it waits').toBeGreaterThan(0);
  expect(
    await waitFor(() => changedConfigs(before, configSnapshot(ip)).length === 0, 200_000, 5000),
    'the router went back by itself'
  ).toBe(true);
}

/** The radio of `phy` as it is on air: channel, width in MHz and power in dBm. */
export function onAir(ip: string, phy: 'phy0' | 'phy1'): { channel: string; width: string; power: number } | null {
  const dev = trySh(ip, `iw dev | awk '/^phy#/{p=$1} /Interface ${phy}-ap/{print $2; exit}'`);
  if (!dev) return null;
  const info = trySh(ip, `iw dev ${dev} info`) ?? '';
  const m = /channel (\d+) \(\d+ MHz\), width: (\d+) MHz/.exec(info);
  return m ? { channel: m[1]!, width: m[2]!, power: Number(/txpower ([\d.]+) dBm/.exec(info)?.[1] ?? NaN) } : null;
}

export interface Lab {
  gw: Record<string, string>;
  ap: Record<string, string>;
}
export function takeLab(): Lab {
  for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts with nothing staged`).toBe('');
  return { gw: configSnapshot(GW), ap: configSnapshot(AP) };
}
/** Nothing was staged at the start (takeLab), so what is staged now was left by the test. */
const dropStaged = (ip: string) =>
  sh(ip, 'for d in /var/run/rpcd/uci-*; do [ -d "$d" ] && rm -rf "$d"; done; rm -f /tmp/.uci/*; true');
export function putLab(lab: Lab): void {
  for (const [ip, before] of [
    [AP, lab.ap],
    [GW, lab.gw]
  ] as const) {
    if (uciChanges(ip)) {
      console.log(`left staged on ${ip}, dropped: ${uciChanges(ip).split('\n').length} lines`);
      dropStaged(ip);
    }
    const back = restoreConfigs(ip, before);
    if (back.length) console.log(`put back on ${ip}: ${back.join(', ')}`);
    // A 5 GHz network next to a Wi-Fi uplink can stay off the air after a reload (HW-30).
    if (back.includes('wireless'))
      sh(
        ip,
        '[ ! -x /usr/libexec/flux/ap-revive.uc ] || ucode /usr/libexec/flux/ap-revive.uc watch; sleep 12; true',
        90_000
      );
  }
  expect(changedConfigs(lab.ap, configSnapshot(AP)), 'access point as before').toEqual([]);
  expect(changedConfigs(lab.gw, configSnapshot(GW)), 'Gateway as before').toEqual([]);
}
