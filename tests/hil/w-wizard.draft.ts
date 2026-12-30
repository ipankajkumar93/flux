// Home > Setup Wizard, on every router in every mode (Gateway, Adopted AP, Monitored AP; standalone
// wired AP too). Each finish is checked on the router: UCI, the running hostname, hostapd, what R2
// hears over the air, the uplink, and (Gateway + Adopted AP) that the AP follows. Every row restores
// what it changed: through the wizard where it can, and `uci import` from the snapshot taken first.
// Env: HIL_WZ_IP (router whose wizard is driven, default the Gateway).
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { GW, AP, sh, shIn, trySh, uciGet, uciChanges, waitFor, configSnapshot, changedConfigs, uciEquivalent, runningAps } from './lib/router';
import { signIn, openRoute, keepChanges, clickIfShown, useGatewayPassword } from './lib/ui';
import { probeWifi } from './lib/wifiClient';
import { proof, type Role } from './lib/proof';

test.describe.configure({ mode: 'default' });

const IP = process.env.HIL_WZ_IP ?? GW;
const CFGS = ['system', 'network', 'wireless', 'dhcp', 'firewall'];
const SNAP_DIR = 'tests/hil/.results/wizard';
const role = (ip: string) => uciGet(ip, 'flux.mesh.role') || 'standalone';
const mode = (ip: string) => uciGet(ip, 'flux.mesh.mode');
const exportOf = (ip: string) => Object.fromEntries(CFGS.map((c) => [c, sh(ip, `uci export ${c}`)]));
/** WZ1-WZ4 driven on R2: rows of their own while it is a standalone access point, none while it is in the mesh. */
const prove = (row: string, what: string): void => {
  if (IP === GW) proof(row, what, 'Gateway');
  else if (role(AP) === 'standalone') proof(`${row}-AP`, what, 'Gateway');
};
const provePw = (what: string): void => {
  const [row, as]: [string, Role] =
    IP === GW ? ['WZ-PW', 'Gateway'] : mode(AP) === 'monitor' ? ['WZ-PW-MON', 'Monitored AP'] : ['WZ-PW-ADP', 'Adopted AP'];
  proof(row, what, as);
};

/** SSIDs R2 (or R1, when R2 is driven) hears over the air: its own AP radio, else a short-lived scan interface. */
function onAir(listener: string): string[] {
  const out = trySh(listener, `
    d=$(iw dev | sed -n 's/^\\s*Interface \\(phy[0-9]-ap0\\)$/\\1/p')
    if [ -n "$d" ]; then for i in $d; do iw dev $i scan ap-force 2>/dev/null; done
    else iw phy phy0 interface add hilscan type managed 2>/dev/null; ip link set hilscan up 2>/dev/null; sleep 1
      iw dev hilscan scan 2>/dev/null; iw dev hilscan del 2>/dev/null; fi | sed -n 's/^\\s*SSID: //p' | sort -u`, 60_000) ?? '';
  return out.split('\n').map((s) => s.trim()).filter(Boolean);
}

/** The AP SSIDs (non-sta) per radio from UCI: { radio0: ['FluxHIL-24'], ... }. */
function apSsids(ip: string, withDisabled = false): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const show = sh(ip, 'uci show wireless');
  for (const sec of new Set([...show.matchAll(/^wireless\.([^.=]+)=wifi-iface$/gm)].map((m) => m[1]!))) {
    const g = (o: string) => (new RegExp(`^wireless\\.${sec}\\.${o}='([^']*)'`, 'm').exec(show)?.[1] ?? '');
    if (g('mode') === 'sta' || (!withDisabled && g('disabled') === '1')) continue;
    (out[g('device')] ??= []).push(g('ssid'));
  }
  return out;
}

/** Gateway Beacons: Sync now on R2's row, signing in with the Gateway password if asked. */
async function syncNow(page: Page) {
  await openRoute(page, 'beacons');
  const row = page.locator('.main tr').filter({ hasText: AP });
  const btn = row.getByRole('button', { name: 'Sync now' });
  await expect(row).toContainText(/In sync|Out of sync/, { timeout: 60_000 });
  if (!(await btn.count())) return; // already in sync
  await btn.click();
  await useGatewayPassword(page, 10_000);
  // Signed in, the AP page opens: Sync Wi-Fi pushes the Gateway profile (same flow as S2).
  await page.locator('.main').getByRole('button', { name: 'Sync Wi-Fi' }).click({ timeout: 30_000 });
  await clickIfShown(page.getByRole('dialog').getByRole('button', { name: /Sync|Continue|Confirm/ }).last(), 5000);
  await expect(page.locator('.toast').filter({ hasText: /synced|Sync/i }).first()).toBeVisible({ timeout: 120_000 });
}

