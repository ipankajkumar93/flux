// System > Alerts on the Gateway (R1), nothing sent outside: settings land in uci flux.alerts, the
// ntfy secret lands only in the root-only secret file (never in UCI, never echoed back to the page),
// the mesh-offline check is a cron line while on, and Remove + off leave the router as it was.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect } from '@playwright/test';
import { sh, shIn, trySh, uciGet, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

const SECRET = '/etc/flux/alerts.secret';
const TOPIC = `flux-hil-${Date.now().toString(36)}-do-not-use`;
const TOKEN = 'tk_hil_lab_token_0123456789abcdef';

test.beforeAll(expectColumn);

// A row that fails half-way must not leave alerts on (a cron line, a secret file) on the router.
const now = () => ({
  cron: trySh(DUT, 'cat /etc/crontabs/root 2>/dev/null') ?? '',
  uci: trySh(DUT, 'uci show flux.alerts 2>/dev/null') ?? '',
  secret: trySh(DUT, `[ -e ${SECRET} ] && echo y || echo n`)?.trim() === 'y'
});
let start = { cron: '', uci: '', secret: false };
test.beforeAll(() => {
  start = now();
});
test.afterAll(() => {
  const end = now();
  if (!start.uci && end.uci) sh(DUT, 'uci -q delete flux.alerts; uci commit flux');
  if (!start.secret && end.secret) sh(DUT, `rm -f ${SECRET}`);
  if (start.cron && end.cron !== start.cron) {
    shIn(
      DUT,
      'cat > /tmp/hil.cron && [ -s /tmp/hil.cron ] && cat /tmp/hil.cron > /etc/crontabs/root; rm -f /tmp/hil.cron; /etc/init.d/cron restart',
      `${start.cron.trimEnd()}\n`
    );
  }
  expect({ ...now(), cron: now().cron.trim() }, 'alerts as at the start').toEqual({
    ...start,
    cron: start.cron.trim()
  });
});

test(`@mutate @a ${rowId('A10')} Alerts: settings in UCI, ntfy secret only in a 0600 file, cron while on; Remove + off restores`, async ({
  page
}) => {
  test.setTimeout(300_000);
  const cron0 = trySh(DUT, 'crontab -l 2>/dev/null') ?? '';
  const uci0 = trySh(DUT, 'uci show flux.alerts 2>/dev/null') ?? '';
  const secret0 = trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '';
  expect(uciChanges(DUT)).toBe('');
  await signIn(page, DUT);
  await openRoute(page, 'alerts');
  const main = page.locator('.main');
  const card = (has: RegExp | string) =>
    main.locator('.panel').filter({ has: page.getByRole('textbox', { name: has }) });
  const ntfy = card(/^Topic/);
  const events = main.locator('.panel').filter({ has: page.getByRole('heading', { name: 'Alert events' }) });
  // A channel first: the events card cannot be saved without one ("Set up ntfy or Telegram").
  await ntfy.getByRole('textbox', { name: /^Server/ }).fill('https://ntfy.sh');
  await ntfy.getByRole('textbox', { name: /^Topic/ }).fill(TOPIC);
  await ntfy.getByRole('textbox', { name: /^Access token/ }).fill(TOKEN);
  await ntfy.getByRole('button', { name: 'Save', exact: true }).click();
  expect(
    await waitFor(() => (trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TOPIC), 30_000),
    'ntfy secret written'
  ).toBe(true);
  await events.getByRole('checkbox', { name: 'Send alerts' }).check({ force: true });
  await events.getByRole('checkbox', { name: 'An access point goes offline' }).check({ force: true });
  await events.getByRole('checkbox', { name: 'A new device joins' }).uncheck({ force: true });
  await events.getByRole('textbox', { name: 'Quiet from' }).fill('23:00');
  await events.getByRole('textbox', { name: 'Quiet until' }).fill('07:00');
  await events.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await waitFor(() => uciGet(DUT, 'flux.alerts.enabled') === '1', 30_000)).toBe(true);
  expect([
    uciGet(DUT, 'flux.alerts.ev_mesh_offline'),
    uciGet(DUT, 'flux.alerts.ev_new_device'),
    uciGet(DUT, 'flux.alerts.quiet_from'),
    uciGet(DUT, 'flux.alerts.quiet_to')
  ]).toEqual(['1', '0', '23:00', '07:00']);
  proof(rowId('A10'), 'the settings are on the router');
  // Its own switch: off is saved in UCI and keeps the details; back on before the rest.
  for (const [want, saved] of [
    [false, '0'],
    [true, '1']
  ] as const) {
    const ntfySwitch = ntfy.getByRole('checkbox', { name: 'Send to ntfy' });
    await expect(ntfySwitch, 'not locked by the save before').toBeEnabled({ timeout: 20_000 });
    await ntfySwitch.setChecked(want, { force: true });
    // Saved at once, no Save button.
    expect(await waitFor(() => uciGet(DUT, 'flux.alerts.ntfy_enabled') === saved, 30_000), `ntfy switch ${saved}`).toBe(
      true
    );
  }
  // The secret: root-only file, not UCI.
  expect(sh(DUT, `ls -l ${SECRET}`).trim(), 'root-only (0600)').toMatch(/^-rw------- +1 root /);
  const secret = sh(DUT, `cat ${SECRET}`);
  expect(secret).toContain(TOPIC);
  expect(secret).toContain(TOKEN);
  expect(sh(DUT, 'uci show flux'), 'no secret in UCI').not.toMatch(new RegExp(`${TOPIC}|${TOKEN}`));
  expect(sh(DUT, 'crontab -l'), 'mesh-offline check scheduled').toContain(
    'flux.alerts call check_mesh # flux-alerts-mesh'
  );
  expect(uciChanges(DUT)).toBe('');
  // After reload the page shows ntfy configured but never echoes the token.
  await page.reload();
  await openRoute(page, 'alerts');
  await expect(main.getByRole('checkbox', { name: 'Send alerts' })).toBeChecked();
  expect(await main.innerText(), 'token not shown').not.toContain(TOKEN);
  const fieldValues = await main.locator('input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(fieldValues.join(' '), 'token not in any field').not.toContain(TOKEN);
  proof(rowId('A10'), 'the secret is only in its own file, readable by root only, and never shown');
  // Remove ntfy, alerts off.
  // Alerts off first (needs the channel still there to save), then remove ntfy.
  await events.getByRole('checkbox', { name: 'Send alerts' }).uncheck({ force: true });
  await events.getByRole('checkbox', { name: 'A new device joins' }).check({ force: true });
  await events.getByRole('textbox', { name: 'Quiet from' }).fill('');
  await events.getByRole('textbox', { name: 'Quiet until' }).fill('');
  await events.getByRole('button', { name: 'Save', exact: true }).click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Save|Confirm/ }), 3000);
  expect(await waitFor(() => uciGet(DUT, 'flux.alerts.enabled') === '0', 30_000)).toBe(true);
  await ntfy.getByRole('button', { name: 'Remove', exact: true }).click();
  await page
    .getByRole('dialog', { name: /Remove ntfy/ })
    .getByRole('button', { name: 'Remove' })
    .click();
  expect(
    await waitFor(() => !(trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TOPIC), 30_000),
    'ntfy secret removed'
  ).toBe(true);
  proof(rowId('A10'), 'Remove deletes the secret');
  expect(
    await waitFor(() => !sh(DUT, 'crontab -l 2>/dev/null || true').includes('flux-alerts-mesh'), 30_000),
    'cron line gone'
  ).toBe(true);
  proof(rowId('A10'), 'the check of the access points runs only while it is on');
  expect((trySh(DUT, 'crontab -l 2>/dev/null') ?? '').trim()).toBe(cron0.trim());
  console.log(
    'A10 flux.alerts before:',
    uci0 || '(none)',
    '\nafter:',
    sh(DUT, 'uci show flux.alerts 2>/dev/null || true'),
    '\nsecret before:',
    secret0 ? '(present)' : '(none)',
    'after:',
    trySh(DUT, `cat ${SECRET} 2>/dev/null`) ?? '(none)'
  );
  expect(uciChanges(DUT)).toBe('');
  // The UI's "off" keeps an off section + an empty secret file; put the lab back exactly as it was.
  if (!uci0) sh(DUT, 'uci -q delete flux.alerts; uci commit flux; true');
  if (!secret0) sh(DUT, `rm -f ${SECRET}`);
  expect(sh(DUT, 'uci show flux.alerts 2>/dev/null || true').trim(), 'flux.alerts as before').toBe(uci0.trim());
  proof(rowId('A10'), 'settings as before');
});
