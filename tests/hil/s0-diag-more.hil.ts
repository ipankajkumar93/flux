// Diagnostics with odd input (DIAG-01) and with targets that do not answer (DIAG-02), read-only, on R1 or R2
// (HIL_COLUMN). What the page sends to the router is read from its own requests.
import { expect, test, type Page } from '@playwright/test';
import { changeReply } from './lib/changeReply';
import { DUT, ON_AP, expectColumn } from './lib/dut';
import { proof } from './lib/proof';
import { changedConfigs, configSnapshot, sh, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const TOOLS = [
  { tab: 'ping', cta: 'Run Ping', cmd: 'ping' },
  { tab: 'traceroute', cta: 'Run Traceroute', cmd: 'traceroute' },
  { tab: 'dns-lookup', cta: 'Run DNS Lookup', cmd: 'nslookup' }
] as const;
type Tool = (typeof TOOLS)[number];
const run = (page: Page, t: Tool) => main(page).getByRole('button', { name: t.cta, exact: true });
const chip = (page: Page) =>
  main(page)
    .locator('.statechip')
    .filter({ hasText: /^(Success|Exit)/ });
const output = (page: Page) => main(page).locator('pre.diag-out');
const running = (cmd: string) => (trySh(DUT, `pidof ${cmd}`) ?? '').trim();

let before: Record<string, string> = {};
test.beforeAll(() => {
  expectColumn();
  for (const t of TOOLS) expect(running(t.cmd), `no ${t.cmd} runs at the start`).toBe('');
  before = configSnapshot(DUT);
});
test.afterEach(() => {
  expect(uciChanges(DUT), 'nothing staged').toBe('');
  expect(changedConfigs(before, configSnapshot(DUT)), 'configuration unchanged').toEqual([]);
});

interface Exec {
  command: string;
  params?: string[];
}
/** Every command the page asks the router to run. */
function commands(page: Page): Exec[] {
  const seen: Exec[] = [];
  page.on('request', (r) => {
    if (!r.url().endsWith('/ubus') || r.method() !== 'POST') return;
    const body = r.postDataJSON() as { params?: unknown[] } | { params?: unknown[] }[] | null;
    for (const c of Array.isArray(body) ? body : [body])
      if (c?.params?.[1] === 'file' && c.params[2] === 'exec' && (c.params[3] as Exec)?.command === '/usr/libexec/flux/run')
        seen.push(c.params[3] as Exec);
  });
  return seen;
}
async function ask(page: Page, t: Tool, target: string, ms = 60_000): Promise<{ chip: string; out: string }> {
  await openRoute(page, `diagnostics/${t.tab}`);
  await main(page).locator('input.mono:visible').fill(target);
  await run(page, t).click();
  await expect(run(page, t)).toBeEnabled({ timeout: ms });
  await expect(chip(page)).toBeVisible();
  return { chip: await chip(page).innerText(), out: await output(page).innerText() };
}

test('@diagmore DIAG-01 Addresses, names and hostile text in every tool', async ({ page }) => {
  test.setTimeout(400_000);
  await signIn(page, DUT);
  const sent = commands(page);

  for (const t of TOOLS) {
    const r = await ask(page, t, '::1');
    // The router's own tool decides what comes out (a lookup of ::1 may have no answer); the page must say the same.
    const code = Number(
      sh(DUT, `/usr/libexec/flux/run ${sent.at(-1)!.params!.join(' ')} >/dev/null 2>&1; echo $?`, 60_000)
    );
    expect(r.chip, `${t.cmd} ::1`).toBe(code === 0 ? 'Success' : `Exit ${code}`);
    expect(r.out).not.toMatch(/does not allow|not found/i);
    expect(r.out).toMatch(/::1|1\.0\.0\.0\..*ip6\.arpa/);
  }
  proof('DIAG-01', 'an IPv6 address: ping, traceroute and DNS lookup take it');

  for (const t of TOOLS) {
    const r = await ask(page, t, 'one.one.one.one');
    expect(r.chip, `${t.cmd} by name`).toBe('Success');
    expect(r.out).toMatch(/1\.1\.1\.1|1\.0\.0\.1|2606:4700/);
  }
  proof('DIAG-01', 'a name: each tool takes it');
  for (const c of sent.filter((x) => TOOLS.some((t) => x.params?.[0] === t.cmd))) {
    expect(c.command).toBe('/usr/libexec/flux/run');
    expect(['::1', 'one.one.one.one'], 'the target is one argument of its own').toContain(c.params!.at(-1));
  }
  expect(
    sent.filter((c) => /sh$/.test(c.command)),
    'no shell'
  ).toEqual([]);
  proof('DIAG-01', 'the router is given a list of arguments, never a shell line');

  const mark = '/tmp/hil-diag-mark';
  sh(DUT, `rm -f ${mark}`);
  const refused = async (t: Tool, text: string) => {
    await openRoute(page, `diagnostics/${t.tab}`);
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 });
    await main(page).locator('input.mono:visible').fill(text);
    const n = sent.length;
    await run(page, t).click();
    await expect(
      page.locator('.toast').filter({ hasText: 'Enter a valid hostname or IP address' }).first()
    ).toBeVisible();
    expect(sent.length, `${t.cmd} "${text}": nothing was sent`).toBe(n);
  };
  for (const t of TOOLS) await refused(t, 'https://openwrt.org/');
  proof('DIAG-01', 'a web address with https:// is refused with a message');
  for (const text of [
    `1.1.1.1; touch ${mark}`,
    '; reboot',
    `$(touch ${mark})`,
    `\`touch ${mark}\``,
    `1.1.1.1 | touch ${mark}`,
    '-f'
  ])
    await refused(TOOLS[0], text);
  await refused(TOOLS[1], `$(touch ${mark})`);
  await refused(TOOLS[2], `$(touch ${mark})`);
  expect(trySh(DUT, `test -e ${mark} && echo there`), 'nothing ran on the router').toBeNull();
  proof('DIAG-01', '; reboot, $(id), backticks, | and a leading dash are refused, nothing runs');

  for (const t of TOOLS) {
    await openRoute(page, `diagnostics/${t.tab}`);
    await main(page).locator('input.mono:visible').fill('');
    await expect(run(page, t)).toBeDisabled();
    await main(page).locator('input.mono:visible').press('Enter');
    await expect(output(page), 'no result appears').toHaveCount(0);
  }
  proof('DIAG-01', 'empty: the button does nothing');
});

