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
import { DUT, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

test(`@a6 ${rowId('A6')} Download backup: a real sysupgrade archive of /etc/config matching the router; no copy left in /tmp`, async ({
  page
}) => {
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
    await expect(page.locator('.toast').filter({ hasText: 'Backup downloaded' }).first()).toBeVisible({
      timeout: 30_000
    });
    const host = sh(DUT, 'uci get system.@system[0].hostname').trim();
    console.log(`A6 file ${d.suggestedFilename()}`);
    expect(d.suggestedFilename()).toMatch(new RegExp(`^backup-${host}-\\d{4}-\\d{2}-\\d{2}\\.tar\\.gz$`));
    const list = execFileSync('tar', ['tzf', file]).toString().split('\n').filter(Boolean);
    for (const c of ['network', 'wireless', 'dhcp', 'firewall', 'system', 'flux'])
      expect(list, `lists etc/config/${c}`).toContain(`etc/config/${c}`);
    // Same content as on the router, file by file.
    execFileSync('tar', ['xzf', file, '-C', dir, 'etc/config']);
    for (const c of sh(DUT, 'ls /etc/config')
      .split('\n')
      .filter((n) => !n.endsWith('.apk-new'))) {
      expect(readFileSync(join(dir, 'etc/config', c), 'utf8').trimEnd(), `etc/config/${c} matches the router`).toBe(
        sh(DUT, `cat /etc/config/${c}`)
      );
    }
    proof(rowId('A6'), "the file is an archive sysupgrade can read; its settings equal the router's");
    console.log(
      `A6 archive: ${list.length} entries; /etc/config files: ${list.filter((l) => l.startsWith('etc/config/')).length}`
    );
    expect(sh(DUT, 'ls /tmp/flux-backup.tar.gz 2>/dev/null || echo none').trim(), 'no copy left in /tmp').toBe('none');
    proof(rowId('A6'), "no copy stays in the router's memory");
    if (!ON_AP) {
      // The same request: with the rights of a signed-in page there is a file, with an open session without rights none.
      const session = (args: string) =>
        (JSON.parse(sh(DUT, `ubus call session ${args}`)) as { ubus_rpc_session: string }).ubus_rpc_session;
      const good = session(`login '{"username":"root","password":""}'`);
      const poor = session(`create '{"timeout":120}'`);
      const ask = async (id: string, cgi: string) => {
        const r = await page.request.post(`https://${DUT}/cgi-bin/${cgi}`, {
          form: { sessionid: id, path: '/etc/config/system', filename: 'x' },
          ignoreHTTPSErrors: true
        });
        return { status: r.status(), body: await r.body() };
      };
      try {
        expect((await ask(good, 'cgi-backup')).body.subarray(0, 2).toString('hex'), 'with rights: a gzip archive').toBe(
          '1f8b'
        );
        for (const id of [poor, '0'.repeat(32)])
          for (const cgi of ['cgi-backup', 'cgi-download']) {
            const r = await ask(id, cgi);
            expect(r.status, `${cgi} without rights`).toBe(403);
            expect(r.body.toString('latin1')).not.toContain('config system');
            expect(r.body.subarray(0, 2).toString('hex')).not.toBe('1f8b');
          }
      } finally {
        for (const id of [good, poor]) sh(DUT, `ubus call session destroy '{"ubus_rpc_session":"${id}"}'`);
      }
      proof('A6', 'a session without rights gets no file');
    }
    expect(uciChanges(DUT), 'nothing staged').toBe('');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
