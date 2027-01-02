// Alerts from real events on the Gateway: ALR-01 line, new device, access point | AL3 the switch of a channel |
// ALR-05 the test message when a server refuses or is silent | ALR-06 odd names | ALR-07 many at once | ALR-08 a
// read-only account | ALR-09 Refresh. Every message ends at this computer: ntfy by its address, Telegram by a name that
// R1 resolves to this computer for the test, so nothing can reach the real service.
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import { askDhcp, askerMac } from './lib/dhcpAsk';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { onLan } from './lib/laptop';
import { proof } from './lib/proof';
import {
  AP,
  GW,
  SSH_OPTS,
  configSnapshot,
  dropLease,
  restoreConfigs,
  sh,
  shIn,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const PORT = 18_097;
const SECRET = '/etc/flux/alerts.secret';
const KNOWN = '/etc/flux/known-macs.txt';
const TOPIC = 'hil-real';
const TG = { tg_token: '123456789:HILfakeTokenNeverUsed_abcdefghijklmno', tg_chat_id: '-1001234567890' };
const main = (page: Page) => page.locator('.main');
interface Message {
  at: number;
  body: string;
}
const got: Message[] = [];
let status = 200;
let srv: Server;
let before: Record<string, string> = {};
let cron = '';

test.beforeAll(async () => {
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  expect(trySh(GW, `[ -e ${SECRET} ] && echo y`), 'the owner has no alerts set up').not.toBe('y');
  before = configSnapshot(GW);
  cron = sh(GW, 'cat /etc/crontabs/root');
  sh(GW, `rm -f /tmp/hil-known; [ ! -e ${KNOWN} ] || cp -p ${KNOWN} /tmp/hil-known`);
  srv = createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      got.push({ at: Date.now(), body: b });
      res.writeHead(status);
      res.end('{}');
    });
  });
  await new Promise<void>((r) => srv.listen(PORT, '0.0.0.0', r));
  // Telegram's name leads to this computer: no answer there, and no certificate either.
  sh(
    GW,
    `d=$(ls -d /tmp/dnsmasq.*.d | head -1); echo 'address=/telegram.org/${onLan().address}' > $d/hil-alerts.conf; /etc/init.d/dnsmasq restart; sleep 2`
  );
  expect(sh(GW, 'nslookup api.telegram.org 127.0.0.1'), 'nothing can reach the real service').toContain(
    onLan().address
  );
});
test.beforeEach(() => {
  status = 200;
  got.length = 0;
  setUp({ ntfy_url: `http://${onLan().address}:${PORT}`, ntfy_topic: TOPIC });
});
test.afterEach(() => {
  trySh(AP, 'nft delete table inet hil_off 2>/dev/null; true');
  if (trySh(GW, "ubus call network.interface.wwan status | jsonfilter -e '@.up'") !== 'true') sh(GW, 'ifup wwan');
  restoreConfigs(GW, before);
  sh(
    GW,
    `rm -f ${SECRET}; rm -rf /tmp/flux-alert-rl /tmp/flux-alert-mesh.json /tmp/flux-newdev.lock; if [ -e /tmp/hil-known ]; then cp -p /tmp/hil-known ${KNOWN}; else rm -f ${KNOWN}; fi`
  );
  if (sh(GW, 'cat /etc/crontabs/root') !== cron)
    shIn(GW, 'cat > /etc/crontabs/root; /etc/init.d/cron restart', `${cron}\n`);
  expect(uciChanges(GW), 'nothing staged').toBe('');
});
test.afterAll(async () => {
  await new Promise<void>((r) => srv.close(() => r()));
  sh(GW, 'rm -f /tmp/dnsmasq.*.d/hil-alerts.conf /tmp/hil-known; /etc/init.d/dnsmasq restart');
});

/** The saved state the page writes too (A10 and AL2 test the page); every event on, no quiet hours. */
function setUp(secret: Record<string, string>): void {
  shIn(GW, `umask 077; cat > ${SECRET}; rm -rf /tmp/flux-alert-rl`, JSON.stringify(secret));
  sh(
    GW,
    "uci -q delete flux.alerts; uci batch <<'X'\nset flux.alerts=alerts\nset flux.alerts.enabled='1'\nset flux.alerts.ev_wan='1'\nset flux.alerts.ev_new_device='1'\nset flux.alerts.ev_mesh_offline='1'\ncommit flux\nX"
  );
}
const again = () => sh(GW, 'rm -rf /tmp/flux-alert-rl');
/** ssh without blocking this process: the receiver lives in it. */
const live = (cmd: string) =>
  new Promise<string>((ok, bad) =>
    execFile('ssh', [...SSH_OPTS, `root@${GW}`, cmd], { encoding: 'utf8', timeout: 90_000 }, (e, out) =>
      e ? bad(e) : ok(out)
    )
  );
