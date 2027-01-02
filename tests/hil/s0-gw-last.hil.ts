// Last Gateway controls (R1):
// FB-IMPORT  Firmware & Backup > Snapshots > Restore from file…: an encrypted snapshot downloaded from Flux,
//            hostname changed outside Flux, file picked + passphrase → preview → Stage → Apply → the
//            router's hostname and /etc/config/system are back byte for byte.
// FW-UPV     Upload & verify with the real 25.12.7 sysupgrade image for this board: the router holds the
//            same bytes (sha256), rpc-sys upgrade_test passes, Flash is offered, Cancel removes the image.
//            Flash is never pressed.
// A-SHOWPW   Administration > router password: Show password reveals what was typed, Hide hides it, nothing
//            is written or staged (the field is left empty, so no save is possible).
// X-REBOOT   Administration > Reboot router (approved: reboot persistence): the router really reboots
//            (boot id changes, uptime resets), Flux reconnects, every /etc/config file and the apk world
//            are as before, the uplink and Wi-Fi come back.
import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sh, trySh, uciChanges, waitFor } from './lib/router';
import { DUT, rowId, expectColumn } from './lib/dut';
import { signIn, openRoute, clickIfShown, keepChanges } from './lib/ui';
import { firmwareImage } from './lib/firmware';
import { proof } from './lib/proof';

// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway.
test.beforeAll(expectColumn);
const main = (page: Page) => page.locator('.main');
const PASS = 'hil-import-pass-7';
const etcSnap = () => sh(DUT, 'for f in /etc/config/*; do printf "%s %s\\n" "$(md5sum < $f | cut -c1-32)" "$f"; done');

test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
});

