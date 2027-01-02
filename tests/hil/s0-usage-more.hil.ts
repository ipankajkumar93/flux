// Usage History on the Gateway (R1) with its own vnstat2 and nlbwmon: USE-01 numbers | USE-02 first day, month change,
// wrong clock, two interfaces | USE-03 saved copies | USE-04 choosing interfaces, addresses, CSV. The databases and
// settings of both programs are put back as they were, less the minutes the test took.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { changeReply } from './lib/changeReply';
import { ON_AP, expectColumn, uplinkOf } from './lib/dut';
import { joinLan } from './lib/lanDevice';
import { proof } from './lib/proof';
import { AP, GW, configSnapshot, dropLease, restoreConfigs, sh, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const KEEP = '/etc/flux/usage';
const MAC = '02:48:16:00:00:01';
let before: Record<string, string> = {};
let cron0 = '';
let dev = '';

const SAVE_DB = `mkdir -p /tmp/hil-usage && cp -a /var/lib/vnstat /var/lib/nlbwmon /tmp/hil-usage/`;
const BACK_DB = `[ -d /tmp/hil-usage/vnstat ] && { /etc/init.d/vnstat stop; /etc/init.d/nlbwmon stop; sleep 3
[ -f /var/lib/vnstat/vnstat.db-journal ] && mv /var/lib/vnstat/vnstat.db-journal /tmp/hil-usage/old-journal || true
cat /tmp/hil-usage/vnstat/vnstat.db > /var/lib/vnstat/vnstat.db
mkdir -p /tmp/hil-usage/old-nlbw && mv /var/lib/nlbwmon/* /tmp/hil-usage/old-nlbw/ 2>/dev/null || true
cp -a /tmp/hil-usage/nlbwmon/. /var/lib/nlbwmon/
/etc/init.d/nlbwmon start; /etc/init.d/vnstat start; rm -rf /tmp/hil-usage; }; true`;

test.beforeAll(() => {
  test.skip(
    sh(GW, 'apk info -e vnstat2 nlbwmon; true').split('\n').filter(Boolean).length < 2,
    'needs vnstat2 and nlbwmon on this router (PK-USAGE installs them)'
  );
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  expect(trySh(GW, `ls ${KEEP}`), 'nothing saved to storage at the start').toBeNull();
  before = configSnapshot(GW);
  cron0 = sh(GW, 'cat /etc/crontabs/root');
  dev = sh(GW, `ubus call network.interface.${uplinkOf(GW).iface} status | jsonfilter -e '@.l3_device'`).trim();
  sh(GW, SAVE_DB);
});
test.afterEach(() => {
  if (!dev) return;
  sh(GW, `rm -rf ${KEEP}; sed -i '/# flux-usage$/d' /etc/crontabs/root`);
  restoreConfigs(GW, before);
  expect(sh(GW, 'cat /etc/crontabs/root'), 'schedule as before').toBe(cron0);
  expect(uciChanges(GW), 'nothing staged').toBe('');
});
test.afterAll(() => {
  if (!dev) return;
  sh(GW, BACK_DB, 90_000);
  expect(sh(GW, 'pidof vnstatd >/dev/null && pidof nlbwmon >/dev/null && echo both')).toBe('both');
});

interface Entry {
  date: { year: number; month: number; day?: number };
  rx: number;
  tx: number;
}
interface Vn {
  interfaces: {
    name: string;
    traffic: { total: { rx: number; tx: number }; day: Entry[]; month: Entry[]; year: Entry[] };
  }[];
}
const vn = (): Vn => JSON.parse(sh(GW, '/usr/bin/vnstat --json', 20_000)) as Vn;
const vnDev = (name = dev) => vn().interfaces.find((i) => i.name === name)!.traffic;
/** Decimal units, written here again on purpose: the page must not be checked with its own code. */
const size = (b: number) =>
  b >= 1e12
    ? `${(b / 1e12).toFixed(2)} TB`
    : b >= 1e9
      ? `${(b / 1e9).toFixed(2)} GB`
      : b >= 1e6
        ? `${(b / 1e6).toFixed(1)} MB`
        : b >= 1e3
          ? `${(b / 1e3).toFixed(0)} KB`
          : `${b} B`;
const tile = (page: Page, name: string) => main(page).locator('.uh-tiles .tile').filter({ hasText: name });
const tab = (page: Page, name: string) => main(page).getByRole('tab', { name, exact: true });
const columns = (page: Page) => main(page).locator('.rb-chart .bar-wrap');
const monday = (e: Entry) => {
  const d = Date.UTC(e.date.year, e.date.month - 1, e.date.day);
  return d - ((new Date(d).getUTCDay() + 6) % 7) * 86_400_000;
};
const sum = (list: Entry[]) => list.reduce((a, e) => ({ rx: a.rx + e.rx, tx: a.tx + e.tx }), { rx: 0, tx: 0 });

interface Host {
  ip: string;
  rx: number;
  tx: number;
}
function hosts(): Host[] {
  const j = JSON.parse(sh(GW, '/usr/sbin/nlbw -c json -g ip,mac -o rx_bytes', 20_000)) as {
    columns: string[];
    data: (string | number)[][];
  };
  const at = (n: string) => j.columns.indexOf(n);
  return j.data.map((r) => ({ ip: String(r[at('ip')]), rx: Number(r[at('rx_bytes')]), tx: Number(r[at('tx_bytes')]) }));
}

// ---- USE-01
test("@mutate @usagemore USE-01 Today, week, month and year are vnstat's own numbers", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, GW);
  await expect(async () => {
    const a = vnDev();
    await page.reload();
    await openRoute(page, 'usage-history');
    await expect(tile(page, 'Today')).toBeVisible({ timeout: 20_000 });
    const text = Object.fromEntries(
      await Promise.all(
        ['Today', 'This week', 'This month', 'This year'].map(
          async (n) => [n, await tile(page, n).innerText()] as const
        )
      )
    ) as Record<string, string>;
    // vnstat writes every five minutes: only a page read without a write in between can be compared.
    expect(vnDev(), 'no write in between').toEqual(a);
    const last = a.day.at(-1)!;
    const week = sum(a.day.filter((e) => monday(e) === monday(last)));
    for (const [name, v] of [
      ['Today', last],
      ['This month', a.month.at(-1)!],
      ['This year', a.year.at(-1)!],
      ['This week', week]
    ] as const) {
      expect(text[name], name).toContain(size(v.rx + v.tx));
      expect(text[name], name).toContain(`↓ ${size(v.rx)}`);
      expect(text[name], name).toContain(`↑ ${size(v.tx)}`);
    }
  }).toPass({ timeout: 120_000 });
  proof('USE-01', "today, this month and this year are vnstat's own numbers for the uplink");
});

