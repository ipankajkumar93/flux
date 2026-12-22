import { expect, type Page } from '@playwright/test';

/** Opens the demo and signs in (the mock router accepts the demo login). */
export async function signIn(page: Page, hash = ''): Promise<void> {
  await page.goto('/' + hash);
  const button = page.getByRole('button', { name: /^Sign in/ });
  await button.click();
  await expect(page.locator('.main h1').first()).toBeVisible();
}

/** Collects uncaught page errors and console errors for the whole test. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && !r.url().endsWith('/favicon.ico'))
      errors.push(`http ${r.status()}: ${new URL(r.url()).pathname}`);
  });
  page.on('console', (m) => {
    // Flux declares no icon, so browsers ask for /favicon.ico on their own (TECH_DEBT: favicon).
    if (m.location().url.endsWith('/favicon.ico')) return;
    if (m.type() === 'error')
      errors.push(`console: ${m.text()}${m.location().url ? ` (${new URL(m.location().url).pathname})` : ''}`);
  });
  return errors;
}
