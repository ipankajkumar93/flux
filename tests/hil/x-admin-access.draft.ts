// A13 System > Administration on the Gateway (R1):
//  - NTP: remove a server chip, Save NTP → uci list + ntpd's -p peers; add it back; NTP client off →
//    ntpd stops, on → runs again. system byte-exact after.
//  - Sync with browser: the router clock is set 1 h wrong by hand; one click brings it within 5 s.
//  - SSH: a throw-away key pasted in "Authorized SSH Keys" logs in (key only); "Password
//    authentication" off → dropbear runs with -s (the lab key keeps SSH working); all undone,
//    dropbear + authorized_keys byte-exact.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sh, trySh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { armWayBack, callOffWayBack } from './lib/timedRestore';

test.beforeAll(expectColumn);
// Without this computer the router puts its web and SSH settings back after 20 minutes.
test.beforeEach(() =>
  armWayBack(DUT, ['/etc/config/uhttpd', '/etc/config/dropbear', '/etc/dropbear/authorized_keys'], 1200)
);
test.afterEach(() => expect(callOffWayBack(DUT), 'the way back was not needed').toBe(true));

const main = (page: Page) => page.locator('.main');
const NTP3 = '3.openwrt.pool.ntp.org';
const ntpdArgs = () => trySh(DUT, 'for p in $(pidof ntpd); do tr "\\0" " " < /proc/$p/cmdline; echo; done; true') ?? '';
const dropbearArgs = () => sh(DUT, 'for p in $(pidof dropbear); do tr "\\0" " " < /proc/$p/cmdline; echo; done; true');
const keyDir = mkdtempSync(join(tmpdir(), 'hil-a13-'));
const KEY = join(keyDir, 'k');

let sys0 = '';
let db0 = '';
let ak0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  sys0 = sh(DUT, 'uci export system');
  db0 = sh(DUT, 'uci export dropbear');
  ak0 = sh(DUT, 'cat /etc/dropbear/authorized_keys');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'hil-a13-throwaway', '-f', KEY]);
});
test.afterAll(() => {
  // Back to the start, whatever happened (the lab key always works).
  if (sh(DUT, 'uci export system') !== sys0) {
    console.log('A13 afterAll: restoring system');
    sh(DUT, `uci import system <<'EOF'\n${sys0}\nEOF\nuci commit system; /etc/init.d/sysntpd restart; true`);
  }
  if (sh(DUT, 'uci export dropbear') !== db0) {
    console.log('A13 afterAll: restoring dropbear');
    sh(DUT, `uci import dropbear <<'EOF'\n${db0}\nEOF\nuci commit dropbear; /etc/init.d/dropbear restart; true`);
  }
  if (sh(DUT, 'cat /etc/dropbear/authorized_keys') !== ak0) {
    console.log('A13 afterAll: restoring authorized_keys');
    sh(DUT, `cat > /etc/dropbear/authorized_keys <<'EOF'\n${ak0}\nEOF\nchmod 600 /etc/dropbear/authorized_keys`);
  }
  rmSync(keyDir, { recursive: true, force: true });
});

async function done(page: Page, text: string) {
  await expect(page.locator('.toast').filter({ hasText: text }).first(), `"${text}"`).toBeVisible({ timeout: 150_000 });
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000), 'nothing left staged').toBe(true);
  await expect(page.locator('.toast').filter({ hasText: text })).toHaveCount(0, { timeout: 20_000 });
}
/** Logs in with only `-i key` (no key: public key off) and says how dropbear let it in. */
function login(key: string | null): 'pubkey' | 'blank' | 'refused' {
  const mark = `hil-a13-${Date.now()}`;
  const opts = [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=8',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'UserKnownHostsFile=tests/hil/.results/known_hosts',
    ...(key ? ['-o', 'IdentitiesOnly=yes', '-i', key] : ['-o', 'PubkeyAuthentication=no'])
  ];
  try {
    execFileSync('ssh', [...opts, `root@${DUT}`, `logger -t hil ${mark}`], { encoding: 'utf8', timeout: 20_000 });
  } catch {
    return 'refused';
  }
  const log = sh(
    DUT,
    `logread | grep -B3 ${mark} | grep -E "dropbear.*(Pubkey auth succeeded|blank password)" | tail -1; true`
  );
  return /Pubkey auth succeeded/.test(log) ? 'pubkey' : 'blank';
}

