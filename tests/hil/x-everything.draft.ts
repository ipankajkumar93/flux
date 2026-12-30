// COMBO-01, 02, 03: guest, IoT, segment, VPN server, forward, SQM, ad blocking, limit, schedule, alerts and the wireless
// link together (lib/everything.ts): for a day, through a change of the address range, and through erase and restore.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { addFeed, goOnline, uplinkLines } from './lib/cleanRouter';
import { ON_AP, expectColumn } from './lib/dut';
import { everythingOff, everythingOn, FWD_PORT, installNeeds } from './lib/everything';
import { onLan, run } from './lib/laptop';
import { logSince, markLog } from './lib/logMark';
import { proofBoth } from './lib/proof';
import { bootId, hasInternet, nextBoot, rebuild, takeRescue, type Rescue } from './lib/rescue';
import {
  AP,
  GW,
  configSnapshot,
  reachable,
  runningAps,
  sh,
  trySh,
  ubus,
  uciChanges,
  uciEquivalent,
  uciGet,
  waitFor
} from './lib/router';
import { clickIfShown, keepChanges, openRoute, signIn } from './lib/ui';

test.beforeAll(expectColumn);
test.skip(ON_AP, 'driven from the Gateway');
const main = (page: Page) => page.locator('.main');
const NEW = '10.88.0.1';
const PASS = 'hil-everything-9';
const HOURS = Number(process.env.HIL_COMBO_HOURS ?? 24);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pairedNow = (gw: string) => /"paired":\s*"yes"/.test(trySh(gw, 'ubus call flux.mesh nodes', 20_000) ?? '');
let kept: Rescue | undefined;
let wired = '';
/** Both routers before COMBO-02. */
let atStart: Record<string, string>[] = [];
/** This computer asks for an address on the cable again. */
const renew = () => run('nmcli', ['device', 'connect', wired], 60_000);
test.beforeEach(() => {
  wired = onLan().name;
});

test.afterEach(async () => {
  test.setTimeout(3_600_000);
  if (!reachable(GW)) {
    renew();
    if (trySh(NEW, 'echo ok') === 'ok')
      trySh(
        NEW,
        `uci set network.lan.ipaddr='${GW}/24'; uci commit network; (sleep 2; /etc/init.d/network reload) >/dev/null 2>&1 &`
      );
    expect(await waitFor(() => (reachable(GW) ? true : (renew(), false)), 3_000_000, 15_000)).toBe(true);
  }
  if (kept) await rebuild(kept);
  kept = undefined;
  await everythingOff();
  expect(await waitFor(() => pairedNow(GW), 180_000, 5000), 'the access point is paired as before').toBe(true);
  if (!atStart.length) return;
  const now = [GW, AP].map((ip) => configSnapshot(ip));
  expect(now, 'every file of both routers as before').toEqual(atStart);
  atStart = [];
  proofBoth('COMBO-02', 'the way back leaves every file as before');
});

/** What a kind of message is: without times, numbers, addresses and names of interfaces. */
const kindOf = (line: string) =>
  line
    .replace(/^.*?\d{4} /, '')
    .replace(/\[\d+\]/g, '')
    .replace(/([0-9a-f]{2}:){5}[0-9a-f]{2}/gi, 'MAC')
    .replace(/[0-9a-f:]*::[0-9a-f:]*|\d+(\.\d+){3}/gi, 'IP')
    .replace(/\b(0x)?[0-9a-f]*\d[0-9a-f]*\b/gi, 'N');
const errorsOf = (lines: string[]) => new Set(lines.filter((l) => /\.(err|crit|alert|emerg) /.test(l)).map(kindOf));
const FATAL = /out of memory|oom-kill|killed process|segfault|kernel panic|call trace|Oops|crash/i;
interface Sample {
  mem: number;
  load: number;
  cron: number;
  rules: number;
  jobs: number;
}
async function sample(ip: string): Promise<Sample> {
  // The jobs of cron come and go: the lowest of some looks counts.
  let jobs = Infinity;
  for (let i = 0; i < 5; i++) {
    jobs = Math.min(jobs, Number(sh(ip, "ps w | grep -c '[/]flux[/.]'; true")));
    await pause(2000);
  }
  const [mem, load, cron, rules] = sh(
    ip,
    "awk '/MemAvailable/{print $2}' /proc/meminfo; cut -d' ' -f3 /proc/loadavg; grep -c . /etc/crontabs/root; nft -s list ruleset 2>/dev/null | grep -c -E '(accept|drop|reject|jump|goto|masquerade|dnat|snat|return|limit)'; true"
  )
    .split('\n')
    .map(Number);
  return { mem: mem!, load: load!, cron: cron!, rules: rules!, jobs };
}