test('@mutate @usagemore USE-01 Weeks start on Monday, units are decimal', async ({ page }) => {
  test.setTimeout(200_000);
  // Ten days over a turn of the year, Thursday 2026-12-24 to Saturday 2027-01-02, with round numbers.
  const day = (n: number): Entry => {
    const d = new Date(Date.UTC(2026, 11, 24 + n));
    return {
      date: { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() },
      rx: 1_000_000 * (n + 1),
      tx: 1000
    };
  };
  const days = Array.from({ length: 10 }, (_, i) => day(i));
  const n = await vnstatAs(page, (t) => (t.day = days));
  await signIn(page, GW);
  await openRoute(page, 'usage-history/weekly');
  await expect(columns(page)).toHaveCount(2);
  // Thu-Sun = days 1..4 = 10 MB, Mon-Sat = days 5..10 = 45 MB
  await expect(columns(page).nth(0)).toHaveAccessibleName(/^Dec 21 · 10\.0 MB: Download 10\.0 MB, Upload 4 KB$/);
  await expect(columns(page).nth(1)).toHaveAccessibleName(/^Dec 28 · 45\.0 MB: Download 45\.0 MB, Upload 6 KB$/);
  await expect(tile(page, 'This week')).toContainText('45.0 MB');
  expect(n()).toBeGreaterThan(0);
  proof('USE-01', 'the week starts on Monday and is the sum of its days');
  await expect(tile(page, 'Today')).toContainText('↓ 10.0 MB');
  await tab(page, 'Daily').click();
  await expect(columns(page).last()).toHaveAccessibleName(/Download 10\.0 MB, Upload 1 KB$/);
  const row = main(page).locator('.tbl-desktop tbody tr').first();
  await expect(row, 'the table has the same units').toContainText(/\d (TB|GB|MB|KB|B)\b/);
  const top = hosts().sort((a, b) => b.rx + b.tx - a.rx - a.tx)[0]!;
  await expect(row).toContainText(size(top.rx + top.tx).split(' ')[1]!);
  proof('USE-01', 'units are decimal (1 MB = 1000000 bytes) in chart, tiles and table');
});

