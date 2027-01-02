// Mesh Wi-Fi on the Gateway with an Adopted AP: limits of every setting (MESH-04), an old client on Firm (MESH-02) and a
// roaming service that is stopped, missing or has a rival (MESH-05).
import { test, expect, type Page } from '@playwright/test';
import { signInToAp } from './lib/apSignIn';
import { main, needMode, putLab, takeLab, type Lab } from './lib/manage';
import { countSince, markLog } from './lib/logMark';
import { joinOld, type OldClient } from './lib/oldClient';
import { addPackage, dropPackages, hasPackage, packageState } from './lib/packages';
import { proof, proofBoth } from './lib/proof';
import { AP, GW, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, signIn, toasts } from './lib/ui';
import { ON_AP } from './lib/dut';

test.skip(ON_AP, 'driven from the Gateway, proves both routers');
let lab: Lab;
test.beforeEach(() => {
  needMode('adopt');
  lab = takeLab();
});
test.afterEach(() => putLab(lab));

type Cfg = Record<string, number | boolean>;
const running = (ip: string): Cfg => JSON.parse(sh(ip, 'ubus call usteer get_config 2>/dev/null || echo {}')) as Cfg;
const md5 = () => sh(GW, 'md5sum /etc/config/usteer');
const LIMITS = [
  { knob: 'diff', opt: 'signal_diff_threshold', low: 3, high: 30, unit: ' dB' },
  { knob: 'band', opt: 'band_steering_min_snr', low: -85, high: -40, unit: ' dBm' },
  // The level itself is not an option of the service: it asks from 5 above it.
  { knob: 'assist', opt: 'roam_trigger_snr', shift: 5, low: -90, high: -55, unit: ' dBm' },
  { knob: 'aggr', opt: 'aggressiveness', low: 0, high: 4, unit: '' }
] as const;
type Limit = (typeof LIMITS)[number];
const knob = (page: Page, k: string) => main(page).locator(`.mx-knob[data-knob="${k}"]`);

async function openMesh(page: Page): Promise<void> {
  await signIn(page, GW);
  await signInToAp(page);
  await openRoute(page, 'mesh-wi-fi');
  for (const t of ['input.mx-roam', 'input.mx-bandsteer', 'input.mx-roamassist-toggle'])
    await expect(main(page).locator(t), `${t} is on`).toBeChecked({ timeout: 30_000 });
}
async function custom(page: Page, k: string, type: (num: ReturnType<Page['locator']>) => Promise<void>): Promise<void> {
  const open = knob(page, k).locator('button.mx-knob-custom');
  await expect(open).toBeEnabled({ timeout: 60_000 });
  await open.click();
  const num = knob(page, k).locator('input.mx-knob-num');
  await expect(num).toBeVisible();
  await num.fill('');
  await type(num);
  await knob(page, k).locator('button.mx-knob-set').click();
}
async function runsOnBoth(l: Limit, level: number): Promise<void> {
  const v = level + ('shift' in l ? l.shift : 0);
  for (const ip of [GW, AP]) {
    const seen = () => Number(running(ip)[l.opt]);
    expect(await waitFor(() => seen() === v, 120_000, 3000), `${ip} runs ${l.opt} ${v} (got ${seen()})`).toBe(true);
  }
}

test('@mutate @meshmore MESH-04 the lowest and the highest value of each setting run on both routers', async ({
  page
}) => {
  test.setTimeout(1_500_000);
  await openMesh(page);
  for (const l of LIMITS) {
    for (const v of [l.low, l.high]) {
      await custom(page, l.knob, (num) => num.fill(String(v)));
      await runsOnBoth(l, v);
      expect(await waitFor(() => uciChanges(GW) === '' && uciChanges(AP) === '', 60_000), 'nothing staged').toBe(true);
    }
  }
  proofBoth('MESH-04', 'the lowest and the highest value of each setting reach the roaming service');
});

