// Limits of the system and firewall forms on the Gateway: password, SSH keys, hostname, scheduled tasks, traffic
// rules, bandwidth, package search, ping. Bad input is refused with a reason (or the button stays off) and nothing is
// written; the good neighbours are written exactly as typed and removed again: every config file byte-exact at the end.
import { test, expect, type Page } from '@playwright/test';
import { DUT, expectColumn, ON_AP } from './lib/dut';
import { backTo, dnsmasqUp, expectRefused } from './lib/refused';
import { changedConfigs, configSnapshot, sh, shIn, uciChanges, waitFor } from './lib/router';
import { clickIfShown, confirmPending, keepChanges, openRoute, pickTab, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
test.beforeAll(() => expectColumn());

const main = (page: Page) => page.locator('.main');
const panel = (page: Page, title: string) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: title }) });
/** Files the forms may write outside /etc/config; put back byte for byte. */
const FILES = ['/etc/crontabs/root', '/etc/dropbear/authorized_keys', '/etc/shadow'];
const readFiles = () => Object.fromEntries(FILES.map((f) => [f, sh(DUT, `cat ${f} 2>/dev/null; echo .`).slice(0, -1)]));
let before: Record<string, string> = {};
let files: Record<string, string> = {};

test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
  files = readFiles();
});
test.afterEach(async ({ page }) => {
  await backTo(page, before);
  const now = readFiles();
  for (const f of FILES)
    if (now[f] !== files[f] && files[f])
      shIn(DUT, `umask 077; cat > ${f}.hil && [ -s ${f}.hil ] && cat ${f}.hil > ${f}; rm -f ${f}.hil`, files[f]);
  // Names only: a comparison of the contents would print the password hash.
  const left = readFiles();
  expect(
    FILES.filter((f) => left[f] !== files[f]),
    'crontab, SSH keys and password as before'
  ).toEqual([]);
  expect(changedConfigs(before, configSnapshot(DUT)), 'config files as before').toEqual([]);
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(dnsmasqUp(), 'DNS and DHCP run at the end').toBe('up');
});

test('@mutate @limitssys ADM-01 Password change: weak, different and too long entries cannot be sent', async ({
  page
}) => {
  await signIn(page, DUT, 'administration');
  const card = panel(page, 'Router password');
  const send = card.getByRole('button', { name: 'Change password' });
  const [one, two] = [card.locator('input').nth(0), card.locator('input').nth(1)];
  await expect(one).toBeVisible({ timeout: 30_000 });
  const long = `Aa1@${'x'.repeat(200)}`;
  const taken: string[] = [];
  for (const [a, b] of [
    ['', ''],
    ['short', 'short'],
    ['alllowercase1', 'alllowercase1'],
    ['Abcdef@12345', 'Abcdef@12346'],
    ['Abc def@12345', 'Abc def@12345'],
    [long, long]
  ] as const) {
    await one.fill(a);
    await two.fill(b);
    if (await send.isEnabled()) taken.push(`"${a.slice(0, 20)}" / "${b.slice(0, 20)}"`);
  }
  expect(taken).toEqual([]);
  await one.fill('Abcdef@12345');
  await two.fill('Abcdef@12345');
  await expect(send, 'a good password can be sent').toBeEnabled();
});

test('@mutate @limitssys ADM-04 SSH keys: broken and hostile lines are refused', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, DUT, 'administration');
  const card = panel(page, 'SSH Access (Dropbear)');
  const keys = card.getByRole('textbox').last();
  await expect(card.getByRole('button', { name: 'Save SSH' })).toBeVisible({ timeout: 30_000 });
  const own = await keys.inputValue();
  expect(own, 'the lab key is listed').toContain('ssh-');
  await expectRefused(
    page,
    before,
    ['not a key', 'ssh-ed25519 AAAA', '-----BEGIN OPENSSH PRIVATE KEY-----'],
    async (v) => {
      await keys.fill(`${own.trim()}\n${v}`);
      await card.getByRole('button', { name: 'Save SSH' }).click();
    }
  );
  const same = readFiles()['/etc/dropbear/authorized_keys'] === files['/etc/dropbear/authorized_keys'];
  expect(same, 'keys untouched').toBe(true);
});