async function openWizard(page: Page) {
  await openRoute(page, 'overview'); // leave first: re-opening #wizard would stay on the step it was on
  await openRoute(page, 'setup-wizard');
  await expect(page.locator('.main').getByRole('button', { name: /Next: Internet/ })).toBeVisible({ timeout: 30_000 });
}
const main = (page: Page) => page.locator('.main');
async function next(page: Page, name: RegExp) {
  await main(page).getByRole('button', { name }).click();
}

interface Choices {
  hostname?: string; zone?: string; band?: '2.4 GHz' | '5 GHz'; ssid?: string; key?: string; password?: string;
  /** Keep bands that now differ apart: pick the first band only when the unify warning shows (2026-12-23). */
  keepBandsApart?: boolean;
}
/** Walks the four steps with `c` (unset = keep what the wizard read) and presses Save & Apply. */
async function runWizard(page: Page, c: Choices): Promise<string[]> {
  await openWizard(page);
  const m = main(page);
  if (c.hostname !== undefined) await m.getByRole('textbox', { name: 'Hostname' }).fill(c.hostname);
  if (c.zone) await m.getByRole('combobox', { name: 'Time zone' }).selectOption(c.zone);
  if (c.password) {
    await m.getByLabel('New admin password').fill(c.password);
    await m.getByLabel('Confirm password').fill(c.password);
  }
  await next(page, /Next: Internet/);
  const internet = await m.innerText();
  await next(page, /Next: Wi-Fi/);
  const wifiStep = await m.innerText();
  // HW-16: Wi-Fi off (wired AP) or Adopted AP → a note, no fields; the Wi-Fi choices do not apply.
  const ownWifi = !/Wi-Fi is off on this router|Managed by Gateway/.test(wifiStep);
  if (ownWifi) {
    // 2026-12-23: All unified is always first and selected; a warning shows when the bands differ now.
    const all = m.getByRole('button', { name: 'Unified Wi-Fi', exact: true });
    const unify = m.locator('.notice[role=status]').filter({ hasText: /All bands will share the/ });
    if (await all.count()) {
      const bands = await m.locator('.form-row').filter({ hasText: 'Wi-Fi bands' }).getByRole('button').allInnerTexts();
      expect(bands[0], 'Unified Wi-Fi is the first band choice').toMatch(/^Unified Wi-Fi/);
      await expect(all, 'Unified Wi-Fi starts selected').toHaveClass(/\bprimary\b/);
      console.log(`WZ Wi-Fi step on ${IP}: unify warning ${(await unify.count()) ? `"${await unify.innerText()}"` : 'none (bands already match)'}`);
      if (c.keepBandsApart && !c.band && (await unify.count())) await m.getByRole('button', { name: /^2\.4 GHz only$/ }).click();
    }
    if (c.band) await m.getByRole('button', { name: `${c.band} only` }).click();
    if (c.ssid !== undefined) await m.getByRole('textbox', { name: 'Wi-Fi name (SSID)' }).fill(c.ssid);
    if (c.key !== undefined) await m.getByLabel('Wi-Fi password').fill(c.key);
  } else {
    await expect(m.getByRole('textbox', { name: 'Wi-Fi name (SSID)' }), 'no Wi-Fi fields').toHaveCount(0);
  }
  const review = m.getByRole('button', { name: /Next: Review/ });
  await expect(review, 'Next is never blocked by a password the wizard should not ask for (HW-16)').toBeEnabled();
  await review.click();
  const summary = await m.innerText();
  await m.getByRole('button', { name: 'Save & Apply' }).click();
  return [internet, summary];
}

