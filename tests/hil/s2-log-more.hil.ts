// System Log: LOG-01 a big, fast and hostile log (every router) | LOG-02 no secret in it (Gateway, after Flux itself
// handled a Wi-Fi password, VPN keys, an alert token and a sign-in) | LOG-03 Copy over https and http, routes, neighbours.
import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { putBoth, takeBoth, type Both } from './lib/both';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { onLan } from './lib/laptop';
import { dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { AP, GW, configSnapshot, restoreConfigs, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { openRoute, pickTab, signIn } from './lib/ui';
import { addWgDevice, createWgServer } from './lib/vpnPage';
import { WG_PKG, wgInstall } from './lib/wgPeer';

const main = (page: Page) => page.locator('.main');
const rows = (page: Page) => main(page).locator('.logbox .logrow');
const filter = (page: Page) => main(page).getByRole('textbox', { name: 'Filter messages' });

test.beforeEach(() => {
  expectColumn();
  expect(uciChanges(DUT), 'start clean').toBe('');
});

test('@mutate @logmore LOG-01 10000 lines, 100 a second, and lines that try to be code', async ({ page }) => {
  test.setTimeout(400_000);
  const m = `hillog${Date.now()}`;
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  sh(
    DUT,
    `i=0; while [ $i -lt 10000 ]; do i=$((i+1)); echo "${m} big line $i"; done | logger -t hil; sleep 2`,
    120_000
  );
  expect(sh(DUT, `logread | tail -n 20`), 'all were taken').toContain(`${m} big line 10000`);
  await signIn(page, DUT);
  let t = Date.now();
  await openRoute(page, 'system-log');
  await expect(rows(page).filter({ hasText: `${m} big line 10000` })).toHaveCount(1, { timeout: 30_000 });
  expect(Date.now() - t, 'milliseconds to open').toBeLessThan(10_000);
  for (const [text, count] of [
    [`${m} big line 9999`, 1],
    ['nothing-has-this-text', 0],
    ['', -1]
  ] as const) {
    t = Date.now();
    await filter(page).fill(text);
    if (count === 1) await expect(rows(page)).toHaveCount(1);
    else if (count === 0) await expect(rows(page)).toHaveText(['No messages match.']);
    else await expect(rows(page).nth(50)).toBeVisible();
    expect(Date.now() - t, `milliseconds to filter by "${text}"`).toBeLessThan(2000);
    if (count === 0) proof('LOG-01', 'a filter without a match says so');
  }
  proof('LOG-01', '10000 lines: the page opens and filters without a stop');

  // 40 seconds of about 100 lines a second. The number is the place in the stream, so the lag can be read.
  sh(
    DUT,
    `cat > /tmp/hil-fast.sh <<'X'
b=0
while [ $b -lt 40 ]; do
n=1; while [ $n -le 100 ]; do echo "${m} fast $((b*100+n))"; n=$((n+1)); done | logger -t hil
b=$((b+1)); echo $((b*100)) > /tmp/hil-fast.n; sleep 1
done
rm -f /tmp/hil-fast.sh
X
sh /tmp/hil-fast.sh >/dev/null 2>&1 </dev/null &`
  );
  await expect(main(page).getByRole('checkbox', { name: 'Follow' })).toBeChecked();
  let last = 0;
  for (let k = 0; k < 4; k++) {
    await page.waitForTimeout(6000);
    const newest = await rows(page)
      .filter({ hasText: `${m} fast` })
      .last()
      .innerText();
    const shown = Number(/fast (\d+)/.exec(newest)?.[1]);
    const now = Number(sh(DUT, 'cat /tmp/hil-fast.n'));
    expect(shown, 'it goes on').toBeGreaterThan(last);
    expect(now - shown, 'lines behind (100 a second)').toBeLessThan(1000);
    last = shown;
    const box = main(page).locator('.logbox');
    const below = await box.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
    expect(below, 'the end of the list is in view').toBeLessThan(80);
  }
  expect(last, 'control: many lines were written').toBeGreaterThan(500);
  await filter(page).fill(`${m} fast`);
  await expect(rows(page).first()).toContainText(`${m} fast`, { timeout: 2000 });
  proof('LOG-01', '100 lines a second: Follow keeps up');
  expect(await waitFor(() => trySh(DUT, '[ -e /tmp/hil-fast.sh ] || echo gone') === 'gone', 90_000)).toBe(true);
  sh(DUT, 'rm -f /tmp/hil-fast.n');

  sh(
    DUT,
    `logger -t hil '${m} <script>window.hilRan=1</script><img src=x onerror="window.hilRan=1"> end'; logger -t hil "$(printf '${m} \\033[31mred\\033[0m \\033[2J colour end')"; logger -t hil '${m} plain end'`
  );
  await filter(page).fill(`${m} `);
  const code = rows(page).filter({ hasText: '<script>' });
  await expect(code).toHaveCount(1, { timeout: 20_000 });
  await expect(code).toContainText('<script>window.hilRan=1</script><img src=x onerror="window.hilRan=1"> end');
  await expect(code.locator('script, img')).toHaveCount(0);
  expect(await page.evaluate(() => 'hilRan' in window), 'nothing ran').toBe(false);
  proof('LOG-01', '<script> in a line is shown as text and does not run');
  const colour = rows(page).filter({ hasText: 'colour end' });
  await expect(colour).toHaveCount(1);
  await expect(colour).toContainText('red');
  const plain = rows(page).filter({ hasText: `${m} plain end` });
  const h = async (l: typeof plain) => (await l.boundingBox())!.height;
  expect(await h(colour), 'as high as the row of a plain line').toBeLessThanOrEqual((await h(plain)) + 1);
  proof('LOG-01', 'colour codes do not break the row');
  expect(errors, 'errors in the page').toEqual([]);
});

/** Everything the router keeps as log: the ring, the kernel and Flux's own files in /tmp. */
const logs = (ip: string) => sh(ip, 'logread; dmesg; cat /tmp/flux*.log /tmp/log/* 2>/dev/null; true');
function notInLogs(what: string, secrets: string[]): void {
  for (const ip of [GW, AP]) {
    const text = logs(ip);
    expect(text.length, `${ip}: the log was read`).toBeGreaterThan(500);
    // Only yes or no: a failed test must not print the secret.
    for (const s of secrets) {
      expect(s.length, 'a real secret').toBeGreaterThan(7);
      expect(text.includes(s), `${ip}: ${what} in the log`).toBe(false);
    }
  }
}

test.describe('LOG-02', () => {
  test.skip(ON_AP, 'Gateway row');
  let before: Both = {};
  let packages: PackageState | undefined;
  test.beforeEach(() => {
    before = takeBoth();
    expect(trySh(GW, '[ -e /etc/flux/alerts.secret ] && echo y'), 'the owner has no alerts set up').not.toBe('y');
  });
  test.afterEach(() => {
    sh(GW, 'rm -f /etc/flux/alerts.secret; rm -rf /tmp/flux-alert-rl');
    putBoth(before);
    if (packages) dropPackages(packages, [WG_PKG]);
    packages = undefined;
  });

  test('@mutate @logmore LOG-02 A sign-in and a Wi-Fi password', async ({ page }) => {
    test.setTimeout(600_000);
    // The lab's router has no password and lets everybody in; what was typed must not be written down all the same.
    const typed = `Hil-${randomBytes(9).toString('hex')}`;
    await signIn(page, GW, '', typed);
    expect(
      trySh(GW, `ubus call session login '{"username":"nobody-hil","password":"${typed}"}' 2>/dev/null; echo asked`),
      'and a refused one'
    ).toContain('asked');
    notInLogs('the password of a sign-in', [typed]);
    proof('LOG-02', 'no password of a sign-in in it');

    // A network of the test's own with a weak password: Config Health gives it a new one, starts the Wi-Fi again and
    // copies it to the access point.
    sh(
      GW,
      "uci batch <<'X'\nset wireless.hil_log=wifi-iface\nset wireless.hil_log.device='radio0'\nset wireless.hil_log.mode='ap'\nset wireless.hil_log.network='lan'\nset wireless.hil_log.ssid='FluxHIL-Log'\nset wireless.hil_log.encryption='sae-mixed'\nset wireless.hil_log.key='weak-9371'\ncommit wireless\nX"
    );
    await openRoute(page, 'config-health');
    const title = main(page).locator('b').filter({ hasText: 'Weak Wi-Fi password on "FluxHIL-Log"' });
    await expect(title.first()).toBeVisible({ timeout: 120_000 });
    const head = main(page)
      .locator('div.u-justify-space-between')
      .filter({ has: page.locator('b').filter({ hasText: 'Weak Wi-Fi password on "FluxHIL-Log"' }) });
    await head.locator('xpath=..').getByRole('button', { name: 'Generate strong password' }).click();
    await head.getByRole('button').click();
    await expect(title).toHaveCount(0, { timeout: 240_000 });
    const key = sh(GW, 'uci get wireless.hil_log.key');
    expect(await waitFor(() => sh(GW, 'iw dev').includes('FluxHIL-Log'), 90_000), 'it is on the air').toBe(true);
    notInLogs('a Wi-Fi password', ['weak-9371', key]);
    proof('LOG-02', 'no Wi-Fi password in the log after a change');
  });

  test('@mutate @logmore LOG-02 A VPN and an alert token', async ({ page }) => {
    test.setTimeout(900_000);
    const token = `987654321:HIL${randomBytes(16).toString('hex')}`;
    const ntfy = `tk_hil${randomBytes(12).toString('hex')}`;
    await signIn(page, GW);
    await openRoute(page, 'alerts');
    await expect(page.locator('#al-tt')).toBeVisible({ timeout: 60_000 });
    const saveIn = async (id: string) => {
      const card = main(page)
        .locator('.panel')
        .filter({ has: page.locator(id) });
      await card.getByRole('button', { name: 'Save', exact: true }).click();
    };
    const secret = () => trySh(GW, 'cat /etc/flux/alerts.secret') ?? '';
    await page.locator('#al-tt').fill(token);
    await page.locator('#al-tc').fill('-1009876543210');
    await saveIn('#al-tt');
    expect(await waitFor(() => secret().includes(token), 30_000), 'saved').toBe(true);
    await page.locator('#al-nu').fill('https://127.0.0.1:18095');
    await page.locator('#al-nt').fill('hil-log');
    await page.locator('#al-nk').fill(ntfy);
    await saveIn('#al-nu');
    expect(await waitFor(() => secret().includes(ntfy), 30_000), 'saved').toBe(true);
    // A message goes to this computer, where nobody answers: a failed one may write a line.
    sh(
      GW,
      "uci set flux.alerts=alerts; uci set flux.alerts.enabled='1'; uci set flux.alerts.ev_wan='1'; uci commit flux"
    );
    trySh(
      GW,
      `FLUX_ALERTS_TG_API=http://${onLan().address}:18096/tg /usr/libexec/flux/notify wan 'hil: no answer expected'; true`,
      60_000
    );
    notInLogs('a token of the alerts', [token, ntfy]);
    proof('LOG-02', 'no alert token in it');

    packages = packageState(GW);
    await wgInstall(GW, true);
    await page.reload();
    await createWgServer(page);
    const { conf, text } = await addWgDevice(page, 'hil-log');
    const psk = /PresharedKey\s*=\s*(\S+)/.exec(text)?.[1];
    const server = uciGet(GW, 'network.wg0.private_key');
    expect(server).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    sh(GW, 'ifup wg0; sleep 3');
    notInLogs('a key of the VPN', [server, conf.privateKey, ...(psk ? [psk] : [])]);
    proof('LOG-02', 'no VPN key in it');
  });
});

/** What the page shows, one line a row, as Copy writes it. */
const shownLines = (page: Page) =>
  rows(page).evaluateAll((list) =>
    list.map((r) => [...r.querySelectorAll('span')].map((s) => (s.textContent ?? '').trim()).join(' '))
  );
const words = (s: string) => s.replace(/\s+/g, ' ').trim();

test('@mutate @logmore LOG-03 Copy over https and over http', async ({ page, context }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(300_000);
  const before = configSnapshot(GW);
  const m = `hilcopy${Date.now()}`;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: `https://${GW}` });
  // A second page over https reads the clipboard: over http a browser lets nobody read it.
  const reader = await context.newPage();
  await signIn(reader, GW);
  const clipboard = async (): Promise<string> => {
    await reader.bringToFront();
    return reader.evaluate(() => navigator.clipboard.readText());
  };
  const copies = async (): Promise<void> => {
    await reader.evaluate(() => navigator.clipboard.writeText('empty'));
    await page.bringToFront();
    await main(page).getByRole('checkbox', { name: 'Follow' }).uncheck({ force: true });
    sh(GW, `for i in 1 2 3; do logger -t hil -p user.warn "${m} line $i <b>&amp; ü"; done`);
    await main(page).getByRole('button', { name: 'Refresh' }).click();
    await filter(page).fill(m);
    await expect(rows(page).nth(2)).toContainText(`${m} line 3`, { timeout: 20_000 });
    const shown = (await shownLines(page)).map(words);
    await main(page).getByRole('button', { name: 'Copy', exact: true }).click();
    await expect(main(page).getByRole('button', { name: 'Copied' })).toBeVisible();
    expect((await clipboard()).split('\n').map(words)).toEqual(shown);
    expect(shown.length).toBeGreaterThanOrEqual(3);
  };
  try {
    await signIn(page, GW);
    await openRoute(page, 'system-log');
    await copies();
    proof('LOG-03', 'Copy gives the lines that are shown, over https');
    sh(GW, "uci set uhttpd.main.redirect_https='0'; uci commit uhttpd; /etc/init.d/uhttpd restart");
    expect(await waitFor(() => trySh(GW, 'pidof uhttpd') !== null, 20_000)).toBe(true);
    await page.goto('about:blank');
    await page.goto(`http://${GW}/flux/#system-log`);
    const user = page.locator('input[autocomplete="username"]');
    await expect(user.or(page.locator('.main h1')).first()).toBeVisible({ timeout: 30_000 });
    if (await user.isVisible()) {
      await user.fill('root');
      await page.locator('button.auth-submit').click();
    }
    await openRoute(page, 'system-log');
    expect(await page.evaluate(() => [location.protocol, window.isSecureContext])).toEqual(['http:', false]);
    await copies();
    proof('LOG-03', 'the same over http');
  } finally {
    if (restoreConfigs(GW, before).length) sh(GW, '/etc/init.d/uhttpd restart; sleep 2');
  }
});

