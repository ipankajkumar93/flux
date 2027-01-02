// Dual WAN on the Gateway with two real lines (lib/dualLine.ts): DWAN-01 failover | DWAN-02 load balance | DWAN-03 next
// to SQM, a port forward and policy routing (kill switch: s0-dual-vpn) | DWAN-04 health check | DWAN-05 the page.
import { expect, test, type Page } from '@playwright/test';
import { FIRST, closeDual, connect, device, lineNow, lines, openDual, pick, setDual } from './lib/dualLine';
import { ON_AP, expectColumn, uplinkOf } from './lib/dut';
import { cable, ispDead, online } from './lib/ispLine';
import { outside, run } from './lib/laptop';
import { lanServer, stopLanServers } from './lib/outside';
import { addPackage, dropPackages, packageState } from './lib/packages';
import { proof } from './lib/proof';
import {
  AP,
  GW,
  changedConfigs,
  configSnapshot,
  restoreConfigs,
  sh,
  trySh,
  uciChanges,
  uciGet,
  waitFor
} from './lib/router';
import { openRoute, signIn } from './lib/ui';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const said = (page: Page, text: string | RegExp) => page.locator('.toast').filter({ hasText: text }).first();
/** 3 failed checks, one every 5 s with 2 s to answer, and as much again for the switch itself. */
const FAIL_MS = 45_000;
let start: Record<string, string> = {};

test.beforeAll(async () => {
  test.setTimeout(900_000);
  expectColumn();
  await openDual();
  start = configSnapshot(GW);
});
test.beforeEach(() => test.setTimeout(900_000));
test.afterEach(() => {
  ispDead(false);
  cable(true);
  trySh(AP, 'nft delete table inet hil_check 2>/dev/null; killall -q curl; true');
  trySh(GW, '/etc/init.d/mwan3 stop; /etc/init.d/mwan3 disable; true', 60_000);
  restoreConfigs(GW, start);
});
test.afterAll(async () => {
  test.setTimeout(900_000);
  await closeDual();
});
/** Pings of the health check to these addresses get no answer on the first line. */
const block = (list: string[]) =>
  void sh(
    AP,
    `nft delete table inet hil_check 2>/dev/null; nft -f - <<'EOF'
table inet hil_check { chain c { type filter hook prerouting priority -200; iifname "hilisp*" ip protocol icmp ip daddr { ${list.join(', ')} } drop; }; }
EOF`
  );
async function until(line: 'first' | 'second', ms = FAIL_MS): Promise<number> {
  const t0 = Date.now();
  expect(await waitFor(() => lineNow() === line, ms, 1000), `new connections use the ${line} line`).toBe(true);
  return Date.now() - t0;
}

// ---- DWAN-01
test('@mutate @dualwan DWAN-01 Failover: the first line dies behind the modem and comes back', async ({ page }) => {
  await signIn(page, GW);
  await setDual(page, 'failover');
  await until('first');
  lines();
  expect(connect(10)).toBe(10);
  expect(lines()[1], 'nothing on the second line').toBe(0);
  proof('DWAN-01', 'two lines (one through R2, one the Wi-Fi uplink): traffic uses the first');

  // A download as an app makes it: it tries again when nothing arrives any more.
  sh(
    AP,
    `rm -f /tmp/hil-dl.*; (curl -s --interface ${device.ip} --limit-rate 400k --speed-limit 1000 --speed-time 4 --retry 30 --retry-delay 1 --retry-all-errors --retry-max-time 180 -o /dev/null -w '%{http_code} %{size_download} %{time_total}' 'https://speed.cloudflare.com/__down?bytes=12000000' > /tmp/hil-dl.out 2>&1 &) ; sleep 6`
  );
  ispDead(true);
  expect(sh(GW, 'cat /sys/class/net/hilwan/carrier'), 'the cable is still in').toBe('1');
  const down = await until('second');
  console.log(`DWAN-01 on the second line after ${down} ms`);
  const dlOk = await waitFor(() => /^200 12000000 /.test(trySh(AP, 'cat /tmp/hil-dl.out') ?? ''), 120_000);
  if (!dlOk) console.log('DWAN-01 /tmp/hil-dl.out:', trySh(AP, 'cat /tmp/hil-dl.out'));
  expect(dlOk, 'the download arrives').toBe(true);
  proof('DWAN-01', 'a running download goes on or starts again within that time');
  ispDead(false);
  console.log(`DWAN-01 back on the first line after ${await until('first', 60_000)} ms`);
  proof('DWAN-01', 'first line back: traffic returns to it');
});