let start: Record<string, string>;
let startAp: Record<string, string> | null = null;
test.beforeAll(() => {
  expect(uciChanges(IP), 'start clean').toBe('');
  start = exportOf(IP);
  mkdirSync(SNAP_DIR, { recursive: true });
  writeFileSync(`${SNAP_DIR}/${IP}-start.json`, JSON.stringify(start));
  if (IP === GW && role(AP) === 'agent') startAp = exportOf(AP);
  console.log(`WZ driving ${IP}: role=${role(IP)} mode=${mode(IP) || '-'}; R2 role=${role(AP)} mode=${mode(AP) || '-'}`);
});
/** Fallback: anything a failed row left behind goes back from the snapshot (logged, never silent). */
test.afterAll(() => {
  for (const ip of [IP, ...(startAp ? [AP] : [])]) {
    const want = ip === IP ? start : startAp!;
    const now = exportOf(ip);
    const diff = CFGS.filter((c) => now[c] !== want[c]);
    if (!diff.length) continue;
    console.log(`WZ afterAll: ${ip} differs in ${diff.join(', ')}; importing the start snapshot`);
    for (const c of diff) {
      writeFileSync(`${SNAP_DIR}/${ip}-${c}.uci`, want[c]!);
      shIn(ip, `uci import ${c} && uci commit ${c}`, want[c]!);
    }
    sh(ip, '/etc/init.d/system reload; /etc/init.d/network reload; wifi reload; /etc/init.d/dnsmasq reload; /etc/init.d/firewall reload; true', 180_000);
  }
});

test('@mutate @wz WZ1 Wizard with nothing changed: "nothing to change", no config file touched, nothing staged', async ({ page }) => {
  test.setTimeout(300_000);
  const before = configSnapshot(IP);
  await signIn(page, IP);
  const [internet, summary] = await runWizard(page, { keepBandsApart: true });
  console.log(`WZ1 ${IP} Internet step:\n${internet.split('\n').slice(0, 12).join(' | ')}\nSummary: ${summary.split('\n').slice(0, 20).join(' | ')}`);
  const nothing = page.locator('.toast').filter({ hasText: /Nothing to change|already has these settings/ }).first();
  const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  await expect(nothing.or(dlg)).toBeVisible({ timeout: 120_000 });
  if (await dlg.isVisible()) {
    const pending = exportOf(IP);
    const what = CFGS.filter((c) => pending[c] !== start[c]).map((c) => `${c}:\n${diffLines(start[c]!, pending[c]!)}`).join('\n');
    console.log(`WZ1 ${IP} an unchanged wizard applied:\n${what}`);
    await dlg.getByRole('button', { name: 'Revert now' }).click();
    await expect(dlg).toBeHidden({ timeout: 120_000 });
    expect(what, 'an unchanged wizard must not change the router').toBe('');
  }
  expect(await waitFor(() => uciChanges(IP) === '', 60_000)).toBe(true);
  expect(changedConfigs(before, configSnapshot(IP)), 'no /etc/config file changed').toEqual([]);
  await expect(nothing, 'says so').toBeVisible();
  prove('WZ1', 'nothing changed: says so, no settings file changes and nothing is staged');
  if (startAp) {
    await openRoute(page, 'beacons');
    await expect(page.locator('.main tr').filter({ hasText: AP })).toContainText('In sync', { timeout: 60_000 });
    expect(exportOf(AP)).toEqual(startAp);
    proof('WZ1', 'also with an adopted access point: it stays in sync', 'Gateway');
  }
  if (IP === AP && role(AP) === 'standalone' && !(apSsids(AP).radio0 ?? apSsids(AP).radio1)) {
    expect(internet).toContain('It works as an access point and gets its internet through the LAN');
    await openWizard(page);
    await main(page).getByRole('button', { name: '3. Wi-Fi' }).click();
    await expect(main(page)).toContainText(/Wi-Fi is off on this router|All Wi-Fi bands are off now/);
    prove('WZ1', 'Wi-Fi off and internet off are explained in their steps');
  }
});

