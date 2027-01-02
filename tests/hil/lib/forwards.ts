// The Port Forwarding page and the DMZ page, and what the Gateway made of them.
import { expect, type Page } from '@playwright/test';
import { DUT } from './dut';
import { sh, trySh, uciChanges, uciGet, waitFor } from './router';
import { confirmPending, keepChanges, openRoute } from './ui';

const main = (page: Page) => page.locator('.main');

export interface ForwardForm {
  preset?: string;
  name?: string;
  ip: string;
  port?: string;
  inside?: string;
  proto?: 'tcp' | 'udp' | 'tcp udp';
  from?: string;
  loopback?: boolean;
}

async function fill(page: Page, f: ForwardForm) {
  const text = (name: string) => main(page).getByRole('textbox', { name, exact: true });
  if (f.name !== undefined) await text('Rule name').fill(f.name);
  await text('Target device IP').fill(f.ip);
  if (f.port !== undefined) await text('External port').fill(f.port);
  if (f.inside !== undefined) await text('Internal port').fill(f.inside);
  if (f.proto) await main(page).getByRole('combobox', { name: 'Protocol' }).selectOption(f.proto);
  if (f.from === undefined && f.loopback === undefined) return;
  const box = text('Allow only from IP');
  if (!(await box.isVisible())) await main(page).locator('summary').filter({ hasText: 'Advanced options' }).click();
  if (f.from !== undefined) await box.fill(f.from);
  if (f.loopback !== undefined)
    await main(page).getByRole('checkbox', { name: 'NAT loopback' }).setChecked(f.loopback, { force: true });
}

/** Everything the page says right now: messages and the open window. */
export const said = async (page: Page): Promise<string> =>
  [...(await page.locator('.toast').allInnerTexts()), ...(await page.getByRole('dialog').allInnerTexts())]
    .join(' | ')
    .replace(/\s+/g, ' ');

/** Fills the form for a new forward and presses "Open access"; the review window or a message follows. */
export async function askForward(page: Page, f: ForwardForm): Promise<string> {
  await openRoute(page, 'port-forwarding');
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  const name = main(page).getByRole('textbox', { name: 'Rule name', exact: true });
  if (!(await name.isVisible())) await main(page).getByRole('button', { name: '+ Open access' }).click();
  await main(page)
    .getByRole('button', { name: f.preset ?? 'Custom', exact: true })
    .click();
  await fill(page, f);
  await main(page).getByRole('button', { name: 'Open access', exact: true }).last().click();
  await expect(page.getByRole('dialog').or(page.locator('.toast')).first()).toBeVisible({ timeout: 30_000 });
  return said(page);
}

/** Leaves the review window and the form without saving. */
export async function cancelForward(page: Page): Promise<void> {
  const cancel = page.getByRole('dialog').getByRole('button', { name: /^(Cancel|Back)/ });
  if (await cancel.isVisible()) await cancel.click();
  await main(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(main(page).getByRole('textbox', { name: 'Rule name', exact: true })).toHaveCount(0);
}

/** Presses Apply in the review window and keeps the change. */
export async function applyReview(page: Page, keep = true): Promise<void> {
  const apply = page.getByRole('dialog').getByRole('button', { name: /^Apply with rollback/ });
  if (await apply.isVisible()) await apply.click();
  await expect.poll(() => confirmPending(page), { timeout: 90_000 }).toBe(true);
  if (keep) await kept(page);
}
async function kept(page: Page) {
  await keepChanges(page, 120_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
}
/** For actions that may or may not ask to keep the change. */
export async function settle(page: Page): Promise<void> {
  await expect
    .poll(async () => (await confirmPending(page)) || (await page.locator('.toast').count()) > 0, { timeout: 90_000 })
    .toBe(true);
  await page.waitForTimeout(1000);
  if (await confirmPending(page)) await keepChanges(page, 120_000);
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
}

export async function addForward(page: Page, f: ForwardForm): Promise<string> {
  await askForward(page, f);
  await applyReview(page);
  const name = f.name ?? f.preset!;
  const id = redirectId(name);
  expect(id, `the forward "${name}" is saved`).not.toBe('');
  return id;
}

/** The row of a forward; its title may carry more than the name. */
export const forwardRow = (page: Page, name: string) =>
  main(page)
    .locator('.devrow2')
    .filter({ has: page.locator('b', { hasText: name }) });

export async function editForward(page: Page, name: string, change: ForwardForm): Promise<void> {
  await openRoute(page, 'port-forwarding');
  await forwardRow(page, name).getByRole('button', { name: 'Edit', exact: true }).click();
  await fill(page, change);
  await main(page).getByRole('button', { name: 'Save changes' }).click();
  await applyReview(page);
}
export async function switchForward(page: Page, name: string, on: boolean): Promise<void> {
  const box = forwardRow(page, name).getByRole('checkbox');
  await box.setChecked(on, { force: true });
  await settle(page);
}
export async function deleteForward(page: Page, name: string): Promise<void> {
  await openRoute(page, 'port-forwarding');
  await forwardRow(page, name)
    .getByRole('button', { name: /^Delete/ })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete rule' }).click();
  await settle(page);
  expect(redirectId(name), `${name} is gone`).toBe('');
}

export async function setDmz(page: Page, ip: string): Promise<void> {
  await openRoute(page, 'dmz');
  const field = main(page).getByRole('textbox', { name: 'Exposed IP' });
  await expect(field).toBeVisible({ timeout: 60_000 });
  await field.fill(ip);
  await main(page).getByRole('button', { name: 'Enable DMZ' }).click();
}
export async function dmzOn(page: Page, ip: string): Promise<void> {
  await setDmz(page, ip);
  await settle(page);
  await expect(main(page)).toContainText('DMZ Active', { timeout: 30_000 });
}
export async function dmzOff(page: Page): Promise<void> {
  await openRoute(page, 'dmz');
  await main(page).getByRole('button', { name: 'Turn off DMZ' }).click();
  await settle(page);
  await expect(main(page)).toContainText('Off (Protected)', { timeout: 60_000 });
}

/** The uci section of the forward with this name; '' = none. */
export const redirectId = (name: string): string =>
  sh(
    DUT,
    `for s in $(uci show firewall | sed -n "s/^firewall\\.\\([^=.]*\\)=redirect$/\\1/p"); do [ "$(uci -q get firewall.$s.name)" = '${name.replace(/'/g, '')}' ] && echo $s; done; true`
  ).split('\n')[0]!;
export const redirectOf = (name: string, options: string[]): string[] => {
  const id = redirectId(name);
  return options.map((o) => uciGet(DUT, `firewall.${id}.${o}`));
};
/** The live destination rules for traffic from the internet that name this port (or range). */
export const liveForwards = (port: string): string[] =>
  (trySh(DUT, 'nft list chain inet fw4 dstnat_wan 2>/dev/null') ?? '')
    .split('\n')
    .filter((l) => new RegExp(`dport \\{?[^}]*\\b${port}\\b`).test(l) || (port === '' && l.includes('dnat ip to')));
