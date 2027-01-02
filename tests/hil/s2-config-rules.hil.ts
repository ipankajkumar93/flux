// Config Health from the Gateway, with faults on both routers: CFG-01 every rule finds its fault on the right card and
// clears it | CFG-02 an access point that does not answer | CFG-04 odd but good settings. A fault is written to the
// settings without starting a service again, so nothing is really open meanwhile; the page's fix is what gets applied.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { putBoth, takeBoth, type Both } from './lib/both';
import { ON_AP, expectColumn } from './lib/dut';
import { proof, proofBoth } from './lib/proof';
import { AP, GW, mainWifi, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { endOldClock, setClock, startOldClock } from './lib/routerClock';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'driven from the Gateway');
const main = (page: Page) => page.locator('.main');
const card = (page: Page, ip: string) => main(page).locator(`[id="health-router-${ip}"]`);
let before: Both = {};

test.beforeEach(async ({ page }) => {
  expectColumn();
  for (const ip of [GW, AP]) expect(uciChanges(ip), `start clean ${ip}`).toBe('');
  before = takeBoth();
  await signIn(page, GW);
  await signInToAp(page);
});
test.afterEach(() => {
  trySh(AP, 'nft delete table inet hil_silent 2>/dev/null; true');
  putBoth(before);
  for (const ip of [GW, AP]) sh(ip, '/etc/init.d/firewall reload >/dev/null 2>&1; true');
});

async function scan(page: Page): Promise<void> {
  if (!page.url().includes('#config-health')) await openRoute(page, 'config-health');
  const b = main(page).getByRole('button', { name: /^Rescan/ });
  await expect(b).toBeEnabled({ timeout: 120_000 });
  await b.click();
  await expect(b).toBeEnabled({ timeout: 120_000 });
  await expect(main(page).locator('[id^="health-router-"]')).toHaveCount(2);
}
/** The head of one finding on a router's card: its title and its button. */
const head = (page: Page, ip: string, title: string | RegExp) =>
  card(page, ip)
    .locator('div.u-justify-space-between')
    .filter({ has: page.locator('b').filter({ hasText: title }) });
/** Every setting of a router, for comparing names only: values can be secrets. */
const settings = (ip: string) =>
  new Map(
    sh(ip, 'uci show')
      .split('\n')
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as [string, string])
  );
function changedNames(a: Map<string, string>, b: Map<string, string>): string[] {
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k) && !k.startsWith('flux.'));
}
/** The calls that make a router take its settings, with the router they went to. */
function applies(page: Page): { ip: string; args: string }[] {
  const seen: { ip: string; args: string }[] = [];
  page.on('request', (r) => {
    const m = /"uci","apply",(\{[^}]*\})/.exec((r.postData() ?? '').replace(/\s/g, ''));
    if (m) seen.push({ ip: new URL(r.url()).hostname, args: m[1]! });
  });
  return seen;
}

