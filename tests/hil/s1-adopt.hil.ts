// S1 Gateway + Adopted AP, "joining" stage. Step by step, each step's backend effect is asserted and its
// exact UCI diff printed for review. R1 = Gateway, R2 = the AP being adopted.
import { test, expect } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, uciChanges, waitFor, mainWifi, dropLease } from './lib/router';
import { signIn, openRoute, keepChanges, clickIfShown, pageNotices } from './lib/ui';
import { uciFlat, diffFlat, printDiff } from './lib/diff';
import { probeWifi } from './lib/wifiClient';
import { proofAs } from './lib/proofAs';

test.describe.configure({ mode: 'serial' });

test('@mutate @s1 @s1a S1a Make R1 the Gateway: role controller, steering + 802.11r on its SSIDs; R2 untouched', async ({
  page
}) => {
  test.setTimeout(420_000);
  expect(uciGet(GW, 'flux.mesh.role')).toBe('standalone');
  expect(uciChanges(GW)).toBe('');
  const gw0 = uciFlat(GW);
  const ap0 = uciFlat(AP);
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  const main = page.locator('.main');
  await main.getByRole('button', { name: 'Add', exact: true }).click();
  await main.getByRole('button', { name: 'Make this the Gateway' }).click();
  await expect(page.locator('.toast')).toContainText(/now the mesh Gateway/, { timeout: 30_000 });
  await page.waitForTimeout(5000);

  const d = diffFlat(gw0, uciFlat(GW));
  printDiff('R1 after Make Gateway', d);
  expect(uciGet(GW, 'flux.mesh.role')).toBe('controller');
  expect(uciChanges(GW), 'nothing left staged').toBe('');
  // Only Flux, steering and roaming config may change on the Gateway.
  const touched = new Set([...d.added, ...d.removed, ...d.changed].map((l) => l.split('.')[0]));
  for (const c of touched) expect(['flux', 'usteer', 'wireless', 'dhcp', 'system']).toContain(c);
  expect(diffFlat(ap0, uciFlat(AP)), 'R2 is not touched').toEqual({ added: [], removed: [], changed: [] });
  const mains = sh(
    GW,
    `for s in $(uci show wireless | sed -n 's/^wireless\\.\\([^.]*\\)=wifi-iface$/\\1/p'); do [ "$(uci -q get wireless.$s.mode)" = ap ] && [ "$(uci -q get wireless.$s.network)" = lan ] && echo $s; done; true`
  )
    .split('\n')
    .filter(Boolean);
  expect(mains.length).toBeGreaterThan(0);
  for (const s of mains) {
    expect(uciGet(GW, `wireless.${s}.ieee80211r`), `roaming on ${s}`).toBe('1');
    expect(uciGet(GW, `wireless.${s}.mobility_domain`), s).toMatch(/^[0-9a-f]{4}$/);
  }
  proofAs(
    'S1a',
    'role Gateway in the flux settings and roaming on every main network of the Gateway',
    'Gateway',
    'Adopted AP'
  );
  proofAs('S1a', 'the access point is unchanged', 'Gateway', 'Adopted AP');
  expect(
    await waitFor(
      () => sh(GW, 'pidof usteerd >/dev/null && ubus call usteer get_config >/dev/null && echo runs; true') === 'runs',
      30_000
    )
  ).toBe(true);
  proofAs('S1a', 'steering is set up and running', 'Gateway', 'Adopted AP');
  const main24 = mains.find((s) => uciGet(GW, `wireless.${s}.device`) === 'radio0')!;
  const bssid = sh(GW, 'cat /sys/class/net/phy0-ap0/address').trim();
  for (const kind of ['psk', 'sae'] as const) {
    const got = probeWifi(
      AP,
      'phy0',
      uciGet(GW, `wireless.${main24}.ssid`),
      uciGet(GW, `wireless.${main24}.key`),
      kind,
      false,
      bssid
    );
    expect(got.joined, `${kind}: ${got.detail}`).toBe(true);
  }
  proofAs('S1a', 'WPA2 and WPA3 clients without fast roaming still join', 'Gateway', 'Adopted AP');
  await page.screenshot({ path: 'tests/hil/.results/aria/s1a.png' });
});

