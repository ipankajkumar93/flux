// Bad input: the form must say why and write nothing. Shared by the limits rows. A value that gets through is taken
// back at once (Revert, else the start state), so one run lists every value the forms let through.
import { expect, type Page } from '@playwright/test';
import { DUT } from './dut';
import { changedConfigs, configSnapshot, restoreConfigs, sh, uciChanges, waitFor } from './router';
import { confirmPending } from './ui';

export const dnsmasqUp = () =>
  sh(DUT, 'pidof dnsmasq >/dev/null && nslookup localhost 127.0.0.1 >/dev/null 2>&1 && echo up || echo DOWN');

/** Reverts an open countdown, waits for the router's own rollback, then puts back what still differs. */
export async function backTo(page: Page, before: Record<string, string>): Promise<void> {
  const same = () => changedConfigs(before, configSnapshot(DUT)).length === 0;
  const pending = await confirmPending(page).catch(() => false);
  if (pending)
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /^Revert/ })
      .click()
      .catch(() => {});
  if (!same()) await waitFor(same, pending ? 100_000 : 3000);
  restoreConfigs(DUT, before);
}

/**
 * Types each value with `act`. Refused = a message and nothing written, staged or counting down. A review dialog
 * without a message means the form took the value, so that is reported too, with the dialog's text.
 */
export async function expectRefused(
  page: Page,
  before: Record<string, string>,
  values: string[],
  act: (value: string) => Promise<void>,
  undo?: () => Promise<void>,
  /** What the message must say as well, e.g. the name of the device that has the address. */
  names?: RegExp
): Promise<void> {
  const accepted: string[] = [];
  for (const value of values) {
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 });
    await act(value);
    // Allow slow router validation round-trips (e.g. dumpWithUplink waits up to 25 s) before assuming no refusal appeared (VPN-03).
    await page.locator('.toast').first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(300);
    const said = (await page.locator('.toast').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
    const dialog = (await page.getByRole('dialog').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
    const wrote = changedConfigs(before, configSnapshot(DUT));
    if (wrote.length || (await confirmPending(page)) || uciChanges(DUT)) {
      accepted.push(`${value}: WRITTEN (${wrote.join(', ') || 'staged'}), dnsmasq ${dnsmasqUp()}, page said "${said}"`);
      await backTo(page, before);
    } else if (!said) accepted.push(`${value}: taken without a message; dialog: "${dialog.slice(0, 260)}"`);
    else if (names && !names.test(said)) accepted.push(`${value}: refused, but the message lacks ${names}: "${said}"`);
    else console.log(`refused ${value}: ${said}`);
    if (undo) await undo();
  }
  expect(accepted, 'values the form must refuse').toEqual([]);
}