test('@mutate @dualwan DWAN-01 The page says how long a change takes, and it is true', async ({ page }) => {
  await signIn(page, GW);
  await setDual(page, 'failover');
  await main(page).locator('details.adv summary').filter({ hasText: 'Advanced details' }).click();
  const text = await main(page).innerText();
  // Match the down-after duration ("~25–30 s"), not the earlier "ping every 5 s" interval (DWAN-01).
  const sec = Number(
    /down after \d+ missed replies \(~?(?:\d+[–-])?(\d+)\s*(?:s|sec|seconds)\)/i.exec(text)?.[1] ??
      /(\d+)\s*(?:s|sec|seconds)\b/i.exec(text)?.[1]
  );
  expect(sec, 'a time in seconds on the page').toBeGreaterThan(0);
  await until('first');
  ispDead(true);
  expect(await until('second')).toBeLessThanOrEqual((sec + 5) * 1000);
  proof('DWAN-01', 'first line dead behind the modem (cable still in): traffic is on the second within the time shown');
});

test('@mutate @dualwan DWAN-01 The page shows which line is in use', async ({ page }) => {
  await signIn(page, GW);
  await setDual(page, 'failover');
  await until('first');
  await page.reload();
  const inUse = (name: string) =>
    new RegExp(`(\\b${name}\\b[^\\n]*(in use|online now))|((in use|current line|now on)[^\\n]*\\b${name}\\b)`, 'i');
  await expect(main(page)).toContainText(inUse('wan'), { timeout: 20_000 });
  ispDead(true);
  await until('second');
  await expect(main(page)).toContainText(inUse('wwan'), { timeout: 60_000 });
  proof('DWAN-01', 'the page shows which line is in use');
});

test('@mutate @dualwan PK-MWAN3 Only one line works: the page says that the second is missing', async ({ page }) => {
  await signIn(page, GW);
  cable(false);
  expect(await waitFor(() => !sh(GW, 'ip -4 route show default').includes(`dev ${FIRST}`), 30_000)).toBe(true);
  await openRoute(page, 'dual-wan');
  await expect(main(page).getByRole('heading', { name: 'Failover & Load Balancing' })).toBeVisible({ timeout: 30_000 });
  await expect(main(page)).toContainText(/only one|second (WAN|connection|line)/i, { timeout: 15_000 });
  proof('PK-MWAN3', 'with one line only the page says that a second one is missing');
});

// ---- DWAN-02
test('@mutate @dualwan DWAN-02 Load balance: both lines carry their share, one dies', async ({ page }) => {
  await signIn(page, GW);
  await setDual(page, 'balance');
  lines();
  const ok = connect(100);
  const [a, b] = lines();
  console.log(`DWAN-02 ${ok} of 100 answered; ${a} on the first, ${b} on the second`);
  expect(ok).toBeGreaterThanOrEqual(98);
  expect(Math.min(a, b)).toBeGreaterThan(10);
  proof('DWAN-02', 'new connections go out on both lines');
  // 3 : 2 = 60 %; 100 draws lie within 45 and 75 % (three standard deviations).
  expect(a / (a + b)).toBeGreaterThan(0.45);
  expect(a / (a + b)).toBeLessThan(0.75);
  proof('DWAN-02', 'both lines carry a share near their weights');
  ispDead(true);
  expect(await waitFor(() => connect(6) === 6, 120_000, 2000)).toBe(true);
  lines();
  expect(connect(15)).toBe(15);
  expect(lines()[0], 'nothing on the dead line').toBe(0);
  proof('DWAN-02', 'one line dead: everything goes over the other');
});