test(`@mutate @gwlast ${rowId('FB-IMPORT')} Restore from file… (encrypted snapshot): preview, stage, apply → hostname + system byte-exact`, async ({ page }) => {
  test.setTimeout(600_000);
  const sys0 = sh(DUT, 'uci export system');
  const host0 = sh(DUT, 'uci get system.@system[0].hostname').trim();
  const ids0 = sh(DUT, 'ls /etc/flux/snapshots 2>/dev/null; true');
  await signIn(page, DUT);
  await openRoute(page, 'firmware-backup');
  const panel = main(page).locator('.panel').filter({ has: page.getByRole('heading', { name: /^Snapshots/ }) });
  await panel.getByRole('button', { name: 'Take snapshot + download' }).click();
  const save = page.getByRole('dialog', { name: 'Download snapshot' });
  await save.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await save.getByLabel('Repeat passphrase').fill(PASS);
  const dl = page.waitForEvent('download');
  await save.getByRole('button', { name: 'Download encrypted' }).click();
  const file = join(mkdtempSync(join(tmpdir(), 'fbimp-')), 'snap.json');
  writeFileSync(file, readFileSync(await (await dl).path()));

  sh(DUT, `uci set system.@system[0].hostname='FluxHIL-IMPORT'; uci commit system; /etc/init.d/system reload`);
  expect(await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname') === 'FluxHIL-IMPORT', 15_000)).toBe(true);
  try {
    await page.reload();
    await page.locator('.sfi-input').setInputFiles(file);
    const ask = page.getByRole('dialog', { name: 'Encrypted snapshot' });
    await ask.getByLabel('Passphrase').fill('wrong-passphrase');
    await ask.getByRole('button', { name: 'Unlock' }).click();
    await expect(ask, 'a wrong passphrase keeps the dialog open').toBeVisible();
    await expect(ask).toContainText('Wrong passphrase, or the file is damaged.');
    expect(uciChanges(DUT)).toBe('');
    proof(rowId('FB-IMPORT'), 'a wrong passphrase is refused and nothing is staged');
    await ask.getByLabel('Passphrase').fill(PASS);
    await ask.getByRole('button', { name: 'Unlock' }).click();
    const prev = page.getByRole('dialog', { name: 'Restore this snapshot?' });
    await expect(prev).toContainText(/changes: .*\bsystem\b/, { timeout: 30_000 });
    console.log(`FB-IMPORT preview: ${(await prev.innerText()).replace(/\s+/g, ' ').slice(0, 400)}`);
    expect(uciChanges(DUT), 'preview stages nothing').toBe('');
    proof(rowId('FB-IMPORT'), 'the preview names the changed settings');
    await prev.getByRole('button', { name: 'Stage changes' }).click();
    await expect(page.locator('.toast').filter({ hasText: /Staged \d+ change/ }).first()).toBeVisible({ timeout: 30_000 });
    expect(uciChanges(DUT)).toMatch(new RegExp(`system.*hostname='?${host0}`));
    await page.getByRole('region', { name: 'Unsaved router changes' }).getByRole('button', { name: /^Apply/ }).click();
    await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^Apply/ }), 5000);
    if (await page.locator('[role="dialog"][aria-labelledby="ca-title"]').isVisible().catch(() => false)) await keepChanges(page, 120_000);
    expect(await waitFor(() => uciChanges(DUT) === '' && sh(DUT, 'cat /proc/sys/kernel/hostname') === host0, 60_000), 'hostname restored live').toBe(true);
    expect(sh(DUT, 'uci export system'), 'system byte-exact').toBe(sys0);
    proof(rowId('FB-IMPORT'), 'Apply with Keep makes the setting byte-exact as in the file');
    const other = join(mkdtempSync(join(tmpdir(), 'fbimp-')), 'other.json');
    writeFileSync(other, '{"name":"not a snapshot"}');
    await page.locator('.sfi-input').setInputFiles(other);
    await expect(page.locator('.toast').filter({ hasText: 'This is not a Flux snapshot file, or it is damaged.' }).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(uciChanges(DUT)).toBe('');
    proof(rowId('FB-IMPORT'), 'a file that is no snapshot is refused');
  } finally {
    if (sh(DUT, 'uci export system') !== sys0) sh(DUT, `uci import system <<'EOF'\n${sys0}\nEOF\nuci commit system; /etc/init.d/system reload`);
  }
  // The download took a snapshot on the router: delete only what this test added.
  for (const id of sh(DUT, 'ls /etc/flux/snapshots 2>/dev/null; true').split('\n').filter((x) => x && !ids0.split('\n').includes(x) && x !== 'index.json')) {
    trySh(DUT, `ubus call flux.snapshot delete '{"id":"${id.replace(/\.json$/, '')}"}'`);
  }
});

test(`@mutate @gwlast ${rowId('FW-UPV')} Upload & verify the 25.12.7 sysupgrade image: same bytes on the router, check passes, Cancel cleans up (never flashed)`, async ({ page }) => {
  test.setTimeout(600_000);
  // The tester names the image every run (tests/hil/lib/firmware.ts): never a stock default.
  const { path: IMG, sha: want } = firmwareImage();
  const boot0 = sh(DUT, 'cat /proc/sys/kernel/random/boot_id');
  await signIn(page, DUT);
  await openRoute(page, 'firmware-backup');
  await main(page).getByLabel('Firmware image').setInputFiles(IMG);
  await main(page).getByRole('button', { name: 'Upload & verify' }).click();
  const flash = main(page).getByRole('button', { name: 'Flash now' });
  await expect(flash, 'image accepted: Flash is offered').toBeVisible({ timeout: 300_000 });
  const onRouter = sh(DUT, 'sha256sum /tmp/firmware.bin | cut -d" " -f1');
  console.log(`FW-UPV sha256 local ${want.slice(0, 16)}… router ${onRouter.slice(0, 16)}…; page: ${(await main(page).innerText()).replace(/\s+/g, ' ').match(/(Image|Checksum|SHA|valid)[^.]{0,160}/i)?.[0] ?? ''}`);
  expect(onRouter, 'the router holds the exact image').toBe(want);
  const test0 = sh(DUT, 'ubus call rpc-sys upgrade_test 2>&1; true');
  console.log(`FW-UPV router upgrade_test: ${test0.replace(/\s+/g, ' ').slice(0, 200)}`);
  expect(test0).toMatch(/"code": 0/);
  proof(rowId('FW-UPV'), "the image on the router is the same, byte for byte, and passes the router's own check");
  await flash.click();
  const sure = page.getByRole('dialog', { name: 'Flash this firmware?' });
  await expect(sure).toContainText('restarts');
  await sure.getByRole('button', { name: 'Cancel' }).click();
  await expect(sure).toHaveCount(0);
  expect(sh(DUT, 'pgrep -f "[s]ysupgrade"; true'), 'nothing was started').toBe('');
  proof(rowId('FW-UPV'), 'Flash now is offered and asks before it does anything');
  await main(page).getByRole('button', { name: 'Cancel' }).click();
  expect(await waitFor(() => !trySh(DUT, 'ls /tmp/firmware.bin 2>/dev/null')?.trim(), 30_000), 'Cancel removed the image').toBe(true);
  await expect(flash).toHaveCount(0);
  expect(sh(DUT, 'cat /proc/sys/kernel/random/boot_id'), 'not flashed / rebooted').toBe(boot0);
  proof(rowId('FW-UPV'), 'Cancel removes the image; the router did not restart');
  expect(uciChanges(DUT)).toBe('');
});