async function readyToAdd(page: import('@playwright/test').Page, mode: 'Adopted AP' | 'Monitored AP') {
  await signIn(page, GW);
  await openRoute(page, 'beacons');
  const main = page.locator('.main');
  await page.locator('.ra-card').getByRole('button', { name: /^Add / }).first().click({ timeout: 30_000 });
  await main.getByRole('button', { name: mode, exact: true }).click();
  await main.getByPlaceholder(/Root password/).fill('');
  await main.getByRole('button', { name: 'Add', exact: true }).last().click();
}

test('@mutate @s1 S1b-NP Ready to add -> Adopted AP while R2 still routes: refused with a reason; nothing changes', async ({
  page
}) => {
  const gw0 = uciFlat(GW);
  const ap0 = uciFlat(AP);
  await readyToAdd(page, 'Adopted AP');
  const msg = page.locator('.toast, .main [role="alert"], .main .err').or(pageNotices(page)).first();
  await expect(msg).toBeVisible({ timeout: 90_000 });
  const text =
    (await page.locator('.toast').allInnerTexts()).join(' | ') +
    ' | ' +
    (await page.locator('.main').innerText()).slice(0, 0);
  console.log('S1b-NP message:', text);
  expect(text, 'the page says what to do first').toContain('Prepare as access point');
  await page.waitForTimeout(3000);
  printDiff('R1 after refused adopt', diffFlat(gw0, uciFlat(GW)));
  printDiff('R2 after refused adopt', diffFlat(ap0, uciFlat(AP)));
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 still standalone').toBe('standalone');
  expect(diffFlat(ap0, uciFlat(AP)), 'R2 config unchanged').toEqual({ added: [], removed: [], changed: [] });
  expect(uciChanges(AP)).toBe('');
  proofAs(
    'S1b-NP',
    'a router that still routes is not adopted; the page says to prepare it first',
    'Gateway',
    'Adopted AP'
  );
  proofAs('S1b-NP', 'its settings are unchanged', 'Gateway', 'Adopted AP');
});

test('@mutate @s1 S1c R2 Operation Mode -> Wired Access Point (form defaults), confirmed: what really changes on R2', async ({
  page
}) => {
  test.setTimeout(420_000);
  expect(uciChanges(AP)).toBe('');
  const ap0 = uciFlat(AP);
  await signIn(page, AP);
  await openRoute(page, 'operation-mode');
  // Re-run safe: when a previous run already made R2 a Wired AP, only the checks below run again.
  if (!(uciGet(AP, 'network.wan.disabled') === '1' && uciGet(AP, 'dhcp.lan.ignore') === '1')) {
    const main = page.locator('.main');
    await main.getByRole('button', { name: /^Wired Access Point/ }).click();
    await main.getByRole('button', { name: 'Enable Wired Access Point Mode' }).click();
    await clickIfShown(
      page
        .getByRole('dialog')
        .getByRole('button', { name: /Apply|Enable|Switch|Continue|Confirm/ })
        .last(),
      8000
    );
    const shown = await keepChanges(page, 150_000);
    console.log('S1c confirm dialog:', shown.replace(/\s+/g, ' ').slice(0, 300));
    await page.waitForTimeout(20_000);
  }

  const d = diffFlat(ap0, uciFlat(AP));
  printDiff('R2 after Wired AP', d);
  expect(uciChanges(AP)).toBe('');
  expect(uciGet(AP, 'network.lan.proto')).toBe('static');
  expect((await page.locator('.toast').allInnerTexts()).join(' '), 'Keep did not end in a revert').not.toMatch(
    /not kept|restor/i
  );
  expect(uciGet(AP, 'network.lan.gateway')).toBe(GW);
  expect(uciGet(AP, 'network.lan.dns')).toBe(GW);
  expect(uciGet(AP, 'network.wan.disabled')).toBe('1');
  expect(uciGet(AP, 'dhcp.lan.ignore')).toBe('1');
  expect(sh(AP, 'uci -q get wireless.wifinet2 || echo gone'), 'Wi-Fi uplink removed').toBe('gone');
  // Live state: default route via the Gateway, no DHCP server on R2's LAN, internet through R1.
  expect(sh(AP, 'ip route show default')).toContain(`via ${GW} dev br-lan`);
  expect(sh(AP, 'cat /var/etc/dnsmasq.conf.* 2>/dev/null | grep -c "^dhcp-range" || true'), 'R2 serves no DHCP').toBe(
    '0'
  );
  expect(sh(AP, 'ping -c2 -W3 1.0.0.1 >/dev/null && echo ok || echo no')).toBe('ok');
  console.log('R2 routes:\n' + sh(AP, 'ip route'));
  console.log(
    'R2 dnsmasq running:',
    sh(AP, 'pgrep dnsmasq >/dev/null && echo yes || echo no'),
    '| fw4 table:',
    sh(AP, 'nft list tables | tr "\\n" " "')
  );
  console.log('R2 wifi-ifaces:\n' + sh(AP, `iw dev | grep -E "Interface|ssid|type" || echo none`));
});

