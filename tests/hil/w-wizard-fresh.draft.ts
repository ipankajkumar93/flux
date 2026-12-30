// WZ6: the whole Setup Wizard on a router in its clean-flash state (every band off, no country, WAN on DHCP), with a
// made-up PPPoE account. The state is simulated: OpenWrt writes its own first wireless file (`wifi config`), the mesh
// role is cleared and the WAN turned on; the LAN address stays and the LAN's DHCP server stays off, so the lab keeps
// one DHCP server and one 192.168.1.1. Everything goes back from the copy taken first.
// The UI under test is served from this computer, so nothing is installed on the router:
//   APP_VERSION=<x> VITE_MOCK=false npx vite build --outDir <dir>
//   ROUTER=192.168.1.2 npx vite preview --outDir <dir> --port 5199 --strictPort
//   HIL_WZF_UI=http://localhost:5199/ npm run hil -- w-wizard-fresh --project desktop
// Without HIL_WZF_UI the page on the router itself is used.
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { changedConfigs, configSnapshot, runningAps, sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { keepChanges, openRoute, pageNotices, watchErrors } from './lib/ui';
import { FRESH_WAN, closeFreshLine, openFreshLine } from './lib/ispForFresh';
import { proof } from './lib/proof';
import { probeWifi } from './lib/wifiClient';

const IP = process.env.HIL_WZF_IP ?? '192.168.1.2';
const UI = process.env.HIL_WZF_UI ?? `https://${IP}/flux/`;
const LISTENER = process.env.HIL_GW ?? '192.168.1.1';
const SHOTS = 'tests/hil/.results/wizard-fresh';
const WIFI = { ssid: 'FluxHIL-Fresh', key: 'Fresh-Wifi#2026' };
const PPP = { user: 'hil-user@example.invalid', pass: 'hil-ppp-Pass1' };
const TMP_PW = 'FluxHil-Tmp#2026x';

test.describe.configure({ mode: 'serial' });
test.skip(() => !['', 'standalone'].includes(uciGet(IP, 'flux.mesh.role')), 'R2 must be out of the mesh (standalone)');

let start: Record<string, string> = {};
let fresh: Record<string, string> = {};
/** Outside /etc/config: the password file, what the router announces to the mesh, and the change history. */
const FILES = ['/etc/shadow', '/etc/shadow-', '/etc/umdns/flux.json'];
let files: Record<string, string> = {};
let hadHistory = true;

const reload = () =>
  sh(
    IP,
    '/etc/init.d/system reload; /etc/init.d/network reload; sleep 4; wifi reload; /etc/init.d/dnsmasq reload; /etc/init.d/firewall reload; true',
    180_000
  );
/** configSnapshot() loses the blank lines at the end of the last file; every file here ends as uci writes it. */
const snapshot = () =>
  Object.fromEntries(Object.entries(configSnapshot(IP)).map(([k, v]) => [k, v.trim() ? `${v.trimEnd()}\n\n` : v]));
/** Puts back every config file that differs from `want` (a missing copy is refused by shIn). */
function putBack(want: Record<string, string>) {
  const diff = changedConfigs(want, snapshot());
  for (const c of diff) {
    if (want[c] === undefined) throw new Error(`${c} is new on the router: look at it by hand`);
    if (want[c])
      shIn(
        IP,
        `cat > /tmp/hil-restore && [ -s /tmp/hil-restore ] && cat /tmp/hil-restore > /etc/config/${c} && rm /tmp/hil-restore`,
        want[c]
      );
  }
  if (diff.length) reload();
  return diff;
}
const rootPw = () => sh(IP, `awk -F: '$1=="root"{print ($2==""?"empty":"set")}' /etc/shadow`);

test.beforeAll(() => {
  if (!['', 'standalone'].includes(uciGet(IP, 'flux.mesh.role'))) return;
  test.setTimeout(300_000);
  mkdirSync(SHOTS, { recursive: true });
  expect(uciChanges(IP), 'nothing staged').toBe('');
  expect(rootPw(), 'starts without a password').toBe('empty');
  start = snapshot();
  files = Object.fromEntries(FILES.map((f) => [f, trySh(IP, `cat ${f}`) ?? '']));
  hadHistory = sh(IP, '[ -e /etc/flux/history ] && echo yes || echo no') === 'yes';
  expect(start.wireless?.length ?? 0).toBeGreaterThan(200);
  sh(
    IP,
    `set -e
    rm /etc/config/wireless; wifi config >/dev/null 2>&1; [ -s /etc/config/wireless ]
    uci -q delete flux.mesh || true; uci commit flux
    for i in wan wan6; do uci -q delete network.$i.disabled || true; done; uci commit network
    uci set system.@system[0].hostname=OpenWrt; uci commit system`
  );
  reload();
  fresh = configSnapshot(IP);
  console.log(`WZ6 clean-flash wireless:\n${fresh.wireless}`);
});

test.afterAll(() => {
  if (!start.wireless) return;
  test.setTimeout(300_000);
  if (rootPw() !== 'empty') sh(IP, 'passwd -d root >/dev/null 2>&1; true');
  console.log(`WZ6 restored: ${putBack(start).join(', ')}`);
  expect(changedConfigs(start, snapshot()), 'every config file is back').toEqual([]);
  for (const f of FILES)
    if (files[f])
      shIn(
        IP,
        `cat > /tmp/hil-file && [ -s /tmp/hil-file ] && cat /tmp/hil-file > ${f}; rm -f /tmp/hil-file`,
        `${files[f]}\n`
      );
  // Only the test's own entries: there was no history before it.
  if (!hadHistory) sh(IP, 'rm -rf /etc/flux/history');
  sh(IP, 'ubus call umdns reload; true');
});

const main = (page: Page) => page.locator('.main');
const next = (page: Page, name: RegExp) => main(page).getByRole('button', { name });
const wifiSwitch = (page: Page) => main(page).getByRole('checkbox', { name: 'Turn on Wi-Fi' });

async function open(page: Page) {
  await page.goto(`${UI}#setup-wizard`);
  const user = page.locator('input[autocomplete="username"]');
  if (
    await user.waitFor({ state: 'visible', timeout: 15_000 }).then(
      () => true,
      () => false
    )
  ) {
    await user.fill('root');
    await page.locator('button.auth-submit').click();
  }
  await openRoute(page, 'setup-wizard');
  await expect(next(page, /Next: Internet/)).toBeVisible({ timeout: 30_000 });
}

/** All four steps as a new owner would fill them; checks what each step refuses on the way. */
async function fillFresh(page: Page, shots = false) {
  const m = main(page);
  await m.getByRole('textbox', { name: 'Hostname' }).fill('Flux-Fresh');
  await m.locator('select').first().selectOption('Asia/Kolkata');
  await m.getByLabel('New admin password').fill('short');
  await expect(next(page, /Next: Internet/), 'a weak admin password is refused').toBeDisabled();
  await m.getByLabel('New admin password').fill('');
  await next(page, /Next: Internet/).click();

  await expect(m.locator('select').first(), 'a fresh WAN is on DHCP').toHaveValue('dhcp');
  await m.locator('select').first().selectOption('pppoe');
  await next(page, /Next: Wi-Fi/).click();
  await expect(m.getByLabel('PPPoE Username'), 'no username: stays on the step').toBeVisible();
  await m.getByLabel('PPPoE Username').fill(PPP.user);
  await m.getByLabel('PPPoE Password').fill(PPP.pass);
  if (shots) await page.screenshot({ path: `${SHOTS}/2-internet.png` });
  await next(page, /Next: Wi-Fi/).click();

  await expect(wifiSwitch(page), 'fresh router: the switch starts on').toBeChecked();
  await expect(next(page, /Next: Review/)).toBeDisabled();
  const country = m.getByLabel('Country / region');
  const n = await country.locator('option').count();
  console.log(`WZ6 countries offered with Wi-Fi off: ${n - 1}`);
  expect(n, 'the full list, not the built-in short one').toBeGreaterThan(50);
  await country.selectOption('IN');
  await expect(pageNotices(page), 'no unify message on a fresh router').toHaveCount(0);
  await m.locator('.form-row').filter({ hasText: 'Wi-Fi name (SSID)' }).locator('input').fill(WIFI.ssid);
  await m.locator('.form-row').filter({ hasText: 'Wi-Fi password' }).locator('input').fill(WIFI.key);
  await expect(next(page, /Next: Review/)).toBeEnabled();
  if (shots) await page.screenshot({ path: `${SHOTS}/3-wifi.png`, fullPage: true });
  await next(page, /Next: Review/).click();
  await expect(m.locator('.wiz-sum')).toContainText('Will be turned on');
  await expect(m.locator('.wiz-sum')).toContainText('PPPoE (ISP login)');
  await expect(m.locator('.wiz-sum')).toContainText(PPP.user);
  await expect(m.locator('.wiz-sum')).not.toContainText(PPP.pass);
  if (shots) await page.screenshot({ path: `${SHOTS}/4-summary.png`, fullPage: true });
}
const save = (page: Page) => main(page).getByRole('button', { name: 'Save & Apply' }).click();
const dialog = (page: Page) => page.locator('[role="dialog"][aria-labelledby="ca-title"]');

test('@mutate @wzf WZ6a clean flash: every band is off and no Wi-Fi is on the air', async ({ page }) => {
  expect(fresh.wireless).toMatch(/option disabled '1'/);
  expect(fresh.wireless).toMatch(/option ssid 'OpenWrt'/);
  expect(runningAps(IP)).toBe('');
  await open(page);
  await expect(main(page).getByRole('textbox', { name: 'Hostname' })).toHaveValue('OpenWrt');
  await expect(main(page).getByLabel('New admin password')).toHaveValue('');
  expect(rootPw()).toBe('empty');
  await next(page, /Next: Internet/).click();
  await next(page, /Next: Wi-Fi/).click();
  await expect(main(page)).toContainText('All Wi-Fi bands are off now');
  await expect(wifiSwitch(page)).toBeVisible();
  proof('WZ6', 'with every band off the wizard offers to turn Wi-Fi on', 'Gateway');
  proof(
    'WIZ-01',
    'on an empty router the wizard starts with Wi-Fi off, the default name and no password',
    'Standalone'
  );
});

test('@mutate @wzf WZ6b Revert now: every config file is as before and Wi-Fi is off again', async ({ page }) => {
  await open(page);
  await fillFresh(page);
  await save(page);
  await expect(dialog(page)).toBeVisible({ timeout: 120_000 });
  await dialog(page).getByRole('button', { name: 'Revert now' }).click();
  await expect(dialog(page)).toBeHidden({ timeout: 120_000 });
  expect(await waitFor(() => changedConfigs(fresh, configSnapshot(IP)).length === 0, 60_000), 'configs back').toBe(
    true
  );
  expect(await waitFor(() => runningAps(IP) === '', 60_000), 'no Wi-Fi on the air').toBe(true);
  proof('WZ6', 'Revert now turns them off again', 'Gateway');
  expect(uciChanges(IP)).toBe('');
});

test('@mutate @wzf WZ6c Keep: name, time zone, PPPoE and Wi-Fi on every band are on the router and on the air', async ({
  page
}) => {
  const errors = watchErrors(page);
  await open(page);
  await fillFresh(page, true);
  await save(page);
  await keepChanges(page, 120_000);
  await expect(page.locator('.toast').filter({ hasText: 'Router setup complete!' })).toBeVisible({ timeout: 30_000 });
  expect(uciGet(IP, 'system.@system[0].hostname')).toBe('Flux-Fresh');
  expect(sh(IP, 'cat /proc/sys/kernel/hostname')).toBe('Flux-Fresh');
  expect(uciGet(IP, 'system.@system[0].zonename')).toBe('Asia/Kolkata');
  expect(sh(IP, 'date +%z')).toBe('+0530');
  expect([
    uciGet(IP, 'network.wan.proto'),
    uciGet(IP, 'network.wan.username'),
    uciGet(IP, 'network.wan.password')
  ]).toEqual(['pppoe', PPP.user, PPP.pass]);
  const wan = sh(IP, 'ubus call network.interface.wan status');
  expect(wan).toMatch(/"proto": "pppoe"/);
  console.log(`WZ6c wan status: ${wan.replace(/\s+/g, ' ').slice(0, 400)}`);
  const w = sh(IP, 'uci show wireless');
  expect(w, 'on = no disabled option').not.toMatch(/\.disabled=/);
  expect(w.match(/\.country='IN'/g)?.length).toBe(w.match(/=wifi-device/g)?.length);
  const aps = await waitFor(() => {
    const a = runningAps(IP)
      .split('\n')
      .filter((l) => l.endsWith(` ${WIFI.ssid}`));
    return a.length >= 2 ? a : null;
  }, 90_000);
  console.log(`WZ6c on the air: ${JSON.stringify(aps)}`);
  expect(aps, 'both bands broadcast').toHaveLength(2);
  for (const s of ['default_radio0', 'default_radio1'])
    expect([uciGet(IP, `wireless.${s}.ssid`), uciGet(IP, `wireless.${s}.key`) === WIFI.key]).toEqual([WIFI.ssid, true]);
  proof('WZ6', 'the chosen bands are on with name, password and country', 'Gateway');
  proof(
    'WIZ-01',
    'after Save & Apply and Keep: name, time zone, country, internet and both Wi-Fi bands are as entered',
    'Standalone'
  );
  const heard = await waitFor(
    () =>
      (trySh(LISTENER, 'iw dev phy0-ap0 scan ap-force 2>/dev/null | grep -c "SSID: ' + WIFI.ssid + '"; true', 40_000) ??
        '0') !== '0',
    90_000,
    5000
  );
  expect(heard, 'the other router hears it').toBe(true);
  const bssid = sh(IP, 'cat /sys/class/net/phy0-ap0/address');
  // R2 hands out no addresses in this lab, so the client only joins.
  const join = probeWifi(LISTENER, 'phy0', WIFI.ssid, WIFI.key, 'psk', false, bssid);
  expect(join.joined, join.detail).toBe(true);
  expect(probeWifi(LISTENER, 'phy0', WIFI.ssid, 'not-the-password', 'psk', false, bssid).joined).toBe(false);
  proof('WIZ-01', 'a client joins the new Wi-Fi with the new password', 'Standalone');
  await page.waitForTimeout(20_000); // the broadcast check may still speak
  const bad = await page
    .locator('.toast')
    .filter({ hasText: /did not start|not broadcasting/ })
    .allInnerTexts();
  expect(bad, 'no false "did not start"').toEqual([]);
  console.log(`WZ6c page errors: ${JSON.stringify(errors)}`);
});

test('@mutate @wzf WZ6d a second run changes nothing, and has no Wi-Fi switch', async ({ page }) => {
  await open(page);
  await expect(main(page).getByRole('textbox', { name: 'Hostname' })).toHaveValue('Flux-Fresh');
  await expect(main(page).locator('select').first()).toHaveValue('Asia/Kolkata');
  const before = configSnapshot(IP);
  await open(page);
  await next(page, /Next: Internet/).click();
  await expect(main(page).getByLabel('PPPoE Username')).toHaveValue(PPP.user);
  await next(page, /Next: Wi-Fi/).click();
  await expect(next(page, /Next: Review/)).toBeEnabled();
  await expect(wifiSwitch(page)).toHaveCount(0);
  await expect(main(page).getByRole('textbox', { name: 'Wi-Fi name (SSID)' })).toHaveValue(WIFI.ssid);
  proof('WIZ-04', "run again it starts with the router's own values, not with defaults", 'Standalone');
  await next(page, /Next: Review/).click();
  await save(page);
  await expect(page.locator('.toast').filter({ hasText: /Nothing to change/ })).toBeVisible({ timeout: 60_000 });
  expect(changedConfigs(before, configSnapshot(IP))).toEqual([]);
  proof('WIZ-04', 'a second run without a change says that there is nothing to change', 'Standalone');
});

test('@mutate @wzf WZ6g a band that does not start is named', async ({ page }) => {
  // The channel does not exist: the 5 GHz radio cannot start with it.
  sh(
    IP,
    'uci set wireless.radio1.channel=61; for r in radio0 radio1; do uci set wireless.$r.disabled=1; done; uci commit wireless; wifi reload'
  );
  expect(await waitFor(() => runningAps(IP) === '', 60_000)).toBe(true);
  const before = configSnapshot(IP);
  await open(page);
  await next(page, /Next: Internet/).click();
  await next(page, /Next: Wi-Fi/).click();
  if (!(await wifiSwitch(page).isChecked())) await main(page).locator('label.toggle').click();
  await main(page).getByRole('button', { name: 'Unified Wi-Fi', exact: true }).click();
  await next(page, /Next: Review/).click();
  await save(page);
  await expect(dialog(page)).toBeVisible({ timeout: 120_000 });
  const named = page
    .locator('.toast')
    .filter({ hasText: /did not start|not broadcasting/ })
    .first();
  await expect(named).toBeVisible({ timeout: 90_000 });
  await expect(named).toContainText('5 GHz');
  await expect(named).not.toContainText('2.4 GHz');
  proof('WZ6', 'a band that does not start is named', 'Gateway');
  await dialog(page).getByRole('button', { name: 'Revert now' }).click();
  await expect(dialog(page)).toBeHidden({ timeout: 120_000 });
  expect(await waitFor(() => changedConfigs(before, configSnapshot(IP)).length === 0, 60_000)).toBe(true);
});
test('@mutate @wzf WZ6e Wi-Fi turned off by its owner stays off; one band can be turned on alone, PPPoE back to DHCP', async ({
  page
}) => {
  sh(
    IP,
    'for s in $(uci show wireless | sed -n "s/^wireless\\.\\([^.=]*\\)=wifi-iface$/\\1/p"); do uci set wireless.$s.disabled=1; done; uci commit wireless; wifi reload'
  );
  expect(await waitFor(() => runningAps(IP) === '', 60_000)).toBe(true);
  const before = configSnapshot(IP);
  await open(page);
  await next(page, /Next: Internet/).click();
  await next(page, /Next: Wi-Fi/).click();
  await expect(wifiSwitch(page), 'set up earlier: starts off').not.toBeChecked();
  await next(page, /Next: Review/).click();
  await save(page);
  await expect(page.locator('.toast').filter({ hasText: /Nothing to change/ })).toBeVisible({ timeout: 60_000 });
  expect(changedConfigs(before, configSnapshot(IP)), 'left off').toEqual([]);

  await openRoute(page, 'setup-wizard');
  await next(page, /Next: Internet/).click();
  await main(page).locator('select').first().selectOption('dhcp');
  await next(page, /Next: Wi-Fi/).click();
  await main(page).locator('label.toggle').click();
  await main(page).getByRole('button', { name: '2.4 GHz only' }).click();
  await next(page, /Next: Review/).click();
  await save(page);
  await keepChanges(page, 120_000);
  expect(await waitFor(() => runningAps(IP).split('\n').filter(Boolean).length === 1, 90_000), 'only 2.4 GHz').toBe(
    true
  );
  expect(runningAps(IP)).toMatch(/^phy0-/);
  expect(uciGet(IP, 'network.wan.proto')).toBe('dhcp');
  console.log(`WZ6e wan after PPPoE -> DHCP: ${sh(IP, 'uci show network.wan')}`);
});

test('@mutate @wzf WZ6f the admin password: the router takes it and refuses a blank one', async ({ page }) => {
  // The password may lock SSH out of this harness (blank login): the router removes it by itself after 90 s.
  sh(IP, '(sleep 90; passwd -d root) >/dev/null 2>&1 </dev/null &');
  await open(page);
  await main(page).getByLabel('New admin password').fill(TMP_PW);
  await main(page).getByLabel('Confirm password').fill(TMP_PW);
  await page.getByRole('tab', { name: '4. Summary' }).click();
  await save(page);
  await expect(page.locator('.toast').filter({ hasText: /Password changed/ })).toBeVisible({ timeout: 60_000 });
  const login = async (password: string) =>
    (
      await page.request.post(`https://${IP}/ubus`, {
        data: {
          jsonrpc: '2.0',
          id: 1,
          method: 'call',
          params: ['0'.repeat(32), 'session', 'login', { username: 'root', password }]
        }
      })
    ).text();
  expect(await login(TMP_PW)).toContain('ubus_rpc_session');
  expect(await login('')).not.toContain('ubus_rpc_session');
  proof('WIZ-01', 'the next sign-in needs the new password; an empty one is refused', 'Standalone');
  // By the lab key when the router has it, else by the router's own timer.
  trySh(IP, 'passwd -d root >/dev/null 2>&1; true', 10_000);
  expect(
    await waitFor(
      () => /empty/.test(trySh(IP, `awk -F: '$1=="root"{print ($2==""?"empty":"set")}' /etc/shadow`) ?? ''),
      150_000,
      5000
    ),
    'the password is gone'
  ).toBe(true);
  expect(await login('')).toContain('ubus_rpc_session');
});

test('@mutate @wzf WZ6h a new router whose provider gives the address by DHCP is online after the wizard', async ({
  page
}) => {
  // The kept LAN address may point to the Gateway: a new router has no such way out.
  putBack(fresh);
  openFreshLine();
  try {
    sh(
      IP,
      `uci set network.wan.device=${FRESH_WAN}; uci -q delete network.lan.gateway; uci -q delete network.lan.dns; uci commit network; /etc/init.d/network reload; sleep 3; ifdown wan`
    );
    const online = () => trySh(IP, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo ok', 20_000) === 'ok';
    expect(online(), 'no internet before the wizard').toBe(false);
    await open(page);
    const m = main(page);
    await m.getByRole('textbox', { name: 'Hostname' }).fill('Flux-Fresh');
    await next(page, /Next: Internet/).click();
    await expect(m.locator('select').first()).toHaveValue('dhcp');
    await next(page, /Next: Wi-Fi/).click();
    await m.getByLabel('Country / region').selectOption('IN');
    await m.locator('.form-row').filter({ hasText: 'Wi-Fi name (SSID)' }).locator('input').fill(WIFI.ssid);
    await m.locator('.form-row').filter({ hasText: 'Wi-Fi password' }).locator('input').fill(WIFI.key);
    await next(page, /Next: Review/).click();
    await save(page);
    await keepChanges(page, 120_000);
    sh(IP, 'ifup wan');
    expect(await waitFor(online, 90_000, 3000), 'the internet answers').toBe(true);
    const wan = sh(IP, 'ubus call network.interface.wan status');
    expect(wan, 'over the line of the provider').toMatch(/"address": "203\.0\.113\.\d+"/);
    expect(sh(IP, 'ip route get 1.1.1.1')).toContain(`dev ${FRESH_WAN}`);
    expect(await waitFor(() => trySh(IP, 'nslookup openwrt.org >/dev/null 2>&1 && echo ok') === 'ok', 30_000)).toBe(
      true
    );
    proof('WIZ-01', 'the router is online', 'Standalone');
  } finally {
    putBack(fresh);
    closeFreshLine();
  }
});