interface Fault {
  title: string | RegExp;
  make: string;
  /** The settings the fix may change, and what they must be afterwards. */
  names: RegExp;
  after: (ip: string) => boolean;
  before?: (row: Locator, page: Page) => Promise<void>;
}
const WIFI = 'FluxHIL-Old';
const dnsSection = "$(uci show dhcp | sed -n 's/^\\(dhcp\\.[^.]*\\)=dnsmasq$/\\1/p' | head -1)";
const zone = '$(uci show firewall | sed -n "s/^\\(firewall\\.[^.]*\\)\\.name=\'wan\'$/\\1/p" | head -1)';
const FAULT: Record<string, Fault> = {
  zone: {
    title: 'WAN zone accepts incoming connections',
    make: `uci set ${zone}.input='ACCEPT'; uci commit firewall`,
    names: /^firewall\.[^.]+\.input$/,
    after: (ip) => sh(ip, `uci get ${zone}.input`) === 'REJECT'
  },
  rule: {
    title: 'Admin port (22) open on WAN',
    // IPv6 only: the lab has none outside, so this never opens anything even if the firewall loads it.
    make: "uci batch <<'X'\nset firewall.hil_adm=rule\nset firewall.hil_adm.name='hil-admin'\nset firewall.hil_adm.src='wan'\nset firewall.hil_adm.family='ipv6'\nset firewall.hil_adm.proto='tcp'\nset firewall.hil_adm.dest_port='22'\nset firewall.hil_adm.target='ACCEPT'\ncommit firewall\nX",
    names: /^firewall\.hil_adm\.enabled$/,
    after: (ip) => uciGet(ip, 'firewall.hil_adm.enabled') === '0'
  },
  http: {
    title: 'Web UI allows unencrypted HTTP',
    make: "uci set uhttpd.main.redirect_https='0'; uci commit uhttpd",
    names: /^uhttpd\.main\.redirect_https$/,
    after: (ip) => uciGet(ip, 'uhttpd.main.redirect_https') === '1'
  },
  rebind: {
    title: 'DNS rebinding protection is disabled',
    make: `uci set ${dnsSection}.rebind_protection='0'; uci commit dhcp`,
    names: /^dhcp\.[^.]+\.rebind_protection$/,
    after: (ip) => sh(ip, `uci get ${dnsSection}.rebind_protection`) === '1'
  },
  /** With a queue of SQM on the Gateway; the access point has no SQM, there a speed limit of Flux does the same. */
  offload: {
    title: 'Flow Offloading is bypassing Smart Queues',
    make: "uci set firewall.@defaults[0].flow_offloading='1'; if [ -e /etc/config/sqm ]; then uci set sqm.hilq=queue; uci set sqm.hilq.interface='hilnone'; uci set sqm.hilq.enabled='1'; uci commit sqm; else uci set flux.hil_limit=bw_limit; uci set flux.hil_limit.enabled='1'; uci commit flux; fi; uci commit firewall",
    names: /^firewall\.@defaults\[0\]\.flow_offloading(_hw)?$/,
    after: (ip) => uciGet(ip, 'firewall.@defaults[0].flow_offloading') !== '1'
  },
  encryption: {
    title: `Weak/legacy Wi-Fi encryption on "${WIFI}"`,
    make: `uci batch <<'X'\nset wireless.hil_old=wifi-iface\nset wireless.hil_old.device='radio0'\nset wireless.hil_old.mode='ap'\nset wireless.hil_old.network='lan'\nset wireless.hil_old.ssid='${WIFI}'\nset wireless.hil_old.encryption='psk+tkip'\nset wireless.hil_old.key='short-1234'\nset wireless.hil_old.wps_pushbutton='1'\nset wireless.hil_old.hidden='1'\ncommit wireless\nX`,
    names:
      /^wireless\.hil_old\.(encryption|ieee80211[rw]|mobility_domain|ft_over_ds|ft_psk_generate_local|sae_[a-z]+)$/,
    after: (ip) => uciGet(ip, 'wireless.hil_old.encryption') === 'sae-mixed'
  },
  password: {
    title: `Weak Wi-Fi password on "${WIFI}"`,
    make: 'true',
    names: /^wireless\.hil_old\.key$/,
    after: (ip) => sh(ip, "uci get wireless.hil_old.key | awk '{print (length($0) >= 12)}'") === '1',
    before: async (row) => {
      await row.locator('xpath=..').getByRole('button', { name: 'Generate strong password' }).click();
    }
  },
  wps: {
    title: `WPS pushbutton active on "${WIFI}"`,
    make: 'true',
    names: /^wireless\.hil_old\.wps_pushbutton$/,
    after: (ip) => uciGet(ip, 'wireless.hil_old.wps_pushbutton') !== '1'
  }
};