test('@mutate @s1 @s1d S1d Ready to add -> Adopted AP (blank password): R2 joins, follows the Gateway Wi-Fi profile, radios run it', async ({
  page
}) => {
  test.setTimeout(420_000);
  expect(uciGet(AP, 'flux.mesh.role')).toBe('standalone');
  expect(uciChanges(AP)).toBe('');
  const gw0 = uciFlat(GW);
  const ap0 = uciFlat(AP);
  await readyToAdd(page, 'Adopted AP');
  await expect(
    page
      .locator('.toast')
      .filter({ hasText: /adopt|added|joined/i })
      .first()
  ).toBeVisible({ timeout: 120_000 });
  console.log('S1d toasts:', (await page.locator('.toast').allInnerTexts()).join(' | '));
  // The Beacon then re-applies the Gateway profile and restarts Wi-Fi: let it settle.
  await waitFor(() => uciGet(AP, 'flux.mesh.mode') === 'adopt' && uciChanges(AP) === '', 90_000, 3000);
  await page.waitForTimeout(25_000);

  printDiff('R1 after adopt', diffFlat(gw0, uciFlat(GW)));
  printDiff('R2 after adopt', diffFlat(ap0, uciFlat(AP)));
  expect(uciGet(AP, 'flux.mesh.role')).toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  expect(uciGet(AP, 'flux.mesh.gateway_ip')).toBe(GW);
  proofAs('S1d', "the access point holds role, mode and the Gateway's address", 'Gateway', 'Adopted AP');
  expect(uciGet(AP, 'flux.mesh.mesh_id')).toBe(uciGet(GW, 'flux.mesh.mesh_id') || 'flux');
  expect(uciChanges(GW)).toBe('');

  // Profile: every Gateway SSID runs on R2 with the same name, security and 802.11r mobility domain.
  const ssidsGw = sh(GW, `iw dev | sed -n 's/^\\s*ssid //p' | grep -v "^Restricted AirSpace$" | sort`);
  const ssidsAp = sh(AP, `iw dev | sed -n 's/^\\s*ssid //p' | sort`);
  console.log('GW SSIDs:', ssidsGw.split('\n'), '| AP SSIDs:', ssidsAp.split('\n'));
  expect(ssidsAp).toBe(ssidsGw);
  for (const phy of ['phy0', 'phy1']) {
    const g = sh(
      GW,
      `grep -E "^(ssid2?|wpa_key_mgmt|mobility_domain|ieee80211w)=" /var/run/hostapd-${phy}.conf || true`
    );
    const a = sh(
      AP,
      `grep -E "^(ssid2?|wpa_key_mgmt|mobility_domain|ieee80211w)=" /var/run/hostapd-${phy}.conf || true`
    );
    expect(a, `${phy} hostapd security matches the Gateway`).toBe(g);
  }
  proofAs('S1d', 'both radios run them on air', 'Gateway', 'Adopted AP');
  for (const radio of ['radio0', 'radio1']) {
    const [g, a] = [mainWifi(GW, radio), mainWifi(AP, radio)];
    for (const o of ['ssid', 'encryption', 'ieee80211r', 'mobility_domain'])
      expect(uciGet(AP, `${a}.${o}`), `${radio} ${o}`).toBe(uciGet(GW, `${g}.${o}`));
    expect(uciGet(AP, `${a}.key`) === uciGet(GW, `${g}.key`), `${radio}: the Gateway's password`).toBe(true);
    expect(uciGet(AP, `wireless.${radio}.country`)).toBe(uciGet(GW, `wireless.${radio}.country`));
  }
  const country = uciGet(GW, 'wireless.radio0.country');
  if (country) expect(sh(AP, 'iw reg get | grep -m1 country'), 'country in the kernel').toContain(country);
  expect(uciGet(AP, 'system.ntp.server').split(' ')[0], 'the time comes from the Gateway').toBe(GW);
  proofAs('S1d', "names, passwords, roaming, country and time server are the Gateway's", 'Gateway', 'Adopted AP');
  await openRoute(page, 'beacons');
  await expect(page.locator('.main tr').filter({ hasText: AP })).toContainText('Adopted AP', { timeout: 90_000 });
  proofAs('S1d', 'the Gateway lists it as Adopted AP', 'Gateway', 'Adopted AP');
  await page.screenshot({ path: 'tests/hil/.results/aria/s1d.png' });
});

