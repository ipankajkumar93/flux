// LAN > DNS & Local Names on the Gateway (R1), every change checked in UCI, in dnsmasq's generated
// config and with real lookups from R2 (BusyBox nslookup against 192.168.1.1), then restored.
// D2 upstream preset + query log | D3 local domain suffix (no leak upstream) | D4 rebind / private
// reverse / authoritative toggles | D5 local hostname + CNAME alias resolve, removed -> gone.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts): R2's own dnsmasq is
// changed and R1 is the client asking R2 (nslookup against 192.168.1.2). Unset = the Gateway, as before.
// On an AP column the afterAll also puts R2's dhcp back byte-exact (uci export) and asserts it.
import { test, expect, type Page } from '@playwright/test';
import { configSnapshot, restoreConfigs, sh, trySh, uciEquivalent, uciGet, uciChanges, waitFor } from './lib/router';
import { askDhcp } from './lib/dhcpAsk';
import { dnsmasqUp } from './lib/refused';
import { signIn, openRoute, pickTab, clickIfShown } from './lib/ui';
import { DUT, PEER, ON_AP, rowId, expectColumn } from './lib/dut';
import { proof } from './lib/proof';

// Rows are independent (each signs in, D-RESTORE + afterAll put things back), so one failure does not hide the rest.
test.describe.configure({ mode: 'default' });

const DNSMASQ = 'dhcp.@dnsmasq[0]';
const conf = () => sh(DUT, 'cat /var/etc/dnsmasq.conf.*');
/** The other router asks the one under test (R2 asks R1 on the Gateway column); the addresses in the answer ('' = no answer). */
const lookup = (name: string) =>
  (
    trySh(PEER, `nslookup ${name} ${DUT} 2>/dev/null | sed -n '/^Name:/,$p' | sed -n 's/^Address[^:]*: *//p'`) ?? ''
  ).trim();

async function openDns(page: Page) {
  await openRoute(page, 'local-network');
  await pickTab(page, 'DNS & Local Names').click();
  await expect(page.locator('.main').getByRole('button', { name: 'Save DNS' })).toBeVisible({ timeout: 20_000 });
  // The daemon toggles sit in "Advanced DNS & DHCP daemon options" (closed by default).
  await page
    .locator('.main details.adv')
    .evaluateAll((els) => els.forEach((d) => ((d as HTMLDetailsElement).open = true)));
}

/** Save DNS: keep the rollback dialog if one appears, then nothing may stay staged and the page says so. */
async function saveDns(page: Page) {
  await page.locator('.main').getByRole('button', { name: 'Save DNS' }).click();
  await settle(page);
  await expect(page.locator('.toast').filter({ hasText: 'DNS settings saved' }).first()).toBeVisible({
    timeout: 60_000
  });
}
async function settle(page: Page) {
  await clickIfShown(
    page.locator('[role="dialog"][aria-labelledby="ca-title"]').getByRole('button', { name: /Keep/ }),
    8000
  );
  expect(await waitFor(() => uciChanges(DUT) === '', 60_000), 'nothing left staged').toBe(true);
}

let before: Record<string, string>;
let dhcp0 = '';
test.beforeAll(expectColumn);
let files: Record<string, string> = {};
test.beforeAll(() => {
  files = configSnapshot(DUT);
  if (ON_AP) {
    expect(uciChanges(DUT), 'start clean').toBe('');
    dhcp0 = sh(DUT, 'uci export dhcp');
  }
  before = Object.fromEntries(
    ['server', 'domain', 'local', 'logqueries', 'rebind_protection', 'boguspriv', 'authoritative', 'noresolv'].map(
      (k) => [k, uciGet(DUT, `${DNSMASQ}.${k}`)]
    )
  );
});

