// Services & Tasks on the Gateway: SVC-01 what must not be stopped | SVC-02 odd schedules and commands | SVC-03 a change
// from LuCI while the page is open | SVC-04 a service that cannot start. A service of the test's own (`hil-fault`) and
// the crontab, which is put back byte for byte. Nothing the owner uses is stopped.
import { expect, test, type Page } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { GW, configSnapshot, restoreConfigs, sh, shIn, trySh, uciChanges, waitFor } from './lib/router';
import { force, pressAnyway } from './lib/tamper';
import { chooseSchedule, farAway, scheduleList } from './lib/taskPage';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const CRON = '/etc/crontabs/root';
const BIN = '/tmp/hil-faultd';
const main = (page: Page) => page.locator('.main');
const crontab = () => sh(GW, `cat ${CRON}; echo .`);
const putCron = (text: string) => shIn(GW, `cat > ${CRON}; /etc/init.d/cron restart`, text);
let cron = '';
let before: Record<string, string> = {};

test.beforeEach(() => {
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  cron = crontab().slice(0, -1);
  expect(cron, 'the crontab was read').not.toBe('');
});
test.afterEach(() => {
  if (crontab().slice(0, -1) !== cron) putCron(cron);
  sh(
    GW,
    `[ ! -e /etc/init.d/hil-fault ] || { /etc/init.d/hil-fault stop; /etc/init.d/hil-fault disable; rm -f /etc/init.d/hil-fault; }; rm -f ${BIN} /tmp/hil-cron-out`
  );
  restoreConfigs(GW, before);
  expect(crontab().slice(0, -1), 'crontab as before').toBe(cron);
});

const row = (page: Page, name: string) =>
  main(page)
    .locator('table tr')
    .filter({ has: page.locator('td b').getByText(name, { exact: true }) });
async function services(page: Page): Promise<void> {
  await signIn(page, GW);
  await openRoute(page, 'services-tasks');
  await expect(row(page, 'dropbear')).toBeVisible({ timeout: 60_000 });
}
async function tasks(page: Page): Promise<void> {
  await openRoute(page, 'services-tasks');
  await main(page)
    .getByRole('button', { name: /^Scheduled Tasks/ })
    .or(main(page).getByRole('tab', { name: /^Scheduled Tasks/ }))
    .first()
    .click();
  await expect(main(page).getByRole('heading', { name: 'Scheduled Jobs' })).toBeVisible({ timeout: 60_000 });
}
const quiet = (page: Page) => expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
/** Presses Add task and returns what the page says. */
async function add(page: Page, schedule: string, command: string): Promise<string> {
  await quiet(page);
  await chooseSchedule(page, schedule);
  await main(page).getByRole('textbox', { name: 'Command' }).fill(command);
  await main(page).getByRole('button', { name: 'Add task' }).click();
  await expect(page.locator('.toast').first()).toBeVisible({ timeout: 30_000 });
  return page.locator('.toast').first().innerText();
}
const task = (page: Page, text: string) => main(page).locator('.devrow2').filter({ hasText: text });

test('@mutate @svcmore SVC-01 The services that keep the router reachable', async ({ page }) => {
  test.setTimeout(240_000);
  await services(page);
  const lifelines = ['dropbear', 'network', 'rpcd', 'uhttpd'];
  const pids = () =>
    sh(GW, 'pidof dropbear | wc -w; pidof netifd; pidof rpcd; pidof uhttpd; nft list table inet fw4 | wc -l');
  const running = pids();
  for (const n of lifelines) {
    await expect(row(page, n).getByRole('button', { name: /Restart|Start/ }), `${n}: control`).toHaveCount(1);
    await expect(row(page, n).getByRole('button', { name: 'Stop' }), `${n}: Stop`).toHaveCount(0);
  }
  proof('SVC-01', 'dropbear, network, rpcd and uhttpd have no Stop');
  for (const n of lifelines) {
    const boot = row(page, n).getByRole('button', { name: 'Enabled', exact: true });
    await expect(boot, n).toBeDisabled();
    await expect(boot, n).toHaveAttribute('title', new RegExp(`${n} cannot be disabled at boot here\\. .{20,}`));
  }
  proof('SVC-01', 'their Boot button is locked and says why');
  // The firewall has no process, so its row offers Stop only when the router calls it running. Boot > Disable stops it
  // from the next start on. Every way the row offers must name the consequence first.
  const fw = row(page, 'firewall');
  const ways = [fw.getByRole('button', { name: 'Enabled', exact: true })];
  if ((await fw.getByRole('button', { name: 'Stop' }).count()) > 0) ways.push(fw.getByRole('button', { name: 'Stop' }));
  for (const way of ways) {
    await way.click();
    const ask = page.getByRole('dialog');
    await expect(ask).toContainText(/NAT stops \(no internet for devices\) and nothing is filtered/);
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask).toHaveCount(0);
  }
  proof('SVC-01', 'firewall: the consequence is named before it stops');
  await page.waitForTimeout(3000);
  expect(trySh(GW, '/etc/init.d/firewall enabled && echo yes'), 'still starts at boot').toBe('yes');
  await expect(fw.getByRole('button', { name: 'Enabled', exact: true })).toBeVisible();
  expect(pids(), 'the same processes and rules').toBe(running);
  proof('SVC-01', 'Cancel does nothing');
  for (const n of lifelines) expect(sh(GW, `/etc/init.d/${n} enabled && echo yes`), `${n} starts at boot`).toBe('yes');
  await page.reload();
  await expect(row(page, 'uhttpd')).toContainText('Running', { timeout: 60_000 });
  proof('SVC-01', 'they all still run');
});