/** The page gets the router's own answer of vnstat with some of its lists replaced. */
async function vnstatAs(page: Page, change: (t: Vn['interfaces'][number]['traffic']) => unknown) {
  return changeReply(page, 'file', 'exec', (args, data) => {
    if (!String(args.command).endsWith('vnstat')) return data;
    const d = structuredClone(data) as { stdout: string };
    const v = JSON.parse(d.stdout) as Vn;
    for (const i of v.interfaces) change(i.traffic);
    d.stdout = JSON.stringify(v);
    return d;
  });
}

test('@mutate @usagemore USE-01 A download of a known size raises the uplink and the device by that size', async ({
  page
}) => {
  test.setTimeout(1_200_000);
  const BYTES = 60_000_000;
  const phone = await joinLan(MAC);
  try {
    const mine = () => hosts().find((h) => h.ip === phone.ip) ?? { ip: '', rx: 0, tx: 0 };
    const kernel = () => Number(sh(GW, `cat /sys/class/net/${dev}/statistics/rx_bytes`));
    // The daemon has just written: its number and the kernel's counter belong together.
    const settled = async () => {
      const t = vnDev().total.rx;
      expect(await waitFor(() => vnDev().total.rx !== t, 400_000, 5000), 'vnstat writes within its five minutes').toBe(
        true
      );
      return { vn: vnDev().total.rx, kernel: kernel() };
    };
    const a = await settled();
    const h0 = mine().rx;
    sh(
      AP,
      `curl -s -o /dev/null --interface ${phone.ip} 'https://speed.cloudflare.com/__down?bytes=${BYTES}' -w '%{size_download}'`,
      300_000
    );
    expect(await waitFor(() => mine().rx - h0 >= BYTES, 90_000, 5000), `the device: ${mine().rx - h0} bytes`).toBe(
      true
    );
    expect(mine().rx - h0, 'and not counted twice').toBeLessThan(BYTES * 1.1);
    const b = await settled();
    const counted = b.vn - a.vn;
    console.log(`USE-01 uplink: vnstat +${counted}, kernel +${b.kernel - a.kernel}; device +${mine().rx - h0}`);
    expect(counted).toBeGreaterThanOrEqual(BYTES);
    expect(Math.abs(counted / (b.kernel - a.kernel) - 1), 'vnstat follows the kernel').toBeLessThan(0.05);

    await signIn(page, GW);
    await openRoute(page, 'usage-history');
    const row = main(page).locator('.tbl-desktop tbody tr').filter({ hasText: phone.ip });
    const lo = mine();
    await page.reload();
    await expect(row).toBeVisible({ timeout: 30_000 });
    const shown = await row.locator('td').nth(1).innerText();
    expect([size(lo.rx), size(mine().rx)], `the page shows ${shown}`).toContain(shown.trim());
    proof('USE-01', 'a download of a known size raises both by that size');
    proof('PK-USAGE', "a download of a LAN device is in its own row, the page shows nlbwmon's number");
    // The rest of the table, read while nobody's number moved.
    await expect(async () => {
      const x = hosts();
      await page.reload();
      await expect(row).toBeVisible({ timeout: 20_000 });
      const cells = await main(page)
        .locator('.tbl-desktop tbody tr')
        .evaluateAll((rows) => rows.map((r) => (r as HTMLElement).innerText.replace(/\s+/g, ' ')));
      expect(cells.length).toBeGreaterThan(1);
      const y = hosts();
      const still = x.filter((h) => (h.rx || h.tx) && y.some((o) => o.ip === h.ip && o.rx === h.rx && o.tx === h.tx));
      const checked = still.filter((h) => cells.some((c) => c.includes(h.ip)));
      expect(checked.length, 'rows to compare').toBeGreaterThan(0);
      for (const h of checked) {
        const c = cells.filter((t) => t.includes(h.ip));
        expect(
          c.some((t) => t.includes(size(h.rx)) && t.includes(size(h.tx))),
          `${h.ip}: ${c.join(' | ')}`
        ).toBe(true);
      }
    }).toPass({ timeout: 120_000 });
    proof('USE-01', "each device's row is nlbwmon's own number");
  } finally {
    await phone.stop();
    dropLease(GW, MAC);
  }
});

