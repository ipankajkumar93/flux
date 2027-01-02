// Administration without a way to lose the router: ADM-06 time zones | ADM-07 lights | ADM-09 limits of the name |
// A-SHOWPW (also on an access point). Password, SSH, HTTPS and restarts: x-admin-*.
import { expect, test, type Page } from '@playwright/test';
import { putBoth, takeBoth } from './lib/both';
import { DUT, ON_AP, PEER, expectColumn, rowId } from './lib/dut';
import { onLan, run } from './lib/laptop';
import { proof } from './lib/proof';
import { expectRefused } from './lib/refused';
import { changedConfigs, configSnapshot, sh, shIn, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const SYS = 'system.@system[0]';
let before: ReturnType<typeof takeBoth>;
test.beforeAll(() => {
  expectColumn();
  before = takeBoth();
});
test.afterEach(() => putBoth(before));

const general = (page: Page) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'General', exact: true }) });
const nameField = (page: Page) => general(page).getByRole('textbox', { name: 'Hostname' });
const zoneField = (page: Page) => general(page).getByRole('combobox', { name: 'Time zone' });
async function apply(page: Page): Promise<void> {
  await general(page).getByRole('button', { name: 'Apply', exact: true }).click();
}

test('@mutate @admmore ADM-06 Time zones: every rule, a half-hour zone, a southern one', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await openRoute(page, 'administration');
  await expect(zoneField(page)).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => zoneField(page).locator('option').count(), { timeout: 30_000 }).toBeGreaterThan(300);
  const shown = await zoneField(page)
    .locator('option')
    .evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value));
  const table = JSON.parse(sh(DUT, "ubus call luci getTimezones '{}'")) as Record<string, { tzstring?: string }>;
  const rules = Object.entries(table).flatMap(([z, t]) => (t.tzstring ? [[z, t.tzstring] as const] : []));
  expect(
    shown.filter((z) => z !== 'UTC' && !table[z]?.tzstring),
    'zones without a rule'
  ).toEqual([]);
  expect(
    rules.map(([z]) => z).filter((z) => !shown.includes(z)),
    'zones of the router that the page lacks'
  ).toEqual([]);
  // The rule itself: the router's clock with it against the time-zone data of this computer, in winter and summer.
  const year = new Date().getUTCFullYear();
  const at = [Date.UTC(year, 0, 15, 12) / 1000, Date.UTC(year, 6, 15, 12) / 1000];
  const said = shIn(
    DUT,
    'sh',
    rules.map(([, r]) => `echo $(TZ='${r}' date -d @${at[0]} +%d%H%M) $(TZ='${r}' date -d @${at[1]} +%d%H%M)`).join('\n') + '\n',
    120_000
  ).split('\n');
  expect(said).toHaveLength(rules.length);
  const local = (zone: string, sec: number) => {
    const p = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(sec * 1000);
    const v = (t: string) => p.find((x) => x.type === t)!.value;
    return `${v('day')}${v('hour')}${v('minute')}`;
  };
  const wrong = rules.flatMap(([z, r], i) => {
    const want = at.map((s) => local(z, s)).join(' ');
    return said[i] === want ? [] : [`${z} (${r}): router ${said[i]}, right ${want}`];
  });
  expect(wrong, 'zones with a wrong time').toEqual([]);
  proof('ADM-06', 'every zone of the list has the rule the router knows');

  const clock = general(page).locator('dl');
  for (const [zone, sample, right] of [
    ['Asia/Kolkata', at[0]!, '151730'],
    ['Australia/Sydney', at[0]!, '152300'],
    ['Australia/Sydney', at[1]!, '152200']
  ] as const) {
    if (uciGet(DUT, `${SYS}.zonename`) !== zone) {
      await zoneField(page).selectOption(zone);
      await apply(page);
      expect(await waitFor(() => uciGet(DUT, `${SYS}.zonename`) === zone && uciChanges(DUT) === '', 90_000)).toBe(true);
      expect(await waitFor(() => sh(DUT, 'cat /tmp/TZ') === table[zone]!.tzstring, 30_000), 'the running zone').toBe(
        true
      );
    }
    expect(sh(DUT, `date -d @${sample} +%d%H%M`), `${zone}`).toBe(right);
    expect(sh(DUT, 'date +%d%H%M'), 'the time now').toBe(local(zone, Number(sh(DUT, 'date +%s'))));
    if (zone === 'Asia/Kolkata') proof('ADM-06', 'a half-hour zone gives the right time');
  }
  proof('ADM-06', 'a southern zone has its summer at the right side of the year');
  await page.reload();
  await expect(clock).toBeVisible({ timeout: 60_000 });
  const minutes = (t: string) => {
    const m = /(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?/i.exec(t);
    if (!m) return -1;
    return ((Number(m[1]) % (m[3] ? 12 : 24)) + (/pm/i.test(m[3] ?? '') ? 12 : 0)) * 60 + Number(m[2]);
  };
  const page1 = minutes(await clock.innerText());
  const [h, m] = sh(DUT, 'date +%H:%M').split(':').map(Number);
  expect(page1, 'the page shows a time').toBeGreaterThanOrEqual(0);
  const apart = Math.abs(page1 - (h! * 60 + m!));
  expect(Math.min(apart, 1440 - apart), 'minutes between the page and the router').toBeLessThanOrEqual(1);
  proof('ADM-06', 'the clock of the page is the clock of the router');
});