const OWNERS = '# a note of the owner\nMAILTO=""\n\n5\t5 * * *   /bin/true hil-tabs  two\n@daily /bin/true hil-daily\n';
test('@mutate @svcmore SVC-02 Bad schedules, percent, quotes, a long line, lines of others', async ({ page }) => {
  test.setTimeout(500_000);
  const marks = 'wan-probe speedtest reboot wifisched snapshot alerts-mesh tzwatch usage autochan'.split(' ');
  // On a date that never comes.
  const flux = marks.map((m) => `0 0 31 2 * /bin/true hil-own-${m} # flux-${m}\n`).join('');
  const start = `${cron.replace(/\n*$/, '\n')}${OWNERS}${flux}`;
  putCron(start);
  await signIn(page, GW);
  await tasks(page);
  for (const m of marks) {
    await expect(
      m === 'reboot' ? main(page).locator('[data-reboot-task]') : task(page, `hil-own-${m} `),
      m
    ).toHaveCount(1);
    // The reboot is shown in words, with its own buttons (A12).
    if (m === 'reboot') continue;
    await expect(task(page, `hil-own-${m} `).getByRole('button'), `${m}: Remove`).toHaveCount(0);
  }
  await expect(
    main(page).locator('[data-reboot-task]').getByRole('button', { name: 'Remove the scheduled reboot' })
  ).toBeVisible();
  await expect(task(page, 'hil-tabs').getByRole('button', { name: 'Remove task' }), 'control').toHaveCount(1);
  proof('SVC-02', 'the lines of Flux have no Remove, except the scheduled reboot');

  // It runs in the next minute: the file holds what a shell makes of the line as it was typed.
  const typed = `printf '%s|' "100% %H" 'it is "so"' a\\'b > /tmp/hil-cron-out`;
  expect(await add(page, '* * * * *', typed)).toBe('Scheduled task saved');
  await expect(task(page, 'hil-cron-out').locator('small')).toHaveText(typed);
  expect(sh(GW, `tail -n 1 ${CRON}`)).toBe(`* * * * * ${typed}`);
  expect(await waitFor(() => trySh(GW, '[ -s /tmp/hil-cron-out ] && echo y') === 'y', 130_000), 'it ran').toBe(true);
  expect(sh(GW, 'cat /tmp/hil-cron-out')).toBe(`100% %H|it is "so"|a'b|`);
  proof('SVC-02', 'a % in the command does what the page shows');
  proof('SVC-02', 'quotes arrive unchanged');

  const long = `/bin/true ${'abcdefghi '.repeat(400)}end`;
  const far = farAway();
  expect(await add(page, far, long)).toBe('Scheduled task saved');
  expect(sh(GW, `tail -n 1 ${CRON}`)).toBe(`${far} ${long}`);
  proof('SVC-02', 'a very long line is stored whole');

  for (const part of ['abcdefghi end', 'hil-cron-out']) {
    await quiet(page);
    await task(page, part).getByRole('button', { name: 'Remove task' }).click();
    await expect(page.locator('.toast').first()).toHaveText('Scheduled task removed', { timeout: 30_000 });
    await expect(task(page, part)).toHaveCount(0, { timeout: 30_000 });
  }
  expect(crontab().slice(0, -1), 'the file as it was').toBe(start);
  proof('SVC-02', 'comments, variables and lines of others are unchanged');

  // Nothing but the command can be typed; a value that is in no list can only come from a page changed in the browser.
  await quiet(page);
  await expect(main(page).getByRole('textbox')).toHaveCount(1);
  await main(page).getByRole('textbox', { name: 'Command' }).fill('/bin/true hil-bad');
  await scheduleList(page, 'How often').selectOption('year');
  for (const name of ['Minute', 'Hour', 'Day of the month', 'Month', 'How often'])
    expect((await scheduleList(page, name).locator('option').allInnerTexts()).join(' '), name).not.toMatch(
      /\b(60|99|-1|undefined|NaN)\b/
    );
  proof('SVC-02', 'time, day and month are chosen from lists, nothing is typed');
  const taken: string[] = [];
  for (const [name, bad, good] of [
    ['Minute', '99', '0'],
    ['Hour', '25', '4'],
    ['Day of the month', '32', '1'],
    ['Month', '13', '1'],
    ['Month', 'x; reboot', '1']
  ] as const) {
    await force(scheduleList(page, name), bad);
    await pressAnyway(page, main(page).getByRole('button', { name: 'Add task' }), /not a valid|5 fields/);
    if (crontab().slice(0, -1) !== start) {
      taken.push(`${name} ${bad}`);
      putCron(start);
    }
    await scheduleList(page, name).selectOption(good);
    await quiet(page);
  }
  expect(taken, 'bad schedules that were taken').toEqual([]);
  proof('SVC-02', 'a schedule with bad fields is refused');
  proof('SVC-02', 'the button switched on in the browser changes nothing');
});