test(`@mutate @gwlast ${rowId('A-SHOWPW')} Administration password: Show password reveals the typed text, Hide hides it, nothing written`, async ({ page }) => {
  const shadow0 = sh(DUT, 'grep "^root:" /etc/shadow');
  const cfg0 = etcSnap();
  await signIn(page, DUT);
  await openRoute(page, 'administration');
  const field = main(page).locator('input[type=password], input[data-pw]').first();
  await field.fill('NotSaved-123!x');
  const show = main(page).getByRole('button', { name: 'Show password' }).first();
  await show.click();
  const shownType = await main(page).getByRole('button', { name: 'Hide password' }).first().evaluate((b) => (b.parentElement?.querySelector('input') as HTMLInputElement | null)?.type ?? '?');
  expect(shownType, 'revealed as text').toBe('text');
  await main(page).getByRole('button', { name: 'Hide password' }).first().click();
  const hiddenType = await main(page).getByRole('button', { name: 'Show password' }).first().evaluate((b) => (b.parentElement?.querySelector('input') as HTMLInputElement | null)?.type ?? '?');
  expect(hiddenType, 'hidden again').toBe('password');
  await field.fill('');
  expect(sh(DUT, 'grep "^root:" /etc/shadow'), 'root password untouched').toBe(shadow0);
  expect(etcSnap(), 'no /etc/config file changed').toBe(cfg0);
  expect(uciChanges(DUT)).toBe('');
});

