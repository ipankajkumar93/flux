// Gateway + Adopted AP, "joined" stage, on R2's own Flux: Internet, Alerts and Config Health.
//  WAN-ADP  Internet > Connection & VLAN: R2's WAN is off, so the page shows "Internet via LAN", no
//           Reconnect, the LAN gateway = R2's default route (R1); Test internet = R2's own ping to 1.1.1.1;
//           Look up = the public address R2 itself reads from the same service. Read-only.
//  AL2-ADP  Alerts "Internet goes down or comes back" on an AP: ntfy to a listener on this laptop, Send
//           test proves the channel, then R2's default route is removed at runtime only (no UCI; it puts
//           itself back after 90 s even if this run dies). The listener must get "down" and then "up" from
//           R2, as a user who turned this on would expect. flux.alerts + the secret file end as they began.
//  CH-ADP   Config Health Rescan on R2: one card (R2, "Adopted AP"); the role rules match R2's uci
//           (DHCP/RA finding iff R2's lan hands out addresses; HTTP finding iff uhttpd serves HTTPS without
//           redirect; never the DNS-rebinding rule, which is the Gateway's); Manage is logged (UNVERIFIED
//           what it should open on an AP's own card) and writes nothing.
//  CH-MON   (HIL_COLUMN=monitored, R2 a Monitored AP; the -ADP rows are not run then) the same Rescan on
//           R2's own card ("Monitored AP"): no Adopted-only rule (DHCP/RA, out of sync), the DNS-rebinding
//           rule applies (iff R2's dnsmasq has rebind_protection '0'), HTTP finding as above, Wi-Fi fixes
//           offered on R2 itself (never "on Gateway & Sync"). Read-only.
// Needs R2 adopted (s1-adopt S1d); CH-MON needs it monitored (m1). Read-only rows assert R2's /etc/config
// unchanged and nothing staged.
import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { GW, AP, sh, trySh, uciGet, uciChanges, waitFor, configSnapshot, changedConfigs } from './lib/router';
import { signIn, openRoute, clickIfShown } from './lib/ui';
import { uplinkOf, COLUMN, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const online = (ip: string) => /[1-9] packets received/.test(trySh(ip, 'ping -c2 -W3 1.1.1.1', 20_000) ?? '');

/** HIL_COLUMN=monitored: only CH-MON runs here (the -ADP rows need an Adopted AP). */
const MON = COLUMN === 'monitored';

test.beforeAll(() => {
  if (MON) {
    expectColumn();
    expect(uciChanges(AP), 'R2 starts clean').toBe('');
    return;
  }
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is adopted (run s1 first)').toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  expect(uciGet(AP, 'flux.mesh.gateway_ip')).toBe(GW);
  expect(uciChanges(AP), 'R2 starts clean').toBe('');
});

test("@adpsys WAN-ADP Adopted AP Internet: via LAN from the Gateway, Test internet = R2 ping, Look up = R2's public IP; read-only", async ({
  page
}) => {
  test.setTimeout(240_000);
  const cfg0 = configSnapshot(AP);
  const up = uplinkOf(AP);
  console.log(`WAN-ADP R2 uplink ${JSON.stringify(up)}; wan.disabled=${uciGet(AP, 'network.wan.disabled') || '-'}`);
  expect(up.nexthop, 'R2 reaches the internet through R1').toBe(GW);
  const wanOff = uciGet(AP, 'network.wan.disabled') === '1';
  await signIn(page, AP);
  await openRoute(page, 'connection-vlan');
  if (wanOff) {
    await expect(main(page).getByRole('heading', { name: 'Internet via LAN' })).toBeVisible({ timeout: 30_000 });
    await expect(main(page)).toContainText('The WAN port is turned off on this router.');
    await expect(main(page)).toContainText(
      `It works as an access point and gets its internet through the LAN from ${GW}.`
    );
    await expect(
      main(page).getByRole('button', { name: 'Reconnect', exact: true }),
      'no Reconnect on an AP'
    ).toHaveCount(0);
  } else {
    console.log('WAN-ADP FINDING: R2 (Wired AP) has its WAN interface enabled');
  }
  const row = (tag: string) => main(page).locator(`dt:text-is("${tag}") + dd`);
  await expect(row('Gateway'), "Gateway = R2's default route").toHaveText(up.nexthop, { timeout: 30_000 });
  if (up.address) await expect(row('IP address')).toContainText(up.address);

  // Test internet: the page's result follows R2's own ping to the same host.
  const r2Online = online(AP);
  await main(page).getByRole('button', { name: 'Test internet', exact: true }).click();
  const result = main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name: 'Connectivity test' }) });
  await expect(result).toBeVisible({ timeout: 60_000 });
  await expect(result.locator('.statechip')).toHaveText(r2Online ? 'Reachable' : 'Failed');
  console.log(
    `WAN-ADP Test internet: R2 ping online=${r2Online}; UI: ${(await result.innerText()).replace(/\s+/g, ' ').slice(0, 200)}`
  );

  // Look up (offered while the shown address is private): the address R2 itself reads (compared, never printed).
  const look = main(page).getByRole('button', { name: 'Look up', exact: true });
  const r2Public = (
    trySh(AP, 'uclient-fetch -q -T 10 -O- "https://api.ipify.org" 2>/dev/null; true', 30_000) ?? ''
  ).trim();
  expect(r2Public, 'R2 got its public address').toMatch(/^[0-9a-f.:]+$/i);
  if (await look.isVisible()) {
    await look.click();
    await expect(row('Public IP'), 'UI shows the public IP R2 reads').toHaveText(r2Public, { timeout: 30_000 });
    console.log('WAN-ADP Look up matched the address R2 reads');
  } else {
    const shown = await row('Public IP')
      .innerText()
      .catch(() => '');
    console.log(`WAN-ADP Look up not offered; Public IP row ${shown ? 'shown' : 'absent'}`);
    if (shown) expect(shown.trim(), 'cached Public IP = what R2 reads').toBe(r2Public);
  }
  expect(uciChanges(AP), 'nothing staged').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(AP)), 'R2 /etc/config unchanged').toEqual([]);
});