test('@mutate @limitssys ADM-09 Hostname: dots at the ends, underscore, umlaut and 64 characters are refused', async ({
  page
}) => {
  test.setTimeout(240_000);
  await signIn(page, DUT, 'administration');
  const name = panel(page, 'General').getByRole('textbox', { name: 'Hostname' });
  await expect(name).toBeVisible({ timeout: 30_000 });
  await expectRefused(
    page,
    before,
    ['', 'bad_name', 'bad name', 'küche', '-router', 'router-', 'a'.repeat(64)],
    async (v) => {
      await name.fill(v);
      await panel(page, 'General').getByRole('button', { name: 'Apply', exact: true }).click();
    }
  );
});

test('@mutate @limitssys SVC-02 Scheduled tasks: only lines cron can run', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, DUT, 'services-tasks');
  await main(page)
    .getByRole('button', { name: /^Scheduled Tasks/ })
    .or(main(page).getByRole('tab', { name: /^Scheduled Tasks/ }))
    .first()
    .click();
  const when = main(page).getByRole('textbox', { name: 'Schedule (cron syntax)' });
  const cmd = main(page).getByRole('textbox', { name: 'Command' });
  await expect(when).toBeVisible({ timeout: 30_000 });
  const taken: string[] = [];
  for (const [w, c] of [
    ['99 4 * * *', 'true'],
    ['* * *', 'true'],
    ['a b c d e', 'true'],
    ['0 25 * * *', 'true'],
    ['0 4 * * *', ''],
    ['0 4 * * *', '# nothing']
  ] as const) {
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 });
    await when.fill(w);
    await cmd.fill(c);
    await main(page).getByRole('button', { name: 'Add task' }).click();
    await page.waitForTimeout(2000);
    const said = (await page.locator('.toast').allInnerTexts()).join(' | ');
    const now = sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; echo .').slice(0, -1);
    if (now !== files['/etc/crontabs/root']) {
      taken.push(`${w} ${c}: "${said}"`);
      const row = main(page)
        .locator('div, li')
        .filter({ hasText: w })
        .filter({ has: page.getByRole('button', { name: 'Remove task' }) })
        .last();
      await row.getByRole('button', { name: 'Remove task' }).click();
      await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Remove|Delete/ }), 3000);
      await waitFor(() => !sh(DUT, 'cat /etc/crontabs/root').includes(w), 20_000);
    } else console.log(`refused ${w} ${c}: ${said}`);
  }
  expect(taken, 'tasks cron cannot run').toEqual([]);
});

const RULE = 'hil-rule';
const field = (page: Page, name: string) => main(page).getByRole('textbox', { name, exact: true });
const draftRow = (page: Page) =>
  main(page)
    .locator('tr')
    .filter({ has: page.getByRole('textbox', { name: 'Rule name', exact: true }) });
async function openRules(page: Page) {
  await signIn(page, DUT, 'firewall-offload');
  await pickTab(page, 'Traffic Rules')
    .click({ timeout: 10_000 })
    .catch(() => {});
  await expect(main(page).getByRole('button', { name: /Add rule/ })).toBeVisible({ timeout: 30_000 });
}

test('@mutate @limitssys FW-03 Traffic rules: bad addresses, ports and MACs are refused', async ({ page }) => {
  test.setTimeout(300_000);
  await openRules(page);
  await main(page)
    .getByRole('button', { name: /Add rule/ })
    .click();
  const pick = (n: string, v: string) => main(page).getByRole('combobox', { name: n, exact: true }).selectOption(v);
  await pick('From zone', 'lan');
  await pick('To zone', 'wan');
  await pick('Protocol', 'tcp');
  await pick('Action', 'DROP');
  const ports = main(page).getByPlaceholder('Ports (e.g. 80, 443)');
  const cases = [
    'name=',
    'ports=http',
    'ports=70000',
    'ports=90-80',
    'mac=AA:BB:CC',
    'ip=192.168.1.999',
    'ip=192.168.1.0/40',
    'sport=x'
  ];
  await expectRefused(page, before, cases, async (v) => {
    const [k, x] = v.split('=') as [string, string];
    await field(page, 'Rule name').fill(k === 'name' ? x : RULE);
    await ports.fill(k === 'ports' ? x : '');
    await field(page, 'Source MAC').fill(k === 'mac' ? x : '');
    await field(page, 'Source IP or CIDR').fill(k === 'ip' ? x : '');
    await main(page)
      .getByPlaceholder('Source ports (e.g. 1024-65535)')
      .fill(k === 'sport' ? x : '');
    await draftRow(page).getByRole('button', { name: 'Save' }).click();
  });
});