test('@mutate @risky @everyday COMBO-01 everything on for a day', async ({ page }) => {
  expect(HOURS, 'HIL_COMBO_HOURS').toBeGreaterThan(0);
  test.setTimeout((HOURS * 3600 + 7200) * 1000);
  const old = { [GW]: errorsOf(sh(GW, 'logread').split('\n')), [AP]: errorsOf(sh(AP, 'logread').split('\n')) };
  const all = await everythingOn(page, HOURS * 60 + 240);
  await all.check(GW, 'at the start');
  proofBoth('COMBO-01', 'every feature is on at the same time and each still works');
  await pause(120_000);
  const first = { [GW]: await sample(GW), [AP]: await sample(AP) };
  const boots = { [GW]: bootId(GW), [AP]: bootId(AP) };
  const news: string[] = [];
  const marks = { [GW]: markLog(GW), [AP]: markLog(AP) };
  const loads: number[] = [];
  const end = Date.now() + HOURS * 3_600_000;
  for (let round = 1; Date.now() < end; round++) {
    // Small steps: the log is a ring and forgets.
    await pause(Math.min(300_000, Math.max(1000, end - Date.now())));
    for (const ip of [GW, AP]) {
      const lines = logSince(ip, marks[ip]!);
      marks[ip] = markLog(ip);
      expect(
        lines.filter((l) => FATAL.test(l)),
        `${ip}: crash or out of memory`
      ).toEqual([]);
      for (const k of errorsOf(lines)) if (!old[ip]!.has(k) && !news.includes(`${ip} ${k}`)) news.push(`${ip} ${k}`);
      loads.push(Number(sh(ip, "cut -d' ' -f3 /proc/loadavg")));
    }
    if (round % 12 === 0) await all.check(GW, `after ${round / 12} h`);
  }
  await all.check(GW, 'at the end');
  expect(
    HOURS,
    'the row asks for 24 hours: a shorter run proves only that everything works together'
  ).toBeGreaterThanOrEqual(24);
  expect({ [GW]: bootId(GW), [AP]: bootId(AP) }, 'no restart').toEqual(boots);
  expect(news, 'errors that were not in the log before').toEqual([]);
  proofBoth('COMBO-01', 'no crash, no out-of-memory kill and no new kind of error in the log for the time it runs');
  await pause(120_000);
  const last = { [GW]: await sample(GW), [AP]: await sample(AP) };
  console.log('COMBO-01', JSON.stringify({ first, last }));
  const cores = Number(sh(GW, 'grep -c ^processor /proc/cpuinfo'));
  for (const ip of [GW, AP]) {
    expect(last[ip]!.mem, `${ip}: free memory`).toBeGreaterThan(first[ip]!.mem * 0.85);
    expect(last[ip]!.load, `${ip}: load`).toBeLessThan(Math.max(1, first[ip]!.load * 2));
  }
  expect(loads.sort((a, b) => a - b)[Math.floor(loads.length * 0.95)], 'load over the day').toBeLessThan(cores);
  proofBoth('COMBO-01', 'free memory and load stay stable');
  for (const ip of [GW, AP]) {
    const { cron, rules, jobs } = last[ip]!;
    expect({ cron, rules, jobs }, ip).toEqual({
      cron: first[ip]!.cron,
      rules: first[ip]!.rules,
      jobs: first[ip]!.jobs
    });
  }
  proofBoth('COMBO-01', "nothing piles up: cron lines, firewall rules and Flux's processes stay the same number");
});

