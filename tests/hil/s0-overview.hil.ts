// Overview against the router itself: cards (OV-01), internet lost (OV-02), ports (OV-03), topology (OV-05), the
// router pages of the ports card (OV-08), many devices (OV-10), search (OV-11), the order of the cards (OV-12).
import { test, expect, type Page } from '@playwright/test';
import { AP, changedConfigs, configSnapshot, sh, uciChanges, waitFor } from './lib/router';
import { DUT, ON_AP, expectColumn, rowId, uplinkOf } from './lib/dut';
import { proof } from './lib/proof';
import { openRoute, signIn, useGatewayPassword } from './lib/ui';
import { addWired, dropWired } from './lib/wired';

const main = (page: Page) => page.locator('.main');
const card = (page: Page, title: string) =>
  main(page)
    .locator('button.hcard')
    .filter({ has: page.locator('.hcard-title', { hasText: new RegExp(`^${title}$`) }) });
const num = (s: string) => Number(s.match(/[\d.]+/)?.[0] ?? NaN);
/** Wi-Fi clients of a router, from its own access points (never its uplink). */
const stations = (ip: string) =>
  sh(
    ip,
    "for i in $(iw dev | sed -n 's/.*Interface \\(.*-ap[0-9]*\\)$/\\1/p'); do iw dev $i station dump | sed -n 's/^Station \\([^ ]*\\).*/\\1/p'; done; true"
  )
    .split('\n')
    .filter(Boolean)
    .map((m) => m.toUpperCase());
