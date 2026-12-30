// FB1 System > Firmware & Backup > Snapshots on the Gateway (R1):
//  Take snapshot → flux.snapshot holds every tracked file exactly as on disk; "Restore…" right away =
//  "already matches"; hostname changed behind Flux's back → Restore… → Stage changes → Changes Bar
//  Apply → the hostname is back (uci + kernel). Take snapshot + download: with a passphrase the file
//  is AES-GCM (decrypted here with the same PBKDF2 settings = the router's files); without one the
//  "Download without a passphrase" has to be ticked first. Automatic schedule Daily → crontab line, Off →
//  gone. Delete removes it. Snapshot store, system and crontab end as they began.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { sh, ubus, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, clickIfShown, keepChanges } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

const main = (page: Page) => page.locator('.main');
const PASS = 'hil-fb1-Passphrase!';
type Meta = { id: string; label?: string };
const list = () => (ubus<{ snapshots?: Meta[] }>(DUT, 'flux.snapshot', 'list').snapshots ?? []).map((s) => s.id);
const TRACKED = ['/etc/config/flux', '/etc/config/firewall', '/etc/config/network', '/etc/config/wireless', '/etc/config/dhcp', '/etc/config/system', '/etc/crontabs/root'];

let ids0: string[] = [];
let index0 = '';
let sys0 = '';
let cron0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  ids0 = list();
  index0 = sh(DUT, 'cat /etc/flux/snapshots/index.json 2>/dev/null; true');
  sys0 = sh(DUT, 'uci export system');
  cron0 = sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true');
});
test.afterAll(() => {
  for (const id of list()) if (!ids0.includes(id)) ubus(DUT, 'flux.snapshot', 'delete', { id });
  if (sh(DUT, 'uci export system') !== sys0) { console.log('FB1 afterAll: restoring system'); sh(DUT, `uci import system <<'EOF'\n${sys0}\nEOF\nuci commit system; /etc/init.d/system reload`); }
  if (sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true') !== cron0) { console.log('FB1 afterAll: crontab'); sh(DUT, `sed -i "/flux-snapshot/d" /etc/crontabs/root; echo root > /etc/crontabs/cron.update`); }
});

async function decrypt(env: { iter: number; salt: string; iv: string; ct: string }, pass: string): Promise<string> {
  const b = (s: string) => Uint8Array.from(Buffer.from(s, 'base64'));
  const base = await webcrypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  const key = await webcrypto.subtle.deriveKey({ name: 'PBKDF2', salt: b(env.salt), iterations: env.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  return new TextDecoder().decode(await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: b(env.iv) }, key, b(env.ct)));
}
const filesOf = (j: unknown): Record<string, string> => ((j as { files?: Record<string, string> }).files ?? (j as { snapshot?: { files?: Record<string, string> } }).snapshot?.files ?? {});

test(`@mutate @fb1 ${rowId('FB1')} Snapshots: take = router files, restore after an outside change, encrypted download, schedule, delete`, async ({ page }) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  await openRoute(page, 'firmware-backup');
  const panel = main(page).locator('.panel').filter({ has: page.getByRole('heading', { name: /^Snapshots/ }) });

  // Take: a new id whose files are the router's files byte for byte.
  await panel.getByRole('button', { name: 'Take snapshot', exact: true }).click();
  await expect(page.locator('.toast').filter({ hasText: /Snapshot saved|Unchanged since last snapshot/ }).first()).toBeVisible({ timeout: 60_000 });
  const added = list().filter((i) => !ids0.includes(i));
  expect(added.length, 'one new snapshot on the router').toBe(1);
  const id = added[0];
  const full = ubus(DUT, 'flux.snapshot', 'get', { id });
  const snapFiles = filesOf(full);
  for (const f of TRACKED) {
    const disk = sh(DUT, `cat ${f} 2>/dev/null; true`);
    expect((snapFiles[f] ?? '').replace(/\n+$/, ''), `snapshot ${f} = disk`).toBe(disk);
  }
  proof(rowId('FB1'), 'the snapshot holds every tracked file byte for byte');

  // Restore right away: nothing to do.
  const row = panel.locator('.snp-list li').filter({ hasText: /Manual snapshot/ }).first();
  await row.getByRole('button', { name: 'Restore…' }).click();
  await expect(page.locator('.toast, [role="dialog"]').filter({ hasText: /already matches this snapshot|No files differ/ }).first()).toBeVisible({ timeout: 30_000 });
  proof(rowId('FB1'), 'nothing changed: Restore says that no file differs');
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Cancel|Close/ }), 2000);

  // Change the hostname outside Flux, then restore it from the snapshot.
  const host0 = sh(DUT, 'uci get system.@system[0].hostname').trim();
  sh(DUT, `uci set system.@system[0].hostname='FluxHIL-FB1'; uci commit system; /etc/init.d/system reload`);
  expect(await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname') === 'FluxHIL-FB1', 15_000)).toBe(true);
  await row.getByRole('button', { name: 'Restore…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Stage snapshot restore?' });
  await expect(dlg).toContainText('/etc/config/system');
  await dlg.getByRole('button', { name: 'Stage changes' }).click();
  await expect(page.locator('.toast').filter({ hasText: /Staged \d+ change/ }).first()).toBeVisible({ timeout: 30_000 });
  expect(uciChanges(DUT), 'staged in the Flux session').toMatch(new RegExp(`system.*hostname='?${host0}`));
  await page.getByRole('region', { name: 'Unsaved router changes' }).getByRole('button', { name: /^Apply/ }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^Apply/ }), 5000);
  if (await page.locator('[role="dialog"][aria-labelledby="ca-title"]').isVisible().catch(() => false)) await keepChanges(page, 120_000);
  expect(await waitFor(() => uciChanges(DUT) === '' && sh(DUT, 'cat /proc/sys/kernel/hostname') === host0, 60_000), 'hostname restored live').toBe(true);
  expect(sh(DUT, 'uci export system'), 'system byte-exact').toBe(sys0);
  proof(rowId('FB1'), 'after an outside change Restore stages the way back, Apply puts it into effect');

  // Encrypted download: the dialog wants the passphrase twice.
  await panel.getByRole('button', { name: 'Take snapshot + download' }).click();
  const ask = page.getByRole('dialog', { name: 'Download snapshot' });
  await ask.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await expect(ask.getByRole('button', { name: 'Download encrypted' }), 'not before the repeat').toBeDisabled();
  await ask.getByLabel('Repeat passphrase').fill(PASS);
  let dl = page.waitForEvent('download');
  await ask.getByRole('button', { name: 'Download encrypted' }).click();
  const encText = readFileSync(await (await dl).path(), 'utf8');
  const env = JSON.parse(encText) as { format: string; iter: number; salt: string; iv: string; ct: string };
  expect(env.format).toBe('flux-snapshot-enc-v1');
  expect(encText, 'no config text in clear').not.toMatch(/config interface|option proto/);
  const plain = JSON.parse(await decrypt(env, PASS));
  for (const f of TRACKED)
    expect((filesOf(plain)[f] ?? '').trimEnd(), `decrypted ${f} = the router's`).toBe(sh(DUT, `cat ${f} 2>/dev/null; true`));
  await expect(decrypt(env, 'wrong-pass')).rejects.toThrow();
  proof(rowId('FB1'), "the downloaded file opens with its passphrase only; the content equals the router's files");

  // A plain download has to be chosen.
  await panel.getByRole('button', { name: 'Take snapshot + download' }).click();
  await ask.getByRole('checkbox', { name: /Download without a passphrase/ }).check();
  dl = page.waitForEvent('download');
  await ask.getByRole('button', { name: 'Download anyway' }).click();
  const plainFile = JSON.parse(readFileSync(await (await dl).path(), 'utf8'));
  expect((filesOf(plainFile)['/etc/config/system'] ?? '').trimEnd()).toBe(sh(DUT, 'cat /etc/config/system'));

  // Schedule Daily → cron line; Off → gone.
  const sched = panel.getByRole('combobox', { name: 'Automatic schedule' });
  await sched.selectOption({ label: 'Daily (03:00)' });
  await expect(page.locator('.toast').filter({ hasText: 'Snapshot schedule saved' }).first()).toBeVisible({ timeout: 30_000 });
  expect(sh(DUT, 'cat /etc/crontabs/root').split('\n').length).toBe(cron0 ? cron0.split('\n').length + 1 : 1);
  expect(sh(DUT, 'cat /etc/crontabs/root')).toMatch(/^0 3 \* \* \* \/usr\/libexec\/rpcd\/flux\.snapshot call create --cron /m);
  await sched.selectOption({ label: 'Off' });
  await expect(page.locator('.toast').filter({ hasText: 'Scheduled snapshots turned off' }).first()).toBeVisible({ timeout: 30_000 });
  expect(sh(DUT, 'cat /etc/crontabs/root 2>/dev/null; true'), 'crontab back as before').toBe(cron0);
  proof(rowId('FB1'), 'the schedule adds one line to the crontab and Off removes it');

  // Delete what this test made, through the UI.
  for (;;) {
    const mine = list().filter((i) => !ids0.includes(i));
    if (!mine.length) break;
    await panel.locator('.snp-list li').filter({ hasText: /Manual snapshot/ }).first().getByRole('button', { name: /^Delete/ }).click();
    await page.getByRole('dialog', { name: 'Delete snapshot?' }).getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('.toast').filter({ hasText: 'Snapshot deleted' }).first()).toBeVisible({ timeout: 30_000 });
    expect(await waitFor(() => list().length < mine.length + ids0.length, 15_000)).toBe(true);
    await page.waitForTimeout(1500);
  }
  expect(list()).toEqual(ids0);
  const files = sh(DUT, 'ls /etc/flux/snapshots 2>/dev/null; true').split('\n').filter((n) => /^\d.*\.json$/.test(n));
  expect(files.map((n) => n.replace('.json', '')).sort()).toEqual([...ids0].sort());
  proof(rowId('FB1'), 'Delete removes the file and the entry');
  console.log(`FB1 index.json same as before: ${sh(DUT, 'cat /etc/flux/snapshots/index.json 2>/dev/null; true') === index0}`);
});