test('@mutate @svcmore SVC-03 LuCI changes the tasks while the page is open', async ({ page }) => {
  test.setTimeout(240_000);
  const far = farAway();
  const line = (n: string) => `${far} /bin/true hil-${n}`;
  const start = `${cron.replace(/\n*$/, '\n')}${line('old')}\n${line('mine')}\n`;
  putCron(start);
  await signIn(page, GW);
  await tasks(page);
  await expect(task(page, 'hil-old')).toHaveCount(1);
  // LuCI writes the whole file: one line more, one line less. The open page does not know.
  putCron(`${start.replace(`${line('old')}\n`, '')}${line('luci')}\n`);
  await expect(task(page, 'hil-old'), 'the page is still the old one').toHaveCount(1);
  expect(await add(page, far, '/bin/true hil-flux')).toBe('Scheduled task saved');
  const has = (n: string) => crontab().split('\n').includes(line(n));
  expect(has('luci') && has('flux') && has('mine')).toBe(true);
  proof('SVC-03', 'a line added in LuCI while the page is open is kept when Flux adds one');
  putCron(`${crontab().slice(0, -1)}${line('luci2')}\n`);
  await quiet(page);
  await task(page, 'hil-mine').getByRole('button', { name: 'Remove task' }).click();
  await expect(page.locator('.toast').first()).toHaveText('Scheduled task removed', { timeout: 30_000 });
  expect(has('mine')).toBe(false);
  expect(has('luci') && has('luci2') && has('flux')).toBe(true);
  proof('SVC-03', 'it is kept when Flux removes one');
  expect(has('old')).toBe(false);
  proof('SVC-03', 'a line removed in LuCI does not come back');
  await page.reload();
  for (const n of ['hil-luci', 'hil-luci2', 'hil-flux'])
    await expect(main(page).locator('.devrow2 small').getByText(`/bin/true ${n}`, { exact: true })).toBeVisible({
      timeout: 60_000
    });
  await expect(task(page, 'hil-old')).toHaveCount(0);
  proof('SVC-03', 'a reload shows both');
});

test('@mutate @svcmore SVC-04 A service that cannot start', async ({ page }) => {
  test.setTimeout(240_000);
  shIn(
    GW,
    'cat > /etc/init.d/hil-fault; chmod 755 /etc/init.d/hil-fault',
    `#!/bin/sh /etc/rc.common\nSTART=99\nUSE_PROCD=1\nstart_service() {\n\tprocd_open_instance\n\tprocd_set_param command ${BIN}\n\tprocd_close_instance\n}\n`
  );
  await services(page);
  const svc = row(page, 'hil-fault');
  await expect(svc).toHaveCount(1);
  const start = async (): Promise<string> => {
    await quiet(page);
    await svc.getByRole('button', { name: 'Start' }).click();
    await expect(page.locator('.toast').first()).toBeVisible({ timeout: 60_000 });
    return page.locator('.toast').first().innerText();
  };
  const said = await start(); // its program does not exist
  expect(trySh(GW, '/etc/init.d/hil-fault running && echo yes')).not.toBe('yes');
  expect(said).not.toMatch(/ done$/);
  proof('SVC-04', 'a service that cannot start is not reported as done');
  expect(said).toMatch(/hil-fault.*(does not show the expected state|does not run|not running|did not start)/);
  proof('SVC-04', 'the message says that it does not run');
  await expect(svc.locator('.statechip')).toHaveText('Stopped');
  proof('SVC-04', 'the row says Stopped');
  sh(GW, `printf '#!/bin/sh\\nwhile :; do sleep 5; done\\n' > ${BIN}; chmod 755 ${BIN}`);
  expect(await start()).toMatch(/hil-fault: start done/);
  expect(sh(GW, '/etc/init.d/hil-fault running && echo yes')).toBe('yes');
  await expect(svc.locator('.statechip')).toHaveText('Running');
  proof('SVC-04', 'after the fault is fixed Start works');
});
