// A test network of its own on Main Wi-Fi: made, chosen and changed in the page, and read back from hostapd.
import { expect, type Locator, type Page } from '@playwright/test';
import { DUT, PEER } from './dut';
import { sh, trySh, uciChanges, waitFor } from './router';
import { netOnAir } from './testNets';
import { clickIfShown, keepChanges, openBand } from './ui';

export const NAME = 'FluxHIL-LIM';
export const KEY = 'qv7Rk2mW#z9pLx4';
export type Band = '2.4 GHz' | '5 GHz';
export const main = (page: Page): Locator => page.locator('.main');
export const nameField = (page: Page) => main(page).getByRole('textbox', { name: 'Network name (SSID)' });
export const keyField = (page: Page) => page.locator('.main').getByLabel('Password', { exact: true }).first();

const sections = () =>
  sh(DUT, "uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p'").split('\n').filter(Boolean);

export async function apply(page: Page): Promise<void> {
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
}
/** + Add SSID; returns the section of the new network. */
export async function addNetwork(page: Page, band: Band, ssid = NAME, key = KEY): Promise<string> {
  const old = sections();
  await openBand(page, band);
  await main(page).getByRole('button', { name: '+ Add SSID' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('Network name (SSID)').fill(ssid);
  await dlg.getByLabel('Password', { exact: true }).fill(key);
  await dlg.getByRole('button', { name: 'Create SSID' }).click();
  await keepChanges(page, 180_000);
  const added = () => sections().filter((s) => !old.includes(s));
  expect(await waitFor(() => added().length === 1 && uciChanges(DUT) === '', 60_000), 'one new network').toBe(true);
  return added()[0]!;
}
export async function choose(page: Page, band: Band, ssid: string): Promise<void> {
  await openBand(page, band);
  await main(page).getByRole('tab', { name: ssid, exact: true }).click();
}
export async function advanced(page: Page): Promise<void> {
  const adv = main(page).locator('details', { hasText: 'Advanced radio & access settings' }).first();
  if (!(await adv.evaluate((d) => (d as HTMLDetailsElement).open))) await adv.locator('summary').click();
}

/** What hostapd runs for this section: its own lines of the configuration, '' while it is off. */
export function running(section: string, option: string): string {
  const net = netOnAir(DUT, section);
  if (!net) return '';
  const conf = trySh(DUT, `cat /var/run/hostapd-${net.dev.split('-')[0]}.conf`) ?? '';
  const block = conf
    .split(/^(?=bss=|interface=)/m)
    .find((b) => new RegExp(`^(bss|interface)=${net.dev}$`, 'm').test(b));
  return new RegExp(`^${option}=(.*)$`, 'm').exec(block ?? '')?.[1] ?? '';
}

/** Refused: Apply cannot be pressed, a bad password is explained at the field, and nothing is written or staged. */
export async function refused(page: Page, act: () => Promise<void>, why?: RegExp): Promise<void> {
  const before = sh(DUT, 'md5sum /etc/config/wireless');
  await act();
  await expect(main(page).getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  if (why)
    await expect(
      main(page)
        .locator('.form-row')
        .filter({ has: page.getByLabel('Password', { exact: true }) })
    ).toContainText(why);
  await page.waitForTimeout(1500);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(sh(DUT, 'md5sum /etc/config/wireless'), 'nothing written').toBe(before);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
}

/**
 * A 5 GHz client is the other router's radio, which stays on the channel of its own networks. This moves those to the
 * channel of the router under test (running state only) and returns the way back.
 */
export async function meetOn5(): Promise<() => void> {
  const freq = (ip: string) => Number(sh(ip, 'ubus call hostapd.phy1-ap0 get_status | jsonfilter -e @.freq'));
  const move = (f: number) =>
    sh(
      PEER,
      `ubus call hostapd.phy1-ap0 switch_chan '{"freq":${f},"bcn_count":5,"center_freq1":5775,"bandwidth":80,"ht":true,"vht":true,"he":true}'; sleep 4`
    );
  const [here, there] = [freq(DUT), freq(PEER)];
  if (here === there) return () => {};
  expect(
    [here, there].every((f) => f > 5735 && f < 5815),
    `both in one 80 MHz block (${here}, ${there})`
  ).toBe(true);
  move(here);
  expect(await waitFor(() => freq(PEER) === here, 20_000), 'the client radio is on the same channel').toBe(true);
  return () => void move(there);
}
