// Dynamic DNS on the Gateway against a provider on R2 (lib/ddnsServer.ts) and with a public address on `wan`
// (lib/ispLine.ts): DDNS-01 updates | DDNS-02 what goes wrong | DDNS-03 lines without a public address | DDNS-04 token.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import {
  HOST,
  LOG,
  PROVIDER,
  SEC,
  answer,
  closeProvider,
  forget,
  nextUpdate,
  openProvider,
  providerFile,
  record,
  serverUp,
  updaterRuns,
  updates
} from './lib/ddnsServer';
import {
  CGNAT_NET,
  LINE,
  PUBLIC_NET,
  SECOND_NET,
  closeLine,
  ispDhcp,
  ispStop,
  openLine,
  wanOnline,
  type IspNet
} from './lib/ispLine';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { logSince, markLog } from './lib/logMark';
import { proof } from './lib/proof';
import {
  GW,
  changedConfigs,
  configSnapshot,
  restoreConfigs,
  sh,
  trySh,
  ubus,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const PRIVATE_NET: IspNet = { ip: '10.77.0.1', prefix: 24, from: '10.77.0.50', to: '10.77.0.60' };
const TOKEN = 'hil-Token-7731';
const main = (page: Page) => page.locator('.main');
const said = (page: Page, text: string | RegExp) => page.locator('.toast').filter({ hasText: text }).first();
const log = () => trySh(GW, `cat ${LOG} 2>/dev/null; true`) ?? '';
let packages: PackageState | null = null;
let start: Record<string, string> = {};
let snapshots: string[] = [];
const snapshotIds = () =>
  (ubus<{ snapshots?: { id: string }[] }>(GW, 'flux.snapshot', 'list').snapshots ?? []).map((s) => s.id);

test.beforeAll(async () => {
  test.setTimeout(900_000);
  expectColumn();
  packages = packageState(GW);
  snapshots = snapshotIds();
  addPackage(GW, 'ddns-scripts');
  await openLine();
  sh(
    GW,
    `uci set network.wan.device='${LINE}'; uci set network.wan.proto='dhcp'; uci commit network; ubus call network reload`
  );
  await openProvider();
  sh(
    GW,
    "for s in $(uci -q show ddns | sed -n 's/^ddns\\.\\([^.]*\\)=service$/\\1/p'); do uci delete ddns.$s; done; uci commit ddns; /etc/init.d/ddns restart; true"
  );
  start = configSnapshot(GW);
});
test.beforeEach(async () => {
  test.setTimeout(900_000);
  await line(PUBLIC_NET);
});
test.afterEach(() => {
  answer('good\n');
  serverUp(true);
  providerFile(true);
  record('192.0.2.1');
  restoreConfigs(GW, start);
  sh(GW, `/etc/init.d/ddns restart; sleep 1; rm -f ${LOG}; true`);
  for (const id of snapshotIds()) if (!snapshots.includes(id)) ubus(GW, 'flux.snapshot', 'delete', { id });
  forget();
});
test.afterAll(async () => {
  test.setTimeout(900_000);
  trySh(GW, '/etc/init.d/ddns stop; true');
  closeProvider();
  await closeLine();
  if (packages) dropPackages(packages, ['ddns-scripts'], ['/tmp/ddns']);
  trySh(GW, 'rm -rf /var/log/ddns /var/run/ddns; rmdir /usr/share/ddns 2>/dev/null; true');
});

/** The provider of the line gives an address of this network; the router gets it like after a reconnect. */
async function line(net: IspNet): Promise<string> {
  ispStop();
  ispDhcp(net);
  sh(GW, 'ifdown wan; sleep 1; ifup wan');
  const got = (await wanOnline(net)).address;
  expect(got).toBeTruthy();
  return String(got).split('/')[0]!;
}
const row = (page: Page) => main(page).locator('.devrow2').filter({ hasText: HOST });
async function fill(page: Page, host: string, token: string, user = 'hiluser'): Promise<void> {
  await openRoute(page, 'dynamic-dns');
  const open = main(page).getByRole('button', { name: '+ Add a hostname' });
  const add = main(page).getByRole('button', { name: 'Add hostname', exact: true });
  await expect(open.or(add)).toBeVisible({ timeout: 30_000 });
  if (await open.isVisible()) await open.click();
  const field = (label: string) => main(page).locator('.form-row').filter({ hasText: label });
  await field('Provider').getByRole('combobox').selectOption(PROVIDER);
  await field('Hostname').getByRole('textbox').fill(host);
  await field('Username').getByRole('textbox').fill(user);
  await field('Password / token').locator('input').fill(token);
}
async function add(page: Page, token = TOKEN): Promise<void> {
  await fill(page, HOST, token);
  await main(page).getByRole('button', { name: 'Add hostname', exact: true }).click();
  await expect(said(page, 'DDNS entry added')).toBeVisible({ timeout: 90_000 });
  await expect(row(page)).toBeVisible();
  expect(uciChanges(GW)).toBe('');
  expect(uciGet(GW, `ddns.${SEC}.ip_network`), 'it follows the line the test uses').toBe('wan');
}

// ---- DDNS-01
test('@mutate @ddnsmore DDNS-01 The provider gets the address, and the new one after a change', async ({ page }) => {
  await signIn(page, GW);
  await add(page);
  const first = await nextUpdate();
  const now = ubus<{ 'ipv4-address': { address: string }[] }>(GW, 'network.interface.wan', 'status')['ipv4-address'][0]!
    .address;
  expect(first).toMatchObject({ host: HOST, ip: now, user: 'hiluser', token: TOKEN });
  expect(await waitFor(() => log().includes(`Update successful - IP '${now}' send`), 15_000), 'its log says so').toBe(
    true
  );
  proof('DDNS-01', 'an own provider entry on the lab server: an update with the WAN address is sent and answered good');
  record(now);

  forget();
  const next = await line(SECOND_NET);
  expect(next).not.toBe(now);
  expect((await nextUpdate()).ip).toBe(next);
  proof('DDNS-01', 'the WAN address changes: a second update carries the new one');
  record(next);

  await row(page).locator('label.toggle').click();
  await expect(row(page)).toContainText('Paused', { timeout: 60_000 });
  expect(await waitFor(() => !updaterRuns(), 20_000), 'the updater has ended').toBe(true);
  forget();
  const third = await line(PUBLIC_NET);
  await page.waitForTimeout(45_000);
  expect(updates(), 'paused: a new address is not sent').toEqual([]);
  await row(page).locator('label.toggle').click();
  await expect(row(page)).toContainText('Active', { timeout: 60_000 });
  expect((await nextUpdate()).ip).toBe(third);
  proof('DDNS-01', 'Pause stops the updates, Resume starts them');
});

test('@mutate @ddnsmore DDNS-01 The page shows the last update', async ({ page }) => {
  await signIn(page, GW);
  await add(page);
  const { ip } = await nextUpdate();
  record(ip);
  await page.waitForTimeout(3000);
  await openRoute(page, 'dynamic-dns');
  await page.reload();
  await expect(row(page)).toContainText(ip, { timeout: 30_000 });
  await expect(row(page)).toContainText(/updated|last update|ago|just now/i);
  proof('DDNS-01', 'the page shows the last update and its address');
});

// ---- DDNS-02
test('@mutate @ddnsmore DDNS-02 A wrong token and a provider that is down: log and pace', async ({ page }) => {
  await signIn(page, GW);
  answer('badauth\n');
  await add(page);
  await nextUpdate();
  expect(await waitFor(() => /not accepted by DDNS Provider/.test(log()), 20_000)).toBe(true);
  expect(log(), 'the answer of the provider').toContain('badauth');
  proof('DDNS-02', 'wrong token: the refusal is in the log of ddns-scripts');
  await page.waitForTimeout(100_000);
  const all = updates();
  for (let i = 1; i < all.length; i++) expect(all[i]!.at - all[i - 1]!.at).toBeGreaterThanOrEqual(58);

  // Down: each try is a line of the log with its time.
  serverUp(false);
  sh(GW, `rm -f ${LOG}; /etc/init.d/ddns restart; true`);
  const tries = () => [...log().matchAll(/^\s*(\d\d):?(\d\d):?(\d\d)\s+WARN : .*Transfer failed - retry/gm)];
  expect(await waitFor(() => tries().length >= 3, 240_000, 3000), 'three tries in its log').toBe(true);
  const at = tries().map((m) => Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
  for (let i = 1; i < at.length; i++) expect((at[i]! - at[i - 1]! + 86_400) % 86_400).toBeGreaterThanOrEqual(58);
  proof('DDNS-02', 'tries are at least a minute apart');
});

test('@mutate @ddnsmore DDNS-02 The page shows a refused update', async ({ page }) => {
  await signIn(page, GW);
  answer('badauth\n');
  await add(page);
  await nextUpdate();
  await page.waitForTimeout(5000);
  await page.reload();
  await expect(row(page)).toBeVisible({ timeout: 30_000 });
  await expect(row(page)).toContainText(/refused|failed|not accepted|badauth/i, { timeout: 30_000 });
  await expect(row(page).locator('.statechip')).not.toHaveText('Active');
  proof('DDNS-02', 'the page shows that updates fail and why, not only Active');
});

test('@mutate @ddnsmore DDNS-02 A provider that does not answer is named, and the next try works', async ({ page }) => {
  await signIn(page, GW);
  serverUp(false);
  await add(page);
  expect(await waitFor(() => /Transfer failed/.test(log()), 60_000)).toBe(true);
  serverUp(true);
  const { ip } = await nextUpdate(150_000);
  expect(
    await waitFor(() => log().includes(`Update successful - IP '${ip}' send`), 15_000),
    'works once it is back'
  ).toBe(true);
  serverUp(false);
  sh(GW, `rm -f ${LOG}; /etc/init.d/ddns restart; true`);
  expect(await waitFor(() => /Transfer failed/.test(log()), 60_000)).toBe(true);
  await page.reload();
  await expect(row(page)).toContainText(/(does|did) not answer|no answer|cannot be reached|not reachable/i, {
    timeout: 45_000
  });
  proof('DDNS-02', 'provider does not answer: named as such, the next try works once it is back');
});

test('@mutate @ddnsmore DDNS-02 A bad host name or provider is refused', async ({ page }) => {
  await signIn(page, GW);
  const refused = async (what: string, text: string | RegExp) => {
    await main(page).getByRole('button', { name: 'Add hostname', exact: true }).click();
    await expect(said(page, text), what).toBeVisible({ timeout: 30_000 });
    expect(changedConfigs(start, configSnapshot(GW)), what).toEqual([]);
    expect(uciChanges(GW), what).toBe('');
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  };
  for (const [host, text] of [
    ['', 'Enter the hostname to keep updated'],
    ['home hil', 'Enter a valid hostname'],
    ['-home.example', 'Enter a valid hostname'],
    ['192.0.2.7', 'Enter a valid hostname'],
    ["home';id.example", 'Enter a valid hostname']
  ] as const) {
    await fill(page, host, TOKEN);
    await refused(`"${host}"`, text);
  }
  await fill(page, HOST, TOKEN);
  providerFile(false);
  await refused('a provider without a definition', 'The router has no definition for');
  proof('DDNS-02', 'a host name or provider that is not valid is refused, nothing written');
});

// ---- DDNS-03
for (const [net, text] of [
  [PRIVATE_NET, 'a private WAN address (double NAT) is not published'],
  [CGNAT_NET, 'a carrier-grade NAT address is not published']
] as const)
  test(`@mutate @ddnsmore DDNS-03 ${text}`, async ({ page }) => {
    await signIn(page, GW);
    const ip = await line(net);
    await add(page);
    expect(await waitFor(() => log().includes(`invalid IP '${ip}' given`), 60_000), 'refused in its log').toBe(true);
    await page.waitForTimeout(75_000); // one more round of the updater
    expect(updates(), 'nothing was sent').toEqual([]);
    proof('DDNS-03', text);
  });

test('@mutate @ddnsmore DDNS-03 The page warns on a line without a public address', async ({ page }) => {
  await signIn(page, GW);
  await line(CGNAT_NET);
  await add(page);
  await page.waitForTimeout(5000);
  await page.reload();
  await expect(row(page)).toBeVisible({ timeout: 30_000 });
  await expect(main(page)).toContainText(
    /no public (IPv4 )?address|carrier-grade|shares? (its|one) address|double NAT|cannot (lead|be reached)/i
  );
  proof('DDNS-03', 'the page says that the name cannot lead here on such a line');
});

test('@ddnsmore DDNS-03 IPv6 names', async ({ page }) => {
  await signIn(page, GW);
  await fill(page, HOST, TOKEN);
  await expect(main(page), 'a choice or a sentence about IPv6').toContainText(/IPv6/);
  proof('DDNS-03', 'an IPv6 name can be added, or the page says that only IPv4 is kept up to date');
});

// ---- DDNS-04
test('@mutate @ddnsmore DDNS-04 The token: masked, stored as typed, in no log and no export', async ({ page }) => {
  await signIn(page, GW);
  const mark = markLog(GW);
  const odd = `hil a'b "c" $(touch /tmp/hil-pwn) \`id\` 100%&x=y`;
  await fill(page, HOST, odd);
  const box = main(page).locator('.form-row').filter({ hasText: 'Password / token' }).locator('input');
  await expect(box).toHaveAttribute('type', 'password');
  proof('DDNS-04', 'the password field is masked');
  await main(page).getByRole('button', { name: 'Add hostname', exact: true }).click();
  await expect(said(page, 'DDNS entry added')).toBeVisible({ timeout: 90_000 });
  expect(sh(GW, `uci get ddns.${SEC}.password`)).toBe(odd);
  expect((await nextUpdate()).token, 'and sent as typed').toBe(odd);
  expect(trySh(GW, 'test -e /tmp/hil-pwn && echo ran'), 'nothing of it was executed').not.toBe('ran');
  proof('DDNS-04', 'a token with quotes, spaces and $() is stored exactly as typed');

  // Not in a log, with the odd token and with a plain one.
  const leaks = (token: string) => {
    expect(log(), 'the ddns log').not.toContain(token);
    expect(log()).not.toContain(encodeURIComponent(token));
    expect(logSince(GW, mark).join('\n'), 'the system log').not.toContain(token);
  };
  expect(log().length).toBeGreaterThan(200);
  leaks(odd);
  forget();
  sh(GW, `uci set ddns.${SEC}.password='${TOKEN}'; uci commit ddns; /etc/init.d/ddns restart; true`);
  expect((await nextUpdate()).token).toBe(TOKEN);
  leaks(TOKEN);
  await openRoute(page, 'firmware-backup');
  await main(page).getByRole('button', { name: 'Take snapshot + download' }).click();
  const ask = page.getByRole('dialog', { name: 'Download snapshot' });
  await ask.getByLabel('Passphrase', { exact: true }).fill('hil-ddns-Passphrase!');
  await ask.getByLabel('Repeat passphrase').fill('hil-ddns-Passphrase!');
  const file = page.waitForEvent('download');
  await ask.getByRole('button', { name: 'Download encrypted' }).click();
  const text = readFileSync(await (await file).path(), 'utf8');
  expect(text.length).toBeGreaterThan(500);
  expect(text).not.toContain(TOKEN);
  proof('DDNS-04', 'it is not in the system log, the ddns log or a Flux export');
});

test('@mutate @ddnsmore DDNS-04 The token does not come back to the page', async ({ page }) => {
  await signIn(page, GW);
  await add(page);
  const seen: string[] = [];
  page.on('response', (r) => {
    if (r.url().endsWith('/ubus'))
      void r.text().then(
        (t) => seen.push(t),
        () => undefined
      );
  });
  await page.reload();
  await expect(row(page)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(3000);
  expect(
    seen.some((t) => t.includes(HOST)),
    'the entry was read'
  ).toBe(true);
  expect(seen.filter((t) => t.includes(TOKEN)).length, 'answers with the token in them').toBe(0);
  expect(await page.content()).not.toContain(TOKEN);
  proof('DDNS-04', 'the token is never sent back to the page after saving');
});

test('@mutate @ddnsmore DDNS-04 A read-only account cannot read the token', async ({ page, request }) => {
  await signIn(page, GW);
  await add(page);
  sh(
    GW,
    `cp -p /etc/config/rpcd /tmp/rpcd.hil && uci -q batch <<'X'
set rpcd.hilro=login
set rpcd.hilro.username='hilviewer'
add_list rpcd.hilro.read='flux-readonly'
X
h=$(uhttpd -m 'hil-View-1'); uci set rpcd.hilro.password="$h"; uci commit rpcd; /etc/init.d/rpcd reload; sleep 2`
  );
  try {
    const call = async (sid: string, params: unknown[]) =>
      (
        await request.post(`https://${DUT}/ubus`, {
          ignoreHTTPSErrors: true,
          data: { jsonrpc: '2.0', id: 1, method: 'call', params: [sid, ...params] }
        })
      ).text();
    const login = await call('0'.repeat(32), ['session', 'login', { username: 'hilviewer', password: 'hil-View-1' }]);
    const sid = /"ubus_rpc_session":\s*"([0-9a-f]{32})"/.exec(login)?.[1];
    if (!sid) throw new Error('the read-only account cannot sign in');
    expect(await call(sid, ['system', 'board', {}]), 'control: it may read something').toContain('kernel');
    for (const p of [
      ['uci', 'get', { config: 'ddns' }],
      ['uci', 'get', { config: 'ddns', section: SEC, option: 'password' }],
      ['file', 'read', { path: '/etc/config/ddns' }],
      ['file', 'read', { path: LOG }]
    ])
      expect(await call(sid, p), JSON.stringify(p)).not.toContain(TOKEN);
    proof('DDNS-04', 'flux-readonly cannot read it');
  } finally {
    sh(GW, 'cp -p /tmp/rpcd.hil /etc/config/rpcd && rm -f /tmp/rpcd.hil; /etc/init.d/rpcd reload; sleep 2');
  }
});