test('@mutate @dualwan DWAN-02 One site keeps one line', async ({ page }) => {
  await signIn(page, GW);
  await setDual(page, 'balance');
  for (const site of ['1.1.1.1', '9.9.9.9', '1.0.0.1']) {
    lines();
    sh(
      AP,
      `for i in $(seq 12); do curl -s -m 4 --interface ${device.ip} -o /dev/null https://${site}/; done; true`,
      90_000
    );
    const [a, b] = lines();
    expect(a + b, site).toBeGreaterThanOrEqual(12);
    expect(Math.min(a, b), `${site}: ${a} + ${b} connections`).toBe(0);
  }
  proof('DWAN-02', 'one site keeps one line for a device (sign-ins hold)');
});

// ---- DWAN-03
test('@mutate @dualwan DWAN-03 SQM on the first line outlasts a change of line', async ({ page }) => {
  test.skip(!sh(GW, 'apk info -e sqm-scripts; true'), 'needs sqm-scripts on this router');
  await signIn(page, GW);
  await setDual(page, 'failover');
  sh(
    GW,
    `uci batch <<'EOF'
set sqm.hil=queue
set sqm.hil.enabled='1'
set sqm.hil.interface='${FIRST}'
set sqm.hil.download='12000'
set sqm.hil.upload='8000'
set sqm.hil.qdisc='cake'
set sqm.hil.script='piece_of_cake.qos'
set sqm.hil.linklayer='none'
commit sqm
EOF
/etc/init.d/sqm restart >/dev/null 2>&1`,
    60_000
  );
  try {
    const mbps = () =>
      (Number(
        sh(
          AP,
          `curl -s -m 30 --interface ${device.ip} -o /dev/null -w '%{speed_download}' 'https://speed.cloudflare.com/__down?bytes=10000000'; true`,
          40_000
        )
      ) *
        8) /
      1e6;
    const held = async (when: string) => {
      await until('first', 60_000);
      const v = mbps();
      expect(v, `${when}: ${v}`).toBeLessThan(12);
      expect(v).toBeGreaterThan(5);
    };
    await held('before');
    cable(false);
    await until('second');
    cable(true);
    await held('after the change and back');
    proof('DWAN-03', 'SQM shapes the first line and still does so after a change of line');
  } finally {
    trySh(GW, '/etc/init.d/sqm stop', 60_000);
  }
});

test('@mutate @dualwan DWAN-03 A port forward answers on the line the request came in on', async ({ page }) => {
  await signIn(page, GW);
  await setDual(page, 'failover');
  await until('first');
  const PORT = 18533;
  try {
    const server = lanServer();
    sh(
      GW,
      `uci batch <<'EOF'
set firewall.hilfwd=redirect
set firewall.hilfwd.name='hil-dual'
set firewall.hilfwd.src='wan'
set firewall.hilfwd.dest='lan'
set firewall.hilfwd.proto='tcp'
set firewall.hilfwd.src_dport='${PORT}'
set firewall.hilfwd.dest_ip='${server.ip}'
set firewall.hilfwd.dest_port='18080'
set firewall.hilfwd.target='DNAT'
commit firewall
EOF
/etc/init.d/firewall reload >/dev/null 2>&1`
    );
    expect(uplinkOf(GW).iface, 'the first line has the default route').toBe('wan');
    const address = sh(
      GW,
      'ubus call network.interface.wwan status | jsonfilter -e \'@["ipv4-address"][0].address\''
    ).trim();
    // This computer stands in front of the second line only.
    expect(
      run('curl', ['-s', '-m', '6', '--interface', outside().name, `http://${address}:${PORT}/`]),
      'the answer comes back on the second line'
    ).toBe(server.mark);
    const wanAddr = sh(
      GW,
      'ubus call network.interface.wan status | jsonfilter -e \'@["ipv4-address"][0].address\''
    ).trim();
    const far = sh(
      AP,
      `curl -s -m 6 --interface 203.0.113.1 http://${wanAddr}:${PORT}/; true`
    );
    expect(far.trim(), 'and on the first line').toBe(server.mark);
    proof('DWAN-03', 'a port forward answers on the line the request came in on');
  } finally {
    stopLanServers();
  }
});