test('@mutate @wz WZ2 Wizard hostname + time zone + 2.4 GHz Wi-Fi name: Keep -> router, hostapd and the air follow; then back', async ({ page }) => {
  test.setTimeout(900_000);
  test.skip(IP === AP && mode(AP) === 'adopt', 'Adopted AP: see WZ-ADOPTED');
  const wifiOn = (apSsids(IP).radio0 ?? []).length > 0;
  const ssid0 = apSsids(IP, true).radio0?.[0] ?? '';
  const hostname0 = uciGet(IP, 'system.@system[0].hostname');
  const zone0 = uciGet(IP, 'system.@system[0].zonename');
  const NEWSSID = 'FluxHIL-WZ';
  const listener = IP === GW ? AP : GW;
  await signIn(page, IP);
  await runWizard(page, { hostname: 'FluxHIL-WZ', zone: 'Asia/Kolkata', band: '2.4 GHz', ssid: NEWSSID });
  const countdown = await keepChanges(page, 180_000);
  console.log('WZ2 countdown:', countdown.split('\n')[0]);
  if (startAp) {
    // HW-19: right after Keep the wizard reports the Adopted APs (Out of sync in a fresh tab, S-10).
    const t = page.locator('.toast').filter({ hasText: /marked Out of sync \(open Beacons to sync\)|synced to 1 Adopted AP/ }).first();
    await expect(t).toBeVisible({ timeout: 60_000 });
    console.log('WZ2 sync toast:', await t.innerText());
  }
  expect(await waitFor(() => uciChanges(IP) === '', 60_000)).toBe(true);
  expect(uciGet(IP, 'system.@system[0].hostname')).toBe('FluxHIL-WZ');
  expect(uciGet(IP, 'system.@system[0].zonename')).toBe('Asia/Kolkata');
  expect(sh(IP, 'cat /tmp/TZ').trim()).toBe('IST-5:30');
  expect(await waitFor(() => sh(IP, 'cat /proc/sys/kernel/hostname').trim() === 'FluxHIL-WZ', 30_000)).toBe(true);
  if (wifiOn) expect(apSsids(IP, true).radio0?.[0], 'UCI 2.4 GHz').toBe(NEWSSID);
  else expect(exportOf(IP).wireless, 'Wi-Fi off: the wizard leaves wireless as it was (HW-16)').toBe(start.wireless);
  console.log(`WZ2 ${IP} 2.4 GHz network enabled before=${wifiOn} after=${(apSsids(IP).radio0 ?? []).length > 0}`);
  if (wifiOn) {
    expect(await waitFor(() => /^ssid2?=.*FluxHIL-WZ/m.test(trySh(IP, 'cat /var/run/hostapd-phy0.conf') ?? ''), 60_000), 'hostapd runs it').toBe(true);
    expect(await waitFor(() => onAir(listener).includes(NEWSSID), 90_000, 10_000), `${listener} hears it`).toBe(true);
  }
  const rest = CFGS.filter((c) => c !== 'system' && exportOf(IP)[c] !== start[c]);
  if (IP === GW && wifiOn) proof('WZ2', 'name, time zone and Wi-Fi name are in the settings, in the kernel and on air', 'Gateway');
  if (IP === AP && role(AP) === 'standalone') {
    if (!wifiOn) expect(rest, 'only the system settings').toEqual([]);
    if (!wifiOn) prove('WZ2', 'only the system settings change');
    if (!wifiOn) prove('WZ2', 'its Wi-Fi settings stay byte-identical');
  }
  if (IP === GW) {
    expect(sh(GW, 'ping -c 2 -W 3 1.1.1.1 >/dev/null 2>&1 && echo ok || echo down').trim(), 'uplink still up').toBe('ok');
    proof('WZ2', 'the internet stays up', 'Gateway');
    if (startAp) {
      // Fresh tab: R2 is not trusted here (S-10), so the wizard must say it is Out of sync (HW-19),
      // then Beacons > Sync now (one click on the Gateway password) brings it along.
      await syncNow(page);
      expect(await waitFor(() => (apSsids(AP).radio0 ?? []).includes(NEWSSID), 180_000, 5000), 'Adopted AP follows').toBe(true);
      expect(uciChanges(AP)).toBe('');
      proof('WZ2', 'the access point is reported Out of sync and follows with Sync now', 'Gateway');
    }
    // A client joins the new name on R1 (R2 as the Wi-Fi client).
    const bssid = sh(GW, "iw dev phy0-ap0 info | sed -n 's/^\\s*addr //p'").trim();
    const join = probeWifi(AP, 'phy0', NEWSSID, uciGet(GW, 'wireless.default_radio0.key'), 'psk', true, bssid);
    console.log('WZ2 join:', JSON.stringify(join).slice(0, 240));
    expect(join.joined && Boolean(join.lease), 'a client joins the new name and gets a lease').toBe(true);
    proof('WZ2', 'a client joins under the new name and gets an address', 'Gateway');
  }
  // Back with the wizard.
  await page.reload();
  await runWizard(page, { hostname: hostname0, zone: zone0, band: '2.4 GHz', ssid: ssid0 });
  await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(IP) === '' && apSsids(IP, true).radio0?.[0] === ssid0, 120_000)).toBe(true);
  const now = exportOf(IP);
  for (const c of CFGS) if (now[c] !== start[c]) console.log(`WZ2 NOTE ${IP} ${c} after the round trip differs:\n` + diffLines(start[c]!, now[c]!));
  expect(uciGet(IP, 'system.@system[0].hostname')).toBe(hostname0);
  if (startAp) {
    // Trusted in this tab now: the wizard's own sync brings R2 back without Sync now.
    expect(await waitFor(() => (apSsids(AP).radio0 ?? []).includes(ssid0), 180_000, 5000), 'AP follows back by itself').toBe(true);
  }
  expect(CFGS.filter((c) => !uciEquivalent(exportOf(IP)[c]!, start[c]!)), 'the same settings again').toEqual([]);
  expect(CFGS.filter((c) => exportOf(IP)[c] !== start[c]), 'every file as before').toEqual([]);
  prove('WZ2', 'the way back leaves every file as before');
});

