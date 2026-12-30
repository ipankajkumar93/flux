// A8 Diagnostics on the Gateway (R1), read-only: each tool's output is checked against the same
// command run on the router over ssh (the screen runs it via rpcd file.exec), and unsafe input is refused
// before anything runs. Nothing is written: `uci changes` stays empty.
// HIL_COLUMN=adopted|monitored re-runs these rows on R2 (tests/hil/lib/dut.ts); unset = the Gateway, as before.
import { test, expect, type Page } from '@playwright/test';
import { changedConfigs, configSnapshot, sh, uciChanges } from './lib/router';
import { signIn, openRoute } from './lib/ui';
import { DUT, PEER, ON_AP, rowId, expectColumn, uplinkOf } from './lib/dut';
import { proof } from './lib/proof';

let cfg: Record<string, string> = {};
test.beforeAll(() => {
  expectColumn();
  cfg = configSnapshot(DUT);
});

test.describe.configure({ mode: 'serial' });
const main = (page: Page) => page.locator('.main');

async function runTool(page: Page, tab: string, target: string, cta: RegExp): Promise<{ out: string; chip: string }> {
  await main(page).getByRole('tab', { name: tab }).click();
  const field = main(page).locator('input.mono').first();
  await field.fill(target);
  await main(page).getByRole('button', { name: cta }).click();
  const out = main(page).locator('pre.diag-out');
  await expect(main(page).getByRole('button', { name: cta })).toBeEnabled({ timeout: 90_000 });
  const chip = (
    await main(page)
      .locator('.statechip')
      .filter({ hasText: /Success|Exit/ })
      .first()
      .innerText()
      .catch(() => '')
  ).trim();
  return { out: await out.innerText(), chip };
}

test(`@a8 ${rowId('A8')} Diagnostics: ping / traceroute / DNS lookup match the router CLI; unsafe input refused; writes nothing`, async ({
  page
}) => {
  test.setTimeout(400_000);
  await signIn(page, DUT);
  await openRoute(page, 'diagnostics');

  // Ping the other router on the LAN: 4 sent, 4 back, like the CLI.
  const ping = await runTool(page, 'Ping', PEER, /^Run Ping$/);
  const cliPing = sh(DUT, `ping -c 4 -w 6 ${PEER} 2>&1 | tail -2`);
  console.log(
    `A8 ping UI: ${ping.chip} | ${ping.out.split('\n').slice(-2).join(' / ')}\nA8 ping CLI: ${cliPing.replace(/\n/g, ' / ')}`
  );
  expect(ping.chip).toBe('Success');
  expect(ping.out).toMatch(/4 packets transmitted, 4 packets received/);
  expect(cliPing).toMatch(/4 packets transmitted, 4 packets received/);
  proof(rowId('A8'), "ping: the page shows the router's own result");

  // Traceroute to 1.1.1.1: the first hop is the uplink's gateway, as the CLI says.
  const tr = await runTool(page, 'Traceroute', '1.1.1.1', /^Run Traceroute$/);
  const hop1 = (s: string) => s.match(/^\s*1\s+(\S+)/m)?.[1] ?? '';
  const cliTr = sh(DUT, 'traceroute -m 3 -w 2 1.1.1.1 2>&1', 60_000);
  // First hop = the uplink's gateway: the Wi-Fi uplink's on R1, the Gateway itself on a wired AP.
  const wwanGw = uplinkOf(DUT).nexthop;
  expect(wwanGw, 'default route found').not.toBe('');
  console.log(`A8 traceroute hop 1 UI=${hop1(tr.out)} CLI=${hop1(cliTr)} wwan gateway=${wwanGw}`);
  expect(hop1(tr.out)).toBe(hop1(cliTr));
  expect(tr.out).toContain(wwanGw);
  proof(rowId('A8'), "traceroute: the first hop is the router's gateway");

  // DNS lookup: same addresses as nslookup on the router.
  const ns = await runTool(page, 'DNS Lookup', 'openwrt.org', /^Run DNS Lookup$/);
  // BusyBox prints one "Name:" block per record type (A, AAAA), in either order: every answer after the first.
  const addrs = (s: string) =>
    [...s.slice(Math.max(0, s.indexOf('Name:'))).matchAll(/Address(?: \d+)?:\s*([0-9a-f.:]+)/g)]
      .map((m) => m[1]!)
      .sort();
  const cliNs = sh(DUT, 'nslookup openwrt.org 2>&1');
  console.log(`A8 nslookup UI=${addrs(ns.out).join(',')} CLI=${addrs(cliNs).join(',')}`);
  expect(ns.chip).toBe('Success');
  expect(addrs(ns.out).length).toBeGreaterThan(0);
  expect(
    addrs(ns.out).filter((a) => a.includes('.')),
    'same IPv4 answers'
  ).toEqual(addrs(cliNs).filter((a) => a.includes('.')));
  proof(rowId('A8'), 'DNS lookup: the answers are those of the router');

  // Unsafe input: refused with the reason, nothing runs (the output stays the last one).
  await main(page).getByRole('tab', { name: 'Ping' }).click();
  await main(page).locator('input.mono').first().fill('1.1.1.1;id');
  await main(page)
    .getByRole('button', { name: /^Run Ping$/ })
    .click();
  await expect(page.locator('.toast').filter({ hasText: 'Enter a valid hostname or IP address' }).first()).toBeVisible({
    timeout: 10_000
  });
  await expect(main(page), 'nothing ran').not.toContainText('uid=');
  proof(rowId('A8'), 'unsafe input is refused and nothing runs');

  expect(uciChanges(DUT), 'read-only').toBe('');
  expect(changedConfigs(cfg, configSnapshot(DUT)), 'configuration unchanged').toEqual([]);
  proof(rowId('A8'), 'nothing is written');
});