interface Light {
  name: string;
  trigger: string;
}
const lights = (): Light[] =>
  sh(DUT, 'for l in /sys/class/leds/*; do echo "$l $(sed "s/.*\\[\\(.*\\)\\].*/\\1/" $l/trigger)"; done')
    .split('\n')
    .map((l) => ({ name: l.split(' ')[0]!, trigger: l.split(' ')[1] ?? '' }));
/** Lights that shone at least once within six seconds. */
const shining = (): string[] => [
  ...new Set(
    sh(
      DUT,
      'for i in 1 2 3 4 5 6 7 8 9 10 11 12; do for l in /sys/class/leds/*; do [ "$(cat $l/brightness)" = 0 ] || echo $l; done; sleep 0.5 2>/dev/null || sleep 1; done; true',
      40_000
    )
      .split('\n')
      .filter(Boolean)
  )
];

test('@mutate @admmore ADM-07 Lights off and on again', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(600_000);
  const first = lights();
  expect(first.length, 'the router has lights').toBeGreaterThan(0);
  expect(shining().length, 'a light is on before').toBeGreaterThan(0);
  await signIn(page, DUT);
  await openRoute(page, 'administration');
  const said = (t: string) =>
    expect(page.locator('.toast').filter({ hasText: t }).first()).toBeVisible({ timeout: 90_000 });
  await main(page).getByRole('button', { name: 'Turn all LEDs off' }).click();
  await said('Status LEDs turned off');
  expect(await waitFor(() => shining().length === 0, 30_000), `still on: ${shining().join(' ')}`).toBe(true);
  proof('ADM-07', 'all off: every light of the router is dark');
  sh(DUT, '/etc/init.d/led restart');
  await new Promise((r) => setTimeout(r, 70_000)); // longer than any job of the minute
  expect(shining(), 'lights after the light service started again').toEqual([]);
  proof('ADM-07', 'off is kept after a restart of the light service');
  await main(page).getByRole('button', { name: 'Turn LEDs on' }).click();
  await said('Status LEDs turned on');
  expect(
    await waitFor(() => JSON.stringify(lights()) === JSON.stringify(first) && shining().length > 0, 90_000),
    `now ${JSON.stringify(lights())}`
  ).toBe(true);
  proof('ADM-07', 'on: each is back to what it showed');
});

/** Asks the network for `<name>.local` (multicast DNS); the addresses in the answers of the router. */
function askLocal(name: string): string {
  return run(
    'python3',
    [
      '-c',
      `import socket,struct,sys,time
n,me,gw=sys.argv[1:]
q=struct.pack('>6H',0,0,1,0,0,0)+b''.join(bytes([len(p)])+p.encode() for p in (n,'local'))+b'\\0'+struct.pack('>2H',1,0x8001)
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.bind((me,0)); s.settimeout(1)
s.setsockopt(socket.IPPROTO_IP,socket.IP_MULTICAST_IF,socket.inet_aton(me))
end=time.time()+6
while time.time()<end:
    s.sendto(q,('224.0.0.251',5353))
    try: d,a=s.recvfrom(4096)
    except socket.timeout: continue
    if a[0]==gw and n.lower().encode() in d.lower() and socket.inet_aton(gw) in d: print(gw); break`,
      name,
      onLan().address,
      DUT
    ],
    20_000
  ).trim();
}

