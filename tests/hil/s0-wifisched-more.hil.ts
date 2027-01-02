// Wi-Fi Schedule beyond the happy path (W6): nights and weekends, the clock change, a wrong clock, the uplink, two
// schedules, renamed networks, access points that are away, and a password change while the network is off.
// Networks of the owner are only touched by SCHED-04 (all networks off for about two minutes). Everything is put back.
import { test, expect, type Page } from '@playwright/test';
import { COLUMN, DUT, ON_AP, PEER, apBssidOf, expectColumn, gwHasAdoptedAp, rowId } from './lib/dut';
import { signInToAp } from './lib/apSignIn';
import { putBoth, takeBoth, type Both } from './lib/both';
import { WIFISCHED_CRON_LINE } from '../../src/lib/wifiSchedule';
import { proof } from './lib/proof';
import { sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { endOldClock, setClock, startOldClock } from './lib/routerClock';
import { clickIfShown, keepChanges, openBand, openRoute, signIn } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';
import { chooseTime, clock } from './lib/clock';

test.beforeAll(() => expectColumn());

const NAME = 'FluxHIL-SCHED';
const KEY = 'qv7Rk2mW#z9pLx4';
const RUN = '/usr/libexec/flux/wifi-sched.uc';
const main = (page: Page) => page.locator('.main');
let before: Both;
let cron0: Record<string, string> = {};

const cronOf = (ip: string) => sh(ip, 'cat /etc/crontabs/root 2>/dev/null; true');
const putCron = (ip: string, text: string) =>
  shIn(
    ip,
    'cat > /tmp/hil.cron && cat /tmp/hil.cron > /etc/crontabs/root; rm -f /tmp/hil.cron; /etc/init.d/cron restart',
    text ? `${text}\n` : ''
  );

test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = takeBoth();
  cron0 = { [DUT]: cronOf(DUT), [PEER]: cronOf(PEER) };
});
test.afterEach(() => {
  cleanupProbe(PEER);
  endOldClock(DUT);
  const down = sh(DUT, 'cat /tmp/flux-wifisched.state 2>/dev/null; true');
  putBoth(before);
  for (const ip of [DUT, PEER]) if (cronOf(ip) !== cron0[ip]) putCron(ip, cron0[ip]!);
  // What a schedule took down comes back, whatever happened to the test.
  for (const i of Object.keys(down ? (JSON.parse(down) as object) : {}))
    if (/^phy[\w-]+$/.test(i)) trySh(DUT, `ip link set ${i} up`);
  sh(DUT, 'rm -f /tmp/flux-wifisched.state');
  expect(cronOf(DUT)).toBe(cron0[DUT]);
});

/** An extra network on 2.4 GHz; returns its interface. */
function extraNetwork(ssid = NAME): string {
  sh(
    DUT,
    `uci set wireless.hil_s=wifi-iface; uci set wireless.hil_s.device=radio0; uci set wireless.hil_s.mode=ap; uci set wireless.hil_s.network=lan; uci set wireless.hil_s.ssid='${ssid}'; uci set wireless.hil_s.encryption=psk2; uci set wireless.hil_s.key='${KEY}'; uci commit wireless; wifi reload; sleep 12; [ ! -x /usr/libexec/flux/ap-revive.uc ] || ucode /usr/libexec/flux/ap-revive.uc watch; true`,
    120_000
  );
  const i = ifaceOf('hil_s');
  expect(i, 'the test network runs').toMatch(/^phy0-ap\d+$/);
  return i;
}
const ifaceOf = (sec: string) =>
  sh(DUT, `ubus call network.wireless status | jsonfilter -e '@.*.interfaces[@.section="${sec}"].ifname'`);
const isUp = (i: string) => (Number(trySh(DUT, `cat /sys/class/net/${i}/flags`) ?? '0') & 1) === 1;
/** What the runner would do at this moment. */
const dry = (env = '') =>
  JSON.parse(sh(DUT, `${env} ucode ${RUN} --dry-run`)) as { dayKey: string; quietSsids: string[] };