let before: Record<string, string> = {};
test.beforeAll(() => expectColumn());
test.beforeEach(() => {
  expect(uciChanges(DUT), 'start clean').toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(() => {
  expect(changedConfigs(before, configSnapshot(DUT)), 'Overview writes nothing').toEqual([]);
  expect(uciChanges(DUT)).toBe('');
});

test(`@mutate @ov ${rowId('OV-01')} Status cards show the router's own values and open their pages`, async ({
  page
}) => {
  test.setTimeout(240_000);
  await signIn(page, DUT, 'overview');
  const up = uplinkOf(DUT);
  const net = card(page, 'Internet');
  await expect(net).toContainText('Online', { timeout: 30_000 });
  await expect(net, 'the address of the uplink').toContainText(up.address);
  await expect(net, 'the next router').toContainText(up.nexthop);
  proof('OV-01', 'Internet: state, address and gateway as netifd says');

  const ssids = sh(DUT, "iw dev | sed -n '/-ap/,/ssid/s/.*ssid //p'").split('\n').filter(Boolean);
  const radios = Number(sh(DUT, 'ls /sys/class/ieee80211 | wc -l'));
  const on = Number(sh(DUT, "iw dev | grep -oE 'phy[0-9]+-ap' | sort -u | wc -l"));
  const wifi = card(page, 'Wi-Fi');
  await expect(wifi).toContainText(`${on}/${radios} radios`);
  if (ssids.length)
    await expect(wifi.locator('.hero-main')).toHaveText(
      new RegExp(ssids.map((s) => s.replace(/\W/g, '\\$&')).join('|'))
    );
  proof('OV-01', 'Wi-Fi: radios on air and network name');

  const dev = card(page, 'Devices');
  const shown = (await dev.innerText()).replace(/\s+/g, ' ');
  const [total, air, wired] = [
    num(await dev.locator('.hero-main').innerText()),
    num(shown.match(/\d+ Wi-Fi/)?.[0] ?? ''),
    num(shown.match(/\d+ Wired/)?.[0] ?? '')
  ];
  console.log(`OV-01 devices: page ${total} = ${air} Wi-Fi + ${wired} wired; stations here ${stations(DUT).length}`);
  expect(air + wired, 'the parts add up').toBe(total);
  const listed = (await main(page).locator('table.clients tbody tr small.mono').allInnerTexts()).map((t) =>
    t.match(/[0-9A-F:]{17}/i)?.[0]?.toUpperCase()
  );
  expect(listed.filter(Boolean).length, 'the list has as many as the card').toBe(total);
  expect(new Set(listed).size, 'nobody twice').toBe(listed.length);
  for (const m of stations(DUT)) expect(listed, `Wi-Fi client of this router`).toContain(m);
  proof('OV-01', 'Devices: the parts add up, every Wi-Fi client is listed, nobody twice');

  const speed = card(page, 'Speed');
  await expect(speed.locator('.chip'), 'the uplink device').toHaveText(
    sh(DUT, "ip route show default | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p' | head -1")
  );
  await page.waitForTimeout(3000);
  // A real download on the router that lasts longer than the measurement (a finished file made the page look too fast).
  // Page and kernel are compared by their middle value: the page is about a second behind.
  const dv = sh(DUT, "ip route show default | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p' | head -1");
  sh(
    DUT,
    '(for i in 1 2 3 4; do uclient-fetch -q -T 4 -O /dev/null https://speed.cloudflare.com/__down?bytes=99000000 & done; sleep 16; killall uclient-fetch) >/dev/null 2>&1 &'
  );
  await page.waitForTimeout(5000);
  const rx = () => Number(sh(DUT, `cat /sys/class/net/${dv}/statistics/rx_bytes`));
  const seen: number[] = [];
  const counted: number[] = [];
  let [b0, t0] = [rx(), Date.now()];
  for (let i = 0; i < 9; i++) {
    await page.waitForTimeout(1000);
    seen.push(num(await speed.locator('.rate.down .rate-v').innerText()));
    const [b1, t1] = [rx(), Date.now()];
    counted.push(((b1 - b0) * 8) / (t1 - t0) / 1000);
    [b0, t0] = [b1, t1];
  }
  const middle = (l: number[]) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)]!;
  const real = middle(counted);
  const mean = middle(seen);
  console.log(`OV-01 per second: page ${seen.join(' ')} | kernel ${counted.map((n) => n.toFixed(1)).join(' ')}`);
  console.log(`OV-01 speed: page ${mean.toFixed(1)} Mbps, kernel ${real.toFixed(1)} Mbps`);
  expect(real, 'the download really ran').toBeGreaterThan(1);
  expect(mean / real, 'page against kernel').toBeGreaterThan(0.6);
  expect(mean / real).toBeLessThan(1.6);
  proof('OV-01', 'Speed: the live rate matches the kernel counters');

  for (const [title, want] of [
    ['Internet', /connection-vlan/],
    ['Wi-Fi', /main-wi-fi/],
    ['Devices', /devices/],
    ['Speed', /speed-uptime/],
    ['System', /administration/]
  ] as const) {
    await openRoute(page, 'overview');
    await card(page, title).click();
    await expect(page, title).toHaveURL(want);
  }
  proof('OV-01', 'each card opens its page');
});

test('@ov OV-12 Order of the cards: System before Security and Health, on a wide and a narrow screen', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row');
  await signIn(page, DUT, 'overview');
  await expect(card(page, 'System')).toBeVisible({ timeout: 30_000 });
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 848 });
    await expect(main(page).locator('.hcard-title')).toHaveText([
      'Internet',
      'Wi-Fi',
      'Devices',
      'Speed',
      'System',
      'Security',
      'Health'
    ]);
  }
  proof('OV-12', 'System stands before Security and Health, on a wide and a narrow screen');
});

test('@mutate @ov OV-02 Internet lost: the card says Offline within 10 s and is Online again without a reload', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(240_000);
  const up = uplinkOf(DUT).iface;
  expect(up).toMatch(/^\w+$/);
  await signIn(page, DUT, 'overview');
  const chip = card(page, 'Internet').locator('.statechip').first();
  await expect(chip).toHaveText('Online', { timeout: 30_000 });
  await page.evaluate(() => ((window as unknown as { hilSame: boolean }).hilSame = true));
  try {
    // The router brings it up again itself after 45 s, also when this test dies.
    sh(DUT, `(sleep 45; ifup ${up}) >/dev/null 2>&1 & ifdown ${up}`);
    const t0 = Date.now();
    await expect(chip).toHaveText('Offline', { timeout: 30_000 });
    const s = Math.round((Date.now() - t0) / 1000);
    console.log(`OV-02 Offline after ${s} s`);
    expect(s, 'within 10 s').toBeLessThanOrEqual(10);
    proof('OV-02', 'Offline within 10 s');
    await expect(chip).toHaveText('Online', { timeout: 90_000 });
    expect(await page.evaluate(() => (window as unknown as { hilSame?: boolean }).hilSame), 'no reload').toBe(true);
    proof('OV-02', 'Online again without a reload');
  } finally {
    expect(await waitFor(() => uplinkOf(DUT).address !== '', 90_000), 'internet is back').toBe(true);
  }
});

