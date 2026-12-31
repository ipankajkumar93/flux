// LED rules on the real LEDs of the Gateway: LED-01 every trigger, limits, two rules on one LED | LED-02 the internet
// status light, night mode and rules together | LED-03 a rule for an LED that is not there. The LED is read from the
// kernel (/sys/class/leds), never from the page. system and flux end as they began.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { ON_AP, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { expectRefused } from './lib/refused';
import { GW, configSnapshot, restoreConfigs, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const toastWith = (page: Page, text: string | RegExp) => page.locator('.toast').filter({ hasText: text }).first();
const leds = () => sh(GW, 'ls /sys/class/leds').split(/\s+/);
const file = (led: string, name: string) => (trySh(GW, `cat '/sys/class/leds/${led}/${name}'`) ?? '').trim();
const trigger = (led: string) => file(led, 'trigger').match(/\[(.*)\]/)?.[1] ?? '';
const state = (led: string) => `${trigger(led)} ${file(led, 'brightness') === '0' ? 'dark' : 'lit'}`;
const LED = 'green:status';

let before: Record<string, string> = {};
test.beforeAll(() => {
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  expect(leds(), 'the status LEDs of the lab router').toContain(LED);
  before = configSnapshot(GW);
});
test.afterEach(() => {
  restoreConfigs(GW, before);
  sh(GW, '/etc/init.d/led restart >/dev/null 2>&1; /etc/init.d/flux-netled restart; true', 60_000);
  expect(uciChanges(GW), 'nothing staged').toBe('');
});

const light = (page: Page) => main(page).locator('.net-led').getByRole('checkbox', { name: 'Internet status light' });
async function lightOff(page: Page) {
  await light(page).setChecked(false, { force: true });
  await expect(toastWith(page, 'Internet status light turned off')).toBeVisible({ timeout: 60_000 });
  expect(await waitFor(() => trySh(GW, 'pgrep -f "net-led.uc run"') === null, 20_000), 'the light has stopped').toBe(
    true
  );
}

interface Rule {
  name: string;
  led?: string;
  trigger: string;
  on?: boolean;
  more?: (form: Locator) => Promise<void>;
}
const form = (page: Page) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Add LED Configuration Rule' }) });
async function fill(page: Page, r: Rule) {
  if (!(await form(page).isVisible())) await main(page).getByRole('button', { name: '+ Add LED rule' }).click();
  await form(page).getByRole('textbox', { name: 'Name' }).fill(r.name);
  await form(page)
    .getByRole('combobox', { name: 'LED Name' })
    .selectOption(r.led ?? LED);
  await form(page).getByRole('combobox', { name: 'Trigger', exact: true }).selectOption(r.trigger);
  if (r.on !== undefined) await form(page).getByRole('checkbox').first().setChecked(r.on, { force: true });
  await r.more?.(form(page));
}
async function add(page: Page, r: Rule) {
  await fill(page, r);
  await form(page).getByRole('button', { name: 'Add LED rule', exact: true }).click();
  await expect(toastWith(page, `LED rule "${r.name}" added`)).toBeVisible({ timeout: 60_000 });
}
const ruleCard = (page: Page, name: string) =>
  main(page)
    .locator('.led-grid .panel')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
async function remove(page: Page, name: string) {
  await ruleCard(page, name).getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(toastWith(page, `Removed LED rule "${name}"`)).toBeVisible({ timeout: 60_000 });
}
const becomes = async (what: string, want: () => boolean) =>
  expect(await waitFor(want, 30_000), `${what}: LED is ${state(LED)}`).toBe(true);

test('@mutate @ledmore LED-01 Every trigger reaches the LED; limits; the rule holds after a restart of the service', async ({
  page
}) => {
  test.setTimeout(600_000);
  await signIn(page, GW);
  await openRoute(page, 'led-config');
  await lightOff(page);

  await add(page, { name: 'HIL on', trigger: 'default-on', on: true });
  await becomes('always on', () => state(LED) === 'default-on lit');
  await remove(page, 'HIL on');
  await add(page, { name: 'HIL off', trigger: 'none' });
  await becomes('off', () => state(LED) === 'none dark');
  await remove(page, 'HIL off');
  await add(page, { name: 'HIL heart', trigger: 'heartbeat' });
  await becomes('heartbeat', () => trigger(LED) === 'heartbeat');
  await remove(page, 'HIL heart');
  const blink = (on: string, off: string) => async (f: Locator) => {
    await f.locator('#new-delay-on').fill(on);
    await f.locator('#new-delay-off').fill(off);
  };
  await add(page, { name: 'HIL blink', trigger: 'timer', more: blink('150', '850') });
  await becomes(
    'blink',
    () => `${trigger(LED)} ${file(LED, 'delay_on')}/${file(LED, 'delay_off')}` === 'timer 150/850'
  );
  proof('LED-01', 'Always on, Off, Heartbeat and Blink: the LED has this trigger and brightness');
  await remove(page, 'HIL blink');

  const port = sh(
    GW,
    'for p in /sys/class/net/lan*; do [ "$(cat $p/carrier 2>/dev/null)" = 1 ] && { basename $p; break; }; done'
  );
  const speed = sh(GW, `cat /sys/class/net/${port}/speed`);
  const label = { '10': '10M', '100': '100M', '1000': '1G', '2500': '2.5G', '5000': '5G', '10000': '10G' }[speed];
  expect(label, `speed of ${port}: ${speed}`).toBeTruthy();
  await add(page, {
    name: 'HIL port',
    trigger: 'netdev',
    more: async (f) => {
      const device = f.getByRole('button', { name: 'Device for new LED rule' });
      await device.click();
      await f
        .getByRole('option')
        .filter({ hasText: new RegExp(`\\b${port}\\b`) })
        .first()
        .click();
      await expect(device).toContainText(port);
      await f.locator('.mode-btn').click();
      const modes = f.getByRole('group', { name: 'Trigger Mode' });
      for (const m of [`Link ${label} On`, 'Transmit', 'Receive']) await modes.getByLabel(m, { exact: true }).check();
      await page.keyboard.press('Escape');
      await f.locator('input[type="number"]').fill('80');
    }
  });
  const net = () => ['device_name', `link_${speed}`, 'tx', 'rx', 'interval'].map((n) => file(LED, n)).join(' ');
  await becomes(
    `network activity on ${port} (${net()})`,
    () => trigger(LED) === 'netdev' && net() === `${port} 1 1 1 80`
  );
  proof('LED-01', 'Network activity on a port with link, speed, sent and received: all are set in the kernel');

  const start = configSnapshot(GW);
  const press = () => form(page).getByRole('button', { name: 'Add LED rule', exact: true }).click();
  await expectRefused(page, start, ['0', '60001'], async (v) => {
    await fill(page, { name: 'HIL bad', trigger: 'timer', more: blink(v, '500') });
    await press();
  });
  await expectRefused(page, start, ['9', '60001'], async (v) => {
    await fill(page, { name: 'HIL bad', trigger: 'netdev' });
    await form(page).locator('input[type="number"]').fill(v);
    await press();
  });
  proof('LED-01', 'Blink times and interval outside the limits are refused, nothing written');

  sh(GW, `echo none > '/sys/class/leds/${LED}/trigger'; /etc/init.d/led restart >/dev/null 2>&1; true`, 60_000);
  await becomes('after a restart of the LED service', () => trigger(LED) === 'netdev' && net() === `${port} 1 1 1 80`);
  expect(sh(GW, '/etc/init.d/led enabled && echo yes'), 'the LED service starts with the router').toBe('yes');
});

test('@mutate @ledmore LED-01 Two rules on one LED: refused, or the page names the other rule', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, GW);
  await openRoute(page, 'led-config');
  await lightOff(page);
  await add(page, { name: 'HIL first', trigger: 'heartbeat' });
  await fill(page, { name: 'HIL second', trigger: 'default-on' });
  await form(page).getByRole('button', { name: 'Add LED rule', exact: true }).click();
  await expect(
    page.locator('.toast, .main .notice, [role="dialog"]').filter({ hasText: 'HIL first' }).first(),
    'the rule that already uses this LED is named'
  ).toBeVisible({ timeout: 15_000 });
  proof('LED-01', 'a rule with the same LED twice is refused or named');
});