// A8b: Connection check agrees with the router (online, private uplink address → "another router in
// front"), and each preset chip fills its tool's target and runs on the router like the CLI.
test(`@a8b ${rowId('A8b')} Diagnostics: Connection check verdict + double-NAT note match the router; preset chips run`, async ({
  page
}) => {
  test.setTimeout(400_000);
  const wwanIp = uplinkOf(DUT).address;
  const online = /[1-9] packets received/.test(sh(DUT, 'ping -c2 -W3 1.1.1.1 2>&1; true', 20_000));
  expect(online, 'R1 online').toBe(true);
  await signIn(page, DUT);
  await openRoute(page, 'diagnostics');
  await main(page).getByRole('tab', { name: 'Connection check' }).click();
  await main(page).getByRole('button', { name: 'Check my connection', exact: true }).click();
  const result = main(page).locator('.cc-result');
  await expect(result).toContainText('Your internet connection works.', { timeout: 120_000 });
  await expect(result).toHaveAttribute('aria-busy', 'false');
  const priv = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(wwanIp);
  console.log(`A8b uplink ${wwanIp} private=${priv}`);
  // An access point (uplink = lan) gets no NAT note: it does no NAT (connectionCheck natNotice).
  if (!ON_AP) expect(priv, 'the uplink of the lab has a private address').toBe(true);
  if (!ON_AP)
    await expect(result, 'double NAT explained (uplink address is private)').toContainText(
      'Another router in front of this one'
    );
  if (ON_AP)
    await expect(result, 'no NAT note on an access point').not.toContainText('Another router in front of this one');
  if (ON_AP) proof(rowId('A8b'), 'no double NAT note: an access point does no NAT');
  else proof(rowId('A8b'), 'double NAT is named when the uplink has a private address');
  await expect(main(page).getByRole('button', { name: 'Check again', exact: true })).toBeVisible();
  proof(rowId('A8b'), 'the verdict fits what the router can really reach');

  const presets: [string, string, RegExp][] = [
    ['DNS Lookup', 'dns.google', /^Run DNS Lookup$/],
    ['DNS Lookup', 'one.one.one.one', /^Run DNS Lookup$/],
    ['Ping', 'openwrt.org', /^Run Ping$/],
    ['Ping', '1.1.1.1', /^Run Ping$/],
    ['Traceroute', '1.1.1.1', /^Run Traceroute$/]
  ];
  for (const [tab, p, cta] of presets) {
    await main(page).getByRole('tab', { name: tab }).click();
    await main(page).getByRole('button', { name: p, exact: true }).click();
    await expect(main(page).locator('input.mono').first(), `${tab}: chip ${p} fills the target`).toHaveValue(p);
    await main(page).getByRole('button', { name: cta }).click();
    await expect(main(page).getByRole('button', { name: cta })).toBeEnabled({ timeout: 90_000 });
    const out = await main(page).locator('pre.diag-out').innerText();
    if (tab === 'DNS Lookup') {
      const want = p === 'dns.google' ? /8\.8\.8\.8|8\.8\.4\.4/ : /1\.1\.1\.1|1\.0\.0\.1/;
      expect(out, `${p} resolves on the router`).toMatch(want);
      expect(sh(DUT, `nslookup ${p} 2>&1`), `${p} CLI`).toMatch(want);
    } else if (tab === 'Ping') {
      expect(out, `ping ${p}`).toMatch(/packets transmitted, [1-9] packets received/);
    } else {
      expect(out, 'traceroute reaches 1.1.1.1').toMatch(/^\s*\d+\s+.*1\.1\.1\.1/m);
    }
  }
  proof(rowId('A8b'), 'each preset chip fills the target and runs on the router');
  expect(uciChanges(DUT), 'read-only').toBe('');
  expect(changedConfigs(cfg, configSnapshot(DUT)), 'configuration unchanged').toEqual([]);
  proof(rowId('A8b'), 'nothing is written');
});