// ---- AL2-ADP ------------------------------------------------------------------------------------
const SECRET = '/etc/flux/alerts.secret';
const TOPIC = 'hil-al2-adp';
const PORT = 8099;
/** This laptop's address towards R2 (the listener the router posts to). */
function laptopIp(): string {
  try {
    return (
      /\bsrc (\d+\.\d+\.\d+\.\d+)/.exec(execFileSync('ip', ['-4', 'route', 'get', AP], { encoding: 'utf8' }))?.[1] ??
      '192.168.1.132'
    );
  } catch {
    return '192.168.1.132';
  }
}
const got: { path: string; body: string }[] = [];
let srv: Server | null = null;
let alerts0 = '';
let secret0 = '';
let route0 = '';
const alertsNow = () => (trySh(AP, 'uci -q show flux.alerts; true') ?? '').trim();
/** Puts flux.alerts back from its `uci show` lines (single-quoted values are valid `uci set` input). */
function restoreAlerts() {
  if (alertsNow() === alerts0) return;
  console.log('AL2-ADP: restoring flux.alerts on R2');
  const sets = alerts0
    .split('\n')
    .filter(Boolean)
    .map((l) => `uci set ${l}`)
    .join('; ');
  sh(AP, `uci -q delete flux.alerts; ${sets ? `${sets}; ` : ''}uci commit flux; true`);
}

