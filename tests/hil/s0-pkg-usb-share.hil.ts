// PK-KSMBD + PK-DLNA (Gateway R1), USB Storage & Sharing. Neither lab router has USB storage attached
// (verified), so these rows check the honest no-drive path:
// ksmbd-server / minidlna from Software → the service is installed (init script + config) → the panel
// leaves its install hint, the page says no USB storage is attached, and turning sharing on is refused
// ("Choose a folder on an attached drive first") with nothing written to uci → Software Remove →
// world back, the panel shows its install hint again (a leftover /etc/config/<x> must not read as
// installed: usb.ts treats "config readable" as installed, HW-36 pattern).
import { test, expect, type Page } from '@playwright/test';
import { GW, sh, trySh, uciChanges, waitFor } from './lib/router';
import { proof } from './lib/proof';
import { ON_AP, expectColumn } from './lib/dut';
import { signIn, openRoute } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const world = () => sh(GW, 'cat /etc/apk/world');
const configs = () => sh(GW, 'ls /etc/config');
const NEED_DRIVE = 'Choose a folder on an attached drive first';
let world0 = '';
let all0 = '';
let configs0 = '';

interface Svc {
  id: string;
  pkg: string;
  config: string;
  init: string;
  daemon: string;
  heading: string;
  hint: string;
  toggle: string;
}
const KSMBD: Svc = {
  id: 'PK-KSMBD',
  pkg: 'ksmbd-server',
  config: 'ksmbd',
  init: '/etc/init.d/ksmbd',
  daemon: 'ksmbd.mountd',
  heading: 'Network file sharing (SMB)',
  hint: ') to share files with Windows, macOS and phones.',
  toggle: 'Share over the network'
};
const DLNA: Svc = {
  id: 'PK-DLNA',
  pkg: 'minidlna',
  config: 'minidlna',
  init: '/etc/init.d/minidlna',
  daemon: 'minidlnad',
  heading: 'Media server (DLNA)',
  hint: 'to stream media to TVs and players.',
  toggle: 'Stream media'
};

const panel = (page: Page, s: Svc) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: s.heading, exact: true }) });

test.describe.configure({ mode: 'serial' });
test.skip(ON_AP, 'Gateway rows');
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(GW)).toBe('');
  world0 = world();
  all0 = sh(GW, 'apk info | sort');
  configs0 = configs();
  expect(
    sh(GW, 'apk info -e ksmbd-server minidlna samba4-server; true').trim(),
    'starts without SMB / DLNA servers'
  ).toBe('');
  expect(
    sh(GW, "grep -cE '^/dev/(sd|mmcblk|nvme)|^[^ ]+ /(mnt|media)/' /proc/mounts; true").trim(),
    'no USB storage mounted'
  ).toBe('0');
});
test.afterAll(() => {
  for (const s of [KSMBD, DLNA]) {
    if (sh(GW, `apk info -e ${s.pkg}; true`).trim()) {
      console.log(`${s.id} afterAll: stopping + removing ${s.pkg}`);
      trySh(GW, `${s.init} stop; apk del ${s.pkg}`, 180_000);
    }
  }
  if (configs() !== configs0) trySh(GW, 'rm -f /etc/config/ksmbd /etc/config/minidlna');
});