test(`@mutate @risky @admssh ${rowId('A13')} Administration: NTP servers + on/off, Sync with browser, SSH keys + password login → system/dropbear; byte-exact after`, async ({
  page
}) => {
  test.setTimeout(900_000);
  await signIn(page, DUT);
  await openRoute(page, 'administration');
  const btn = (n: string) => main(page).getByRole('button', { name: n, exact: true });
  const toggle = (n: string) => main(page).getByRole('checkbox', { name: n, exact: true });

  // NTP: drop the 4th server; ntpd restarts without it.
  expect(ntpdArgs(), 'ntpd peers before').toContain(NTP3);
  // The router's own list (an Adopted AP has the Gateway first, set at join): expectations derive from it.
  const ntp0 = sh(DUT, 'uci get system.ntp.server').trim();
  await btn(`Remove ${NTP3}`).click();
  await btn('Save NTP').click();
  await done(page, 'NTP time servers updated');
  expect(sh(DUT, 'uci get system.ntp.server').trim()).toBe(
    ntp0
      .split(' ')
      .filter((x) => x !== NTP3)
      .join(' ')
  );
  expect(
    await waitFor(() => /ntpd/.test(ntpdArgs()) && !ntpdArgs().includes(NTP3), 30_000),
    'ntpd runs without it'
  ).toBe(true);
  // Add it back via the tag field.
  const servers = main(page).getByRole('textbox', { name: 'NTP servers' });
  await servers.fill(NTP3);
  await servers.press('Enter');
  await expect(btn(`Remove ${NTP3}`)).toBeVisible();
  await btn('Save NTP').click();
  await done(page, 'NTP time servers updated');
  expect(await waitFor(() => ntpdArgs().includes(NTP3), 30_000), 'ntpd uses it again').toBe(true);
  // NTP client off → ntpd gone; on → back.
  await toggle('Enable NTP client').uncheck({ force: true });
  await btn('Save NTP').click();
  await done(page, 'NTP time servers updated');
  expect(sh(DUT, 'uci get system.ntp.enabled')).toBe('0');
  expect(await waitFor(() => !/ntpd/.test(ntpdArgs()), 30_000), 'ntpd stopped').toBe(true);
  await toggle('Enable NTP client').check({ force: true });
  await btn('Save NTP').click();
  await done(page, 'NTP time servers updated');
  expect(await waitFor(() => ntpdArgs().includes(NTP3), 30_000), 'ntpd runs again').toBe(true);
  proof(rowId('A13'), 'NTP off stops the time service, on starts it');
  expect(sh(DUT, 'uci export system'), 'system byte-exact after NTP').toBe(sys0);

  // Sync with browser: put the clock 1 h back, then one click.
  sh(DUT, 'date -s "@$(( $(date +%s) - 3600 ))" >/dev/null');
  const off = () => Math.abs(Number(sh(DUT, 'date +%s')) - Math.floor(Date.now() / 1000));
  expect(off(), 'clock is wrong now').toBeGreaterThan(3000);
  await btn('Sync with browser').click();
  await expect(page.locator('.toast').filter({ hasText: 'Router clock synced' }).first()).toBeVisible({
    timeout: 30_000
  });
  expect(off(), 'router clock within 5 s of the browser').toBeLessThanOrEqual(5);
  proof(rowId('A13'), 'Sync with browser sets a clock that was an hour off');

  // SSH: add a throw-away key, then turn password login off: blank-password logins stop (-s) and
  // only keys get in, the new key included.
  expect(login(null), 'start: blank password lets root in').toBe('blank');
  const keys = main(page).getByRole('textbox', { name: 'Authorized SSH Keys' });
  const pub = readFileSync(`${KEY}.pub`, 'utf8').trim();
  const before = await keys.inputValue();
  expect(before.trim(), "the box shows the router's keys").toBe(ak0.trim());
  await keys.fill(`${before.trimEnd()}\n${pub}`);
  await toggle('Password authentication').uncheck({ force: true });
  await btn('Save SSH').click();
  await done(page, 'SSH settings saved');
  expect(sh(DUT, 'cat /etc/dropbear/authorized_keys')).toContain(pub);
  expect(sh(DUT, 'uci get dropbear.main.PasswordAuth')).toBe('off');
  expect(await waitFor(() => / -s( |$)/.test(dropbearArgs()), 30_000), 'dropbear refuses passwords (-s)').toBe(true);
  expect(login(null), 'no key: refused now').toBe('refused');
  expect(login(KEY), 'the new key logs in by public key').toBe('pubkey');
  proof(rowId('A13'), 'a new key signs in');
  expect(trySh(DUT, 'echo lab-ok'), 'lab key still works').toBe('lab-ok');
  expect(login(null), 'a password is refused').toBe('refused');
  proof(rowId('A13'), 'password login off: a password is refused, the key still signs in');

  // Undo both in one save.
  await toggle('Password authentication').check({ force: true });
  await keys.fill(before);
  await btn('Save SSH').click();
  await done(page, 'SSH settings saved');
  expect(await waitFor(() => !/ -s( |$)/.test(dropbearArgs()), 30_000), 'passwords allowed again').toBe(true);
  expect(login(null), 'blank password works again').toBe('blank');
  expect(sh(DUT, 'uci export dropbear'), 'dropbear byte-exact').toBe(db0);
  expect(sh(DUT, 'cat /etc/dropbear/authorized_keys'), 'authorized_keys byte-exact').toBe(ak0);
  proof(rowId('A13'), 'back on: settings and key file as before');
});