// ---- USE-02
const only = (rx: number, tx: number, year: number, month: number, day?: number): Entry => ({
  date: day ? { year, month, day } : { year, month },
  rx,
  tx
});
test('@usagemore USE-02 First day, and a month that has just begun', async ({ page }) => {
  test.setTimeout(200_000);
  await vnstatAs(page, (t) => {
    t.day = [only(5e6, 1e6, 2026, 12, 29)];
    t.month = [only(5e6, 1e6, 2026, 12)];
    t.year = [only(5e6, 1e6, 2026, 1)];
  });
  await signIn(page, GW);
  for (const span of ['', '/weekly', '/monthly', '/yearly']) {
    await openRoute(page, `usage-history${span}`);
    await expect(columns(page), span || 'daily').toHaveCount(1);
  }
  await expect(main(page).locator('[role="alert"]')).toHaveCount(0);
  await expect(main(page)).not.toContainText(/NaN|undefined|Invalid/);
  proof('USE-02', 'first day: one bar, no error');

  await page.unrouteAll({ behavior: 'wait' });
  await vnstatAs(page, (t) => {
    t.day = [only(7e6, 1e6, 2026, 12, 31), only(0, 0, 2027, 1, 1)];
    t.month = [only(9e9, 1e9, 2026, 12), only(0, 0, 2027, 1)];
    t.year = [only(9e9, 1e9, 2026, 1), only(0, 0, 2027, 1)];
  });
  await page.reload();
  await openRoute(page, 'usage-history/monthly');
  await expect(columns(page)).toHaveCount(2);
  await expect(columns(page).nth(0)).toHaveAccessibleName(/^Dec · 10\.00 GB/);
  await expect(columns(page).nth(1)).toHaveAccessibleName(/^Jan · 0 B/);
  await expect(tile(page, 'This month')).toContainText('0 B');
  proof('USE-02', 'month change: the new month starts at zero, the old one stays');
});

test('@usagemore USE-02 Entries of a clock that was wrong by years are not shown', async ({ page }) => {
  test.setTimeout(200_000);
  await vnstatAs(page, (t) => {
    t.day = [only(3e6, 1e5, 1970, 1, 1), only(5e6, 1e6, 2026, 12, 29)];
    t.month = [only(3e6, 1e5, 1970, 1), only(5e6, 1e6, 2026, 12)];
    t.year = [only(3e6, 1e5, 1970, 1), only(5e6, 1e6, 2026, 1)];
  });
  await signIn(page, GW);
  for (const span of ['', '/weekly', '/monthly', '/yearly']) {
    await openRoute(page, `usage-history${span}`);
    await expect(columns(page).last()).toBeVisible();
    await expect(columns(page), span || 'daily').toHaveCount(1);
    for (const h of await main(page)
      .locator('.rb-bars i')
      .evaluateAll((l) => l.map((i) => (i as HTMLElement).style.height)))
      expect(parseFloat(h)).toBeGreaterThanOrEqual(0);
  }
  proof('USE-02', 'clock wrong by years: no bar of 1970, no negative bar');
});

const ifaceButton = (page: Page, name: string) =>
  main(page).locator('.notice').getByRole('button', { name, exact: true });
const picked = async (page: Page, name: string) =>
  /\bprimary\b/.test((await ifaceButton(page, name).getAttribute('class')) ?? '');
async function choose(page: Page, names: string[]) {
  await main(page).getByRole('button', { name: 'Interfaces', exact: true }).click();
  await expect(ifaceButton(page, dev)).toBeVisible();
  for (const b of await main(page).locator('.notice .u-flex-wrap button').all()) {
    const name = (await b.innerText()).trim();
    if ((await picked(page, name)) !== names.includes(name)) await b.click();
  }
}
const saveButton = (page: Page) => main(page).getByRole('button', { name: 'Save & restart vnstat' });