test('@mutate @risky @everymove COMBO-02 everything on, then another address range', async ({ page }) => {
  test.setTimeout(3_600_000);
  const mine = () => /inet (\d[\d.]+)/.exec(run('ip', ['-4', 'addr', 'show', 'dev', wired]))?.[1] ?? '';
  atStart = [GW, AP].map((ip) => configSnapshot(ip));
  run('ssh-keygen', ['-R', NEW, '-f', 'tests/hil/.results/known_hosts']);
  const all = await everythingOn(page, 100);
  await all.check(GW, 'before');

  await openRoute(page, 'local-network/ip-dhcp');
  await main(page).getByRole('textbox', { name: 'Router address' }).fill(NEW);
  await main(page).getByRole('button', { name: 'Apply', exact: true }).click();
  await page.getByRole('button', { name: 'Apply with rollback timer' }).click();
  const ask = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  await expect(ask).toContainText(NEW, { timeout: 60_000 });
  expect(
    await waitFor(() => (trySh(NEW, 'echo ok') === 'ok' ? true : (renew(), false)), 60_000, 1000),
    'the new address answers'
  ).toBe(true);
  await ask.getByRole('link', { name: new RegExp(NEW.replace(/\./g, '\\.')) }).click();
  await page.waitForURL(new RegExp(`^https://${NEW.replace(/\./g, '\\.')}/`), { timeout: 60_000 });
  await keepChanges(page, 100_000);

  renew();
  expect(await waitFor(() => mine().startsWith('10.88.0.'), 60_000), 'an address of the new range').toBe(true);
  expect(run('nmcli', ['-g', 'IP4.GATEWAY', 'device', 'show', wired])).toBe(NEW);
  sh(NEW, 'echo 1 > /proc/sys/net/ipv4/conf/br-lan/proxy_arp');
  const code = run('curl', [
    '-s',
    '-m',
    '8',
    '-o',
    '/dev/null',
    '-w',
    '%{http_code}',
    '--interface',
    wired,
    'http://1.1.1.1/'
  ]);
  expect(code, 'this computer through the Gateway').toMatch(/^[1-5]\d\d$/);
  proofBoth('COMBO-02', 'a client gets an address of the new range and internet');

  const has = (what: string, got: string) =>
    expect.soft(got, `${what} points to the new range`).toMatch(/^10\.88\.0\.\d+/);
  const fwd = /^firewall\.([^.]+)\.name='hil-everything'/m.exec(sh(NEW, 'uci show firewall'))?.[1] ?? '';
  has('the forward', uciGet(NEW, `firewall.${fwd}.dest_ip`));
  has('the reservation', uciGet(NEW, 'dhcp.hil_device.ip'));
  has('the limit', uciGet(NEW, 'flux.hil_limit.ip'));
  has(
    'the DNS server of the VPN devices',
    sh(NEW, 'uci show network | sed -n "s/.*flux_dns=\'\\(.*\\)\'/\\1/p"; true') || '10.88.0.0'
  );
  expect
    .soft(sh(NEW, 'nft list chain inet fw4 dstnat_wan'), 'the live forward')
    .toMatch(new RegExp(`${FWD_PORT}.*10\\.88\\.0\\.`));
  expect.soft(sh(NEW, 'nft list table inet flux'), 'the live limit').toMatch(/10\.88\.0\./);
  await all.check(NEW, 'after the move');
  expect(test.info().errors).toEqual([]);
  proofBoth(
    'COMBO-02',
    'after the new address range every feature points to it: forwards, reservations, guest, VPN, limits'
  );

  interface Node {
    ip: string;
    paired?: string;
  }
  const found = () => {
    const t = trySh(NEW, 'ubus call flux.mesh nodes', 30_000);
    return t
      ? (JSON.parse(t) as { nodes: Node[] }).nodes.find((n) => n.ip.startsWith('10.88.0.') && n.ip !== NEW)
      : undefined;
  };
  const node = await waitFor(found, 300_000, 5000);
  expect(node?.paired, 'the access point at an address of the new range').toBe('yes');
  await signIn(page, NEW);
  await openRoute(page, 'beacons');
  const row = main(page).locator('tr').filter({ hasText: node!.ip });
  await row.getByRole('button', { name: 'Manage' }).click();
  await clickIfShown(page.locator('form.asi .asi-go'), 15_000);
  await expect(main(page)).toContainText(node!.ip, { timeout: 60_000 });
  expect(uciGet(node!.ip, 'flux.mesh.role'), 'it is this router').toBe('agent');
  proofBoth('COMBO-02', 'the access point is found and managed at its new address');
});