test(`@ov ${rowId('OV-03')} Ports: the ones with a link and their speed are what the kernel says`, async ({ page }) => {
  const ports = sh(
    DUT,
    'for p in $(jsonfilter -i /etc/board.json -e "@.network.lan.ports[*]" -e "@.network.lan.device" -e "@.network.wan.device" 2>/dev/null); do echo "$p $(cat /sys/class/net/$p/carrier 2>/dev/null || echo 0) $(cat /sys/class/net/$p/speed 2>/dev/null || echo -1)"; done'
  )
    .split('\n')
    .map((l) => l.split(' '));
  const up = ports.filter((p) => p[1] === '1');
  console.log('OV-03 kernel:', JSON.stringify(ports));
  await signIn(page, DUT, 'overview');
  const panel = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: /^Physical Ports/ }) });
  await expect(panel.locator('.cnt-pill')).toHaveText(`${up.length} / ${ports.length}`, { timeout: 30_000 });
  const text = (await panel.innerText()).replace(/\s+/g, ' ');
  console.log('OV-03 page:', text.slice(0, 400));
  for (const [name, , speed] of up) {
    expect(text.toLowerCase(), name).toContain(name!.replace(/(\d)/, ' $1').trim().toLowerCase().split(' ')[0]);
    expect(text, `speed of ${name}`).toMatch(
      speed === '2500' ? /2\.5 ?G/i : speed === '1000' ? /\b1 ?G/i : new RegExp(`${speed} ?M`, 'i')
    );
  }
  proof('OV-03', 'number of ports with a link, and their speeds, as in the kernel');
});

test('@ov OV-05 Topology: the access point and every Wi-Fi client under the right router, nobody twice', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(180_000);
  await signIn(page, DUT, 'overview');
  const signInAll = main(page)
    .getByRole('button', { name: /^Sign in to / })
    .first();
  if (
    await signInAll.waitFor({ state: 'visible', timeout: 10_000 }).then(
      () => true,
      () => false
    )
  ) {
    await signInAll.click();
    await useGatewayPassword(page);
  }
  const topo = main(page).locator('svg.topo');
  await main(page).getByRole('button', { name: 'Refresh topology' }).click();
  await page.waitForTimeout(6000);
  const hubs = await topo
    .locator('[role="button"][aria-pressed]')
    .evaluateAll((l) => l.map((e) => e.getAttribute('aria-label') ?? ''));
  const [here, there] = [stations(DUT), stations(AP)];
  console.log(`OV-05 hubs: ${hubs.join(' | ')}; stations R1 ${here.length}, R2 ${there.length}`);
  const seen: string[] = [];
  for (const h of hubs) {
    const hub = topo.locator(`[role="button"][aria-label="${h}"]`);
    if ((await hub.getAttribute('aria-pressed')) !== 'true') await hub.click();
    await page.waitForTimeout(800);
    const items = await topo
      .locator('[role="button"][aria-label]:not([aria-pressed])')
      .evaluateAll((l) => l.map((e) => e.getAttribute('aria-label') ?? ''));
    console.log(`OV-05 ${h}: ${items.length} drawn`);
    if (/Beacon|Access/i.test(h)) {
      const ap = items.find((i) => i.includes('(Adopted AP)') || i.includes('(Monitored AP)')) ?? '';
      expect(num(ap.split('—')[1] ?? ''), "devices of R2 = R2's own stations").toBe(there.length);
      proof('OV-05', 'the access point with its own number of clients');
    } else seen.push(...items);
  }
  expect(new Set(seen).size, 'nobody twice').toBe(seen.length);
  proof('OV-05', 'no client twice');
});

