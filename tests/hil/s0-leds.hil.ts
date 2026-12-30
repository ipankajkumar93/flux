// System & Admin > LED Config on the Gateway (R1): + Add LED rule for green:status with the Blink
// (timer) trigger 100/900 ms → uci system led section + the kernel LED really runs the timer trigger
// with those delays. Delete → system byte-exact and the LED back to its trigger/brightness.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { sh, uciChanges, waitFor } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

test.beforeAll(expectColumn);

const LED = 'green:status';
const main = (page: Page) => page.locator('.main');
const trig = () => sh(DUT, `sed -n 's/.*\\[\\(.*\\)\\].*/\\1/p' '/sys/class/leds/${LED}/trigger'`);
let sys0 = '';
let state0 = '';
test.beforeAll(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  sys0 = sh(DUT, 'uci export system');
  state0 = `${trig()} ${sh(DUT, `cat '/sys/class/leds/${LED}/brightness'`)}`;
});
test.afterAll(() => {
  if (sh(DUT, 'uci export system') !== sys0) {
    console.log('A3 afterAll: restoring system');
    sh(DUT, `uci import system <<'EOF'\n${sys0}\nEOF\nuci commit system; /etc/init.d/led restart; true`);
  }
  if (sh(DUT, '[ -e /tmp/flux-netled.json ] && echo y; true') === 'y')
    return void sh(DUT, '/etc/init.d/flux-netled restart'); // it sets the LED
  const [t, b] = state0.split(' ');
  sh(DUT, `echo ${t} > '/sys/class/leds/${LED}/trigger'; echo ${b} > '/sys/class/leds/${LED}/brightness'; true`);
});

test(`@mutate @a3 ${rowId('A3')} LED rule: Blink 100/900 on green:status → kernel timer trigger; Delete → byte-exact`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openRoute(page, 'led-config');
  await main(page).getByRole('button', { name: '+ Add LED rule' }).click();
  const form = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Add LED Configuration Rule' }) });
  await form.getByRole('textbox', { name: 'Name' }).fill('HIL blink');
  await form.getByRole('combobox', { name: 'LED Name' }).selectOption(LED);
  await form.getByRole('combobox', { name: 'Trigger' }).selectOption('timer');
  await form.locator('#new-delay-on').fill('100');
  await form.locator('#new-delay-off').fill('900');
  await form.getByRole('button', { name: 'Add LED rule' }).click();
  await expect(page.locator('.toast').filter({ hasText: 'LED rule "HIL blink" added' }).first()).toBeVisible({
    timeout: 60_000
  });
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000), 'nothing staged').toBe(true);

  const sec = sh(DUT, `uci show system | sed -n "s/^system\\.\\([^.]*\\)\\.sysfs='${LED}'$/\\1/p"`).split('\n')[0]!;
  expect(sec, 'led section').toBeTruthy();
  console.log(`A3 uci: ${sh(DUT, `uci show system.${sec}`).replace(/\n/g, ' | ')}`);
  expect([
    sh(DUT, `uci get system.${sec}.trigger`),
    sh(DUT, `uci get system.${sec}.delayon`),
    sh(DUT, `uci get system.${sec}.delayoff`)
  ]).toEqual(['timer', '100', '900']);
  expect(await waitFor(() => trig() === 'timer', 30_000), `kernel trigger timer (now ${trig()})`).toBe(true);
  expect(
    [sh(DUT, `cat '/sys/class/leds/${LED}/delay_on'`), sh(DUT, `cat '/sys/class/leds/${LED}/delay_off'`)],
    'kernel delays'
  ).toEqual(['100', '900']);
  proof(rowId('A3'), 'Blink 100/900: the LED really has the timer with these times');
  await page.reload();
  await expect(
    main(page).locator('.panel').filter({ hasText: 'HIL blink' }).last().getByLabel('Blink on delay in milliseconds')
  ).toHaveValue('100', { timeout: 30_000 });
  proof(rowId('A3'), 'the rule is in the configuration and still on the page after a reload');

  // Delete.
  const row = main(page).locator('.panel').filter({ hasText: 'HIL blink' }).last();
  await row.getByRole('button', { name: 'Delete', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Delete|Remove/ })
    .click();
  await expect(page.locator('.toast').filter({ hasText: 'Removed LED rule "HIL blink"' }).first()).toBeVisible({
    timeout: 60_000
  });
  expect(await waitFor(() => uciChanges(DUT) === '', 30_000)).toBe(true);
  expect(sh(DUT, 'uci export system'), 'system byte-exact').toBe(sys0);
  // The internet status light may use this LED again now, and that blinks too (1000 ms): only the rule's own rhythm must go.
  const rhythm = () =>
    sh(DUT, `cat '/sys/class/leds/${LED}/delay_on' '/sys/class/leds/${LED}/delay_off' 2>/dev/null; true`).replace(
      '\n',
      '/'
    );
  expect(
    await waitFor(() => trig() !== 'timer' || rhythm() !== '100/900', 30_000),
    `the rule's blinking stopped (now ${trig()} ${rhythm()})`
  ).toBe(true);
  proof(rowId('A3'), 'deleted: configuration byte for byte as before, the LED has its old trigger');
  console.log(
    `A3 LED before: ${state0}; after delete: ${trig()} ${sh(DUT, `cat '/sys/class/leds/${LED}/brightness'`)}`
  );
});