test('@mutate @meshmore MESH-04 values beyond the limits and no numbers are refused', async ({ page }) => {
  test.setTimeout(600_000);
  await openMesh(page);
  const before = [md5(), sh(AP, 'md5sum /etc/config/usteer')];
  const refused = async (l: Limit) => {
    await expect(knob(page, l.knob).locator('.mx-knob-err')).toHaveText(
      `Enter a whole number from ${l.low} to ${l.high}${l.unit}.`
    );
    await page.waitForTimeout(2500);
    expect([md5(), sh(AP, 'md5sum /etc/config/usteer')], 'nothing written').toEqual(before);
    expect(uciChanges(GW) + uciChanges(AP)).toBe('');
  };
  for (const l of LIMITS)
    for (const v of [l.low - 1, l.high + 1]) {
      await custom(page, l.knob, (num) => num.fill(String(v)));
      await refused(l);
    }
  proofBoth('MESH-04', 'one beyond each limit is refused with the range, nothing written');
  for (const l of LIMITS)
    for (const text of ['abc', '', `${(l.low + l.high) / 2 + 0.25}`]) {
      await custom(page, l.knob, (num) => num.pressSequentially(text));
      await refused(l);
    }
  proofBoth('MESH-04', 'text, an empty field and a fraction are refused, nothing written');
});

test('@mutate @meshmore MESH-02 a client without 802.11k, v and r stays joined on Firm', async ({ page }) => {
  test.setTimeout(1_800_000);
  await openMesh(page);
  const firm = knob(page, 'aggr').locator('button[data-val="3"]');
  await expect(firm).toBeEnabled({ timeout: 60_000 });
  if ((await firm.getAttribute('aria-pressed')) !== 'true') await firm.click();
  await runsOnBoth(LIMITS[3], 3);
  await page.goto('about:blank');

  const pairs = [
    { on: AP, at: GW, mac: '02:48:0c:0a:00:01' },
    { on: GW, at: AP, mac: '02:48:0c:0a:00:02' }
  ];
  const clients: (OldClient & { at: string })[] = [];
  const level = Object.fromEntries(
    [GW, AP].map((ip) => [
      ip,
      { roam_scan_snr: running(ip).roam_scan_snr, roam_trigger_snr: running(ip).roam_trigger_snr }
    ])
  );
  for (const ip of [GW, AP]) expect(running(ip).min_snr, `${ip} throws nobody out for a weak signal`).toBe(0);
  try {
    for (const p of pairs) {
      const sec = 'wireless.default_radio0';
      const net = { ssid: uciGet(p.at, `${sec}.ssid`), key: uciGet(p.at, `${sec}.key`) };
      clients.push({ at: p.at, ...(await joinOld({ ...p, dev: 'phy0-ap0', ...net })) });
    }
    for (const c of clients) {
      console.log(`MESH-02 at ${c.at}: signal ${c.signal()} dBm, announces ${JSON.stringify(c.knows)}`);
      expect([c.knows.v, c.knows.r], 'neither 802.11v nor 802.11r').toEqual([false, false]);
    }
    // Wait until both virtual STAs settle after starting on the shared 2.4 GHz radio before timing the 10-min hold.
    for (const c of clients)
      expect(await waitFor(() => c.joinedFor() >= 10, 60_000, 1000), `${c.at} settled before hold`).toBe(true);
    const from = clients.map((c) => c.joinedFor());
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 600_000));
    const passed = (Date.now() - t0) / 1000;
    clients.forEach((c, i) => {
      const held = c.joinedFor() - from[i]!;
      if (held <= passed - 15) {
        const log = trySh(c.at, `logread | grep -i '${c.mac}' | tail -n 20; true`) ?? '';
        console.log(`MESH-02 drop at ${c.at} (held ${held}s of ${passed.toFixed(1)}s):\n${log}`);
      }
      expect(held, `one connection at ${c.at} the whole time`).toBeGreaterThan(passed - 15);
    });
    // The radio of the lab may announce 802.11k by itself; then only a real old device can prove this case.
    if (clients.every((c) => !c.knows.k))
      proofBoth('MESH-02', 'a client without 802.11k, v and r stays joined for 10 minutes on Firm');
    else console.log('MESH-02 open: the test client announces 802.11k');

    // Too weak for the level of the Roaming assistant, and no better router in sight: the level goes up instead of the
    // client going away. The roaming service sees the same.
    const weak: Record<string, string> = {};
    for (const c of clients) {
      const min = c.signal() + 8;
      expect(c.signal(), 'weaker than the level').toBeLessThan(min);
      weak[c.at] = markLog(c.at);
      sh(c.at, `ubus call usteer update_config '{"roam_scan_snr":${min + 10},"roam_trigger_snr":${min + 5}}'`);
      expect(Number(running(c.at).roam_trigger_snr)).toBe(min + 5);
    }
    await new Promise((r) => setTimeout(r, 180_000));
    for (const c of clients) {
      const n = countSince(c.at, weak[c.at]!, 'AP-STA-DISCONNECTED', c.mac);
      console.log(`MESH-02 weak client at ${c.at}: disconnected ${n} times in 3 minutes`);
      expect(n, `disconnected at ${c.at} in 3 minutes`).toBe(0);
    }
    proofBoth('MESH-02', 'the roaming service does not disconnect it again and again');
  } finally {
    for (const c of clients) c.leave();
    for (const ip of [GW, AP]) trySh(ip, `ubus call usteer update_config '${JSON.stringify(level[ip])}'`);
  }
});