const apBssid = (phy: string) => sh(AP, `cat /sys/class/net/${phy}-ap0/address`).trim();

test('@mutate @s1 @s1e S1e Clients join the Adopted AP itself (pinned BSSID): WPA2 + WPA3, lease from the Gateway', () => {
  test.setTimeout(300_000);
  expect(uciGet(AP, 'flux.mesh.mode')).toBe('adopt');
  // R1 is the client, pinned to R2's own radios, so the Gateway's identical SSID cannot answer instead.
  const b24 = apBssid('phy0');
  // The Gateway's own 2.4 GHz Main Wi-Fi, whatever it is called today (the key is never printed).
  const main24 = Object.values(
    JSON.parse(sh(GW, `ubus call uci get '{"config":"wireless"}'`)).values as Record<string, Record<string, string>>
  ).find(
    (w) =>
      w['.type'] === 'wifi-iface' &&
      w.device === 'radio0' &&
      w.mode === 'ap' &&
      w.network === 'lan' &&
      w.disabled !== '1'
  );
  if (!main24?.ssid || !main24.key) throw new Error('the Gateway has no 2.4 GHz Main Wi-Fi with a key');
  const [SSID, KEY] = [main24.ssid, main24.key];
  const psk = probeWifi(GW, 'phy0', SSID, KEY, 'psk', true, b24);
  console.log('2.4 WPA2 on R2', psk.bssid, psk.joined, psk.lease, psk.leaseServer);
  expect(psk.joined, psk.detail).toBe(true);
  expect(psk.leaseServer, 'DHCP comes from the Gateway, not the AP').toBe(GW);
  proofAs('S1e', "the client's address comes from the Gateway", 'Gateway', 'Adopted AP');
  const sae = probeWifi(GW, 'phy0', SSID, KEY, 'sae', false, b24);
  expect(sae.joined, sae.detail).toBe(true);
  proofAs('S1e', "a WPA2 and a WPA3 client join the access point's own radio", 'Gateway', 'Adopted AP');
  const wrong = probeWifi(GW, 'phy0', SSID, 'wrong-key-123!', 'psk', false, b24);
  expect(wrong.joined, 'wrong key refused on the AP').toBe(false);
  proofAs('S1e', 'a wrong password is refused', 'Gateway', 'Adopted AP');
  // Asked over the cable from either side: a router never answers itself, so each side shows what the other one gives.
  const ask = (ip: string) => trySh(ip, 'udhcpc -i br-lan -n -q -t 3 -T 2 -s /bin/true 2>&1; true', 30_000) ?? '';
  const mac = sh(AP, 'cat /sys/class/net/br-lan/address').trim();
  try {
    expect(ask(AP), 'the Gateway gives an address').toContain(`obtained from ${GW}`);
    expect(ask(GW), 'the access point gives none').toMatch(/no lease/);
  } finally {
    dropLease(GW, mac);
  }
  proofAs('S1e', 'only the Gateway answers a wired device that asks for an address', 'Gateway', 'Adopted AP');
});