let monitor0 = '';
let cron0 = '';
test.describe('AL2-ADP', () => {
  test.beforeAll(async () => {
    alerts0 = alertsNow();
    monitor0 = sh(AP, 'uci export flux');
    cron0 = sh(AP, 'cat /etc/crontabs/root 2>/dev/null; true');
    secret0 = trySh(AP, `cat ${SECRET} 2>/dev/null`) ?? '';
    route0 = sh(AP, 'ip -4 route show default | head -1').trim();
    expect(route0, 'R2 has a default route').toMatch(/^default via /);
    srv = createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        got.push({ path: req.url ?? '', body: b });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      });
    });
    await new Promise<void>((r) => srv!.listen(PORT, '0.0.0.0', r));
  });
  test.afterAll(async () => {
    if (srv) await new Promise<void>((r) => srv!.close(() => r()));
    // The route puts itself back; make sure (runtime only, same line as before).
    if (route0 && !(trySh(AP, 'ip -4 route show default') ?? '').trim()) trySh(AP, `ip route add ${route0}`);
    restoreAlerts();
    // The probe was turned on for this row (HW-51): flux.monitor + crontab back as before.
    if (sh(AP, 'uci export flux') !== monitor0) {
      console.log('AL2-ADP: restoring flux (monitor)');
      sh(AP, `uci import flux <<'EOF'\n${monitor0}\nEOF\nuci commit flux`);
    }
    if (sh(AP, 'cat /etc/crontabs/root 2>/dev/null; true') !== cron0) {
      sh(
        AP,
        `printf '%s' '${cron0.replace(/'/g, "'\\''")}' > /etc/crontabs/root; [ -s /etc/crontabs/root ] && echo >> /etc/crontabs/root; echo root > /etc/crontabs/cron.update; true`
      );
    }
    trySh(AP, 'rm -f /tmp/flux-wan-probe.notified /tmp/flux-wan-probe.state; true');
    if (!secret0) trySh(AP, `rm -f ${SECRET}`);
    else if ((trySh(AP, `cat ${SECRET} 2>/dev/null`) ?? '') !== secret0) {
      console.log('AL2-ADP: restoring the alerts secret file on R2');
      sh(AP, `printf '%s\\n' '${secret0.replace(/'/g, "'\\''")}' > ${SECRET}; chmod 600 ${SECRET}`);
    }
    trySh(AP, 'rm -rf /tmp/flux-alert-rl /tmp/flux-wan-down; rm -f /tmp/hil-al2-route');
    expect(alertsNow(), 'flux.alerts on R2 as before').toBe(alerts0);
    expect(trySh(AP, `cat ${SECRET} 2>/dev/null`) ?? '', 'alerts secret on R2 as before').toBe(secret0);
    expect(uciChanges(AP), 'nothing staged on R2').toBe('');
  });

  test('@mutate @adpsys AL2-ADP Adopted AP Alerts: "Internet goes down or comes back" reports R2 losing its route (runtime only)', async ({
    page
  }) => {
    test.setTimeout(600_000);
    const listener = `http://${laptopIp()}:${PORT}`;
    await signIn(page, AP);
    await openRoute(page, 'alerts');
    const ntfy = main(page)
      .locator('.panel')
      .filter({ has: page.getByRole('textbox', { name: /^Topic/ }) });
    const events = main(page)
      .locator('.panel')
      .filter({ has: page.getByRole('heading', { name: 'Alert events' }) });
    await ntfy.getByRole('textbox', { name: /^Server/ }).fill(listener);
    await ntfy.getByRole('textbox', { name: /^Topic/ }).fill(TOPIC);
    await ntfy.getByRole('button', { name: 'Save', exact: true }).click();
    expect(
      await waitFor(() => (trySh(AP, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TOPIC), 30_000),
      'ntfy stored on R2'
    ).toBe(true);
    await events.getByRole('checkbox', { name: 'Send alerts' }).check({ force: true });
    await events.getByRole('checkbox', { name: 'Internet goes down or comes back' }).check({ force: true });
    await events.getByRole('button', { name: 'Save', exact: true }).click();
    await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Save|Confirm/ }), 3000);
    expect(
      await waitFor(
        () => uciGet(AP, 'flux.alerts.enabled') === '1' && uciGet(AP, 'flux.alerts.ev_wan') === '1',
        30_000
      ),
      'R2 alerts on, WAN event on'
    ).toBe(true);
    expect(uciChanges(AP)).toBe('');
    // What the other two events mean on an AP (UNVERIFIED in the plan): logged for the review.
    for (const n of ['A new device joins', 'An access point goes offline']) {
      const cb = events.getByRole('checkbox', { name: n });
      console.log(
        `AL2-ADP "${n}" on R2: shown=${await cb.count()} enabled=${(await cb.count()) ? await cb.isEnabled() : '-'}`
      );
    }

    // HW-51: on an AP the internet alert comes from the Active connectivity probe; while it is off, the card says so.
    const hint = events.getByText('On an access point this needs the Active connectivity probe');
    // The row starts with the probe off, whatever the owner had (put back at the end).
    sh(AP, "uci set flux.monitor=monitor; uci set flux.monitor.probe_enabled='0'; uci commit flux");
    await page.reload();
    await openRoute(page, 'alerts');
    if (uciGet(AP, 'flux.monitor.probe_enabled') !== '1') {
      await expect(hint, 'hint while the probe is off').toBeVisible();
      proof('AL2-ADP', 'the page says that this alert needs the connectivity probe');
      await events.getByRole('button', { name: /Speed & Uptime/ }).click();
      await main(page).getByRole('checkbox', { name: 'Active connectivity probe' }).check({ force: true });
      await main(page)
        .getByRole('combobox')
        .filter({ has: page.getByRole('option', { name: 'Every 1 minute' }) })
        .selectOption({ label: 'Every 1 minute' });
      await main(page).getByRole('button', { name: 'Save settings' }).click();
      await expect(page.locator('.toast').filter({ hasText: 'Monitoring settings saved' }).first()).toBeVisible({
        timeout: 60_000
      });
      expect(
        await waitFor(() => uciGet(AP, 'flux.monitor.probe_enabled') === '1' && uciChanges(AP) === '', 30_000),
        'probe on'
      ).toBe(true);
      await openRoute(page, 'alerts');
      await expect(hint, 'hint gone once the probe is on').toHaveCount(0);
    }

    // Send test: the channel from R2 to the listener works (so a missing WAN alert is not a delivery problem).
    await main(page).getByRole('button', { name: 'Send test' }).first().click();
    expect(
      await waitFor(() => got.some((g) => g.path === `/${TOPIC}`), 60_000, 1000),
      `test alert from R2 received (${JSON.stringify(got)})`
    ).toBe(true);
    const nTest = got.length;

    // The event: R2 loses its default route for 90 s (runtime only, restores itself even if this run dies).
    trySh(AP, 'rm -rf /tmp/flux-alert-rl /tmp/flux-wan-down');
    sh(
      AP,
      `printf '%s\\n' '${route0}' > /tmp/hil-al2-route; ip route del default; ( sleep 90; ip route add $(cat /tmp/hil-al2-route) 2>/dev/null ) </dev/null >/dev/null 2>&1 &`
    );
    expect(online(AP), 'R2 has no internet now').toBe(false);
    const down = await waitFor(() => got.slice(nTest).some((g) => / is down/.test(g.body)), 150_000, 2000);
    expect(
      await waitFor(() => (trySh(AP, 'ip -4 route show default') ?? '').trim() === route0, 120_000, 3000),
      'R2 default route back (runtime restore)'
    ).toBe(true);
    expect(await waitFor(() => online(AP), 60_000), 'R2 online again').toBe(true);
    // Delivery of the "up" message (and of a queued "down") needs the route back first.
    const upMsg = await waitFor(() => got.slice(nTest).some((g) => / is (up|back)/.test(g.body)), 180_000, 2000);
    console.log(
      `AL2-ADP after the test alert R2 sent: ${JSON.stringify(got.slice(nTest))}; hotplug events: ${trySh(AP, 'cat /tmp/flux-wan-events.jsonl 2>/dev/null | tail -3; true') ?? '-'}`
    );
    expect(
      down || got.slice(nTest).some((g) => / is down/.test(g.body)),
      'R2 reported "Internet … is down" while its route was gone'
    ).toBe(true);
    proof('AL2-ADP', 'the access point loses its route: the message arrives');
    expect(upMsg, 'R2 reported "Internet … is up/back" once it was back').toBe(true);
    proof('AL2-ADP', 'it comes back: the message arrives');

    // Off and remove through the UI (alerts off first: saving needs a channel).
    await page.reload();
    await signIn(page, AP);
    await openRoute(page, 'alerts');
    await events.getByRole('checkbox', { name: 'Send alerts' }).uncheck({ force: true });
    await events.getByRole('button', { name: 'Save', exact: true }).click();
    await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Save|Confirm/ }), 3000);
    expect(await waitFor(() => uciGet(AP, 'flux.alerts.enabled') !== '1', 30_000)).toBe(true);
    await ntfy.getByRole('button', { name: 'Remove', exact: true }).click();
    await page
      .getByRole('dialog', { name: /Remove ntfy/ })
      .getByRole('button', { name: 'Remove' })
      .click();
    expect(
      await waitFor(() => !(trySh(AP, `cat ${SECRET} 2>/dev/null`) ?? '').includes(TOPIC), 30_000),
      'ntfy removed'
    ).toBe(true);
    expect(uciChanges(AP)).toBe('');
    sh(
      AP,
      `uci import flux <<'EOF'\n${monitor0}\nEOF\nuci commit flux; [ -n '${secret0 ? 'x' : ''}' ] || rm -f ${SECRET}; printf '%s\n' '${cron0.replace(/'/g, "'\\''")}' > /etc/crontabs/root; echo root > /etc/crontabs/cron.update`
    );
    expect(
      [sh(AP, 'uci export flux'), trySh(AP, `cat ${SECRET} 2>/dev/null`) ?? '', sh(AP, 'cat /etc/crontabs/root')],
      'as at the start'
    ).toEqual([monitor0, secret0, cron0]);
    proof('AL2-ADP', 'settings as before');
  });
});