/** Presses the finding's own button; it must be gone after the scan that follows, and the setting must be right. */
async function fix(page: Page, ip: string, f: Fault): Promise<void> {
  const row = head(page, ip, f.title);
  await expect(row, `${ip}: ${f.title}`).toHaveCount(1);
  if (f.before) await f.before(row, page);
  const was = settings(ip);
  await row.getByRole('button').click();
  await expect(head(page, ip, f.title), `${ip}: ${f.title} is gone`).toHaveCount(0, { timeout: 240_000 });
  await expect(main(page).getByRole('button', { name: /^Rescan/ })).toBeEnabled({ timeout: 120_000 });
  expect(uciChanges(ip), 'nothing staged').toBe('');
  expect(f.after(ip), `${ip}: ${f.title} is right on the router`).toBe(true);
  expect(
    changedNames(was, settings(ip)).filter((k) => !f.names.test(k)),
    `${ip}: other settings changed by "${f.title}"`
  ).toEqual([]);
}

test('@mutate @cfgrule CFG-01 The internet side, the web page, names, offloading', async ({ page }) => {
  test.setTimeout(2_400_000);
  const adopted = uciGet(AP, 'flux.mesh.mode') !== 'monitor';
  const calls = applies(page);
  // Each router has another fault, then the other way round: a finding on the wrong card cannot pass.
  for (const [a, b] of [
    ['zone', 'rule'],
    ['rule', 'zone']
  ] as const) {
    sh(GW, FAULT[a]!.make);
    sh(AP, FAULT[b]!.make);
    await scan(page);
    await expect(head(page, GW, FAULT[b]!.title), 'not on the other card').toHaveCount(0);
    await expect(head(page, AP, FAULT[a]!.title), 'not on the other card').toHaveCount(0);
    await fix(page, GW, FAULT[a]!);
    await fix(page, AP, FAULT[b]!);
  }
  for (const ip of [GW, AP])
    expect(sh(ip, 'nft list chain inet fw4 input_wan'), `${ip}: closed`).toMatch(/jump reject_from_wan/);
  proofBoth('CFG-01', 'open internet zone and a router port open to it: found and fixed');

  for (const ip of [GW, AP]) sh(ip, `${FAULT.http!.make}; ${FAULT.rebind!.make}`);
  await scan(page);
  for (const ip of [GW, AP]) {
    await fix(page, ip, FAULT.http!);
    // Names are the Gateway's job, so an Adopted AP has no such rule.
    if (ip === AP && adopted) await expect(head(page, ip, FAULT.rebind!.title)).toHaveCount(0);
    else await fix(page, ip, FAULT.rebind!);
  }
  proofBoth('CFG-01', 'no redirect to https and no protection of DNS: found and fixed');

  for (const ip of [GW, AP]) sh(ip, FAULT.offload!.make);
  await scan(page);
  for (const ip of [GW, AP]) await fix(page, ip, FAULT.offload!);
  expect(uciGet(GW, 'sqm.hilq.enabled'), 'SQM stays on').toBe('1');
  proofBoth('CFG-01', 'offloading with SQM: found and fixed');
  proofBoth('CFG-01', 'each fault is on the card of its router');

  for (const ip of [GW, AP]) {
    const own = calls.filter((c) => c.ip === ip);
    expect(own.length, `${ip} was asked to apply`).toBeGreaterThan(3);
    for (const c of own) expect(c.args, ip).toMatch(/"rollback":true/);
  }
  proofBoth('CFG-01', 'a fix changes only the named values, with the way back armed');
});