test(`@mutate @gwreboot ${rowId('X-REBOOT')} Administration > Reboot router: real reboot, Flux reconnects, configs + world + uplink + Wi-Fi as before`, async ({ page }) => {
  test.setTimeout(900_000);
  const boot0 = sh(DUT, 'cat /proc/sys/kernel/random/boot_id');
  const cfg0 = etcSnap();
  const world0 = sh(DUT, 'md5sum /etc/apk/world');
  const ssids0 = sh(DUT, "iwinfo | grep ESSID | sed 's/.*ESSID: //' | sort");
  await signIn(page, DUT);
  await openRoute(page, 'administration');
  await main(page).getByRole('button', { name: 'Reboot router' }).click();
  await page.getByRole('dialog', { name: 'Reboot router now?' }).getByRole('button', { name: 'Reboot now' }).click();
  const t0 = Date.now();
  expect(await waitFor(() => (trySh(DUT, 'cat /proc/sys/kernel/random/boot_id', 8000) ?? boot0).trim() !== boot0.trim(), 420_000, 10_000), 'the router rebooted').toBe(true);
  console.log(`X-REBOOT back on SSH after ${Math.round((Date.now() - t0) / 1000)} s; uptime ${sh(DUT, 'cut -d. -f1 /proc/uptime')} s`);
  // Flux shows the reboot state and reconnects by itself (sign-in again is acceptable after a reboot).
  await expect(page.locator('.main, body')).not.toContainText('Router unreachable', { timeout: 300_000 });
  expect(await waitFor(() => /[1-9] packets received/.test(trySh(DUT, 'ping -c2 -W3 1.1.1.1', 20_000) ?? ''), 240_000, 10_000), 'uplink back').toBe(true);
  expect(await waitFor(() => sh(DUT, "iwinfo | grep ESSID | sed 's/.*ESSID: //' | sort") === ssids0, 180_000, 10_000), 'same SSIDs on air').toBe(true);
  expect(etcSnap(), 'every /etc/config file as before').toBe(cfg0);
  expect(sh(DUT, 'md5sum /etc/apk/world'), 'apk world as before').toBe(world0);
  expectColumn(); // an AP is still in its mesh mode after the reboot
  await signIn(page, DUT);
  await expect(main(page)).toBeVisible();
  console.log(`X-REBOOT Flux after reboot: ${(await page.locator('header, .topbar').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160)}`);
});

test(`@mutate @gwlast ${rowId('FW-UPV-BAD')} Upload & verify an image the router refuses: its reason shown, no Flash, Choose another file cleans up`, async ({ page }) => {
  test.setTimeout(600_000);
  // The right image without its end: the router's own check refuses it.
  const BAD_IMG = join(mkdtempSync(join(tmpdir(), 'fwbad-')), 'cut.bin');
  writeFileSync(BAD_IMG, firmwareImage().bytes.subarray(0, 3 << 20));
  const boot0 = sh(DUT, 'cat /proc/sys/kernel/random/boot_id');
  await signIn(page, DUT);
  await openRoute(page, 'firmware-backup');
  await main(page).getByLabel('Firmware image').setInputFiles(BAD_IMG);
  await main(page).getByRole('button', { name: 'Upload & verify' }).click();
  await expect(main(page).getByText('Image check failed.', { exact: false }), 'the router\'s own refusal is shown').toBeVisible({ timeout: 300_000 });
  proof(rowId('FW-UPV-BAD'), "the router's own reason is shown");
  console.log(`FW-UPV-BAD Flux shows: ${(await main(page).getByText('Image check failed.', { exact: false }).innerText()).replace(/\s+/g, ' ').slice(0, 220)}`);
  await expect(main(page).getByRole('button', { name: 'Flash now' }), 'no Flash for a refused image').toHaveCount(0);
  proof(rowId('FW-UPV-BAD'), 'no Flash button');
  expect(await waitFor(() => !trySh(DUT, 'ls /tmp/firmware.bin 2>/dev/null')?.trim(), 30_000), 'HW-48: the refused image is removed from RAM at once').toBe(true);
  proof(rowId('FW-UPV-BAD'), 'the refused image is removed from memory at once');
  await main(page).getByRole('button', { name: 'Choose another file' }).click();
  expect(sh(DUT, 'cat /proc/sys/kernel/random/boot_id'), 'not flashed').toBe(boot0);
});