test('@mutate @admmore ADM-09 The name of the router: limits, an access point with the same name, .local', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await openRoute(page, 'administration');
  await expect(nameField(page)).toBeVisible({ timeout: 60_000 });
  const start = await nameField(page).inputValue();
  const now = configSnapshot(DUT);
  const kernel = sh(DUT, 'cat /proc/sys/kernel/hostname');
  const type = async (v: string) => {
    await nameField(page).fill(v);
    await apply(page);
  };
  const undo = () => nameField(page).fill(start);
  await expectRefused(page, now, ['h'.repeat(64)], type, undo, /63/);
  await expectRefused(
    page,
    now,
    ['hil.router', 'hil_router', 'hil-möwe', '-hil', 'hil router'],
    type,
    undo,
    /letters|characters/i
  );
  proof('ADM-09', 'a dot, an underscore and an umlaut are refused with a message');
  expect(changedConfigs(now, configSnapshot(DUT)), 'configuration').toEqual([]);
  expect(sh(DUT, 'cat /proc/sys/kernel/hostname')).toBe(kernel);
  proof('ADM-09', 'not a letter is written for a refused name');

  const long = `hil-${'n'.repeat(59)}`;
  expect(long).toHaveLength(63);
  await type(long);
  expect(await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname') === long, 90_000), '63 characters').toBe(true);
  proof('ADM-09', '63 characters are accepted, 64 are refused');
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await type('hil-named');
  expect(await waitFor(() => sh(DUT, 'cat /proc/sys/kernel/hostname') === 'hil-named', 90_000)).toBe(true);
  await page.reload();
  await expect(nameField(page)).toHaveValue('hil-named', { timeout: 60_000 });
  expect(await waitFor(() => askLocal('hil-named') === DUT, 90_000, 3000), 'hil-named.local leads to the router').toBe(
    true
  );
  proof('ADM-09', 'the new name is on the page, in the kernel and answers as .local');

  const ap = uciGet(PEER, `${SYS}.hostname`);
  expect(ap, 'the access point has a name').not.toBe('');
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await type(ap);
  await expect(
    page
      .locator('.toast, .main .notice, [role=dialog]')
      .filter({ hasText: /access point|already|same name/i })
      .first(),
    'the page says that the access point has this name'
  ).toBeVisible({ timeout: 20_000 });
  proof('ADM-09', 'the name of an access point is refused or named');
});

test(`@mutate @admmore ${rowId('A-SHOWPW')} Show and Hide of the password field, nothing is written`, async ({
  page
}) => {
  const shadow = sh(DUT, 'md5sum < /etc/shadow');
  const now = configSnapshot(DUT);
  await signIn(page, DUT);
  await openRoute(page, 'administration');
  const field = main(page)
    .getByRole('textbox', { name: 'New password' })
    .or(main(page).getByLabel('New password', { exact: true }))
    .first();
  await field.fill('NotSaved-123!x');
  await expect(field).toHaveAttribute('type', 'password');
  await main(page).getByRole('button', { name: 'Show password' }).first().click();
  await expect(field).toHaveAttribute('type', 'text');
  await expect(field).toHaveValue('NotSaved-123!x');
  await main(page).getByRole('button', { name: 'Hide password' }).first().click();
  await expect(field).toHaveAttribute('type', 'password');
  proof(rowId('A-SHOWPW'), 'Show makes the typed text readable, Hide hides it');
  await page.reload();
  await expect(field).toHaveValue('', { timeout: 60_000 });
  expect(sh(DUT, 'md5sum < /etc/shadow')).toBe(shadow);
  expect(changedConfigs(now, configSnapshot(DUT))).toEqual([]);
  expect(uciChanges(DUT)).toBe('');
  proof(rowId('A-SHOWPW'), 'nothing is written');
});
