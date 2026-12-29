// A6 System & Admin > Firmware & Backup > Download backup on the Gateway (R1), read-only for config:
// the downloaded archive is a real sysupgrade backup (it lists /etc/config and its files match the
// router's own), and the router keeps no copy of it in /tmp afterwards (it holds secrets, C-74).
// The archive is read in a private temp folder and deleted at once (it carries the lab Wi-Fi key).
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sh, uciChanges } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';

test.beforeAll(expectColumn);

test(`@a6 ${rowId('A6')} Download backup: a real sysupgrade archive of /etc/config matching the router; no copy left in /tmp`, async ({ page }) => {
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), 'flux-hil-backup-'));
  try {
    await signIn(page, DUT);
    await openRoute(page, 'firmware-backup');
    const dl = page.waitForEvent('download', { timeout: 120_000 });
    await page.locator('.main').getByRole('button', { name: 'Download backup' }).click();
    const d = await dl;
    const file = join(dir, d.suggestedFilename());
    await d.saveAs(file);
    await expect(page.locator('.toast').filter({ hasText: 'Backup downloaded' }).first()).toBeVisible({ timeout: 30_000 });
    const host = sh(DUT, 'uci get system.@system[0].hostname').trim();
    console.log(`A6 file ${d.suggestedFilename()}`);
    expect(d.suggestedFilename()).toMatch(new RegExp(`^backup-${host}-\\d{4}-\\d{2}-\\d{2}\\.tar\\.gz$`));
    const list = execFileSync('tar', ['tzf', file]).toString().split('\n').filter(Boolean);
    for (const c of ['network', 'wireless', 'dhcp', 'firewall', 'system', 'flux']) expect(list, `lists etc/config/${c}`).toContain(`etc/config/${c}`);
    // Same content as on the router, file by file.
    execFileSync('tar', ['xzf', file, '-C', dir, 'etc/config/network', 'etc/config/dhcp', 'etc/config/system']);
    for (const c of ['network', 'dhcp', 'system']) {
      expect(readFileSync(join(dir, 'etc/config', c), 'utf8').trimEnd(), `etc/config/${c} matches the router`).toBe(sh(DUT, `cat /etc/config/${c}`));
    }
    console.log(`A6 archive: ${list.length} entries; /etc/config files: ${list.filter((l) => l.startsWith('etc/config/')).length}`);
    expect(sh(DUT, 'ls /tmp/flux-backup.tar.gz 2>/dev/null || echo none').trim(), 'no copy left in /tmp').toBe('none');
    expect(uciChanges(DUT), 'nothing staged').toBe('');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