// Factory reset is NEVER performed in HIL (CLAUDE.md #9). This proves the guard only: the confirm states the
// consequence, Erase stays disabled until RESET is typed, Cancel runs nothing.
test(`@gwlast ${rowId('FR-GUARD')} Factory reset… confirm guards the wipe; Cancel runs nothing (never pressed)`, async ({ page }) => {
  const boot0 = sh(DUT, 'cat /proc/sys/kernel/random/boot_id');
  const etc0 = etcSnap();
  await signIn(page, DUT);
  await openRoute(page, 'firmware-backup');
  await main(page).getByRole('button', { name: 'Factory reset…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Factory Reset Router?' });
  await expect(dlg).toContainText('permanently wipes all settings');
  await expect(dlg).toContainText('passwords, Wi-Fi networks, and installed packages');
  await expect(dlg).toContainText('192.168.1.1');
  proof(rowId('FR-GUARD'), 'the dialog says what is lost and at which address the router comes back');
  const erase = dlg.getByRole('button', { name: 'Erase & Reset' });
  await expect(erase, 'disabled until RESET is typed').toBeDisabled();
  await dlg.getByRole('textbox').fill('reset');
  await expect(erase, 'lower-case is not enough').toBeDisabled();
  for (const w of ['RESE', 'RESET1', 'ERASE']) {
    await dlg.getByRole('textbox').fill(w);
    await expect(erase, w).toBeDisabled();
  }
  await dlg.getByRole('textbox').fill('RESET');
  await expect(erase, 'the exact word').toBeEnabled();
  await dlg.getByRole('textbox').fill('');
  proof(rowId('FR-GUARD'), 'Erase & Reset stays off until the word is typed exactly');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toHaveCount(0);
  await page.waitForTimeout(3000);
  expect(sh(DUT, 'cat /proc/sys/kernel/random/boot_id'), 'no reboot').toBe(boot0);
  expect(etcSnap(), '/etc/config untouched').toBe(etc0);
  expect(sh(DUT, 'ps w | grep -cE "[f]irstboot|[j]ffs2reset|[f]actoryreset"; true').trim(), 'no reset process').toBe('0');
  proof(rowId('FR-GUARD'), 'Cancel: the router did not restart, its settings are unchanged');
});

// A-PW (approved 2026-12-24): a temporary root password through Administration > Change password, verified on
// the router (shadow, rpcd login, blank refused, Flux sign-in), then removed (passwd -d root) and blank login checked.
const TMP_PW = 'FluxHil-Tmp#2026a';
const rootPw = (ip: string) => sh(ip, `awk -F: '$1=="root"{print ($2==""?"empty":"set")}' /etc/shadow`).trim();
const loginOk = (ip: string, pw: string) =>
  /ubus_rpc_session/.test(trySh(ip, `ubus call session login '{"username":"root","password":${JSON.stringify(pw)}}' 2>&1`) ?? '');
test(`@mutate @gwlast ${rowId('A-PW')} Administration Change password: router login takes it, blank refused; then removed`, async ({ page, browser }) => {
  test.setTimeout(300_000);
  expect(rootPw(DUT), 'starts with no password').toBe('empty');
  const cfg0 = etcSnap();
  try {
    await signIn(page, DUT);
    await openRoute(page, 'administration');
    await main(page).getByLabel('New password', { exact: true }).fill(TMP_PW);
    await main(page).getByLabel('Confirm', { exact: true }).fill(TMP_PW);
    await main(page).getByRole('button', { name: 'Change password' }).click();
    await expect(page.locator('.toast').filter({ hasText: /Password changed|password/i }).first()).toBeVisible({ timeout: 60_000 });
    expect(await waitFor(() => rootPw(DUT) === 'set', 30_000), 'shadow field set').toBe(true);
    expect(loginOk(DUT, TMP_PW), 'rpcd login with the new password').toBe(true);
    expect(loginOk(DUT, ''), 'blank login refused').toBe(false);
    expect(etcSnap(), 'no /etc/config file changed').toBe(cfg0);
    expect(uciChanges(DUT)).toBe('');
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const p2 = await ctx.newPage();
    await signIn(p2, DUT, '', TMP_PW);
    await ctx.close();
  } finally {
    if (rootPw(DUT) !== 'empty') { console.log(`A-PW: removing the temporary root password on ${DUT}`); sh(DUT, 'passwd -d root >/dev/null 2>&1; true'); }
  }
  expect(rootPw(DUT), 'shadow field empty again').toBe('empty');
  expect(loginOk(DUT, ''), 'blank login works again').toBe(true);
});