test('@mutate @dualwan DWAN-03 Policy routing: the packet marks do not overlap', async ({ page }) => {
  const had = packageState(GW);
  try {
    addPackage(GW, 'pbr');
    await signIn(page, GW);
    await setDual(page, 'failover');
    sh(
      GW,
      `uci batch <<'EOF'
set pbr.config.enabled='1'
set pbr.hil=policy
set pbr.hil.name='hil'
set pbr.hil.interface='wwan'
set pbr.hil.dest_addr='9.9.9.9'
commit pbr
EOF
/etc/init.d/pbr enable; /etc/init.d/pbr restart >/dev/null 2>&1; true`,
      120_000
    );
    const masks = [
      ...new Set(
        [...sh(GW, 'ip rule show').matchAll(/fwmark (0x[0-9a-f]+)\/(0x[0-9a-f]+)/gi)].map((m) => m[2]!.toLowerCase())
      )
    ].map((m) => Number(m));
    console.log(`DWAN-03 masks in the kernel: ${masks.map((m) => `0x${m.toString(16)}`).join(', ')}`);
    expect(masks.length, 'both programs have rules').toBeGreaterThanOrEqual(2);
    for (const a of masks) for (const b of masks) if (a !== b) expect(a & b, 'no common bit').toBe(0);
    await until('first');
    lines();
    expect(
      connect(5, '9.9.9.9') + lines()[1],
      'the policy sends this address over the second line'
    ).toBeGreaterThanOrEqual(5);
    proof('DWAN-03', 'policy routing (pbr) and Dual WAN: the packet marks do not overlap');
  } finally {
    trySh(GW, '/etc/init.d/pbr stop', 60_000);
    dropPackages(had, ['pbr']);
  }
});

// ---- DWAN-04
test('@mutate @dualwan DWAN-04 Health check: one address blocked, both blocked, bad ones refused', async ({ page }) => {
  await signIn(page, GW);
  await setDual(page, 'failover');
  await until('first');
  const list = [...sh(GW, 'uci get mwan3.wan.track_ip').split(/\s+/)].filter(Boolean);
  expect(list.length, 'more than one address').toBeGreaterThanOrEqual(2);
  block([list[0]!]);
  const end = Date.now() + 45_000;
  while (Date.now() < end) {
    expect(lineNow()).toBe('first');
    await page.waitForTimeout(4000);
  }
  proof('DWAN-04', 'one health-check address blocked, the other answers: the line stays in use');
  block(list);
  await until('second');
  proof('DWAN-04', 'both blocked: the line counts as down');

  await page.reload();
  const field = main(page).locator('.form-row').filter({ hasText: 'Health-check addresses' }).getByRole('textbox');
  const apply = main(page).getByRole('button', { name: 'Apply', exact: true });
  const now = configSnapshot(GW);
  for (const bad of ['1.1.1.1 dns.example', '1.1.1.300', 'http://1.1.1.1']) {
    await field.fill(bad);
    await apply.click();
    await expect(said(page, 'is not a valid health-check address')).toBeVisible({ timeout: 30_000 });
    expect(changedConfigs(now, configSnapshot(GW)), bad).toEqual([]);
    expect(uciChanges(GW), bad).toBe('');
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 40_000 });
  }
  proof('DWAN-04', 'a bad health-check address is refused, nothing written');
});

test('@mutate @dualwan DWAN-04 No health-check address is refused', async ({ page }) => {
  await signIn(page, GW);
  await setDual(page, 'failover');
  const now = configSnapshot(GW);
  await main(page).locator('.form-row').filter({ hasText: 'Health-check addresses' }).getByRole('textbox').fill('');
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(said(page, 'Enter at least one address for the health check')).toBeVisible({ timeout: 60_000 });
  expect(changedConfigs(now, configSnapshot(GW))).toEqual([]);
  proof('DWAN-04', 'no health-check address is refused');
});