test('@mutate @cfgrule CFG-01 Old encryption, a weak password and WPS', async ({ page }) => {
  test.setTimeout(1_800_000);
  const adopted = uciGet(AP, 'flux.mesh.mode') !== 'monitor';
  sh(GW, FAULT.encryption!.make);
  await scan(page);
  for (const f of ['encryption', 'password', 'wps']) await fix(page, GW, FAULT[f]!);
  proof('CFG-01', 'old encryption, weak password and WPS on a Wi-Fi: found and fixed', 'Gateway');
  putBoth(before);

  sh(AP, FAULT.encryption!.make);
  await page.reload();
  await scan(page);
  for (const f of ['encryption', 'password', 'wps'])
    await expect(head(page, AP, FAULT[f]!.title), f).toHaveCount(1, { timeout: 60_000 });
  await fix(page, AP, FAULT.wps!);
  if (adopted) {
    // Its Wi-Fi comes from the Gateway: the way to repair it is the sync that its card offers.
    await card(page, AP)
      .getByRole('button', { name: /^Sync (now|WiFi now)$/ })
      .first()
      .click();
    for (const f of ['encryption', 'password'])
      await expect(head(page, AP, FAULT[f]!.title), `${f} after the sync`).toHaveCount(0, { timeout: 240_000 });
    expect(sh(AP, 'uci show wireless')).not.toMatch(/psk\+tkip/);
  } else for (const f of ['encryption', 'password']) await fix(page, AP, FAULT[f]!);
  proofBoth('CFG-01', 'old encryption, weak password and WPS on a Wi-Fi: found and fixed');
});

test('@mutate @cfgrule CFG-01 The clock and the country', async ({ page }) => {
  test.setTimeout(1_800_000);
  const country = uciGet(GW, 'wireless.radio0.country');
  expect(country, 'the Gateway has a country').toMatch(/^[A-Z]{2}$/);
  const off = (ip: string) => Math.abs(Number(sh(ip, 'date +%s')) - Date.now() / 1000);
  for (const ip of [GW, AP]) {
    startOldClock(ip);
    try {
      setClock(ip, new Date(Date.now() - 900_000).toISOString().slice(0, 19));
      await scan(page);
      const row = head(page, ip, /^Router clock is off by [89]\d\ds$/);
      await expect(row).toHaveCount(1);
      await row.getByRole('button').click();
      await expect(head(page, ip, /^Router clock/)).toHaveCount(0, { timeout: 180_000 });
      expect(off(ip), `${ip}: seconds off`).toBeLessThan(60);
      expect(sh(ip, 'pidof ntpd >/dev/null && echo runs'), `${ip}: time service`).toBe('runs');
    } finally {
      endOldClock(ip);
    }
  }
  putBoth(before);
  await page.reload();
  // Nothing set on the Gateway; another country on the access point.
  const other = country === 'US' ? 'GB' : 'US';
  sh(GW, 'for r in radio0 radio1; do uci -q delete wireless.$r.country; done; uci commit wireless');
  await scan(page);
  const none = head(page, GW, /no Wi-Fi country set|Wi-Fi country is not set/);
  await expect(none).toHaveCount(1);
  await none.locator('xpath=..').getByRole('combobox', { name: 'Preferred fix option' }).selectOption(country);
  await none.getByRole('button').click();
  await expect(none).toHaveCount(0, { timeout: 240_000 });
  expect([uciGet(GW, 'wireless.radio0.country'), uciGet(GW, 'wireless.radio1.country')]).toEqual([country, country]);
  sh(AP, `for r in radio0 radio1; do uci set wireless.$r.country='${other}'; done; uci commit wireless`);
  await scan(page);
  const wrong = head(page, AP, `Wi-Fi country (${other}) differs from Gateway (${country})`);
  await expect(wrong).toHaveCount(1);
  await wrong.getByRole('button').click();
  await expect(wrong).toHaveCount(0, { timeout: 240_000 });
  expect([uciGet(AP, 'wireless.radio0.country'), uciGet(AP, 'wireless.radio1.country')]).toEqual([country, country]);
  proofBoth('CFG-01', 'wrong clock and a missing or other country: found and fixed');
});