const card = (page: Page) => main(page).locator('.mx-health');
const STOPPED = 'Roaming service (usteer) is not running';
async function checkAgain(page: Page): Promise<void> {
  const btn = card(page).getByRole('button', { name: 'Refresh' });
  await expect(btn).toBeEnabled({ timeout: 60_000 });
  await btn.click();
  await expect(card(page)).not.toContainText('Checking', { timeout: 60_000 });
}
async function healthScan(page: Page): Promise<void> {
  await openRoute(page, 'config-health');
  const again = main(page).getByRole('button', { name: /^Rescan/ });
  await expect(again).toBeEnabled({ timeout: 120_000 });
  await again.click();
  await expect(again).toBeEnabled({ timeout: 120_000 });
}
const service = (ip: string, cmd: string) => sh(ip, `/etc/init.d/usteer ${cmd}; sleep 2; true`);
const alive = (ip: string) => sh(ip, 'pidof usteerd >/dev/null && echo yes || echo no') === 'yes';

test('@mutate @meshmore MESH-05 the roaming service is stopped: named, also for the access point', async ({ page }) => {
  test.setTimeout(600_000);
  await openMesh(page);
  try {
    service(GW, 'stop');
    expect(alive(GW)).toBe(false);
    await checkAgain(page);
    await expect(card(page)).toContainText(STOPPED);
    await healthScan(page);
    await expect(main(page)).toContainText(STOPPED, { timeout: 60_000 });
    proof('MESH-05', 'roaming service stopped: named by Roaming health and Config Health', 'Gateway');
    service(GW, 'start');
    service(AP, 'stop');
    const heard = () =>
      Object.keys(JSON.parse(sh(GW, 'ubus call usteer remote_hosts 2>/dev/null || echo {}')) as object);
    expect(await waitFor(() => alive(GW) && !heard().includes(AP), 180_000, 4000), 'R1 no longer hears R2').toBe(true);
    await openRoute(page, 'mesh-wi-fi');
    await checkAgain(page);
    await expect(card(page)).toContainText('is not heard by the roaming service');
    await healthScan(page);
    await expect(main(page)).toContainText('is not heard by the roaming service', { timeout: 60_000 });
    proof('MESH-05', 'roaming service stopped: named by Roaming health and Config Health', 'Adopted AP');
  } finally {
    for (const ip of [GW, AP]) if (!alive(ip)) service(ip, 'start');
  }
});

test('@mutate @meshmore MESH-05 the start button brings the roaming service back', async ({ page }) => {
  test.setTimeout(600_000);
  await openMesh(page);
  try {
    sh(GW, '/etc/init.d/usteer disable; /etc/init.d/usteer stop; sleep 2'); // off, and off after a restart
    await checkAgain(page);
    await expect(card(page)).toContainText(STOPPED);
    await card(page)
      .getByRole('button', { name: /^Start usteer/ })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: 'Fix', exact: true }).click();
    const seen = new Set<string>();
    for (const end = Date.now() + 120_000; Date.now() < end; await page.waitForTimeout(500)) {
      if (await page.locator('[role="dialog"][aria-labelledby="ca-title"]').isVisible())
        await keepChanges(page, 60_000);
      for (const t of await toasts(page)) seen.add(t);
      if ([...seen].some((t) => /Roaming fix(ed| failed)/.test(t))) break;
    }
    expect([...seen].join(' | ')).toContain('Roaming fixed');
    expect(await waitFor(() => alive(GW), 30_000), 'the service runs').toBe(true);
    expect(sh(GW, '/etc/init.d/usteer enabled && echo on || echo off'), 'and starts with the router').toBe('on');
    await checkAgain(page);
    await expect(card(page)).not.toContainText(STOPPED);
    proofBoth('MESH-05', 'the start button starts it and the message is gone');
  } finally {
    sh(GW, '/etc/init.d/usteer enable; true');
    if (!alive(GW)) service(GW, 'start');
  }
});