interface Plan {
  days?: string[] | 'Every day';
  from: string;
  to: string;
  mirror?: boolean;
}
async function addSchedule(page: Page, ssid: string | 'all', p: Plan): Promise<string> {
  await main(page).getByRole('button', { name: 'Add schedule' }).click();
  if (ssid === 'all') await main(page).getByRole('checkbox', { name: 'Schedule all SSIDs' }).check({ force: true });
  else {
    const picker = main(page).locator('details summary').first();
    if ((await picker.innerText()).trim() !== ssid) {
      await picker.click();
      for (const cb of await main(page).locator('.ws-multi-opt input').all())
        await cb.uncheck({ force: true }).catch(() => {});
      await main(page).getByRole('checkbox', { name: ssid, exact: true }).check({ force: true });
    }
  }
  if (!ON_AP && gwHasAdoptedAp())
    await main(page)
      .getByRole('checkbox', { name: 'Also on adopted access points' })
      .setChecked(p.mirror === true, { force: true });
  if (p.days === 'Every day' || !p.days) await main(page).getByRole('button', { name: 'Every day' }).click();
  else
    for (const b of await main(page).locator('.days .day').all()) {
      const want = p.days.includes((await b.innerText()).trim());
      if (((await b.getAttribute('aria-pressed')) === 'true') !== want) await b.click();
    }
  await chooseTime(clock(main(page), 'Off at'), p.from);
  await chooseTime(clock(main(page), 'Back on at'), p.to);
  await main(page)
    .getByRole('button', { name: /^(Save|Create \d+ schedules)$/ })
    .click();
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: 'Save schedule' }), 5000);
  const toast = page.locator('.toast').filter({ hasText: /Wi-Fi schedule saved|Saved separate|Saved here/ });
  await expect(toast.first()).toBeVisible({ timeout: 60_000 });
  return (await page.locator('.toast').allInnerTexts()).join(' | ').replace(/\s+/g, ' ');
}
const schedules = (ip = DUT) =>
  sh(ip, "uci show flux | sed -n 's/^flux\\.\\([^.]*\\)=wifisched$/\\1/p'").split('\n').filter(Boolean);
/** A window around the router's own time. */
function windowNow(minutes: number): { from: string; to: string } {
  const t = Number(sh(DUT, 'date +%s'));
  const at = (s: number) => new Date(s * 1000).toISOString().slice(11, 16);
  expect(sh(DUT, 'date +%z'), 'router time is UTC').toBe('+0000');
  return { from: at(t - 60), to: at(t + minutes * 60) };
}
const onlySchedCron = () =>
  putCron(
    DUT,
    cronOf(DUT)
      .split('\n')
      .filter((l) => l.includes('# flux-wifisched'))
      .join('\n')
  );