/** Waits for messages without blocking; resolves after `ms` at the latest. */
async function wait(enough: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (enough()) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return enough();
}
const bodies = () => got.map((m) => m.body);
async function open(page: Page): Promise<void> {
  await signIn(page, GW);
  await openRoute(page, 'alerts');
  await expect(main(page).getByRole('heading', { name: 'Alert events' })).toBeVisible({ timeout: 60_000 });
}

test('@mutate @alrreal ALR-01 The line, a new device: one message each, at once', async () => {
  test.setTimeout(900_000);
  const late: number[] = [];
  const event = async (what: RegExp, act: string) => {
    got.length = 0;
    const t = Date.now();
    await live(act);
    expect(await wait(() => got.length > 0, 300_000), `a message: ${what}`).toBe(true);
    late.push(got[0]!.at - t);
    await wait(() => false, 20_000); // a second one would follow now
    expect(bodies(), 'one message').toHaveLength(1);
    expect(got[0]!.body).toMatch(what);
  };
  await event(/^Internet \(wwan\) is down$/, 'ifdown wwan');
  await event(/^Internet \(wwan\) is up$/, 'ifup wwan');
  proof('ALR-01', 'internet down and back: one message each, with the name of the line');

  const mac = askerMac();
  sh(GW, `[ ! -e ${KNOWN} ] || sed -i '/${mac}/d' ${KNOWN}`);
  dropLease(GW, mac);
  sh(GW, '/etc/init.d/dnsmasq restart; sleep 3');
  got.length = 0;
  const t = Date.now();
  const lease = askDhcp({ name: 'hil-newphone' });
  expect(lease, 'the device got an address').not.toBeNull();
  expect(await wait(() => got.length > 0, 60_000), 'a message about the device').toBe(true);
  late.push(got[0]!.at - t);
  expect(got[0]!.body).toContain('hil-newphone');
  expect(got[0]!.body).toContain(mac);
  expect(got[0]!.body).toContain(lease!.ip);
  // It leaves and comes again: known now. The limit per time is out of the way, so only the list can hold it back.
  again();
  got.length = 0;
  expect(askDhcp({ name: 'hil-newphone' })).not.toBeNull();
  await wait(() => got.length > 0, 20_000);
  expect(bodies(), 'the same device again').toEqual([]);
  proof('ALR-01', 'a new device: one message with its name and address, once');
  expect(Math.max(...late), 'milliseconds until the message').toBeLessThan(300_000);
  console.log(`seconds until each message: ${late.map((x) => Math.round(x / 1000)).join(', ')}`);
});

test('@mutate @alrreal ALR-01 An access point goes off and comes back', async ({ page }) => {
  test.setTimeout(2_400_000);
  const name = sh(AP, 'uci get system.@system[0].hostname');
  await open(page);
  // The page writes the line that makes the router look every five minutes.
  const box = main(page).getByRole('checkbox', { name: 'An access point goes offline' });
  const save = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Alert events' }) })
    .getByRole('button', { name: 'Save', exact: true });
  for (const on of [false, true]) {
    await box.setChecked(on, { force: true });
    await save.click();
    expect(await waitFor(() => uciGet(GW, 'flux.alerts.ev_mesh_offline') === (on ? '1' : '0'), 30_000)).toBe(true);
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  }
  expect(sh(GW, 'cat /etc/crontabs/root')).toContain('# flux-alerts-mesh');
  await page.goto('about:blank'); // nobody has the page open
  got.length = 0;
  // Off, as the Gateway sees it: R2 answers it no more (for half an hour at most, then by itself again).
  sh(
    AP,
    `nft add table inet hil_off; nft add chain inet hil_off in '{ type filter hook input priority -310; }'; nft add rule inet hil_off in ip saddr ${GW} drop; (sleep 1800; nft delete table inet hil_off) >/dev/null 2>&1 </dev/null &`
  );
  const t = Date.now();
  expect(await wait(() => got.length > 0, 900_000), 'the message that it is off').toBe(true);
  const off = got[0]!;
  expect(off.body).toBe(`Access point offline: ${name} (${AP})`);
  await wait(() => false, 330_000); // the next look at it
  expect(bodies(), 'only one while it stays off').toHaveLength(1);
  sh(AP, 'nft delete table inet hil_off');
  const t2 = Date.now();
  expect(await wait(() => got.length > 1, 400_000), 'the message that it is back').toBe(true);
  expect(bodies()).toEqual([off.body, `Access point back online: ${name} (${AP})`]);
  proof('ALR-01', 'an access point off and back: one message each, with its name');
  proof('ALR-01', 'the text says what happened');
  const took = [off.at - t, got[1]!.at - t2].map((x) => Math.round(x / 1000));
  // The router looks every 5 min and waits for a second miss: off after 300 to 600 s, back after 0 to 300 s, plus a minute.
  expect(took[0], `seconds until offline message: ${took[0]}`).toBeLessThanOrEqual(660);
  expect(took[1], `seconds until back-online message: ${took[1]}`).toBeLessThanOrEqual(360);
  proof(
    'ALR-01',
    'an access point off: there after two missed checks, within eleven minutes; back: within six'
  );
});