test('@mutate @wz WZ3 Wizard Revert now: the router goes back exactly', async ({ page }) => {
  test.setTimeout(600_000);
  test.skip(IP === AP && mode(AP) === 'adopt', 'Adopted AP: see WZ-ADOPTED');
  const before = exportOf(IP);
  await signIn(page, IP);
  const aps0 = runningAps(IP);
  await runWizard(page, IP === GW ? { hostname: 'FluxHIL-REVERT', band: '2.4 GHz', ssid: 'FluxHIL-REV' } : { hostname: 'FluxHIL-REVERT' });
  const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  await expect(dlg).toBeVisible({ timeout: 180_000 });
  expect(uciGet(IP, 'system.@system[0].hostname'), 'applied while pending').toBe('FluxHIL-REVERT');
  if (IP === GW) expect(await waitFor(() => runningAps(GW).includes('FluxHIL-REV'), 60_000), 'the new name was on air').toBe(true);
  await dlg.getByRole('button', { name: 'Revert now' }).click();
  await expect(page.locator('.toast').filter({ hasText: /reverted/i }).first()).toBeVisible({ timeout: 120_000 });
  expect(await waitFor(() => uciGet(IP, 'system.@system[0].hostname') !== 'FluxHIL-REVERT' && sh(IP, 'cat /proc/sys/kernel/hostname').trim() !== 'FluxHIL-REVERT', 90_000), 'hostname back, running too').toBe(true);
  expect(uciChanges(IP)).toBe('');
  const now = exportOf(IP);
  expect(CFGS.filter((c) => now[c] !== before[c]), 'configs exactly as before').toEqual([]);
  prove('WZ3', 'Revert now: every settings file is exactly as before');
  if (IP === GW) {
    expect(await waitFor(() => runningAps(GW) === aps0, 120_000, 4000), 'the same networks on air').toBe(true);
    proof('WZ3', 'the old name is on air again', 'Gateway');
  }
});

test('@mutate @wz WZ4 Internet step on this router: what it offers matches how internet arrives; a refused choice stages nothing', async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, IP);
  await openWizard(page);
  await next(page, /Next: Internet/);
  const m = main(page);
  const text = await m.innerText();
  const sta = sh(IP, 'uci show wireless | grep -c "mode=.sta." || true').trim() !== '0';
  const wanOff = uciGet(IP, 'network.wan.disabled') === '1';
  console.log(`WZ4 ${IP} sta-uplink=${sta} wan-disabled=${wanOff}; Internet step: ${text.split('\n').slice(0, 14).join(' | ')}`);
  writeFileSync(`${SNAP_DIR}/${IP}-internet-step.txt`, text);
  if (IP === AP) {
    const via = uciGet(AP, 'network.lan.gateway') || uciGet(AP, 'flux.mesh.gateway_ip');
    await expect(m.getByRole('combobox', { name: /Internet connection type/ })).toHaveCount(0);
    expect(text).toContain('gets its internet through the LAN');
    expect(text, 'from which address').toContain(via);
    expect(via).toBe(GW);
    prove('WZ4', 'no internet choices; says that the internet comes through the LAN and from which address');
  }
  if (sta) {
    await m.getByRole('combobox', { name: /Internet connection type/ }).selectOption({ label: 'PPPoE (ISP login)' }).catch(() => {});
    await m.getByLabel('PPPoE Username').fill('hil').catch(() => {});
    await m.getByLabel('PPPoE Password').fill('hil-pass').catch(() => {});
    await next(page, /Next: Wi-Fi/);
    await next(page, /Next: Review/);
    await m.getByRole('button', { name: 'Save & Apply' }).click();
    await expect(page.locator('.toast').filter({ hasText: /PPPoE is not available on a Wi-Fi internet connection/ }).first()).toBeVisible({ timeout: 60_000 });
    expect(uciChanges(IP), 'nothing staged').toBe('');
    expect(exportOf(IP).network).toBe(start.network);
    if (IP === GW) proof('WZ4', 'PPPoE on a Wi-Fi uplink is refused with the reason', 'Gateway');
    if (IP === GW) proof('WZ4', 'nothing is staged', 'Gateway');
  }
});