/**
 * usteer as after its removal: no service, but its settings, which apk keeps because Flux changed them. The package
 * itself cannot be removed alone (flux-mesh needs it).
 */
async function withoutUsteer(ip: string, run: () => Promise<void>): Promise<void> {
  service(ip, 'stop');
  try {
    sh(ip, '[ ! -e /etc/hil.usteer ] && mv /etc/init.d/usteer /etc/hil.usteer');
    expect(sh(ip, 'ubus call flux.mesh info | jsonfilter -e @.usteer'), `${ip}: usteer is gone`).toBe('false');
    await run();
  } finally {
    sh(ip, '[ ! -e /etc/hil.usteer ] || mv /etc/hil.usteer /etc/init.d/usteer; /etc/init.d/usteer start; true');
    expect(await waitFor(() => alive(ip), 20_000), `${ip}: usteer runs again`).toBe(true);
  }
}
for (const [ip, role] of [
  [GW, 'Gateway'],
  [AP, 'Adopted AP']
] as const) {
  test(`@mutate @meshmore MESH-05 the roaming service is not installed (${role})`, async ({ page }) => {
    test.setTimeout(300_000);
    await withoutUsteer(ip, async () => {
      await signIn(page, ip);
      await openRoute(page, 'mesh-wi-fi');
      await expect(main(page).locator('input.mx-roam')).toBeAttached({ timeout: 30_000 });
      for (const t of ['input.mx-bandsteer', 'input.mx-roamassist-toggle'])
        await expect(main(page).locator(t), `${t} cannot be used`).toBeDisabled();
      await expect(main(page)).toContainText(/install usteer/i);
      proof(
        'MESH-05',
        'roaming service not installed: the Mesh page says what is missing and offers no steering',
        role
      );
    });
  });
}

test('@mutate @meshmore MESH-05 a second steering service is named', async ({ page }) => {
  test.setTimeout(900_000);
  const conflict = 'Both usteer and dawn are installed/active';
  const before = packageState(GW);
  expect(hasPackage(AP, 'dawn'), 'R2 has no dawn').toBe(false);
  expect(sh(AP, 'ls /etc/init.d/dawn 2>/dev/null; true')).toBe('');
  await openMesh(page);
  try {
    addPackage(GW, 'dawn');
    sh(GW, '/etc/init.d/dawn enable; /etc/init.d/dawn start; true');
    await healthScan(page);
    await expect(main(page).getByText(conflict)).toHaveCount(1, { timeout: 60_000 });
    proof('MESH-05', 'a second steering service: Config Health names the conflict', 'Gateway');
    dropPackages(before, ['dawn']);
    // On R2 a service file of that name stands in for the package: that file is what Flux looks at.
    sh(
      AP,
      `printf '#!/bin/sh /etc/rc.common\\nSTART=99\\nstart() { :; }\\nstop() { :; }\\n' > /etc/init.d/dawn; chmod 755 /etc/init.d/dawn; /etc/init.d/dawn enable`
    );
    await healthScan(page);
    await expect(main(page).getByText(conflict)).toHaveCount(1, { timeout: 60_000 });
    proof('MESH-05', 'a second steering service: Config Health names the conflict', 'Adopted AP');
  } finally {
    sh(AP, '[ ! -e /etc/init.d/dawn ] || { /etc/init.d/dawn disable; rm -f /etc/init.d/dawn; }; true');
    dropPackages(before, ['dawn']);
    if (!alive(GW)) service(GW, 'start');
  }
});