// Fallback if a row fails half-way: put the dnsmasq options back over ssh (logged, never silent).
test.afterAll(() => {
  const cmds: string[] = [];
  for (const [k, v] of Object.entries(before)) {
    if (uciGet(DUT, `${DNSMASQ}.${k}`) === v) continue;
    cmds.push(`uci -q delete ${DNSMASQ}.${k}`);
    if (v)
      for (const x of k === 'server' ? v.split(' ') : [v])
        cmds.push(k === 'server' ? `uci add_list ${DNSMASQ}.server='${x}'` : `uci set ${DNSMASQ}.${k}='${x}'`);
  }
  cmds.push(
    `for s in $(uci show dhcp | sed -n "s/^dhcp\\.\\([^.]*\\)\\.\\(name\\|cname\\)='\\(hilnas\\|hilalias\\)'$/\\1/p"); do uci delete dhcp.$s; done`
  );
  if (cmds.length > 1) console.log('D afterAll restoring over ssh:', cmds.join('; '));
  sh(DUT, `${cmds.join('; ')}; uci commit dhcp; /etc/init.d/dnsmasq reload`);
  // The same values in another order are a changed file too.
  restoreConfigs(DUT, files);
  // AP columns: R2's dhcp is its own (or the Gateway's adopted copy), so it goes back byte-exact.
  if (ON_AP && sh(DUT, 'uci export dhcp') !== dhcp0) {
    console.log('D afterAll: restoring R2 dhcp byte-exact');
    sh(DUT, `uci import dhcp <<'EOF'\n${dhcp0}\nEOF\nuci commit dhcp; /etc/init.d/dnsmasq reload; true`);
  }
  if (ON_AP) {
    expect(sh(DUT, 'uci export dhcp'), 'R2 dhcp byte-exact').toBe(dhcp0);
    expect(uciChanges(DUT), 'nothing staged on R2').toBe('');
  }
});

test(`@mutate @d ${rowId('D2')} Upstream preset Cloudflare + Log DNS queries: dnsmasq forwards to 1.1.1.1 and logs R2's query`, async ({
  page
}) => {
  test.setTimeout(420_000);
  await signIn(page, DUT);
  await openDns(page);
  const main = page.locator('.main');
  await main.getByRole('button', { name: 'Cloudflare (1.1.1.1)' }).click();
  await main.getByRole('checkbox', { name: 'Log DNS queries' }).check({ force: true });
  await saveDns(page);
  expect(uciGet(DUT, `${DNSMASQ}.server`)).toContain('1.1.1.1');
  expect(uciGet(DUT, `${DNSMASQ}.logqueries`)).toBe('1');
  expect(
    await waitFor(() => /^server=1\.1\.1\.1$/m.test(conf()) && /^log-queries/m.test(conf()), 60_000),
    'dnsmasq runs it'
  ).toBe(true);
  const tag = `hil${Date.now()}`;
  for (let i = 0; i < 10; i++) lookup(`${tag}-${i}.example.com`);
  expect(
    await waitFor(() => sh(DUT, `logread | grep -c "query.*${tag}-" || true`).trim() !== '0', 30_000),
    'queries logged'
  ).toBe(true);
  const to = sh(DUT, `logread | grep "forwarded ${tag}-" | sed 's/.* to //' | sort | uniq -c || true`);
  console.log('D2 forwarded to:\n' + to);
  expect(to, 'Cloudflare answers').toMatch(/ 1\.(1\.1\.1|0\.0\.1)$/m);
  // HW-13: a provider preset sets noresolv, so dnsmasq no longer also asks the ISP's resolvers.
  expect(uciGet(DUT, `${DNSMASQ}.noresolv`)).toBe('1');
  expect(/^no-resolv/m.test(conf()), 'dnsmasq runs with no-resolv').toBe(true);
  const isp = sh(DUT, 'sed -n "s/^nameserver //p" /tmp/resolv.conf.d/resolv.conf.auto 2>/dev/null; true')
    .trim()
    .split('\n')
    .filter(Boolean);
  for (const ip of isp) expect(to, `nothing sent to the ISP resolver ${ip}`).not.toContain(` ${ip}`);
  expect(lookup('openwrt.org'), 'R2 still resolves through R1').not.toBe('');
  proof(rowId('D2'), 'Cloudflare: names are asked only at its servers');
  proof(rowId('D2'), "Log DNS queries: another device's question is in the system log");
  // UI after reload: Cloudflare lit, logging on.
  await page.reload();
  await openDns(page);
  await expect(main.getByRole('checkbox', { name: 'Log DNS queries' })).toBeChecked();
  await expect(main.getByRole('button', { name: 'Cloudflare (1.1.1.1)' })).toHaveAttribute('aria-pressed', 'true');
  proof(rowId('D2'), 'the preset is still chosen after a reload');
});