// ---- CH-ADP -------------------------------------------------------------------------------------
test("@adpsys CH-ADP Adopted AP Config Health: Rescan = R2's own card, role rules match R2's uci; Manage writes nothing", async ({
  page
}) => {
  test.setTimeout(300_000);
  const cfg0 = configSnapshot(AP);
  const truthy = (v: string) => ['1', 'on', 'true', 'yes', 'enabled'].includes(v.toLowerCase());
  const dhcpActive =
    uciGet(AP, 'dhcp.lan.ignore') !== '1' ||
    uciGet(AP, 'dhcp.lan.ra') !== 'disabled' ||
    uciGet(AP, 'dhcp.lan.dhcpv6') !== 'disabled';
  const httpOpen =
    Boolean(uciGet(AP, 'uhttpd.main.listen_https') || uciGet(AP, 'uhttpd.main.cert')) &&
    !truthy(uciGet(AP, 'uhttpd.main.redirect_https'));
  console.log(
    `CH-ADP R2: dhcp.lan ignore=${uciGet(AP, 'dhcp.lan.ignore')} ra=${uciGet(AP, 'dhcp.lan.ra') || '-'} dhcpv6=${uciGet(AP, 'dhcp.lan.dhcpv6') || '-'}; redirect_https=${uciGet(AP, 'uhttpd.main.redirect_https') || '-'}`
  );
  await signIn(page, AP);
  await openRoute(page, 'config-health');
  const rescan = main(page).getByRole('button', { name: 'Rescan', exact: true });
  await expect(rescan, 'one router: "Rescan", not "Rescan Fleet"').toBeEnabled({ timeout: 90_000 });
  await rescan.click();
  await expect(rescan).toBeEnabled({ timeout: 90_000 });
  const cards = main(page).locator('.panel[id^="health-router-"]');
  await expect(cards, 'only R2 itself').toHaveCount(1);
  const card = main(page).locator(`[id="health-router-${AP}"]`);
  await expect(card).toBeVisible();
  await expect(card.locator('.panel-h')).toContainText('Adopted AP');
  proof('CH-ADP', 'the card is this router with its role');
  const pill = Number((await card.locator('h2 .cnt-pill').innerText()).trim());
  const text = await card.innerText();
  console.log(`CH-ADP card (${pill} findings): ${text.replace(/\s+/g, ' ').slice(0, 500)}`);
  expect(
    text.includes('DHCP/RA server still active on Adopted AP'),
    'DHCP/RA finding iff R2 hands out addresses / RA'
  ).toBe(dhcpActive);
  expect(text.includes('Web UI allows unencrypted HTTP'), 'HTTP finding iff uhttpd serves HTTPS without redirect').toBe(
    httpOpen
  );
  expect(text, "the DNS-rebinding rule is the Gateway's").not.toContain('DNS rebinding protection is disabled');
  proof('CH-ADP', 'only the rules of its role');
  if (pill === 0) await expect(card).toContainText('No issues detected on');
  await expect(main(page).getByRole('button', { name: /^Sign in/ }), 'nothing to sign in to from an AP').toHaveCount(0);

  // Manage on R2's own card (UNVERIFIED what it should open): logged; must write nothing.
  const manage = card.getByRole('button', { name: /^(Manage|Sign in)$/ });
  await expect(manage, 'the card has its button').toHaveCount(1);
  if ((await manage.count()) > 0) {
    const label = (await manage.innerText()).trim();
    await manage.click();
    await page.waitForTimeout(5000);
    const hash = await page.evaluate(() => location.hash);
    const h1 = await page
      .locator('.main h1')
      .first()
      .innerText()
      .catch(() => '');
    expect(hash, 'a page of this router').not.toBe('#config-health');
    expect(h1).not.toBe('');
    console.log(
      `CH-ADP "${label}" on R2's own card → ${hash} "${h1}"; dialogs: ${await page.getByRole('dialog').count()}`
    );
    await page.keyboard.press('Escape');
  } else {
    console.log("CH-ADP no Manage on R2's own card");
  }
  expect(uciChanges(AP), 'nothing staged').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(AP)), 'R2 /etc/config unchanged').toEqual([]);
  proof('CH-ADP', 'Manage opens its page and writes nothing');
});

