// Joining R2 to R1 with a Join code, and the temporary admin password of the rows that need one.
import { expect, type Page } from '@playwright/test';
import { GW, AP, trySh, waitFor } from './router';
import { signIn, openRoute, clickIfShown } from './ui';

export interface Codes { code: string; key: string }
export const KEY_RE = /^[A-Z2-9]{4}(-[A-Z2-9]{4}){4}$/;

/** The Gateway's Beacons > Add another router, "Without the password": the Join code and its one-time key. */
export async function gatewayCodes(page: Page): Promise<Codes> {
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  const main = page.locator('.main');
  await main.getByRole('button', { name: 'Add', exact: true }).first().click();
  await main.getByRole('radio', { name: /^Without the password/ }).check();
  const codeBox = main.getByRole('textbox', { name: /^Join code/ });
  await expect(codeBox, 'join code shown').toHaveValue(/^FM5\./, { timeout: 30_000 });
  const code = await codeBox.inputValue();
  const key = await main.locator('#beacon-join-key').inputValue();
  expect(key, 'one-time key shown').toMatch(KEY_RE);
  return { code, key };
}

/** R2 Beacons > Join an existing mesh: paste code + secret, press Join. Returns R2's page. */
export async function joinOnAp(page: Page, code: string, secret: string): Promise<Page> {
  const ap = await page.context().newPage();
  await signIn(ap, AP);
  await openRoute(ap, 'beacons');
  const main = ap.locator('.main');
  await main.getByRole('textbox', { name: /^Join code/ }).fill(code);
  await main.getByRole('textbox', { name: /^One-time key/ }).fill(secret);
  await main.getByRole('button', { name: 'Join', exact: true }).click();
  return ap;
}

// The lab routers have no admin password: a row that sets this one ALWAYS removes it again on both routers.
export const LAB_PW = 'HilLab-7q2Wm9xZ!';
export const loginOk = (ip: string, pw: string) =>
  trySh(ip, `ubus call session login '${JSON.stringify({ username: 'root', password: pw })}' >/dev/null && echo ok`) === 'ok';
export function clearPasswords() {
  for (const ip of [GW, AP]) trySh(ip, 'passwd -d root >/dev/null 2>&1; true');
}

/** Administration > Router password on the Gateway, as a user does it. The page is signed out afterwards. */
export async function setGatewayPassword(page: Page, pw: string) {
  await signIn(page, GW);
  await openRoute(page, 'administration');
  const main = page.locator('.main');
  await main.getByRole('textbox', { name: 'New password' }).fill(pw);
  await main.getByRole('textbox', { name: 'Confirm', exact: true }).fill(pw);
  await main.getByRole('button', { name: 'Change password' }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Change|Continue|Confirm/ }).last(), 5000);
  expect(await waitFor(() => loginOk(GW, pw), 30_000), 'R1 root password set').toBe(true);
  expect(loginOk(GW, ''), 'blank login refused on R1').toBe(false);
}

/** Beacons > Add another router > Automatically: the code carries the Gateway's admin password, sealed. */
export async function gatewayCodesWithPassword(page: Page, pw: string): Promise<Codes> {
  await signIn(page, GW, '', pw);
  await openRoute(page, 'beacons');
  const main = page.locator('.main');
  await main.getByRole('button', { name: 'Add', exact: true }).first().click();
  await main.getByRole('radio', { name: /^Automatically/ }).check();
  await main.getByRole('textbox', { name: 'Admin password' }).fill(pw);
  await main.getByRole('button', { name: 'Use password' }).click();
  const codeBox = main.getByRole('textbox', { name: /^Join code/ });
  await expect(codeBox).toHaveValue(/^FM5P\./, { timeout: 30_000 });
  const code = await codeBox.inputValue();
  const key = await main.locator('#beacon-join-key').inputValue();
  expect(key, 'one-time key shown').toMatch(KEY_RE);
  expect(code, 'the code never carries the password in clear').not.toContain(pw);
  return { code, key };
}
