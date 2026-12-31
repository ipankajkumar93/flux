// Traffic rules on the Firewall page, and what the Gateway made of them.
import { expect, type Page } from '@playwright/test';
import { DUT } from './dut';
import { settle } from './forwards';
import { sh, trySh } from './router';
import { openRoute } from './ui';

const main = (page: Page) => page.locator('.main');

export interface RuleForm {
  name?: string;
  from?: string;
  to?: string;
  proto?: string;
  ports?: string;
  action?: string;
  mac?: string;
  ip?: string;
  sport?: string;
}

export async function openFirewall(page: Page): Promise<void> {
  await openRoute(page, 'firewall-offload');
  await expect(main(page).getByRole('heading', { name: 'Traffic rules' })).toBeVisible({ timeout: 60_000 });
}
/** Types into a field that keeps its values as chips; what was in it goes. */
async function fillChips(page: Page, rowWith: string, value: string): Promise<void> {
  const box = main(page)
    .locator('tr')
    .filter({ has: page.getByRole('textbox', { name: rowWith, exact: true }) })
    .locator('.ti-box');
  while (await box.locator('.ti-x').count()) await box.locator('.ti-x').first().click();
  await box.locator('.ti-in').fill(value);
}
export async function fillRule(page: Page, f: RuleForm): Promise<void> {
  const text = (n: string) => main(page).getByRole('textbox', { name: n, exact: true });
  const pick = (n: string, v: string) => main(page).getByRole('combobox', { name: n, exact: true }).selectOption(v);
  if (f.name !== undefined) await text('Rule name').fill(f.name);
  if (f.from !== undefined) await pick('From zone', f.from);
  if (f.to !== undefined) await pick('To zone', f.to);
  if (f.proto) await pick('Protocol', f.proto);
  if (f.action) await pick('Action', f.action);
  if (f.ports !== undefined) await fillChips(page, 'Rule name', f.ports);
  if (f.mac !== undefined) await text('Source MAC').fill(f.mac);
  if (f.ip !== undefined) await text('Source IP or CIDR').fill(f.ip);
  if (f.sport !== undefined) await fillChips(page, 'Source MAC', f.sport);
}
export const saveDraft = (page: Page) =>
  main(page)
    .locator('tr')
    .filter({ has: page.getByRole('textbox', { name: 'Rule name', exact: true }) })
    .getByRole('button', { name: 'Save' })
    .click();
export async function addRule(page: Page, f: RuleForm): Promise<string> {
  await openFirewall(page);
  await main(page)
    .getByRole('button', { name: /Add rule/ })
    .click();
  await fillRule(page, f);
  await saveDraft(page);
  const risky = page.getByRole('dialog').getByRole('button', { name: 'Apply with rollback timer' });
  if (await risky.isVisible().catch(() => false)) await risky.click();
  await settle(page);
  const id = ruleId(f.name!);
  expect(id, `the rule "${f.name}" is saved`).not.toBe('');
  return id;
}
export const ruleRow = (page: Page, name: string) =>
  main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
export async function deleteRule(page: Page, name: string): Promise<void> {
  await main(page)
    .getByRole('button', { name: `Delete rule ${name}`, exact: true })
    .first()
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete rule' }).click();
  await settle(page);
  expect(ruleId(name), `${name} is gone`).toBe('');
}

export const ruleId = (name: string): string =>
  sh(
    DUT,
    `for s in $(uci show firewall | sed -n "s/^firewall\\.\\([^=.]*\\)=rule$/\\1/p"); do [ "$(uci -q get firewall.$s.name)" = '${name}' ] && echo $s; done; true`
  ).split('\n')[0]!;
/** The live rules of that name, in every chain. */
export const liveRules = (name: string): string[] =>
  (trySh(DUT, 'nft list table inet fw4') ?? '').split('\n').filter((l) => l.includes(`"!fw4: ${name}"`));
/** Names of the test's own rules in the order the firewall works through them. */
export const liveOrder = (chain = 'forward_lan'): string[] =>
  (trySh(DUT, `nft list chain inet fw4 ${chain}`) ?? '')
    .split('\n')
    .flatMap((l) => /"!fw4: (hil-[^"]*)"/.exec(l)?.[1] ?? []);