test('@mutate @usagemore USE-02 USE-04 Watching the LAN as well, one interface twice, none', async ({ page }) => {
  test.setTimeout(400_000);
  await signIn(page, GW);
  await openRoute(page, 'usage-history');
  const pid0 = sh(GW, 'pidof vnstatd').trim();
  await choose(page, [dev, 'br-lan']);
  await saveButton(page).click();
  const vnToast = page.locator('.toast').filter({ hasText: /^Monitoring .* via vnstat2/ }).first();
  if (!(await vnToast.isVisible({ timeout: 60_000 }).catch(() => false))) {
    const anyToast = await page.locator('.toast').allInnerTexts().catch(() => []);
    console.log('USE-02 toasts on failure:', anyToast);
  }
  await expect(vnToast).toBeVisible({ timeout: 5_000 });
  const watched = () => sh(GW, 'uci get vnstat.@vnstat[0].interface').split(/\s+/).sort();
  expect(watched()).toEqual([dev, 'br-lan'].sort());
  expect(
    await waitFor(() => !['', pid0].includes((trySh(GW, 'pidof vnstatd') ?? '').trim()), 20_000),
    'a new process'
  ).toBe(true);
  expect(await waitFor(() => vn().interfaces.some((i) => i.name === 'br-lan'), 30_000), 'vnstat has br-lan').toBe(true);
  proof('USE-04', 'the chosen interfaces are the ones vnstat watches, the service was restarted');

  expect(await waitFor(() => vnDev('br-lan').total.rx > 0, 400_000, 10_000), 'br-lan has data of its own').toBe(true);
  await page.reload();
  await expect(main(page).locator('.panel-h .sub').first(), 'the card names the uplink').toHaveText(dev, {
    timeout: 30_000
  });
  await expect(async () => {
    const d = vnDev().day.at(-1)!;
    await page.reload();
    await expect(tile(page, 'Today')).toContainText(`↓ ${size(d.rx)}`, { timeout: 10_000 });
    await expect(tile(page, 'Today')).toContainText(`↑ ${size(d.tx)}`);
  }).toPass({ timeout: 90_000 });
  proof('USE-02', 'br-lan and the uplink both watched: the totals are those of the uplink only');

  sh(
    GW,
    `uci delete vnstat.@vnstat[0].interface; uci add_list vnstat.@vnstat[0].interface='${dev}'; uci add_list vnstat.@vnstat[0].interface='${dev}'; uci commit vnstat; /etc/init.d/vnstat restart; sleep 3`
  );
  expect(
    vn().interfaces.filter((i) => i.name === dev),
    'once in the database'
  ).toHaveLength(1);
  await page.reload();
  await main(page).getByRole('button', { name: 'Interfaces', exact: true }).click();
  await expect(ifaceButton(page, dev)).toHaveCount(1);
  await expect(async () => {
    const d = vnDev().day.at(-1)!;
    await page.reload();
    await expect(tile(page, 'Today')).toContainText(`↓ ${size(d.rx)}`, { timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  proof('USE-02', 'an interface twice in the configuration counts once');

  const start = sh(GW, 'cat /etc/config/vnstat');
  await choose(page, []);
  await expect(saveButton(page)).toBeDisabled();
  expect(sh(GW, 'cat /etc/config/vnstat')).toBe(start);
  proof('USE-04', 'none chosen: the button is off, nothing written');
});

// ---- USE-04
test('@mutate @usagemore USE-04 Addresses, CSV, and changes waiting in LuCI', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, GW);
  await openRoute(page, 'usage-history');
  const read = async () => {
    const names = await columns(page).evaluateAll((l) => l.map((b) => b.getAttribute('aria-label') ?? ''));
    return names.map((n) => /^(.*) · (.*): Download (.*), Upload (.*)$/.exec(n)!.slice(1, 5));
  };
  for (const [name, sub] of [
    ['Weekly', '/weekly'],
    ['Monthly', '/monthly'],
    ['Yearly', '/yearly'],
    ['Daily', '']
  ] as const) {
    await tab(page, name).click();
    await expect(page).toHaveURL(new RegExp(`#(?:[\\w-]+/)?usage-history${sub}$`));
    await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true');
    const dl = page.waitForEvent('download');
    await main(page).getByRole('button', { name: 'Export CSV' }).click();
    const file = await dl;
    const [head, ...lines] = readFileSync(await file.path(), 'utf8')
      .trim()
      .split('\n');
    expect(head).toBe('period,download_bytes,upload_bytes,total_bytes');
    const csv = lines.map((l) => {
      const [label, rx, tx, all] = l.split(',').map((x) => x.replace(/^"|"$/g, ''));
      expect(Number(all)).toBe(Number(rx) + Number(tx));
      return [label, size(Number(all)), size(Number(rx)), size(Number(tx))];
    });
    expect(csv.length, name).toBeGreaterThan(0);
    expect(csv, `${name}: CSV = chart`).toEqual(await read());
    await page.reload();
    await expect(tab(page, name), 'the address opens this view').toHaveAttribute('aria-selected', 'true', {
      timeout: 30_000
    });
  }
  proof('USE-04', 'daily, weekly, monthly and yearly each have their own address');
  proof('USE-04', 'Export CSV holds the same numbers as the chart');

  sh(GW, "uci add_list vnstat.@vnstat[0].interface='br-lan'");
  const staged = uciChanges(GW);
  const file0 = sh(GW, 'cat /etc/config/vnstat');
  try {
    expect(staged).not.toBe('');
    await main(page).getByRole('button', { name: 'Interfaces', exact: true }).click();
    await saveButton(page).click();
    await expect(
      page.locator('.toast').filter({ hasText: 'Pending LuCI changes exist in /etc/config/vnstat' }).first()
    ).toBeVisible({
      timeout: 30_000
    });
    expect(uciChanges(GW), 'still waiting').toBe(staged);
    expect(sh(GW, 'cat /etc/config/vnstat')).toBe(file0);
    proof('USE-04', 'changes made in LuCI and not applied are not overwritten: refused with a message');
  } finally {
    sh(GW, 'uci revert vnstat');
  }
});

// ---- USE-03 (power cut: x-gw-power)
test('@mutate @usagemore USE-03 What the page says about a restart, and a damaged copy', async ({ page }) => {
  test.setTimeout(400_000);
  await signIn(page, GW);
  await openRoute(page, 'usage-history');
  const card = main(page).locator('.usage-save');
  const box = main(page).getByRole('checkbox', { name: 'Save usage totals across reboots' });
  await expect(box).toBeVisible({ timeout: 30_000 });
  await expect(box).not.toBeChecked();
  await expect(card).toContainText('RAM-only');
  await card.getByRole('button').first().click();
  const tip = page.getByRole('tooltip');
  await expect(tip).toContainText('start again from zero after a restart');
  proof('USE-03', 'off: the page says that a restart loses the totals');
  await expect(tip).toContainText('After a power cut you lose at most the last 6 hours');
  await page.keyboard.press('Escape');
  await box.check({ force: true });
  await expect(card).toContainText('Saved to storage', { timeout: 90_000 });
  expect(sh(GW, 'cat /etc/crontabs/root'), 'and it is saved that often').toMatch(
    /^\d+ \*\/6 \* \* \* .*# flux-usage$/m
  );
  proof('USE-03', 'on: the page says how much can be lost at a power cut');

  expect(sh(GW, `ls ${KEEP}/vnstat.db.gz ${KEEP}/nlbwmon | wc -l`)).not.toBe('0');
  // Half a file, and rubbish of the same length; then what a start of the router does.
  sh(
    GW,
    `cp ${KEEP}/vnstat.db.gz /tmp/hil-half; head -c $(( $(wc -c < /tmp/hil-half) / 2 )) /tmp/hil-half > ${KEEP}/vnstat.db.gz; rm -f /tmp/hil-half
for f in ${KEEP}/nlbwmon/*; do head -c $(wc -c < $f) /dev/urandom > /tmp/hil-junk; cat /tmp/hil-junk > $f; done; rm -f /tmp/hil-junk
/etc/init.d/vnstat stop; /etc/init.d/nlbwmon stop; sleep 3; rm -rf /var/lib/vnstat /var/lib/nlbwmon /var/run/flux-usage
/etc/init.d/flux-usage boot; /etc/init.d/nlbwmon start; /etc/init.d/vnstat start; sleep 8`,
    60_000
  );
  expect(sh(GW, 'pidof vnstatd >/dev/null && echo runs; true'), 'vnstat').toBe('runs');
  expect(
    vn().interfaces.map((i) => i.name),
    'a fresh database'
  ).toEqual([dev]);
  expect(vnDev().total.rx).toBeLessThan(50_000_000);
  expect(
    await waitFor(
      () => trySh(GW, 'pidof nlbwmon >/dev/null && /usr/sbin/nlbw -c json >/dev/null && echo ok') === 'ok',
      60_000
    ),
    'nlbwmon'
  ).toBe(true);
  expect(trySh(GW, 'logread -e flux-usage | tail -5'), 'said in the log').toContain('could not be read');
  await page.reload();
  await expect(main(page).locator('[role="alert"]')).toHaveCount(0);
  proof('USE-03', 'a copy that is damaged is not used and does not stop the service');
});