test('@mutate @cfgrule CFG-05 An Adopted AP with other Wi-Fi and its own DHCP', async ({ page }) => {
  test.skip(uciGet(AP, 'flux.mesh.mode') === 'monitor', 'a Monitored AP keeps its own Wi-Fi and DHCP');
  test.setTimeout(900_000);
  const wifi = mainWifi(AP);
  const ssid = uciGet(AP, `${wifi}.ssid`);
  sh(AP, `uci set ${wifi}.ssid='FluxHIL-Drift'; uci commit wireless`);
  await scan(page);
  const drift = head(page, AP, 'Adopted AP Wi-Fi profile is out of sync');
  await expect(drift).toHaveCount(1);
  await expect(head(page, GW, 'Adopted AP Wi-Fi profile is out of sync')).toHaveCount(0);
  await drift.getByRole('button').click();
  await expect(drift).toHaveCount(0, { timeout: 240_000 });
  expect(uciGet(AP, `${mainWifi(AP)}.ssid`) === ssid, 'the name is the one of the network again').toBe(true);
  expect(
    await waitFor(() => !sh(AP, 'iw dev').includes('FluxHIL-Drift') && sh(AP, 'iw dev').includes(ssid), 90_000)
  ).toBe(true);
  sh(AP, "uci set dhcp.lan.ignore='0'; uci commit dhcp");
  await scan(page);
  await fix(page, AP, {
    title: 'DHCP/RA server still active on Adopted AP',
    make: '',
    names: /^dhcp\.lan\.(ignore|ra|dhcpv6|ndp)$/,
    after: (ip) => uciGet(ip, 'dhcp.lan.ignore') === '1' && uciGet(ip, 'dhcp.lan.ra') === 'disabled'
  });
  proofBoth('CFG-05', 'an access point with other Wi-Fi or its own DHCP: found and fixed');
});

test('@mutate @cfgrule CFG-02 Fix All while an access point does not answer', async ({ page }) => {
  test.setTimeout(900_000);
  const name = sh(AP, 'uci get system.@system[0].hostname');
  for (const ip of [GW, AP]) sh(ip, FAULT.rule!.make);
  await scan(page);
  for (const ip of [GW, AP]) await expect(head(page, ip, FAULT.rule!.title)).toHaveCount(1);
  // Its web page falls silent between the scan and the fix (SSH stays, five minutes at most).
  sh(
    AP,
    "nft add table inet hil_silent; nft add chain inet hil_silent in '{ type filter hook input priority -310; }'; nft add rule inet hil_silent in tcp dport { 80, 443 } drop; (sleep 300; nft delete table inet hil_silent) >/dev/null 2>&1 </dev/null &"
  );
  await main(page).getByRole('button', { name: 'Fix All' }).click();
  const plan = page.getByRole('dialog', { name: /^Apply \d+ fix/ });
  await plan.getByRole('button', { name: 'Apply fixes' }).click();
  const failed = main(page)
    .getByRole('alert')
    .filter({ hasText: /did not apply/ });
  await expect(failed).toBeVisible({ timeout: 280_000 });
  const line = failed.locator('li').filter({ hasText: FAULT.rule!.title });
  await expect(line).toHaveCount(1);
  await expect(line.locator('b')).toHaveText(new RegExp(`^(${name}|${AP.replace(/\./g, '\\.')})$`));
  expect((await line.innerText()).split(`${FAULT.rule!.title}:`)[1]?.trim().length, 'with a reason').toBeGreaterThan(8);
  proof('CFG-02', 'the result names what failed and where');
  expect(await waitFor(() => FAULT.rule!.after(GW), 60_000), 'the Gateway is repaired').toBe(true);
  await expect(head(page, GW, FAULT.rule!.title)).toHaveCount(0, { timeout: 120_000 });
  expect(uciGet(AP, 'firewall.hil_adm.enabled'), 'the access point is not').toBe('');
  proof('CFG-02', 'the fixes of the other routers are done');
  await scan(page);
  await expect(card(page, AP)).toContainText('Beacon did not respond');
  await expect(card(page, AP)).not.toContainText('No issues detected');
  await expect(card(page, GW)).not.toContainText('Beacon did not respond');
  proof('CFG-02', 'one access point does not answer: its card says so');
});

