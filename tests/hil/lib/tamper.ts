// A form changed in the browser itself (developer tools): the value of a field, and a switched-off button pressed anyway.
import { expect, type Locator, type Page } from '@playwright/test';

/** Puts any text into a time field, a list or a text field. */
export const force = (field: Locator, value: string): Promise<void> =>
  field.evaluate((el, v) => {
    if (el instanceof HTMLSelectElement) el.add(new Option(v, v));
    else (el as HTMLInputElement).type = 'text';
    (el as HTMLInputElement).value = v;
    for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }));
  }, value);

/** Switches a button on by hand and presses it; the page has to say why nothing is saved. */
export async function pressAnyway(page: Page, button: Locator, says: RegExp): Promise<void> {
  await expect(button, 'the button is off').toBeDisabled();
  await button.evaluate((el) => {
    const b = el as HTMLButtonElement;
    b.disabled = false;
    b.click();
    // Restore disabled so a second pressAnyway() with the same error string still sees the real DOM state (PAR-03).
    b.disabled = true;
  });
  await expect(page.locator('.toast').filter({ hasText: says }).first()).toBeVisible({ timeout: 30_000 });
}