async function exercise(page: Page, s: Svc): Promise<void> {
  await signIn(page, GW);
  await openRoute(page, 'usb-storage');
  await expect(main(page)).toContainText('No USB storage detected.');
  await expect(panel(page, s), 'install hint before install').toContainText(s.hint);

  await openRoute(page, 'software');
  await main(page)
    .getByRole('button', { name: `Install ${s.pkg}`, exact: true })
    .click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: `Installed ${s.pkg}` })
      .first()
  ).toBeVisible({ timeout: 400_000 });
  console.log(`${s.id} files: ${sh(GW, `apk info -L ${s.pkg} | grep -E "bin/|init.d|config"`).replace(/\n/g, ' ')}`);
  expect(trySh(GW, `test -x ${s.init}`), `${s.init} installed`).not.toBeNull();
  expect(trySh(GW, `test -f /etc/config/${s.config}`), `/etc/config/${s.config} installed`).not.toBeNull();
  proof(s.id, 'Install brings the package and its service');
  const stock = sh(GW, `uci export ${s.config}`);
  console.log(
    `${s.id} stock uci:\n${stock}\n${s.id} enabled at boot: ${trySh(GW, `${s.init} enabled`) !== null}; ${s.daemon} running: ${(trySh(GW, `pidof ${s.daemon}`) ?? '').trim() !== ''}`
  );

  await openRoute(page, 'usb-storage');
  await expect(main(page)).toContainText('No USB storage detected.');
  await expect(main(page).locator('.panel-h .statechip').first()).toHaveText('0 mounted');
  const p = panel(page, s);
  await expect(p, 'install hint gone').not.toContainText(s.hint);
  await expect(p.locator('.panel-h .statechip'), 'nothing shared yet').toHaveText('Off');
  await expect(p.getByRole('combobox'), 'no drive to pick').toHaveCount(0);
  proof(s.id, 'without a drive the page says so');

  // Turning sharing on without a drive is refused and writes nothing.
  const toggle = p.locator('.form-row').filter({ hasText: s.toggle }).locator('input[type=checkbox]');
  const pathBox = p.locator('input[type=text]');
  const path0 = await pathBox.inputValue();
  const on0 = await toggle.isChecked();
  await toggle.check({ force: true });
  await pathBox.fill('/mnt/usb');
  await p.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('.toast').filter({ hasText: NEED_DRIVE }).first(), 'refused without a drive').toBeVisible({
    timeout: 30_000
  });
  proof(s.id, 'sharing without a drive is refused with a message');
  await page.waitForTimeout(3000);
  expect(uciChanges(GW), 'nothing staged').toBe('');
  expect(sh(GW, `uci export ${s.config}`), `${s.config} uci untouched`).toBe(stock);
  proof(s.id, 'nothing is written');
  // Back to the loaded values, so the unsaved-changes guard has nothing to ask about.
  await pathBox.fill(path0);
  await toggle.setChecked(on0, { force: true });
  console.log(
    `${s.id} after the refused Apply: ${s.daemon} running ${(trySh(GW, `pidof ${s.daemon}`) ?? '').trim() !== ''}`
  );

  await openRoute(page, 'software');
  await main(page).getByRole('searchbox', { name: 'Search packages' }).fill(s.pkg);
  const row = main(page)
    .locator('tr')
    .filter({ has: page.locator('b', { hasText: new RegExp(`^${s.pkg}$`) }) })
    .filter({ has: page.getByRole('button', { name: 'Remove' }) })
    .first();
  await row.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: `Removed ${s.pkg}` })
      .first()
  ).toBeVisible({ timeout: 240_000 });
  expect(await waitFor(() => world() === world0, 60_000), '/etc/apk/world as at the start').toBe(true);
  expect(
    await waitFor(() => (trySh(GW, `pidof ${s.daemon}`) ?? '').trim() === '', 60_000),
    `${s.daemon} not running after removal`
  ).toBe(true);
  console.log(`${s.id} left by apk: ${trySh(GW, `ls -la /etc/config/${s.config} 2>/dev/null`) ?? 'no config'}`);
  await openRoute(page, 'usb-storage');
  await expect(panel(page, s), 'install hint again after removal').toContainText(s.hint);
  expect(sh(GW, 'apk info | sort'), 'the same packages as before').toBe(all0);
  proof(s.id, 'Remove puts the package list back');
}

test('@mutate @pkksmbd PK-KSMBD SMB: install ksmbd-server, no drive → honest state, share refused, uninstall', async ({
  page
}) => {
  test.setTimeout(900_000);
  await exercise(page, KSMBD);
});

test('@mutate @pkdlna PK-DLNA DLNA: install minidlna, no drive → honest state, share refused, uninstall', async ({
  page
}) => {
  test.setTimeout(900_000);
  await exercise(page, DLNA);
});