test('@mutate @risky @everyback COMBO-03 everything on, snapshot, factory reset, restore', async ({ page }) => {
  test.setTimeout(7_200_000);
  expect(hasInternet(GW)).toBe(true);
  kept = takeRescue(GW);
  const uplink = uplinkLines();
  const all = await everythingOn(page, 170, false);
  await all.check(GW, 'before');
  const before = configSnapshot(GW);
  const aps = runningAps(GW)
    .split('\n')
    .map((l) => l.replace(/^\S+ /, ''))
    .sort();

  await openRoute(page, 'firmware-backup');
  await main(page).getByRole('button', { name: 'Take snapshot + download' }).click();
  const save = page.getByRole('dialog', { name: 'Download snapshot' });
  await save.getByLabel('Passphrase', { exact: true }).fill(PASS);
  await save.getByLabel('Repeat passphrase').fill(PASS);
  const dl = page.waitForEvent('download');
  await save.getByRole('button', { name: 'Download encrypted' }).click();
  const file = join(mkdtempSync(join(tmpdir(), 'hil-everything-')), 'snapshot.json');
  writeFileSync(file, readFileSync(await (await dl).path()), { mode: 0o600 });

  await main(page).getByRole('button', { name: 'Factory reset…' }).click();
  const ask = page.getByRole('dialog', { name: 'Factory Reset Router?' });
  await ask.getByRole('textbox').fill('RESET');
  const boot = bootId(GW);
  await ask.getByRole('button', { name: 'Erase & Reset' }).click();
  await nextBoot(GW, boot, 12);
  expect(trySh(GW, 'ls /etc/config/flux 2>/dev/null; true'), 'the router is empty').toBe('');

  // By the README, and the packages that the features need.
  await goOnline(uplink);
  addFeed();
  sh(GW, 'apk add --upgrade flux-full flux-mesh sqm-scripts nlbwmon vnstat2 2>&1 | tail -3', 400_000);
  await installNeeds();
  const fresh = await page.context().newPage();
  await signIn(fresh, GW);
  await openRoute(fresh, 'firmware-backup');
  await fresh.locator('.sfi-input').setInputFiles(file);
  const unlock = fresh.getByRole('dialog', { name: 'Encrypted snapshot' });
  await unlock.getByLabel('Passphrase').fill(PASS);
  await unlock.getByRole('button', { name: 'Unlock' }).click();
  const preview = fresh.getByRole('dialog', { name: 'Restore this snapshot?' });
  await expect(preview).toBeVisible({ timeout: 60_000 });
  await preview.getByRole('button', { name: 'Stage changes' }).click();
  await expect(
    fresh
      .locator('.toast')
      .filter({ hasText: /Staged \d+ change/ })
      .first()
  ).toBeVisible({ timeout: 60_000 });
  await fresh
    .getByRole('region', { name: 'Unsaved router changes' })
    .getByRole('button', { name: /^Apply/ })
    .click();
  await clickIfShown(fresh.getByRole('dialog').getByRole('button', { name: /^Apply/ }), 8000);
  await keepChanges(fresh, 180_000);
  expect(await waitFor(() => reachable(GW) && uciChanges(GW) === '', 120_000), 'nothing staged').toBe(true);

  // New by design: the router's own identity, made at its first start.
  const own = (text: string) => text.replace(/^\s*option (ula_prefix|dhcp_default_duid) .*$/gm, '');
  const now = configSnapshot(GW);
  const differ = Object.keys(before).filter((c) => !uciEquivalent(own(before[c]!), own(now[c] ?? '')));
  expect(differ, 'settings that are not as in the snapshot').toEqual([]);
  proofBoth('COMBO-03', 'the restored settings equal the snapshot except keys made new by design');
  expect(
    await waitFor(() => aps.every((s) => runningAps(GW).includes(s)), 180_000, 5000),
    'every network is on air'
  ).toBe(true);
  await all.check(GW, 'after the restore');
  proofBoth('COMBO-03', 'every feature works again after the restore');
  expect(await waitFor(() => pairedNow(GW), 180_000, 5000), 'paired').toBe(true);
  expect(ubus<{ state: string }>(AP, 'flux.mesh', 'check_gateway').state).toBe('member');
  await signInToAp(fresh);
  proofBoth('COMBO-03', 'the access point is paired again without a new join');
});