test('@mutate @limitssys FW-02 A rule with every field is loaded by the firewall as typed, then deleted', async ({
  page
}) => {
  test.setTimeout(300_000);
  await openRules(page);
  await main(page)
    .getByRole('button', { name: /Add rule/ })
    .click();
  const pick = (n: string, v: string) => main(page).getByRole('combobox', { name: n, exact: true }).selectOption(v);
  await field(page, 'Rule name').fill(RULE);
  await pick('From zone', 'lan');
  await pick('To zone', 'wan');
  await pick('Protocol', 'tcp');
  await main(page).getByPlaceholder('Ports (e.g. 80, 443)').fill('8443');
  await pick('Action', 'DROP');
  await field(page, 'Source MAC').fill('02:48:49:4C:02:02');
  await field(page, 'Source IP or CIDR').fill('192.168.1.240/28');
  await main(page).getByPlaceholder('Source ports (e.g. 1024-65535)').fill('1024-65535');
  await draftRow(page).getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(3000);
  if (await confirmPending(page)) await keepChanges(page);
  const nft = () => sh(DUT, `nft list chain inet fw4 forward_lan | grep '${RULE}' || true`);
  expect(await waitFor(() => nft() !== '' && uciChanges(DUT) === '', 60_000), 'loaded').toBe(true);
  const rule = nft().toLowerCase();
  console.log('FW-02 nft:', rule);
  for (const part of ['192.168.1.240/28', '02:48:49:4c:02:02', 'tcp dport 8443', 'tcp sport 1024-65535', 'drop'])
    expect(rule).toContain(part);
  await main(page)
    .getByRole('button', { name: `Delete rule ${RULE}` })
    .first()
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete rule' }).click();
  await page.waitForTimeout(3000);
  if (await confirmPending(page)) await keepChanges(page);
  expect(await waitFor(() => nft() === '', 60_000), 'gone').toBe(true);
});

test('@mutate @limitssys PAR-05 Bandwidth limit: 0.05, 10001, 0 and a minus are refused', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, DUT, 'parental-controls');
  const dev = main(page).locator('.devrow2').first();
  await expect(dev).toBeVisible({ timeout: 30_000 });
  const name = (await dev.locator('b').first().innerText()).trim();
  await main(page)
    .getByRole('button', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `) })
    .first()
    .click();
  await main(page).getByRole('checkbox', { name: 'Enable bandwidth limit' }).check({ force: true });
  await expectRefused(page, before, ['0.05', '10001', '-5'], async (v) => {
    await main(page).getByRole('spinbutton', { name: 'Upload (Mbps)' }).fill(v);
    await main(page).getByRole('button', { name: 'Save', exact: true }).click();
  });
});

test('@limitssys SW-05 Package search: shell characters and options are only text', async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, DUT, 'software');
  const world = sh(DUT, 'md5sum < /etc/apk/world');
  const box = main(page)
    .getByRole('textbox', { name: 'Search packages' })
    .or(main(page).getByRole('searchbox', { name: 'Search packages' }));
  if (!(await box.isVisible().catch(() => false))) await main(page).getByRole('tab').last().click();
  await expect(box).toBeVisible({ timeout: 60_000 });
  for (const v of ['; touch /tmp/hil-sw5', '$(touch /tmp/hil-sw5)', '--allow-untrusted', '../../etc/passwd', '`id`']) {
    await box.fill(v);
    await box.press('Enter');
    await page.waitForTimeout(1500);
  }
  expect(sh(DUT, 'ls /tmp/hil-sw5 2>/dev/null || true'), 'nothing ran').toBe('');
  expect(sh(DUT, 'md5sum < /etc/apk/world')).toBe(world);
});

test('@limitssys DIAG-02 Ping to an address that does not answer ends by itself and leaves no process', async ({
  page
}) => {
  test.setTimeout(240_000);
  await signIn(page, DUT, 'overview');
  await openRoute(page, 'diagnostics');
  await pickTab(page, 'Ping').click();
  const target = main(page).locator('input[type="text"]').first();
  await expect(target).toBeVisible({ timeout: 30_000 });
  await target.fill('192.0.2.1');
  await main(page)
    .getByRole('button', { name: /^(Run|Ping|Start)/ })
    .first()
    .click();
  await expect(main(page)).toContainText(
    /100% packet loss|no (answer|response|reply)|did not answer|unreachable|timed out/i,
    { timeout: 60_000 }
  );
  expect(await waitFor(() => sh(DUT, 'pgrep -f "ping.*192.0.2.1" || true') === '', 20_000), 'no ping left').toBe(true);
});