/** Line diff of two uci exports (only the changed lines). */
function diffLines(a: string, b: string): string {
  const A = new Set(a.split('\n')), B = new Set(b.split('\n'));
  return [...a.split('\n').filter((l) => !B.has(l)).map((l) => `- ${l}`), ...b.split('\n').filter((l) => !A.has(l)).map((l) => `+ ${l}`)].join('\n');
}

test('@mutate @wz WZ-ADOPTED Wizard on an Adopted AP: Internet via LAN, Wi-Fi + country Managed by Gateway; only the AP\'s own hostname changes', async ({ page }) => {
  test.setTimeout(600_000);
  test.skip(!(IP === AP && mode(AP) === 'adopt'), 'only when driving the Adopted AP');
  const before = exportOf(AP);
  const host0 = uciGet(AP, 'system.@system[0].hostname');
  await signIn(page, AP);
  await openWizard(page);
  await expect(main(page).getByRole('combobox', { name: 'Country / region' }), 'country is the Gateway\'s').toBeDisabled();
  await next(page, /Next: Internet/);
  await expect(main(page)).toContainText('gets its internet through the LAN from 192.168.1.1');
  await expect(main(page).getByRole('combobox', { name: /Internet connection type/ })).toHaveCount(0);
  await next(page, /Next: Wi-Fi/);
  await expect(main(page)).toContainText('Managed by Gateway');
  await expect(main(page).getByRole('textbox', { name: 'Wi-Fi name (SSID)' })).toHaveCount(0);
  const [, summary] = await runWizard(page, { hostname: 'FluxHIL-AP' });
  expect(summary).toContain('Through the LAN (unchanged)');
  proof('WZ-ADOPTED', 'country and Wi-Fi are shown as managed by the Gateway, the internet as coming through the LAN', 'Adopted AP');
  await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(AP) === '' && uciGet(AP, 'system.@system[0].hostname') === 'FluxHIL-AP', 60_000)).toBe(true);
  const now = exportOf(AP);
  expect(CFGS.filter((c) => c !== 'system' && now[c] !== before[c]), 'network/wireless/dhcp/firewall untouched').toEqual([]);
  proof('WZ-ADOPTED', 'a new name changes the system settings only; network, wireless, dhcp and firewall stay byte-identical', 'Adopted AP');
  const gwCtx = await page.context().browser()!.newContext({ ignoreHTTPSErrors: true });
  const gw = await gwCtx.newPage();
  await signIn(gw, GW);
  await openRoute(gw, 'beacons');
  await expect(gw.locator('.main tr').filter({ hasText: AP })).toContainText('In sync', { timeout: 60_000 });
  await gwCtx.close();
  proof('WZ-ADOPTED', 'the Gateway still sees it in sync', 'Adopted AP');
  // The Gateway still sees R2 in sync (its Wi-Fi profile was not touched).
  const nodes = sh(GW, `ubus call flux.mesh nodes '{"refresh":true}'`);
  console.log('WZ-ADOPTED Gateway view of R2:', (nodes.match(/"ip": "192\.168\.1\.2"[\s\S]{0,400}/)?.[0] ?? '').replace(/\s+/g, ' ').slice(0, 300));
  // Back.
  await page.reload();
  await runWizard(page, { hostname: host0 });
  await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(AP) === '' && uciGet(AP, 'system.@system[0].hostname') === host0, 60_000)).toBe(true);
  expect(CFGS.filter((c) => exportOf(AP)[c] !== before[c]), 'exactly as before').toEqual([]);
  proof('WZ-ADOPTED', 'the way back leaves every file as before', 'Adopted AP');
});