test('@mutate @alrreal AL3 The switch of a channel is saved at once', async ({ page }) => {
  test.setTimeout(300_000);
  const secret = sh(GW, `md5sum ${SECRET}; ls -l ${SECRET}`);
  await open(page);
  const chan = page.getByRole('checkbox', { name: 'Send to ntfy' });
  await expect(chan).toBeChecked();
  await chan.uncheck({ force: true });
  expect(await waitFor(() => uciGet(GW, 'flux.alerts.ntfy_enabled') === '0', 15_000)).toBe(true);
  expect(uciChanges(GW)).toBe('');
  proof('AL3', 'off is saved at once');
  await page.reload();
  await expect(chan).toBeVisible({ timeout: 60_000 });
  await expect(chan).not.toBeChecked();
  await expect(page.locator('#al-nu')).toHaveAttribute('placeholder', `http://${onLan().address}:${PORT}`);
  proof('AL3', 'a reload shows it off, the details are still there');
  await expect(chan).toBeEnabled({ timeout: 30_000 });
  await chan.check({ force: true });
  expect(await waitFor(() => uciGet(GW, 'flux.alerts.ntfy_enabled') !== '0', 15_000)).toBe(true);
  expect(uciChanges(GW)).toBe('');
  proof('AL3', 'on again is saved at once');
  expect(sh(GW, `md5sum ${SECRET}; ls -l ${SECRET}`)).toBe(secret);
  proof('AL3', 'the secret file is unchanged');
});

