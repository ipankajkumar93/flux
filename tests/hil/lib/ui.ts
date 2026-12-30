// Phase 7 HIL: driving the real Flux UI on a router (https, self-signed certificate).
import { expect, type Locator, type Page } from '@playwright/test';

export const base = (ip: string) => `https://${ip}/flux/`;

/**
 * Flux locks a card's switches while a save is running. A forced click on a locked switch does nothing, so every
 * forced check/uncheck waits until the switch is free (installed once, by signIn).
 */
function forcedClicksWait(page: Page): void {
  const proto = Object.getPrototypeOf(page.locator('body')) as Locator & { hilWaits?: boolean };
  if (proto.hilWaits) return;
  proto.hilWaits = true;
  for (const name of ['check', 'uncheck', 'setChecked'] as const) {
    const plain = proto[name] as (...a: unknown[]) => Promise<void>;
    (proto as unknown as Record<string, unknown>)[name] = async function (this: Locator, ...a: unknown[]) {
      const opts = a[name === 'setChecked' ? 1 : 0] as { force?: boolean } | undefined;
      if (opts?.force) await expect(this, 'the switch is not locked by a running save').toBeEnabled({ timeout: 40_000 });
      return plain.apply(this, a);
    };
  }
}

/** Signs in as root and waits for the shell. The lab routers have no root password unless a row set one. */
export async function signIn(page: Page, ip: string, hash = '', password = ''): Promise<void> {
  forcedClicksWait(page);
  await page.goto(base(ip) + (hash ? `#${hash}` : ''));
  const user = page.locator('input[autocomplete="username"]');
  if (await user.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false)) {
    await user.fill('root');
    if (password) await page.locator('input[type="password"]').first().fill(password);
    await page.locator('button.auth-submit').click();
  }
  await expect(page.locator('.main h1').first()).toBeVisible({ timeout: 30_000 });
}

/** Opens a route by hash and waits for its heading and first router calls. */
export async function openRoute(page: Page, id: string): Promise<void> {
  await page.evaluate((h) => (location.hash = h), id);
  await expect(page.locator('.main h1').first(), `#${id}`).toBeVisible({ timeout: 20_000 });
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
}

/**
 * Collects page errors, console errors and failed HTTP responses. ubus JSON-RPC errors arrive as
 * HTTP 200, so those are collected from the response bodies (access denied etc. are real bugs here).
 */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  page.on('response', async (r) => {
    const path = new URL(r.url()).pathname;
    if (r.status() >= 400) errors.push(`http ${r.status()}: ${path}`);
    if (!path.endsWith('/ubus') || r.request().method() !== 'POST') return;
    try {
      const body = await r.json();
      for (const rep of Array.isArray(body) ? body : [body]) {
        if (rep?.error) errors.push(`ubus jsonrpc error ${rep.error.code}: ${rep.error.message}`);
      }
    } catch {
      /* body gone (navigation) */
    }
  });
  return errors;
}

/** Notices of the page itself, without "No router password is set." (HW-85: the lab routers have none, so Overview shows it). */
export const pageNotices = (page: Page): Locator =>
  page.locator('.main .notice').filter({ hasNotText: 'No router password is set.' });

/** The page's own text. The notice of HW-85 would make a blank Overview look filled. */
export const pageText = async (page: Page): Promise<string> =>
  (await page.locator('.main').innerText())
    .replace(/No router password is set\.\s*Anyone on your network can sign in and change this router\.\s*(Set password)?/, '')
    .trim();

/** Pixels the page scrolls sideways (should be 0). */
export async function sidewaysOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

/** Waits up to timeoutMs for an optional control (e.g. a review/risk modal button) and clicks it if it shows. */
export async function clickIfShown(loc: Locator, timeoutMs = 15_000): Promise<boolean> {
  const shown = await loc.waitFor({ state: 'visible', timeout: timeoutMs }).then(() => true, () => false);
  if (shown) await loc.click();
  return shown;
}

const confirmDialog = (page: Page) => page.locator('[role="dialog"][aria-labelledby="ca-title"]');

/** Waits for Flux's rollback countdown dialog and presses Keep; returns the countdown text it showed. */
export async function keepChanges(page: Page, timeoutMs = 60_000): Promise<string> {
  const dlg = confirmDialog(page);
  await expect(dlg).toBeVisible({ timeout: timeoutMs });
  const keep = dlg.getByRole('button', { name: /^(Keep changes|Checking|Probing)/ });
  await expect(keep).toBeEnabled({ timeout: timeoutMs });
  const text = await dlg.innerText();
  await keep.click();
  await expect(dlg).toBeHidden({ timeout: timeoutMs });
  return text;
}

/** True while the rollback countdown dialog is open. */
export async function confirmPending(page: Page): Promise<boolean> {
  return confirmDialog(page).isVisible();
}

/** Every visible toast text right now. */
export async function toasts(page: Page): Promise<string[]> {
  return page.locator('.toast').allInnerTexts().catch(() => []);
}

/** A view switch inside .main by name: a tab (HW-9 strips) or, on older builds, a plain button. */
export function pickTab(scope: Page | Locator, name: string): Locator {
  const root = 'locator' in scope && 'goto' in scope ? scope.locator('.main') : scope;
  return root.getByRole('tab', { name, exact: true }).or(root.getByRole('button', { name, exact: true })).first();
}

/** Wi-Fi & Mesh > Main Wi-Fi, one band's panel ('2.4 GHz' / '5 GHz'). */
export async function openBand(page: Page, band: string) {
  await openRoute(page, 'main-wi-fi');
  await pickTab(page, band).click();
}

/**
 * Access point sign-in (ApSignInForm, in the window or in Beacons > Manage) with the Gateway password. Returns false
 * when no form came up in time: the tab was still signed in.
 */
export async function useGatewayPassword(page: Page, timeoutMs = 30_000): Promise<boolean> {
  const form = page.locator('form.asi').last();
  if (!(await form.waitFor({ state: 'visible', timeout: timeoutMs }).then(() => true, () => false))) return false;
  await form.getByRole('button', { name: 'Gateway password', exact: true }).click();
  await form.locator('.asi-go').click();
  await form.waitFor({ state: 'detached', timeout: 60_000 });
  return true;
}