test('@mutate @wz WZ-MON Wizard on a Monitored AP with its own Wi-Fi: Internet via LAN, Wi-Fi fields editable, Keep -> its own hostapd + the air; the Gateway untouched', async ({ page }) => {
  test.setTimeout(900_000);
  test.skip(!(IP === AP && mode(AP) === 'monitor'), 'only when driving the Monitored AP');
  const gw0 = exportOf(GW);
  const NEWSSID = 'FluxHIL-MON';
  // Fixture (restored by afterAll from the start snapshot): R2's own 2.4 GHz network on, WPA2/3 lab key.
  sh(AP, `uci set wireless.radio0.disabled=0; uci set wireless.default_radio0.disabled=0; uci set wireless.default_radio0.ssid=FluxHIL-MON0; uci set wireless.default_radio0.encryption=sae-mixed; uci set wireless.default_radio0.key='qv7Rk2mW#z9pLx4'; uci commit wireless; wifi reload`, 120_000);
  expect(await waitFor(() => onAir(GW).includes('FluxHIL-MON0'), 120_000, 10_000), 'fixture on air').toBe(true);
  const fixture = exportOf(AP);
  await signIn(page, AP);
  await openWizard(page);
  await next(page, /Next: Internet/);
  await expect(main(page)).toContainText('gets its internet through the LAN');
  await next(page, /Next: Wi-Fi/);
  await expect(main(page)).not.toContainText('Managed by Gateway');
  await expect(main(page).getByRole('textbox', { name: 'Wi-Fi name (SSID)' }), 'the first band\'s values fill the form').toHaveValue('FluxHIL-MON0');
  const [internet, summary] = await runWizard(page, { ssid: NEWSSID });
  expect(internet).not.toMatch(/Internet connection type/);
  expect(summary).toContain('Through the LAN (unchanged)');
  proof('WZ-MON', 'internet through the LAN; the Wi-Fi fields hold its own values', 'Monitored AP');
  await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(AP) === '', 60_000)).toBe(true);
  const now = exportOf(AP);
  expect(['network', 'dhcp', 'firewall'].filter((c) => now[c] !== fixture[c]), 'WAN/LAN/DHCP/firewall untouched').toEqual([]);
  proof('WZ-MON', 'network, dhcp and firewall stay byte-identical', 'Monitored AP');
  expect(apSsids(AP, true).radio0?.[0]).toBe(NEWSSID);
  expect(await waitFor(() => /^ssid2?="?FluxHIL-MON"?$/m.test(trySh(AP, 'cat /var/run/hostapd-phy0.conf') ?? ''), 60_000), 'hostapd runs it').toBe(true);
  expect(await waitFor(() => onAir(GW).includes(NEWSSID), 120_000, 10_000), 'the Gateway hears it').toBe(true);
  const bssid = sh(AP, "iw dev phy0-ap0 info | sed -n 's/^\\s*addr //p'").trim();
  // Client = the Gateway's 2.4 GHz radio, pinned to R2's BSSID; no DHCP (that client sits on the Gateway itself).
  const join = probeWifi(GW, 'phy0', NEWSSID, 'qv7Rk2mW#z9pLx4', 'psk', false, bssid);
  console.log('WZ-MON join:', JSON.stringify(join).slice(0, 200));
  expect(join.joined, 'a client joins the Monitored AP').toBe(true);
  proof('WZ-MON', 'the new Wi-Fi name is on air on the access point and a client joins it', 'Monitored AP');
  expect(CFGS.filter((c) => exportOf(GW)[c] !== gw0[c]), 'the Gateway is untouched (Monitored = its own router)').toEqual([]);
  proof('WZ-MON', "the Gateway's settings are unchanged", 'Monitored AP');
  expect(uciGet(AP, 'flux.mesh.mode'), 'still monitored').toBe('monitor');
  const kept = exportOf(AP);
  await page.reload();
  await runWizard(page, { ssid: 'FluxHIL-MON2' });
  const dlg = page.locator('[role="dialog"][aria-labelledby="ca-title"]');
  await expect(dlg).toBeVisible({ timeout: 180_000 });
  expect(apSsids(AP, true).radio0?.[0]).toBe('FluxHIL-MON2');
  await dlg.getByRole('button', { name: 'Revert now' }).click();
  await expect(dlg).toBeHidden({ timeout: 120_000 });
  expect(await waitFor(() => CFGS.every((c) => exportOf(AP)[c] === kept[c]), 90_000), 'Revert now').toBe(true);
  await page.reload();
  await runWizard(page, { ssid: 'FluxHIL-MON0' });
  await keepChanges(page, 180_000);
  expect(await waitFor(() => uciChanges(AP) === '' && apSsids(AP, true).radio0?.[0] === 'FluxHIL-MON0', 60_000)).toBe(true);
  expect(CFGS.filter((c) => exportOf(AP)[c] !== fixture[c]), 'the way back').toEqual([]);
  proof('WZ-MON', 'Revert now and the way back leave every file as before', 'Monitored AP');
});