const testSays = async (page: Page): Promise<string> => {
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  await main(page).getByRole('button', { name: 'Send test' }).first().click();
  const toast = page.locator('.toast').first();
  await expect(toast).toBeVisible({ timeout: 60_000 });
  return toast.innerText();
};
test('@mutate @alrreal ALR-05 The test message: one works, one does not, a refused token', async ({ page }) => {
  test.setTimeout(300_000);
  const ntfy = { ntfy_url: `http://${onLan().address}:${PORT}`, ntfy_topic: TOPIC };
  setUp({ ...ntfy, ...TG });
  await open(page);
  const mixed = await testSays(page);
  expect(bodies(), 'the test arrived over ntfy').toHaveLength(1);
  expect(mixed).toMatch(/sent to ntfy/i);
  expect(mixed).toMatch(/(not|n’t|n't) reach Telegram/i);
  proof('ALR-05', 'a mix: it says which one worked');

  setUp({ ntfy_url: `http://${onLan().address}:${PORT + 900}`, ntfy_topic: TOPIC });
  await page.reload();
  await open(page);
  const silent = await testSays(page);
  expect(silent).toMatch(/could not reach ntfy/i);
  expect(silent).not.toMatch(/Telegram/);
  proof('ALR-05', 'a server that does not answer: the test says which one');

  setUp(ntfy);
  status = 403;
  got.length = 0;
  await page.reload();
  await open(page);
  const refused = await testSays(page);
  expect(got.length, 'the server was asked').toBeGreaterThan(0);
  expect(refused, 'the server refused, it was not out of reach').toMatch(/token|refused|not allowed|403|permission/i);
  proof('ALR-05', 'a refused token: the test says so');
});

/** The router's own hook for a new lease, as dnsmasq calls it. */
const joins = (mac: string, name: string, ip: string) =>
  `ACTION=add MACADDR=${mac} HOSTNAME='${name.replace(/'/g, `'\\''`)}' IPADDR=${ip} sh /etc/hotplug.d/dhcp/99-flux-newdev`;
test('@mutate @alrreal ALR-06 Odd names of devices', async ({ page }) => {
  test.setTimeout(300_000);
  const mac = (n: number) => `02:48:0a:06:00:0${n}`;
  await live(joins(mac(1), `Küche 📱 <b>Tablet</b> ${'x'.repeat(200)}`, '192.168.1.241'));
  expect(await wait(() => got.length > 0, 30_000)).toBe(true);
  const [text] = bodies();
  expect(text).toMatch(/^New device joined: /);
  for (const part of ['Tablet', mac(1), '192.168.1.241']) expect(text).toContain(part);
  expect(text, 'no broken letters').not.toMatch(/\uFFFD/);
  expect(
    [...text!].every((c) => c >= ' '),
    'no control characters'
  ).toBe(true);
  expect(text!.length, 'a name of 200 letters does not fill the message').toBeLessThan(160);
  proof('ALR-06', 'a device name with emoji, tags and 200 characters arrives readable');

  again();
  got.length = 0;
  await live(joins(mac(2), 'one\nNew device joined: two\r\n\r\nthree', '192.168.1.242'));
  await wait(() => got.length > 1, 15_000);
  expect(bodies()).toHaveLength(1);
  expect(bodies()[0]!.split('\n'), 'one line').toHaveLength(1);
  proof('ALR-06', 'line breaks do not make a second message');

  const leases = sh(GW, 'cat /tmp/dhcp.leases');
  const run = 'window.hilRan=1';
  try {
    sh(GW, `echo "$(( $(date +%s) + 7200 )) ${mac(3)} 192.168.1.243 <img/src=x/onerror=${run}> *" >> /tmp/dhcp.leases`);
    // resolveClients() drops lease-only entries with no Wi-Fi association or live neighbor (ALR-06).
    sh(GW, `ip neigh replace 192.168.1.243 lladdr ${mac(3)} nud permanent dev br-lan`);
    await signIn(page, GW);
    await openRoute(page, 'devices');
    const row = main(page).locator('tr, .devrow, .devrow2').filter({ hasText: '192.168.1.243' }).first();
    await expect(row).toBeVisible({ timeout: 60_000 });
    await expect(row).toContainText('<img');
    await expect(row.locator('img')).toHaveCount(0);
    expect(await page.evaluate(() => 'hilRan' in window), 'nothing ran').toBe(false);
  } finally {
    trySh(GW, 'ip neigh del 192.168.1.243 dev br-lan 2>/dev/null; true');
    shIn(GW, 'cat > /tmp/dhcp.leases', leases ? `${leases}\n` : '');
  }
  proof('ALR-06', 'the page shows no tag as code');
});

test('@mutate @alrreal ALR-07 Ten devices at once, a line that goes up and down', async () => {
  test.setTimeout(300_000);
  const macs = Array.from({ length: 10 }, (_, i) => `02:48:0a:07:00:0${i}`);
  await live(`${macs.map((m, i) => `(${joins(m, `new-${i}`, `192.168.1.23${i}`)}) &`).join('\n')}\nwait; sleep 5`);
  await wait(() => got.length > 1, 15_000);
  expect(bodies(), 'messages for ten devices').toHaveLength(1);
  proof('ALR-07', 'ten new devices at once: one message, not ten');
  const known = sh(GW, `cat ${KNOWN}`).split('\n');
  expect(
    macs.filter((m) => !known.includes(m)),
    'devices that are not in the list'
  ).toEqual([]);
  proof('ALR-07', 'all ten devices are known afterwards');
  got.length = 0;
  const log = '/tmp/flux-wan-events.jsonl'; // made-up events must not stay in the owner's history
  sh(GW, `rm -f /tmp/hil-events; [ ! -e ${log} ] || cp -p ${log} /tmp/hil-events`);
  for (let i = 0; i < 5; i++)
    await live(
      'for a in ifdown ifup; do ACTION=$a INTERFACE=wwan DEVICE=phy1-sta0 sh /etc/hotplug.d/iface/99-flux-wan; sleep 1; done'
    );
  await wait(() => false, 10_000);
  sh(GW, `if [ -e /tmp/hil-events ]; then mv /tmp/hil-events ${log}; else rm -f ${log}; fi`);
  console.log(`five flaps: ${JSON.stringify(bodies())}`);
  expect(
    bodies().filter((b) => / is down/.test(b)),
    'that it is down'
  ).toHaveLength(1);
  expect(bodies().filter((b) => / is up/.test(b)).length, 'that it is back').toBeLessThanOrEqual(1);
  proof('ALR-07', 'a line that goes up and down: one message in ten minutes');
});

test('@mutate @alrreal ALR-08 A read-only account cannot read the secret', async ({ request }) => {
  setUp({ ntfy_url: `http://${onLan().address}:${PORT}`, ntfy_topic: 'hil-secret-topic', ...TG });
  sh(
    GW,
    `uci -q batch <<'X'
set rpcd.hilro=login
set rpcd.hilro.username='hilviewer'
add_list rpcd.hilro.read='flux-readonly'
X
h=$(uhttpd -m 'hil-View-1'); uci set rpcd.hilro.password="$h"; uci commit rpcd; /etc/init.d/rpcd reload; sleep 2`
  );
  const ask = async (sid: string, params: unknown[]) =>
    (
      await request.post(`https://${GW}/ubus`, {
        ignoreHTTPSErrors: true,
        data: { jsonrpc: '2.0', id: 1, method: 'call', params: [sid, ...params] }
      })
    ).text();
  const login = await ask('0'.repeat(32), ['session', 'login', { username: 'hilviewer', password: 'hil-View-1' }]);
  const sid = /"ubus_rpc_session":\s*"([0-9a-f]{32})"/.exec(login)?.[1];
  expect(sid, 'the read-only account signs in').toBeTruthy();
  expect(await ask(sid!, ['system', 'board', {}]), 'and may read something').toContain('kernel');
  for (const p of [
    ['file', 'read', { path: SECRET }],
    ['file', 'exec', { command: '/bin/cat', params: [SECRET] }],
    ['flux.alerts', 'get', {}],
    ['uci', 'get', { config: 'flux' }]
  ]) {
    const said = await ask(sid!, p);
    for (const s of [TG.tg_token, TG.tg_chat_id, 'hil-secret-topic']) expect(said, JSON.stringify(p)).not.toContain(s);
  }
  proof('ALR-08', 'a read-only account cannot read it');
});