// ---- CH-MON -------------------------------------------------------------------------------------
test("@adpsys CH-MON Monitored AP Config Health: Rescan = R2's own card, role rules for a Monitored AP; Manage writes nothing", async ({
  page
}) => {
  test.setTimeout(300_000);
  test.skip(!MON, 'Monitored AP column only (HIL_COLUMN=monitored)');
  const cfg0 = configSnapshot(AP);
  const truthy = (v: string) => ['1', 'on', 'true', 'yes', 'enabled'].includes(v.toLowerCase());
  const httpOpen =
    Boolean(uciGet(AP, 'uhttpd.main.listen_https') || uciGet(AP, 'uhttpd.main.cert')) &&
    !truthy(uciGet(AP, 'uhttpd.main.redirect_https'));
  const rebindOff = uciGet(AP, 'dhcp.@dnsmasq[0].rebind_protection') === '0';
  console.log(
    `CH-MON R2: dhcp.lan ignore=${uciGet(AP, 'dhcp.lan.ignore')} ra=${uciGet(AP, 'dhcp.lan.ra') || '-'}; rebind_protection=${uciGet(AP, 'dhcp.@dnsmasq[0].rebind_protection') || '-'}; redirect_https=${uciGet(AP, 'uhttpd.main.redirect_https') || '-'}; country=${uciGet(AP, 'wireless.radio0.country') || '-'} (R1 ${uciGet(GW, 'wireless.radio0.country') || '-'})`
  );
  await signIn(page, AP);
  await openRoute(page, 'config-health');
  const rescan = main(page).getByRole('button', { name: 'Rescan', exact: true });
  await expect(rescan, 'one router: "Rescan", not "Rescan Fleet"').toBeEnabled({ timeout: 90_000 });
  await rescan.click();
  await expect(rescan).toBeEnabled({ timeout: 90_000 });
  await expect(main(page).locator('.panel[id^="health-router-"]'), 'only R2 itself').toHaveCount(1);
  const card = main(page).locator(`[id="health-router-${AP}"]`);
  await expect(card).toBeVisible();
  await expect(card.locator('.panel-h')).toContainText('Monitored AP');
  proof('CH-MON', 'the card is this router with its role');
  const pill = Number((await card.locator('h2 .cnt-pill').innerText()).trim());
  const text = await card.innerText();
  console.log(`CH-MON card (${pill} findings): ${text.replace(/\s+/g, ' ').slice(0, 500)}`);
  expect(text, "the DHCP/RA rule is the Adopted AP's").not.toContain('DHCP/RA server still active on Adopted AP');
  expect(text, 'a Monitored AP has no Gateway Wi-Fi profile to be out of sync with').not.toContain(
    'Adopted AP Wi-Fi profile is out of sync'
  );
  expect(text, "the 802.11r rule is the Gateway's").not.toMatch(/Fast Roaming \(802\.11r\) off/);
  expect(
    text.includes('DNS rebinding protection is disabled'),
    "DNS-rebinding rule iff R2's dnsmasq turns it off"
  ).toBe(rebindOff);
  expect(text.includes('Web UI allows unencrypted HTTP'), 'HTTP finding iff uhttpd serves HTTPS without redirect').toBe(
    httpOpen
  );
  proof('CH-MON', 'only the rules of its role');
  await expect(card.getByRole('button', { name: /on Gateway & Sync/ }), 'Wi-Fi fixes run on R2 itself').toHaveCount(0);
  if (pill === 0) await expect(card).toContainText('No issues detected on');
  await expect(main(page).getByRole('button', { name: /^Sign in/ }), 'nothing to sign in to from an AP').toHaveCount(0);

  // Manage on R2's own card (UNVERIFIED what it should open): logged; must write nothing.
  const manage = card.getByRole('button', { name: /^(Manage|Sign in)$/ });
  await expect(manage, 'the card has its button').toHaveCount(1);
  if ((await manage.count()) > 0) {
    const label = (await manage.innerText()).trim();
    await manage.click();
    await page.waitForTimeout(5000);
    const hash = await page.evaluate(() => location.hash);
    const h1 = await page
      .locator('.main h1')
      .first()
      .innerText()
      .catch(() => '');
    expect(hash, 'a page of this router').not.toBe('#config-health');
    expect(h1).not.toBe('');
    console.log(
      `CH-MON "${label}" on R2's own card → ${hash} "${h1}"; dialogs: ${await page.getByRole('dialog').count()}`
    );
    await page.keyboard.press('Escape');
  } else {
    console.log("CH-MON no Manage on R2's own card");
  }
  expect(uciChanges(AP), 'nothing staged').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(AP)), 'R2 /etc/config unchanged').toEqual([]);
  proof('CH-MON', 'Manage opens its page and writes nothing');
});