test(`@mutate @d ${rowId('D2b')} Upstream presets Quad9 / Google / AdGuard and Custom forwarders: dnsmasq forwards R2's queries to exactly those`, async ({
  page
}) => {
  test.setTimeout(600_000);
  await signIn(page, DUT);
  await openDns(page);
  const main = page.locator('.main');
  await main.getByRole('checkbox', { name: 'Log DNS queries' }).check({ force: true });
  const forwardedTo = (tag: string) =>
    sh(DUT, `logread | grep "forwarded ${tag}-" | sed 's/.* to //' | sort -u || true`)
      .trim()
      .split('\n')
      .filter(Boolean);
  const check = async (label: string, servers: string[]) => {
    await saveDns(page);
    expect(uciGet(DUT, `${DNSMASQ}.server`), `${label}: uci server list`).toBe(servers.join(' '));
    expect(
      await waitFor(
        () => servers.every((x) => new RegExp(`^server=${x.replace(/\./g, '\\.')}$`, 'm').test(conf())),
        60_000
      ),
      `${label}: dnsmasq.conf`
    ).toBe(true);
    expect(uciGet(DUT, `${DNSMASQ}.noresolv`), `${label}: no-resolv`).toBe('1');
    const tag = `hil${label.replace(/\W/g, '').toLowerCase()}${Date.now()}`;
    for (let i = 0; i < 6; i++) lookup(`${tag}-${i}.example.com`);
    expect(await waitFor(() => forwardedTo(tag).length > 0, 30_000), `${label}: queries forwarded`).toBe(true);
    const to = forwardedTo(tag);
    console.log(`D2b ${label} forwarded to: ${to.join(', ')}`);
    for (const ip of to) expect(servers, `${label}: forwarded only to its servers`).toContain(ip);
    // The first question to a new server may time out.
    expect(await waitFor(() => lookup('openwrt.org') !== '', 20_000), `${label}: R2 still resolves`).toBe(true);
  };
  for (const [label, servers] of [
    ['Quad9 Security (9.9.9.9)', ['9.9.9.9', '149.112.112.112']],
    ['Google (8.8.8.8)', ['8.8.8.8', '8.8.4.4']],
    ['AdGuard DNS (94.140.14.14)', ['94.140.14.14', '94.140.15.15']]
  ] as const) {
    await main.getByRole('button', { name: label, exact: true }).click();
    await expect(main.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await check(label, [...servers]);
  }
  proof(rowId('D2b'), "Quad9, Google and AdGuard: questions go only to the chosen one's servers");
  // Custom: start from the AdGuard chips, drop them, type one server.
  await main.getByRole('button', { name: 'Custom', exact: true }).click();
  for (const ip of ['94.140.14.14', '94.140.15.15'])
    await main.getByRole('button', { name: `Remove ${ip}`, exact: true }).click();
  const box = main.getByRole('textbox', { name: 'Custom DNS forwarders' });
  await box.fill('9.9.9.10');
  await box.press('Enter');
  await expect(main.getByRole('button', { name: 'Custom', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await check('Custom', ['9.9.9.10']);
  proof(rowId('D2b'), 'Custom: questions go to the typed servers');
  proof(rowId('D2b'), 'names resolve with each choice');
  await main.getByRole('button', { name: 'Use ISP / Upstream DNS' }).click();
  await saveDns(page);
  expect(uciGet(DUT, `${DNSMASQ}.server`), 'no server left').toBe('');
  expect(await waitFor(() => lookup('openwrt.org') !== '', 30_000), 'names resolve with the provider').toBe(true);
  proof(rowId('D2b'), "back to the provider's DNS: no server left in the configuration");
});

test(`@mutate @d ${rowId('D3')} Local domain suffix "hil": names resolve as .hil and unknown .hil names are NOT sent upstream`, async ({
  page
}) => {
  test.setTimeout(420_000);
  await signIn(page, DUT);
  await openDns(page);
  await page.locator('.main').getByRole('textbox', { name: 'Local domain suffix' }).fill('hil');
  await page.locator('.main').getByRole('checkbox', { name: 'Log DNS queries' }).check({ force: true }); // to see where it goes
  await saveDns(page);
  expect(uciGet(DUT, `${DNSMASQ}.domain`)).toBe('hil');
  expect(await waitFor(() => /^domain=hil$/m.test(conf()), 60_000)).toBe(true);
  expect(uciGet(DUT, `${DNSMASQ}.local`), 'HW-14: local follows the suffix').toBe('/hil/');
  console.log(
    'D3 local option after the change:',
    uciGet(DUT, `${DNSMASQ}.local`),
    '| conf:',
    conf()
      .split('\n')
      .filter((l) => /^(local|domain)=/.test(l))
      .join(' ')
  );
  const hostName = sh(DUT, 'uci get system.@system[0].hostname');
  const probe = `nohost-${Date.now()}.hil`;
  lookup(probe);
  expect(
    await waitFor(() => sh(DUT, `logread | grep -c "query.*${probe}" || true`).trim() !== '0', 30_000),
    'the query reached dnsmasq (logged)'
  ).toBe(true);
  console.log('D3 log:', sh(DUT, `logread | grep "${probe}" || true`).trim());
  const leaked = sh(DUT, `logread | grep "${probe}" | grep -c "forwarded" || true`).trim();
  expect(leaked, 'a local-suffix name must be answered locally, not forwarded to the internet DNS').toBe('0');
  proof(rowId('D3'), 'an unknown name with that suffix is not asked outside');
  expect(await waitFor(() => lookup(`${hostName}.hil`).includes(DUT), 30_000), `${hostName}.hil`).toBe(true);
  proof(rowId('D3'), 'the names of the router use the new suffix');
  await openDns(page);
  await page
    .locator('.main')
    .getByRole('textbox', { name: 'Local domain suffix' })
    .fill(before.domain || 'lan');
  await saveDns(page);
  expect([uciGet(DUT, `${DNSMASQ}.domain`), uciGet(DUT, `${DNSMASQ}.local`)]).toEqual([
    before.domain || 'lan',
    before.local
  ]);
  expect(await waitFor(() => lookup(`${hostName}.${before.domain || 'lan'}`).includes(DUT), 30_000)).toBe(true);
  proof(rowId('D3'), 'the old suffix is back after changing it back');
});

test(`@mutate @d ${rowId('D4')} Rebind protection / private reverse lookups / authoritative toggles reach dnsmasq`, async ({
  page
}) => {
  test.setTimeout(420_000);
  await signIn(page, DUT);
  await openDns(page);
  const main = page.locator('.main');
  await main.getByRole('checkbox', { name: 'DNS rebind protection' }).uncheck({ force: true });
  await main.getByRole('checkbox', { name: 'Filter private reverse lookups' }).uncheck({ force: true });
  await main.getByRole('checkbox', { name: 'Authoritative DHCP server' }).uncheck({ force: true });
  await saveDns(page);
  expect([
    uciGet(DUT, `${DNSMASQ}.rebind_protection`),
    uciGet(DUT, `${DNSMASQ}.boguspriv`),
    uciGet(DUT, `${DNSMASQ}.authoritative`)
  ]).toEqual(['0', '0', '0']);
  expect(
    await waitFor(
      () => !/^stop-dns-rebind/m.test(conf()) && !/^bogus-priv/m.test(conf()) && !/^dhcp-authoritative/m.test(conf()),
      60_000
    ),
    'dnsmasq without them'
  ).toBe(true);
  expect(await waitFor(() => lookup('openwrt.org') !== '' && dnsmasqUp() === 'up', 20_000), 'DNS answers').toBe(true);
  await openDns(page);
  await main.getByRole('checkbox', { name: 'DNS rebind protection' }).check({ force: true });
  await main.getByRole('checkbox', { name: 'Filter private reverse lookups' }).check({ force: true });
  await main.getByRole('checkbox', { name: 'Authoritative DHCP server' }).check({ force: true });
  await saveDns(page);
  expect(
    await waitFor(
      () => /^stop-dns-rebind/m.test(conf()) && /^bogus-priv/m.test(conf()) && /^dhcp-authoritative/m.test(conf()),
      60_000
    ),
    'dnsmasq with them again'
  ).toBe(true);
  expect(await waitFor(() => lookup('openwrt.org') !== '' && dnsmasqUp() === 'up', 20_000), 'DNS answers').toBe(true);
  if (!ON_AP) expect(askDhcp()?.server, 'DHCP answers').toBe(DUT);
  proof(rowId('D4'), 'rebind protection off and on reaches dnsmasq');
  proof(rowId('D4'), 'private reverse lookups off and on reaches dnsmasq');
  proof(rowId('D4'), 'authoritative off and on reaches dnsmasq');
  proof(rowId('D4'), 'DNS and DHCP answer after each change');
});

test(`@mutate @d ${rowId('D5')} Local hostname + CNAME alias resolve from R2; removed -> no answer`, async ({
  page
}) => {
  test.setTimeout(420_000);
  await signIn(page, DUT);
  await openDns(page);
  const main = page.locator('.main .panel').filter({ has: page.getByRole('button', { name: 'Add hostname' }) });
  const domain = uciGet(DUT, `${DNSMASQ}.domain`) || 'lan';
  await main.getByRole('textbox', { name: 'Hostname' }).fill('hilnas');
  await main.getByRole('textbox', { name: 'IP address' }).fill('192.168.1.50');
  await main.getByRole('button', { name: 'Add hostname' }).click();
  await settle(page);
  const aliases = page.locator('.main .panel').filter({ has: page.getByRole('button', { name: 'Add alias' }) });
  await aliases.getByRole('textbox', { name: 'Alias name' }).fill('hilalias');
  await aliases.getByRole('textbox', { name: 'Points to hostname' }).fill('hilnas');
  await aliases.getByRole('button', { name: 'Add alias' }).click();
  await settle(page);
  expect(uciChanges(DUT)).toBe('');
  expect(await waitFor(() => lookup('hilnas') === '192.168.1.50', 60_000), 'hostname answers').toBe(true);
  proof(rowId('D5'), 'a host name answers another device');
  expect(await waitFor(() => lookup('hilalias').includes('192.168.1.50'), 60_000), 'alias answers via its target').toBe(
    true
  );
  proof(rowId('D5'), 'an alias answers with the address of its target');
  console.log('D5 with domain:', domain, 'hilnas.<domain> ->', lookup(`hilnas.${domain}`));
  for (const n of ['hilalias', 'hilnas']) {
    await page
      .locator('.main')
      .getByRole('button', { name: `Remove ${n}` })
      .click();
    await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /^(Remove|Delete)/ }), 3000);
    await settle(page);
  }
  expect(uciChanges(DUT)).toBe('');
  expect(sh(DUT, 'uci show dhcp | grep -cE "hilnas|hilalias" || true').trim()).toBe('0');
  expect(await waitFor(() => lookup('hilnas') === '' && lookup('hilalias') === '', 60_000), 'gone after removal').toBe(
    true
  );
  proof(rowId('D5'), 'removed: neither answers');
});

test(`@mutate @d ${rowId('D-RESTORE')} DNS settings back to the start (Use ISP / Upstream DNS, suffix, logging off)`, async ({
  page
}) => {
  test.setTimeout(300_000);
  await signIn(page, DUT);
  await openDns(page);
  const main = page.locator('.main');
  if (!before.server) await main.getByRole('button', { name: 'Use ISP / Upstream DNS' }).click();
  await main.getByRole('textbox', { name: 'Local domain suffix' }).fill(before.domain || 'lan');
  const log = main.getByRole('checkbox', { name: 'Log DNS queries' });
  if (before.logqueries === '1') await log.check({ force: true });
  else await log.uncheck({ force: true });
  await saveDns(page);
  expect(uciGet(DUT, `${DNSMASQ}.server`)).toBe(before.server);
  expect(uciGet(DUT, `${DNSMASQ}.domain`)).toBe(before.domain || 'lan');
  expect(uciGet(DUT, `${DNSMASQ}.local`), 'local back to the domain').toBe(before.local);
  expect(uciGet(DUT, `${DNSMASQ}.noresolv`) || '0', 'ISP DNS: provider resolvers used again').toBe('0');
  expect(lookup('openwrt.org')).not.toBe('');
  if (ON_AP) {
    proof('D-RESTORE-MON', 'names resolve');
    expect(uciEquivalent(dhcp0, sh(DUT, 'uci export dhcp')), 'dhcp as before the DNS rows').toBe(true);
    proof('D-RESTORE-MON', 'dhcp is as before the DNS rows');
    await page.reload();
    await openDns(page);
    await expect(main.getByRole('textbox', { name: 'Local domain suffix' })).toHaveValue(before.domain || 'lan');
    if (before.logqueries !== '1') await expect(log).not.toBeChecked();
    proof('D-RESTORE-MON', 'the page is back at its first state');
  }
});