// A14: "Allow root password login" off → dropbear runs with -g (root may not use a password; keys
// still work), on → back; dropbear byte-exact. The lab key keeps SSH open throughout.
test(`@mutate @risky @admssh ${rowId('A14')} Administration: Allow root password login off/on → dropbear -g, blank root login refused then allowed`, async ({
  page
}) => {
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await openRoute(page, 'administration');
  const toggle = main(page).getByRole('checkbox', { name: 'Allow root password login', exact: true });
  const save = main(page).getByRole('button', { name: 'Save SSH', exact: true });
  expect(login(null), 'start: blank password lets root in').toBe('blank');
  // The lockout guard needs a key to exist before any password login is turned off (the lab key is one).
  expect(ak0.trim(), 'authorized_keys holds the lab key').not.toBe('');
  await expect(toggle).toBeChecked();
  await toggle.uncheck({ force: true });
  await save.click();
  await done(page, 'SSH settings saved');
  expect(sh(DUT, 'uci get dropbear.main.RootPasswordAuth')).toBe('off');
  expect(await waitFor(() => / -g( |$)/.test(dropbearArgs()), 30_000), `dropbear -g (${dropbearArgs()})`).toBe(true);
  expect(login(null), 'blank root password refused').toBe('refused');
  expect(trySh(DUT, 'echo lab-ok'), 'key login still works').toBe('lab-ok');
  proof(rowId('A14'), 'root password login off: refused, the key still signs in');

  await toggle.check({ force: true });
  await save.click();
  await done(page, 'SSH settings saved');
  expect(await waitFor(() => !/ -g( |$)/.test(dropbearArgs()), 30_000), 'root password login allowed again').toBe(true);
  expect(login(null), 'blank password works again').toBe('blank');
  proof(rowId('A14'), 'on: accepted again');
  expect(sh(DUT, 'uci export dropbear'), 'dropbear byte-exact').toBe(db0);
  expect(sh(DUT, 'cat /etc/dropbear/authorized_keys'), 'authorized_keys byte-exact').toBe(ak0);
  proof(rowId('A14'), 'settings as before');
});