test('@mutate @logmore LOG-03 Routes and neighbours', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(180_000);
  const open = async () => {
    await openRoute(page, 'system-log');
    await pickTab(page, 'Routes & ARP').click();
    await expect(main(page).getByRole('heading', { name: 'Active Routes' })).toBeVisible({ timeout: 30_000 });
    await expect(main(page).getByRole('heading', { name: 'ARP Neighbor Table' })).toBeVisible();
  };
  const table = (heading: string) =>
    main(page)
      .locator('.panel')
      .filter({ has: page.getByRole('heading', { name: heading }) })
      .locator('tbody tr');
  await signIn(page, GW);
  sh(GW, `ping -c1 -W2 ${AP} >/dev/null; ping -c1 -W2 ${onLan().address} >/dev/null; true`);
  await open();
  await expect(table('ARP Neighbor Table').filter({ hasText: AP })).toHaveCount(1);
  const shown = (await table('ARP Neighbor Table').allInnerTexts()).map((r) => r.toUpperCase());
  const known = sh(
    GW,
    "ip -4 neigh show | awk '/lladdr/ && /REACHABLE|STALE|DELAY|PERMANENT/{print $1, $3, toupper($5)}'"
  );
  expect(known).toContain(AP);
  for (const line of known.split('\n')) {
    const [ip, dev, mac] = line.split(' ') as [string, string, string];
    expect(
      shown.some((r) => r.split(/\s+/)[0] === ip && r.includes(mac) && r.includes(dev.toUpperCase())),
      `neighbour ${ip}`
    ).toBe(true);
  }
  proof('LOG-03', 'the neighbours are those of the router');

  // One more route, as a VPN or a person adds it (documentation addresses, runtime only).
  sh(GW, `ip route replace 198.51.100.0/24 via ${AP}`);
  try {
    await page.reload();
    await open();
    await expect(table('Active Routes').first()).toBeVisible();
    const have = (await table('Active Routes').allInnerTexts()).map(words);
    const missing = sh(GW, 'ip -4 route show table main')
      .split('\n')
      .filter((l) => {
        const [to] = l.trim().split(' ');
        const target = to === 'default' ? '0.0.0.0/0' : to!.includes('/') ? to! : `${to}/32`;
        const via = / via (\S+)/.exec(l)?.[1];
        return !have.some((r) => r.split(' ').includes(target) && (!via || r.split(' ').includes(via)));
      });
    expect(missing, 'routes of the router that the page does not show').toEqual([]);
    proof('LOG-03', 'the routes are those of the router');
  } finally {
    trySh(GW, `ip route del 198.51.100.0/24 via ${AP}`);
  }
});