const titles = async (page: Page) =>
  (await card(page, GW).locator('div.u-justify-space-between b').allInnerTexts()).map((t) => t.trim()).sort();
test('@mutate @cfgrule CFG-04 Settings that are odd but good', async ({ page }) => {
  test.setTimeout(900_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await scan(page);
  const normal = await titles(page);
  const extra = async () => (await titles(page)).filter((t) => !normal.includes(t));

  sh(
    GW,
    "uci batch <<'X'\nset firewall.hil_one=rule\nset firewall.hil_one.name='hil-one-address'\nset firewall.hil_one.src='wan'\nset firewall.hil_one.src_ip='203.0.113.7'\nset firewall.hil_one.proto='tcp'\nset firewall.hil_one.dest_port='22'\nset firewall.hil_one.target='ACCEPT'\ncommit firewall\nX"
  );
  await scan(page);
  expect(await extra()).toEqual([]);
  // Control: the same rule for everybody is found.
  sh(GW, "uci delete firewall.hil_one.src_ip; uci set firewall.hil_one.family='ipv6'; uci commit firewall");
  await scan(page);
  expect(await extra()).toEqual(['Admin port (22) open on WAN']);
  proof('CFG-04', 'no finding for a rule that lets in only one address');

  // A bad network on a radio that is off is on the air nowhere. (The radio keeps running: no service is told.)
  sh(GW, `uci delete firewall.hil_one; uci commit firewall; ${FAULT.encryption!.make}`);
  sh(GW, "uci set wireless.radio0.disabled='1'; uci commit wireless");
  await scan(page);
  expect(await extra(), 'findings for a radio that is off').toEqual([]);
  proof('CFG-04', 'radios that are off: no finding for them');
  sh(GW, 'uci delete wireless.hil_old; uci -q delete wireless.radio0.disabled; uci commit wireless');

  // No internet zone, as on a router that only serves a LAN.
  sh(GW, `uci delete ${zone}; uci commit firewall`);
  await scan(page);
  await expect(card(page, GW).locator('h2 .cnt-pill')).toBeVisible();
  expect(await extra()).toEqual([]);
  expect(errors, 'errors in the page').toEqual([]);
  proof('CFG-04', 'no internet zone: the scan ends without an error');
  putBoth(before);

  // The LAN is called "home". Renaming the only way to the router for real is not worth the risk: the browser gets the
  // router's own answers with the other name in them. The rules run in the browser, so it is the same code.
  await page.route('**/ubus', async (r) => {
    if (new URL(r.request().url()).hostname !== GW) return r.continue();
    const sent = JSON.parse(r.request().postData() ?? 'null') as unknown;
    const res = await r.fetch();
    const got = (await res.json()) as unknown;
    const calls = (Array.isArray(sent) ? sent : [sent]) as { params?: unknown[] }[];
    const out = (Array.isArray(got) ? got : [got]) as { result?: unknown }[];
    calls.forEach((c, i) => {
      const [, object, method, arg] = (c.params ?? []) as [
        string,
        string,
        string,
        { config?: string; section?: string }
      ];
      if (object !== 'uci' || method !== 'get' || !out[i]) return;
      if (!['network', 'wireless', 'dhcp', 'firewall'].includes(arg.config ?? '')) return;
      if (arg.section === 'lan') out[i]!.result = [4];
      else {
        const text = JSON.stringify(out[i]!.result);
        // The zone of the firewall keeps its name; only the network in it is another one.
        out[i]!.result = JSON.parse(
          arg.config === 'firewall'
            ? text.replace(/"network":\["lan"\]/g, '"network":["home"]').replace(/"network":"lan"/g, '"network":"home"')
            : text.replace(/"lan"/g, '"home"')
        );
      }
    });
    await r.fulfill({ response: res, json: Array.isArray(got) ? out : out[0] });
  });
  await scan(page);
  expect(await extra()).toEqual([]);
  expect(errors, 'errors in the page').toEqual([]);
  proof('CFG-04', 'a LAN with another name: no false finding');
});