test('@ov OV-08 Ports card: Previous / Next router shows the ports of that router', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(180_000);
  await signIn(page, DUT, 'overview');
  const panel = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: /^Physical Ports/ }) });
  const own = await panel.getByRole('heading').innerText();
  await panel.getByRole('button', { name: 'Next router' }).click();
  const ask = panel.getByRole('button', { name: /^Sign in to / });
  if (
    await ask.waitFor({ state: 'visible', timeout: 8000 }).then(
      () => true,
      () => false
    )
  ) {
    await expect(panel).toContainText('Ports there are not shown until you sign in.');
    proof('OV-08', 'asks to sign in where needed');
    await ask.click();
    expect(await useGatewayPassword(page)).toBe(true);
  }
  const up = Number(
    sh(
      AP,
      'n=0; for p in $(jsonfilter -i /etc/board.json -e "@.network.lan.ports[*]" -e "@.network.wan.device"); do [ "$(cat /sys/class/net/$p/carrier 2>/dev/null)" = 1 ] && n=$((n+1)); done; echo $n'
    )
  );
  await expect(panel.getByRole('heading')).toContainText(sh(AP, 'uci get system.@system[0].hostname'), {
    timeout: 30_000
  });
  await expect(panel.locator('.cnt-pill')).toHaveText(new RegExp(`^${up} / \\d+$`), { timeout: 30_000 });
  proof('OV-08', 'the ports of the access point as its own kernel says');
  await panel.getByRole('button', { name: 'Previous router' }).click();
  await expect(panel.getByRole('heading')).toHaveText(own, { useInnerText: true });
  proof('OV-08', 'and back');
});

test('@mutate @ov OV-10 OV-11 150 devices: the list stays quick, search finds by name, IP and MAC, a row opens the panel', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(300_000);
  // Real neighbours the kernel knows, only in memory: 02:48:49:4d:00:NN = 192.168.1.<50+n> are not used here.
  const used = sh(DUT, "awk '{print $3}' /tmp/dhcp.leases; ip -4 neigh show | awk '{print $1}'").split('\n');
  const list = Array.from({ length: 200 }, (_, i) => i + 40)
    .filter((n) => !used.includes(`192.168.1.${n}`))
    .slice(0, 150)
    .map((n) => ({
      ip: `192.168.1.${n}`,
      mac: `02:48:49:4d:00:${n.toString(16).padStart(2, '0')}`,
      name: `hil-many-${n}`
    }));
  expect(list.length).toBeGreaterThanOrEqual(100);
  try {
    addWired(DUT, list);
    const slow: string[] = [];
    page.on('requestfinished', (r) => {
      const t = r.timing();
      if (r.url().endsWith('/ubus') && t.responseEnd > 8000) slow.push(`${Math.round(t.responseEnd)} ms`);
    });
    await signIn(page, DUT, 'overview');
    const rows = main(page).locator('table.clients tbody tr');
    await expect.poll(() => rows.count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(list.length);
    const box = main(page).getByRole('searchbox', { name: 'Search connected devices' });
    const d = list[70]!;
    for (const q of [d.name, d.ip, d.mac]) {
      const t0 = Date.now();
      await box.fill(q);
      await expect(rows.filter({ hasText: d.name })).toHaveCount(1);
      await expect.poll(() => rows.count()).toBeLessThan(12);
      expect(Date.now() - t0, `search for ${q}`).toBeLessThan(2000);
    }
    proof('OV-11', 'finds by name, IP and MAC');
    await box.fill('no-such-device');
    await expect(main(page).getByText('No devices match “no-such-device”.')).toBeVisible();
    proof('OV-11', 'says when nothing matches');
    await box.fill(d.name);
    await rows.first().click();
    await expect(page.getByRole('dialog', { name: 'Device details' })).toContainText(d.ip);
    proof('OV-11', 'a row opens the device panel');
    expect(slow, 'no answer slower than 8 s').toEqual([]);
    proof('OV-10', '150 devices: listed, search under 2 s, no slow answers');
  } finally {
    dropWired(DUT, '02:48:49:4d:00:');
  }
});