test('@diagmore DIAG-02 A target that does not answer, a name that does not exist, a missing tool', async ({
  page
}) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(300_000);
  await signIn(page, DUT);
  const [ping, , lookup] = TOOLS;
  const t0 = Date.now();
  const p = await ask(page, ping, '192.0.2.1', 25_000);
  expect(Date.now() - t0, 'ended by itself').toBeLessThan(20_000);
  expect(p.chip).toMatch(/^Exit [1-9]/);
  expect(p.out).toMatch(/ 0 packets received, 100% packet loss/);
  proof('DIAG-02', '192.0.2.1: ping ends by itself and says that nothing answers');

  const n = await ask(page, lookup, 'no-such-name.invalid');
  expect(n.chip).toMatch(/^Exit [1-9]/);
  expect(n.out).toMatch(/NXDOMAIN|can't find|No answer/i);
  proof('DIAG-02', 'a name that does not exist: DNS lookup says so');

  await run(page, lookup).waitFor();
  await openRoute(page, 'diagnostics/ping');
  await main(page).locator('input.mono:visible').fill('192.0.2.1');
  await run(page, ping).click();
  expect(await waitFor(() => running('ping') !== '', 5000, 300), 'the ping runs').toBe(true);
  await page.close();
  expect(await waitFor(() => running('ping') === '', 15_000), 'no ping left after the page was closed').toBe(true);
  for (const t of TOOLS) expect(running(t.cmd), `${t.cmd} left`).toBe('');
  proof('DIAG-02', 'no process is left after it, also when the page was closed');
});

test('@diagmore DIAG-02 Traceroute to a target that does not answer ends with the hops it found', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(300_000);
  await signIn(page, DUT);
  const r = await ask(page, TOOLS[1], '192.0.2.1', 150_000);
  expect(r.out, 'the first hop is shown').toMatch(/^\s*1\s+\S+/m);
  expect(r.out).not.toContain('Could not run');
  expect(await waitFor(() => running('traceroute') === '', 10_000), 'no traceroute left').toBe(true);
  proof('DIAG-02', 'traceroute to it ends by itself with a result');
});

test('@diagmore DIAG-02 A missing tool is named', async ({ page }) => {
  test.skip(ON_AP, 'Gateway row');
  test.setTimeout(120_000);
  await signIn(page, DUT);
  // The tools are part of BusyBox and cannot be taken away for a test. The answer is what lib flux/run gives without one.
  const changed = await changeReply(page, 'file', 'exec', (args, data) =>
    (args.params as string[] | undefined)?.[0] === 'traceroute'
      ? { code: 127, stdout: '', stderr: 'traceroute: not found\n' }
      : data
  );
  const r = await ask(page, TOOLS[1], '1.1.1.1');
  expect(changed(), 'the answer was changed').toBeGreaterThan(0);
  expect(r.chip).toBe('Exit 127');
  expect(r.out).toContain('traceroute: not found');
  proof('DIAG-02', 'a tool that is missing: the page says which one');
});