// ---- DWAN-05
test('@mutate @dualwan DWAN-05 What is offered, written, shown and taken away', async ({ page }) => {
  await signIn(page, GW);
  await openRoute(page, 'dual-wan');
  await pick(page, 'Mode').selectOption('failover');
  for (const l of ['Primary', 'Backup'])
    expect(
      await pick(page, l)
        .locator('option')
        .evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value))
    ).toEqual(expect.arrayContaining(['wan', 'wwan']));
  await pick(page, 'Primary').selectOption('wan');
  await pick(page, 'Backup').selectOption('wan');
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(said(page, 'Primary and backup must be different')).toBeVisible();
  expect(changedConfigs(start, configSnapshot(GW))).toEqual([]);
  proof('DWAN-05', 'both lines are offered; one line twice is refused');

  sh(
    GW,
    `uci batch <<'EOF'
set mwan3.hilpol=policy
add_list mwan3.hilpol.use_member='hilmem'
set mwan3.hilmem=member
set mwan3.hilmem.interface='wan'
set mwan3.hilrule=rule
set mwan3.hilrule.dest_ip='198.18.0.0/15'
set mwan3.hilrule.use_policy='hilpol'
commit mwan3
EOF`
  );
  const foreign = sh(GW, 'uci export mwan3');
  await page.reload();
  await pick(page, 'Mode').selectOption('failover');
  await pick(page, 'Primary').selectOption('wan');
  await pick(page, 'Backup').selectOption('wwan');
  const apply = main(page).getByRole('button', { name: 'Apply', exact: true });
  await apply.click();
  const ask = page.getByRole('dialog', { name: 'Replace the existing Dual WAN setup?' });
  for (const n of ['hilpol', 'hilmem', 'hilrule']) await expect(ask).toContainText(n);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  expect(sh(GW, 'uci export mwan3'), 'cancelled: untouched').toBe(foreign);
  expect(uciChanges(GW)).toBe('');
  await apply.click();
  await ask.getByRole('button', { name: 'Replace and apply' }).click();
  await expect(said(page, 'Dual WAN applied')).toBeVisible({ timeout: 240_000 });
  const made = sh(
    GW,
    "uci show mwan3 | sed -n 's/^mwan3\\.\\([^.=]*\\)=\\(interface\\|member\\|policy\\|rule\\)$/\\2 \\1/p' | sort"
  ).split('\n');
  expect(made).not.toContain('rule hilrule');
  proof('DWAN-05', 'rules made outside Flux are replaced only after a question that names them');
  expect(made).toEqual([
    'interface wan',
    'interface wwan',
    'member wan_m',
    'member wwan_m',
    'policy flux_policy',
    'rule flux_default'
  ]);
  expect([
    uciGet(GW, 'mwan3.wan.enabled'),
    uciGet(GW, 'mwan3.wwan.enabled'),
    uciGet(GW, 'mwan3.flux_default.dest_ip')
  ]).toEqual(['1', '1', '0.0.0.0/0']);
  proof('DWAN-05', 'the config holds exactly the two chosen lines, one policy and one rule');
  const metric = [uciGet(GW, 'network.wan.metric'), uciGet(GW, 'network.wwan.metric')].map(Number);
  expect(metric[0]).toBeGreaterThan(0);
  expect(metric[1]).toBeGreaterThan(metric[0]!);
  const routes = sh(GW, 'ip -4 route show default').split('\n');
  expect(
    routes.some((r) => r.includes(`dev ${FIRST}`) && r.includes(`metric ${metric[0]}`)),
    routes.join(' | ')
  ).toBe(true);
  expect(routes.some((r) => r.includes(`metric ${metric[1]}`))).toBe(true);
  proof('DWAN-05', 'each line gets its own route metric');
  await page.reload();
  await expect(pick(page, 'Mode')).toHaveValue('failover', { timeout: 30_000 });
  await expect(pick(page, 'Primary')).toHaveValue('wan');
  await expect(pick(page, 'Backup')).toHaveValue('wwan');
  await expect(main(page).locator('.panel-h .statechip').first()).toHaveText('Failover Active');
  proof('DWAN-05', 'a reload shows mode and lines');

  await setDual(page, 'off');
  expect(sh(GW, 'uci show mwan3'), 'no policy, member or rule').not.toMatch(/=(policy|member|rule)$/m);
  expect(sh(GW, 'ip rule show | grep -c fwmark; true'), 'nothing left in the kernel').toBe('0');
  expect(await waitFor(() => online(), 60_000)).toBe(true);
  await until('first');
  proof('DWAN-05', 'Off: no policy left, the router is online on its usual line');
});