// WZ-PW (approved): a temporary root password through the wizard, verified on the router, then
// REMOVED on both routers (passwd -d) and the blank login re-verified. Never left set.
const TMP_PW = 'FluxHil-Tmp#2026x';
const rootPw = (ip: string) => sh(ip, `awk -F: '$1=="root"{print ($2==""?"empty":"set")}' /etc/shadow`).trim();
const loginOk = (ip: string, pw: string) =>
  /ubus_rpc_session/.test(trySh(ip, `ubus call session login '{"username":"root","password":${JSON.stringify(pw)}}' 2>&1`) ?? '');
function clearRootPasswords() {
  for (const ip of [GW, AP]) {
    if (rootPw(ip) !== 'empty') { console.log(`WZ-PW: removing the temporary root password on ${ip}`); sh(ip, 'passwd -d root >/dev/null 2>&1; true'); }
  }
}
test.afterAll(() => clearRootPasswords());

test('@mutate @wz WZ-PW Wizard sets the root password (only change): router login takes it, blank refused; then removed on both routers', async ({ page, browser }) => {
  test.setTimeout(600_000);
  expect(rootPw(IP), 'starts with no password').toBe('empty');
  const before = exportOf(IP);
  try {
    await signIn(page, IP);
    // Password only: where the bands carry different names, keep them apart (All unified would rename them).
    const seen: string[] = [];
    const tick = setInterval(() => { void page.locator('.toast, [role="dialog"]').allInnerTexts().then((t) => { for (const x of t.map((y) => y.replace(/\s+/g, ' ').trim())) if (x && !seen.includes(x)) seen.push(x); }).catch(() => {}); }, 300);
    const [, summary] = await runWizard(page, { password: TMP_PW, keepBandsApart: true });
    console.log(`WZ-PW review: ${summary.split('\n').slice(0, 30).join(' | ')}`);
    // Nothing else changed: no Keep, the password-only toast.
    await expect.poll(() => seen.join('\n'), { timeout: 60_000 }).toMatch(/Password changed/);
    clearInterval(tick);
    console.log(`WZ-PW UI: ${JSON.stringify(seen).slice(0, 600)}`);
    expect(seen.join('\n'), 'no Keep dialog: nothing else changed').not.toMatch(/Keep these changes/);
    expect(rootPw(IP), 'shadow field set').toBe('set');
    expect(loginOk(IP, TMP_PW), 'rpcd login with the new password').toBe(true);
    expect(loginOk(IP, ''), 'blank login refused').toBe(false);
    provePw('the router takes the new password; an empty one is refused');
    expect(CFGS.filter((c) => exportOf(IP)[c] !== before[c]), 'no config file touched').toEqual([]);
    provePw('no settings file changes');
    expect(uciChanges(IP)).toBe('');
    // A fresh browser signs in to Flux with the new password.
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const p2 = await ctx.newPage();
    await signIn(p2, IP, '', TMP_PW);
    await expect(p2.locator('.main')).toBeVisible();
    provePw('a new sign-in to Flux works with it');
    await ctx.close();
  } finally {
    clearRootPasswords();
  }
  for (const ip of [GW, AP]) {
    expect(rootPw(ip), `${ip} shadow field empty again`).toBe('empty');
    expect(loginOk(ip, ''), `${ip} blank login works again`).toBe(true);
  }
  provePw('afterwards the router has no password again');
});