const joins = (ssid = NAME, key = KEY) => {
  try {
    const p = probeWifi(PEER, 'phy0', ssid, key);
    if (!p.joined) console.log(`joins(${ssid}): seen=${p.seen} joined=${p.joined} bssid=${p.bssid} detail=${p.detail.slice(-200)}`);
    return p.joined;
  } catch (e) {
    console.log(`joins(${ssid}) error: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
};

test(`@mutate @wsched ${rowId('SCHED-01')} Friday 22:00 to 06:00: off in that night only, on again on Saturday morning`, async ({
  page
}) => {
  test.setTimeout(900_000);
  const i = extraNetwork();
  await signIn(page, DUT);
  // On an Adopted AP the schedule comes from the Gateway: here only what the router does with it.
  if (COLUMN === 'adopted')
    sh(
      DUT,
      `uci set flux.hil_s=wifisched; uci set flux.hil_s.ssid='${NAME}'; uci set flux.hil_s.enabled=1; uci set flux.hil_s.origin=gateway
uci add_list flux.hil_s.days=fri; uci set flux.hil_s.off_from=22:00; uci set flux.hil_s.off_to=06:00; uci commit flux
echo '${WIFISCHED_CRON_LINE}' >> /etc/crontabs/root; /etc/init.d/cron restart`
    );
  else {
    await openRoute(page, 'wi-fi-schedule');
    await addSchedule(page, NAME, { days: ['Fri'], from: '22:00', to: '06:00' });
  }
  const sec = schedules().at(-1)!;
  expect([
    uciGet(DUT, `flux.${sec}.days`),
    uciGet(DUT, `flux.${sec}.off_from`),
    uciGet(DUT, `flux.${sec}.off_to`)
  ]).toEqual(['fri', '22:00', '06:00']);
  onlySchedCron();
  startOldClock(DUT);
  const table: [string, boolean][] = [
    ['2026-12-25T05:00:00', false], // the night of Thursday
    ['2026-12-25T21:59:00', false],
    ['2026-12-25T22:00:00', true],
    ['2026-12-25T23:59:00', true],
    ['2026-12-26T00:00:00', true],
    ['2026-12-26T05:59:00', true],
    ['2026-12-26T06:00:00', false],
    ['2026-12-26T22:30:00', false],
    ['2026-12-27T03:00:00', false],
    ['2026-12-27T22:30:00', false]
  ];
  for (const [at, off] of table) {
    setClock(DUT, at);
    expect(dry().quietSsids.includes(NAME), at).toBe(off);
  }
  proof('SCHED-01', 'every hour of the weekend is judged right, over midnight too');
  setClock(DUT, '2026-12-25T21:59:40');
  expect(isUp(i), 'on before 22:00').toBe(true);
  expect(await waitFor(() => !isUp(i), 100_000, 3000), 'off at 22:00').toBe(true);
  expect(joins(), 'a device cannot join at night').toBe(false);
  setClock(DUT, '2026-12-26T05:59:40');
  expect(await waitFor(() => isUp(i), 100_000, 3000), 'on again at 06:00').toBe(true);
  console.log(`SCHED-01 morning: isUp=${isUp(i)} bssid="${apBssidOf(DUT, NAME)}"`);
  expect(await waitFor(() => joins(), 60_000, 3000), 'a device joins in the morning').toBe(true);
  proof('SCHED-01', 'the router turns it off on Friday night and on again on Saturday at 06:00');
});

test('@mutate @wsched SCHED-02 The clock change in the night: on again at the wall-clock time', async () => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(400_000);
  const i = extraNetwork();
  sh(
    DUT,
    `uci set flux.hil_s=wifisched; uci set flux.hil_s.ssid='${NAME}'; uci set flux.hil_s.enabled=1; uci set flux.hil_s.off_from=22:00; uci set flux.hil_s.off_to=06:00; for d in mon tue wed thu fri sat sun; do uci add_list flux.hil_s.days=$d; done; uci commit flux`
  );
  const TZ = "TZ='CET-1CEST,M3.5.0,M10.5.0/3'";
  startOldClock(DUT);
  const at = (utc: string, off: boolean, what: string) => {
    setClock(DUT, utc);
    expect(dry(TZ).quietSsids.includes(NAME), what).toBe(off);
  };
  at('2026-10-24T19:59:00', false, '21:59 summer time');
  at('2026-10-24T20:00:00', true, '22:00 summer time');
  at('2026-10-25T00:30:00', true, '02:30 the first time');
  at('2026-10-25T01:30:00', true, '02:30 the second time');
  at('2026-10-25T04:30:00', true, '05:30 winter time, already 06:30 by the old clock');
  sh(DUT, `${TZ} ucode ${RUN}`);
  expect(isUp(i), 'off at 05:30').toBe(false);
  at('2026-10-25T05:00:00', false, '06:00 winter time');
  sh(DUT, `${TZ} ucode ${RUN}`);
  if (!isUp(i)) {
    const why = trySh(DUT, 'cat /tmp/flux-wifisched.state 2>/dev/null; logread | grep HW-118 | tail -n 3; true') ?? '';
    console.log(`SCHED-02 after run (not up yet): ${why}`);
  }
  expect(await waitFor(() => isUp(i), 60_000, 2000), 'on at 06:00').toBe(true);
  proof('SCHED-02', 'the longer night in October: on again at 06:00 on the wall clock');
  at('2026-03-28T21:00:00', true, '22:00 winter time');
  at('2026-03-29T03:30:00', true, '05:30 summer time');
  at('2026-03-29T04:00:00', false, '06:00 summer time');
  sh(DUT, 'uci set flux.hil_s.off_from=01:00; uci set flux.hil_s.off_to=02:30; uci commit flux');
  at('2026-03-29T00:30:00', true, '01:30');
  at('2026-03-29T01:00:00', false, '03:00: 02:30 did not exist that night');
  proof('SCHED-02', 'the shorter night in March, also when the end falls into the missing hour');
});

test('@mutate @wsched SCHED-03 A clock that is not set yet turns nothing off; a Wi-Fi reload in quiet hours does not bring it back', async () => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(400_000);
  const i = extraNetwork();
  const { from, to } = windowNow(20);
  sh(
    DUT,
    `uci set flux.hil_s=wifisched; uci set flux.hil_s.ssid='${NAME}'; uci set flux.hil_s.enabled=1; uci set flux.hil_s.off_from=${from}; uci set flux.hil_s.off_to=${to}; for d in mon tue wed thu fri sat sun; do uci add_list flux.hil_s.days=$d; done; uci commit flux`
  );
  sh(DUT, `ucode ${RUN}`);
  expect(isUp(i), 'off').toBe(false);
  sh(DUT, 'wifi reload; sleep 12; true', 60_000);
  sh(DUT, `ucode ${RUN}`); // cron runs it every minute
  expect(isUp(ifaceOf('hil_s')), 'off again after a reload').toBe(false);
  proof('SCHED-03', 'a Wi-Fi reload in quiet hours: off again within a minute');
  // Right after a start without internet: up for 3 minutes, OpenWrt's marker for a valid clock is not there yet.
  const state = sh(DUT, `FLUX_TIME_VALID=/tmp/none FLUX_UPTIME=180 ucode ${RUN} --dry-run`);
  console.log(`SCHED-03 clock not set: ${state}`);
  expect((JSON.parse(state) as { quietSsids: string[] }).quietSsids, 'nothing is turned off').toEqual([]);
  proof('SCHED-03', 'clock not set yet after a start: nothing is turned off');
});

test('@mutate @wsched SCHED-04 All networks scheduled: the uplink and a backhaul link stay up', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(700_000);
  extraNetwork();
  sh(
    DUT,
    `uci set wireless.hil_b=wifi-iface; uci set wireless.hil_b.device=radio0; uci set wireless.hil_b.mode=ap; uci set wireless.hil_b.wds=1; uci set wireless.hil_b.network=lan; uci set wireless.hil_b.ssid='${NAME}'; uci set wireless.hil_b.encryption=psk2; uci set wireless.hil_b.key='${KEY}'; uci commit wireless; wifi reload; sleep 15; ucode /usr/libexec/flux/ap-revive.uc watch; true`,
    120_000
  );
  const bh = ifaceOf('hil_b');
  expect(isUp(bh), 'the link network runs').toBe(true);
  const all = sh(DUT, "ls /sys/class/net | grep -E '^phy[0-9]+-ap[0-9]+$'")
    .split('\n')
    .filter((x) => x !== bh);
  await signIn(page, DUT);
  await openRoute(page, 'wi-fi-schedule');
  await addSchedule(page, 'all', windowNow(3));
  expect(await waitFor(() => all.every((x) => !isUp(x)), 150_000, 3000), 'every network for devices is off').toBe(true);
  expect(isUp(bh), 'the link to another router stays').toBe(true);
  expect(sh(DUT, 'iw dev phy1-sta0 link | head -1'), 'the uplink stays').toMatch(/^Connected/);
  expect(trySh(DUT, 'ping -c 2 -W 3 1.1.1.1 >/dev/null && echo ok'), 'internet').toBe('ok');
  proof('SCHED-04', 'all networks off: uplink, internet and the link to another router stay');
  expect(await waitFor(() => all.every(isUp), 300_000, 5000), 'all on again by themselves').toBe(true);
  proof('SCHED-04', 'after the quiet hours all are on again');
});

test('@mutate @wsched SCHED-05 Two schedules for one network work both; a renamed network keeps its schedule; a deleted one is named', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(900_000);
  extraNetwork();
  await signIn(page, DUT);
  await openRoute(page, 'wi-fi-schedule');
  const n0 = schedules().length;
  await addSchedule(page, NAME, { from: '13:00', to: '14:00' });
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 });
  await addSchedule(page, NAME, { from: '22:00', to: '06:00' });
  expect(schedules().length, 'the first one is still there').toBe(n0 + 2);
  onlySchedCron();
  startOldClock(DUT);
  for (const [t, off] of [
    ['13:30', true],
    ['15:00', false],
    ['23:00', true]
  ] as const) {
    setClock(DUT, `2026-12-25T${t}:00`);
    expect(dry().quietSsids.includes(NAME), t).toBe(off);
  }
  endOldClock(DUT);
  proof('SCHED-05', 'a second schedule does not replace the first; both are followed');

  await openBand(page, '2.4 GHz');
  await main(page).getByRole('tab', { name: NAME, exact: true }).click();
  await main(page).getByRole('textbox', { name: 'Network name (SSID)' }).fill(`${NAME}-2`);
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  await keepChanges(page, 180_000);
  const names = () => schedules().map((s) => uciGet(DUT, `flux.${s}.ssid`));
  expect(
    await waitFor(() => names().filter((n) => n === `${NAME}-2`).length === 2, 30_000),
    'both follow the new name'
  ).toBe(true);
  proof('SCHED-05', 'renamed in Main Wi-Fi: its schedules follow');

  sh(
    DUT,
    'uci delete wireless.hil_s; uci commit wireless; wifi reload; sleep 10; ucode /usr/libexec/flux/ap-revive.uc watch; true',
    120_000
  );
  await page.reload();
  await openRoute(page, 'wi-fi-schedule');
  await expect(
    main(page)
      .locator('.ws-row')
      .filter({ hasText: `${NAME}-2` })
      .first()
  ).toContainText(/No network/, { timeout: 30_000 });
  proof('SCHED-05', 'the network is gone: the schedule says that it does nothing');
  for (let k = 0; k < 2; k++) {
    await main(page)
      .locator('.ws-row')
      .filter({ hasText: `${NAME}-2` })
      .first()
      .getByRole('button', { name: 'Remove' })
      .click();
    await page.getByRole('dialog', { name: 'Remove Wi-Fi schedule?' }).getByRole('button', { name: 'Remove' }).click();
    expect(await waitFor(() => schedules().length === n0 + 1 - k, 30_000)).toBe(true);
  }
  expect(await waitFor(() => !cronOf(DUT).includes('flux-wifisched'), 150_000, 5000), 'no cron line is left').toBe(
    true
  );
  proof('SCHED-05', 'all removed: no cron line is left');
});

test(`@mutate @wsched ${rowId('SCHED-06')} Also on adopted access points, one is away: named, and updated later`, async ({
  page
}) => {
  test.skip(ON_AP || !gwHasAdoptedAp(), 'from the Gateway, with an Adopted AP');
  test.setTimeout(700_000);
  const ssid =
    uciGet(PEER, 'wireless.default_radio0.ssid') ||
    sh(PEER, 'uci show wireless | sed -n "s/.*\\.ssid=\'\\(.*\\)\'$/\\1/p" | head -1');
  expect(sh(DUT, `uci show wireless | grep -c "ssid='${ssid}'"`), 'both routers have this network').not.toBe('0');
  await signIn(page, DUT);
  await signInToAp(page);
  await openRoute(page, 'wi-fi-schedule');
  const far = { days: ['Sun'], from: '03:00', to: '03:05', mirror: true };
  const n1 = schedules(PEER).length;
  try {
    sh(PEER, '/etc/init.d/uhttpd stop'); // for R1 the same as switched off
    const said = await addSchedule(page, ssid, far);
    // save() toasts "Wi-Fi schedule saved." before afterChange()/syncAps(false) finishes reporting unreachable APs.
    const apWarn = page.locator('.toast').filter({ hasText: /not updated/ }).first();
    await expect(apWarn, 'says that an access point was not updated').toBeVisible({ timeout: 60_000 });
    await expect(main(page).locator('.ws-row').first()).toBeVisible({ timeout: 30_000 });
    const text = (await main(page).innerText()).replace(/\s+/g, ' ');
    console.log(`SCHED-06 away: "${said}" / warn: "${await apWarn.innerText()}"; page: "${text.slice(-500)}"`);
    expect(schedules(PEER).length).toBe(n1);
    expect(text, 'and names it').toContain(uciGet(PEER, 'system.@system[0].hostname'));
    proof('SCHED-06', 'the access point is away: said and named');
  } finally {
    sh(PEER, '/etc/init.d/uhttpd start; sleep 2; pidof uhttpd');
  }
  await page.reload();
  await openRoute(page, 'wi-fi-schedule');
  await main(page)
    .getByRole('button', { name: /^Update/ })
    .first()
    .click({ timeout: 60_000 });
  expect(await waitFor(() => schedules(PEER).length === n1 + 1, 60_000), 'the copy is on the access point').toBe(true);
  const copy = schedules(PEER).at(-1)!;
  expect([
    uciGet(PEER, `flux.${copy}.origin`),
    uciGet(PEER, `flux.${copy}.off_from`),
    uciGet(PEER, `flux.${copy}.days`)
  ]).toEqual(['gateway', '03:00', 'sun']);
  expect(cronOf(PEER)).toContain('# flux-wifisched');
  proof('SCHED-06', 'it is back: Update copies the schedule and starts it there');
  await main(page)
    .locator('.ws-row')
    .filter({ hasText: '03:00' })
    .first()
    .getByRole('button', { name: 'Remove' })
    .click();
  await page.getByRole('dialog', { name: 'Remove Wi-Fi schedule?' }).getByRole('button', { name: 'Remove' }).click();
  expect(await waitFor(() => schedules(PEER).length === n1, 60_000), 'removed there too').toBe(true);
  proof('SCHED-06', 'removed on the Gateway: the copy goes too');
});

test('@mutate @wsched SCHED-07 New password while the network is off: it stays off, and comes back with the new one', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(700_000);
  extraNetwork();
  await signIn(page, DUT);
  await openRoute(page, 'wi-fi-schedule');
  await addSchedule(page, NAME, windowNow(30));
  const up = () => isUp(ifaceOf('hil_s'));
  expect(await waitFor(() => !up(), 150_000, 3000), 'off').toBe(true);
  const KEY2 = 'Zb5#tYw8Qn3!cVd6';
  await openBand(page, '2.4 GHz');
  await main(page).getByRole('tab', { name: NAME, exact: true }).click();
  await main(page).getByLabel('Password', { exact: true }).first().fill(KEY2);
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
  const seen = keepChanges(page, 180_000);
  await seen;
  expect(uciGet(DUT, 'wireless.hil_s.key'), 'saved').toBe(KEY2);
  expect(await waitFor(() => !up(), 70_000, 3000), 'off again within a minute').toBe(true);
  const errors = (await page.locator('.toast').allInnerTexts()).join(' | ');
  expect(errors, 'no false alarm about a dead radio').not.toMatch(/not broadcast|did not come up|off the air/i);
  proof('SCHED-07', 'changed while off: saved, stays off, no false alarm');
  await openRoute(page, 'wi-fi-schedule');
  await main(page).locator('.ws-row').filter({ hasText: NAME }).first().getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog', { name: 'Remove Wi-Fi schedule?' }).getByRole('button', { name: 'Remove' }).click();
  expect(await waitFor(up, 150_000, 3000), 'on again').toBe(true);
  expect(await waitFor(() => apBssidOf(DUT, NAME) !== '', 30_000)).toBe(true);
  expect(joins(NAME, KEY2), 'the new password works').toBe(true);
  proof('SCHED-07', 'back on: joins with the new password');
});