test('@mutate @alrreal ALR-09 Refresh and the switches', async ({ page }) => {
  test.setTimeout(300_000);
  await open(page);
  // Slow answers, as on a busy router; ignore route errors when unroute/reload runs mid-delay.
  await page.route('**/ubus', async (r) => {
    await new Promise((res) => setTimeout(res, 1200));
    await r.continue().catch(() => {});
  });
  const stack = page.locator('.alp-stack');
  const inert = () => stack.evaluate((e) => (e as HTMLElement).inert);
  const chan = page.getByRole('checkbox', { name: 'Send to ntfy' });
  await expect(chan).toBeChecked();
  await page.getByRole('button', { name: 'Refresh' }).click();
  expect(await inert(), 'locked while loading').toBe(true);
  // A person presses at once: the mouse goes to the place of the switch while the page still loads.
  const at = (await chan.locator('xpath=..').boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(chan, 'a locked switch does not move').toBeChecked();
  await expect.poll(inert, { timeout: 40_000 }).toBe(false);
  await expect(chan).toBeChecked();
  proof('ALR-09', 'the cards are locked while the page loads');
  // The first press that the page takes counts, also with a second Refresh behind it.
  await chan.uncheck({ force: true });
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(inert, { timeout: 40_000 }).toBe(false);
  expect(await waitFor(() => uciGet(DUT, 'flux.alerts.ntfy_enabled') === '0', 30_000), 'saved').toBe(true);
  await expect(chan, 'what was pressed stays').not.toBeChecked({ timeout: 30_000 });
  proof('ALR-09', 'a switch pressed right after Refresh is not lost');
  await page.unroute('**/ubus');
  await page.reload();
  await expect(chan).toBeVisible({ timeout: 60_000 });
  const boxes = [
    ['Send alerts', 'enabled'],
    ['Internet goes down or comes back', 'ev_wan'],
    ['A new device joins', 'ev_new_device'],
    ['An access point goes offline', 'ev_mesh_offline'],
    ['Send to ntfy', 'ntfy_enabled']
  ] as const;
  for (const [label, opt] of boxes)
    expect(await page.getByRole('checkbox', { name: label }).isChecked(), label).toBe(
      uciGet(GW, `flux.alerts.${opt}`) === '1'
    );
  proof('ALR-09', 'the router has what the page shows');
});