test('@mutate @ledmore LED-02 Internet status light, night mode and a rule on the same LED', async ({ page }) => {
  test.setTimeout(600_000);
  expect(trySh(GW, 'pgrep -f "net-led.uc run"'), 'the light is on at the start').not.toBeNull();
  const lamp = () => ['red:status', LED, 'blue:status'].map(state).join(', ');
  const blinking = () => /timer/.test(lamp());
  expect(await waitFor(blinking, 30_000), lamp()).toBe(true);
  await signIn(page, GW);
  await openRoute(page, 'led-config');
  await lightOff(page);
  await add(page, { name: 'HIL heart', trigger: 'heartbeat' });
  await becomes('the rule works', () => trigger(LED) === 'heartbeat');

  await light(page).setChecked(true, { force: true });
  const ask = page.getByRole('dialog', { name: 'Use this light for the internet status?' });
  await expect(ask).toContainText('HIL heart');
  await ask.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(ask).toHaveCount(0);
  await expect(light(page)).not.toBeChecked();
  await becomes('cancelled: the rule keeps the LED', () => trigger(LED) === 'heartbeat');
  await light(page).setChecked(true, { force: true });
  await ask.getByRole('button', { name: 'Use this light', exact: true }).click();
  await expect(toastWith(page, 'The light shows your internet status')).toBeVisible({ timeout: 60_000 });
  await becomes('the light has the LED', () => trigger(LED) !== 'heartbeat');
  proof('LED-02', 'a rule on the LED of the internet light: the page asks first');
  await expect(ruleCard(page, 'HIL heart')).toContainText('Paused: the internet status light uses this LED');
  proof('LED-02', 'the rule shows Paused while the light has it');

  // Night mode with both of them set.
  await main(page).getByRole('button', { name: 'Turn all LEDs off', exact: true }).click();
  await expect(toastWith(page, 'Status LEDs turned off')).toBeVisible({ timeout: 60_000 });
  const dark = () =>
    leds().every((l) => file(l, 'brightness') === '0' && !/timer|heartbeat|default-on/.test(trigger(l)));
  expect(
    await waitFor(dark, 30_000),
    `all dark: ${leds()
      .map((l) => `${l} ${state(l)}`)
      .join(', ')}`
  ).toBe(true);
  for (let i = 0; i < 12; i++) {
    expect(dark(), 'stays dark').toBe(true);
    await page.waitForTimeout(1000);
  }
  proof('LED-02', 'Turn all LEDs off: every LED is dark, the internet light too');
  await main(page).getByRole('button', { name: 'Turn LEDs on', exact: true }).click();
  await expect(toastWith(page, 'Status LEDs turned on')).toBeVisible({ timeout: 60_000 });
  expect(await waitFor(blinking, 60_000), `the internet light again: ${lamp()}`).toBe(true);
  const sec = sh(GW, `uci show system | sed -n "s/^system\\.\\([^.]*\\)\\.name='HIL heart'$/\\1/p"`);
  expect(uciGet(GW, `system.${sec}.trigger`)).toBe('heartbeat');
  expect(trySh(GW, `uci show system.${sec} | grep flux_prev`), 'nothing of night mode left').toBeNull();
  proof('LED-02', 'Turn LEDs on: rules and internet light are back as before');

  await lightOff(page);
  await becomes('the rule has its LED again', () => trigger(LED) === 'heartbeat');
  proof('LED-02', 'the light turned off: the rule has its LED again');
});

test('@mutate @ledmore LED-03 Only real LEDs are offered; a rule for a missing LED can be deleted', async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, GW);
  await openRoute(page, 'led-config');
  await main(page).getByRole('button', { name: '+ Add LED rule' }).click();
  const offered = (
    await form(page).getByRole('combobox', { name: 'LED Name' }).locator('option').allTextContents()
  ).sort();
  expect(offered).toEqual(leds().sort());
  proof('LED-03', 'only LEDs the router really has are offered');

  sh(
    GW,
    "s=$(uci add system led); uci set system.$s.name='HIL ghost'; uci set system.$s.sysfs='hil:ghost'; uci set system.$s.trigger='default-on'; uci commit system"
  );
  await page.reload();
  await expect(ruleCard(page, 'HIL ghost')).toContainText('hil:ghost', { timeout: 30_000 });
  await remove(page, 'HIL ghost');
  expect(configSnapshot(GW).system?.trim(), 'system as before').toBe(before.system?.trim());
  proof('LED-03', 'a rule for an LED that does not exist, set outside Flux, is shown and can be deleted');
});
