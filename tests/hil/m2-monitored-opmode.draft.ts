// Gateway + Monitored AP, "joined" stage, on R2's own Flux: Wi-Fi & Mesh > Operation Mode, READ-ONLY.
//  OPMODE-MON  The page shows R2's real mode and settings: Wired Access Point is the Active card (R2's lan
//              hands out no addresses, no Wi-Fi uplink); Router address / Subnet mask / Gateway address /
//              DNS server(s) = R2's network.lan; "Include WAN port as LAN/uplink" = R2's wan port in the lan
//              bridge; "Turn off DHCP & firewall" = firewall or odhcpd disabled at boot; Update is off while
//              nothing changed. Disable opens "Disable Access Point mode?" and is cancelled; a DNS chip
//              removed and typed back turns Update on and off again; the Gateway and Wireless cards only
//              show their panels. NOTHING is applied: Update / Switch to Gateway Mode / Enable … are never
//              pressed (a mode switch while monitored is lockout-capable and needs the user's approval,
//              PLAN-AP-COLUMNS.md). R2's /etc/config unchanged, nothing staged.
//  OPMODE-MON-RB (user-approved, lockout-capable) Switch to Gateway Mode on the Monitored AP is APPLIED
//              and never kept: the change really reaches R2 (dhcp.lan.ignore=0, wan enabled) during the
//              window, then rpcd rolls it back: R2's /etc/config byte-exact, still Monitored, the Gateway
//              still sees it online. Run twice: as the lab is, and with firewall + odhcpd off at boot
//              ("Turn off DHCP & firewall"), whose boot state must also survive the rolled-back switch.
// Needs R2 monitored (m-monitored M1).
import { test, expect, type Page } from '@playwright/test';
import { GW, AP, sh, trySh, uciGet, uciChanges, configSnapshot, changedConfigs, waitFor } from './lib/router';
import { proof } from './lib/proof';
import { signIn, openRoute } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const prefixToMask = (p: number) => [24, 16, 8, 0].map((s) => ((0xffffffff << (32 - p)) >>> s) & 255).join('.');
const enabledAtBoot = (svc: string) => trySh(AP, `/etc/init.d/${svc} enabled && echo y`) === 'y';

test.beforeAll(() => {
  expect(uciGet(AP, 'flux.mesh.role'), 'R2 is in the mesh (run M1 first)').toBe('agent');
  expect(uciGet(AP, 'flux.mesh.mode'), 'R2 is a Monitored AP').toBe('monitor');
  expect(uciGet(AP, 'flux.mesh.gateway_ip')).toBe(GW);
  expect(uciChanges(AP), 'R2 starts clean').toBe('');
});

test("@monopmode OPMODE-MON Monitored AP Operation Mode: form = R2's uci; Disable / DNS edit / other cards without applying; read-only", async ({
  page
}) => {
  test.setTimeout(240_000);
  const cfg0 = configSnapshot(AP);
  // R2's own state, as the page reads it (src/lib/apMode.ts).
  const [ip, cidr] = uciGet(AP, 'network.lan.ipaddr').split('/');
  const mask = uciGet(AP, 'network.lan.netmask') || (cidr ? prefixToMask(Number(cidr)) : '255.255.255.0');
  const gw = uciGet(AP, 'network.lan.gateway');
  const dns = uciGet(AP, 'network.lan.dns').split(/\s+/).filter(Boolean);
  const wiredAp = uciGet(AP, 'dhcp.lan.ignore') === '1';
  const sta = sh(AP, 'uci show wireless | grep -c "\\.mode=\'sta\'" || true').trim() !== '0';
  const wanDev = uciGet(AP, 'network.wan.device');
  const lanDev = uciGet(AP, 'network.lan.device') || 'br-lan';
  const brSec = sh(
    AP,
    `uci show network | sed -n "s/^network\\.\\([^.]*\\)\\.name='${lanDev}'$/\\1/p" | head -1`
  ).trim();
  const ports = brSec ? uciGet(AP, `network.${brSec}.ports`).split(/\s+/) : [];
  const servicesOff = !enabledAtBoot('firewall') || !enabledAtBoot('odhcpd');
  console.log(
    `OPMODE-MON R2: lan ${ip}/${mask} gw=${gw || '-'} dns=${dns.join(',') || '-'} dhcpOff=${wiredAp} sta=${sta} wan=${wanDev || '-'} in ${brSec || '-'}=${ports.includes(wanDev)} servicesOff=${servicesOff}`
  );
  expect(wiredAp && !sta, 'lab: R2 is a Wired AP (S1c)').toBe(true);

  await signIn(page, AP);
  await openRoute(page, 'operation-mode');
  await expect(main(page)).not.toContainText('Managed by Gateway', { timeout: 30_000 });
  const card = (name: string) => main(page).getByRole('button', { name: new RegExp(`^${name}`) });
  await expect(card('Wired Access Point'), 'Wired AP is the Active mode').toContainText('Active', { timeout: 30_000 });
  await expect(card('Gateway')).not.toContainText('Active');
  await expect(card('Wireless AP / Bridge')).not.toContainText('Active');
  await expect(main(page).getByRole('heading', { name: 'Wired Access Point Settings' })).toBeVisible();

  await expect(main(page).getByRole('combobox', { name: 'Router address on main network' })).toHaveValue(
    uciGet(AP, 'network.lan.proto') === 'dhcp' ? 'dhcp' : 'static'
  );
  await expect(main(page).getByRole('textbox', { name: 'Router address' })).toHaveValue(ip!);
  await expect(main(page).getByRole('textbox', { name: 'Subnet mask' })).toHaveValue(mask);
  await expect(main(page).getByRole('textbox', { name: 'Gateway address' })).toHaveValue(gw || '192.168.1.1');
  for (const d of dns.length ? dns : [gw || '192.168.1.1'])
    await expect(main(page).getByRole('button', { name: `Remove ${d}`, exact: true }), `DNS chip ${d}`).toBeVisible();
  const wan = main(page).getByRole('checkbox', { name: 'Include WAN port as LAN/uplink' });
  if (await wan.count()) await expect(wan).toBeChecked({ checked: ports.includes(wanDev) });
  else console.log('OPMODE-MON: WAN port cannot be bridged on this hardware (hint shown)');
  await expect(main(page).getByRole('checkbox', { name: 'Turn off DHCP & firewall' })).toBeChecked({
    checked: servicesOff
  });
  const update = main(page).getByRole('button', { name: 'Update', exact: true });
  await expect(update, 'nothing changed yet').toBeDisabled();
  proof('OPMODE-MON', 'Wired Access Point is active and the form shows the settings of the router', 'Monitored AP');

  // Disable: asks, cancelled.
  await main(page).getByRole('button', { name: 'Disable', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: 'Disable Access Point mode?' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Disable & switch to Gateway' })).toBeVisible();
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toBeHidden();
  proof('OPMODE-MON', 'Disable asks first, Cancel changes nothing', 'Monitored AP');

  // A DNS chip removed → Update on; typed back → Update off again (never pressed).
  const last = dns.length ? dns[dns.length - 1]! : gw || '192.168.1.1';
  await main(page)
    .getByRole('button', { name: `Remove ${last}`, exact: true })
    .click();
  await expect(update, 'a change enables Update').toBeEnabled();
  const box = main(page).getByRole('textbox', { name: 'DNS server(s)' });
  await box.fill(last);
  await box.press('Enter');
  await expect(main(page).getByRole('button', { name: `Remove ${last}`, exact: true })).toBeVisible();
  await expect(update, "back to R2's value: nothing to update").toBeDisabled();
  proof('OPMODE-MON', 'Update is off until something changed', 'Monitored AP');

  // The other cards only show their panels.
  await card('Gateway').click();
  await expect(main(page).getByRole('heading', { name: 'Gateway Mode' })).toBeVisible();
  await expect(main(page).getByRole('button', { name: 'Switch to Gateway Mode' })).toBeVisible();
  await card('Wireless AP / Bridge').click();
  await expect(main(page).getByRole('heading', { name: 'Wireless Backhaul Setup' })).toBeVisible();
  await card('Wired Access Point').click();
  await expect(main(page).getByRole('heading', { name: 'Wired Access Point Settings' })).toBeVisible();

  expect(uciChanges(AP), 'nothing staged').toBe('');
  expect(changedConfigs(cfg0, configSnapshot(AP)), 'R2 /etc/config unchanged').toEqual([]);
  proof('OPMODE-MON', 'the other cards only show their panels', 'Monitored AP');
  proof('OPMODE-MON', 'nothing is written', 'Monitored AP');
  expect(uciGet(AP, 'flux.mesh.mode'), 'still Monitored').toBe('monitor');
});

const bootState = () =>
  ['firewall', 'odhcpd', 'dnsmasq'].map((v) => `${v}=${enabledAtBoot(v) ? 'on' : 'off'}`).join(' ');
const sessions = () => sh(AP, 'ls /var/run/rpcd 2>/dev/null | grep "^uci-" || true').trim().split('\n').filter(Boolean);

async function unkeptSwitch(page: Page, label: string): Promise<void> {
  const cfg0 = configSnapshot(AP);
  const boot0 = bootState();
  const s0 = sessions();
  console.log(`OPMODE-MON-RB ${label}: boot ${boot0}`);
  await signIn(page, AP);
  await openRoute(page, 'operation-mode');
  await main(page)
    .getByRole('button', { name: /^Gateway/ })
    .click();
  await expect(main(page).getByRole('heading', { name: 'Gateway Mode' })).toBeVisible({ timeout: 30_000 });
  const ip = main(page).locator('.panel').filter({ hasText: 'Gateway Mode' }).locator('input').first();
  await expect(ip, 'restores R2 at its own address').toHaveValue(AP);
  const seen: string[] = [];
  const tick = setInterval(() => {
    void page
      .locator('.toast, [role="dialog"]')
      .allInnerTexts()
      .then((t) => {
        for (const x of t.map((y) => y.replace(/\s+/g, ' ').trim())) if (x && !seen.includes(x)) seen.push(x);
      })
      .catch(() => {});
  }, 500);
  await main(page).getByRole('button', { name: 'Switch to Gateway Mode' }).click();
  const dlg = page.getByRole('dialog', { name: 'Keep these changes?' });
  await expect(dlg).toBeVisible({ timeout: 60_000 });
  // The switch is live on R2 while the window runs (not a front-end promise).
  expect(await waitFor(() => uciGet(AP, 'dhcp.lan.ignore') === '0', 30_000), 'applied: DHCP server on').toBe(true);
  expect(uciGet(AP, 'network.wan.disabled'), 'applied: wan enabled').toBe('0');
  // Never kept: rpcd restores the previous settings by itself.
  expect(await waitFor(() => uciGet(AP, 'dhcp.lan.ignore') === '1', 180_000, 3000), 'rolled back on R2').toBe(true);
  await page.waitForTimeout(15_000);
  clearInterval(tick);
  console.log(`OPMODE-MON-RB ${label} UI: ${JSON.stringify(seen).slice(0, 900)}`);
  expect(seen.join('\n'), 'Flux tells the user the change was not kept').toMatch(/not kept|restor/i);
  // rpcd puts the rolled-back change back into this test's own session staging: drop only those.
  for (const d of sessions()) if (!s0.includes(d)) trySh(AP, `rm -rf /var/run/rpcd/${d}`);
  expect(changedConfigs(cfg0, configSnapshot(AP)), `${label}: R2 /etc/config byte-exact`).toEqual([]);
  expect(uciChanges(AP), 'nothing staged').toBe('');
  expect(bootState(), `${label}: boot state of the services as before`).toBe(boot0);
  expect(uciGet(AP, 'flux.mesh.mode'), 'still Monitored').toBe('monitor');
  const online = await waitFor(
    () =>
      /"ip":\s*"192\.168\.1\.2"[^}]*"online":\s*true/.test(
        sh(GW, `ubus call flux.mesh nodes '{"refresh":true}' | tr -d '\n\t'`)
      ),
    60_000,
    5000
  );
  expect(online, 'the Gateway sees R2 online').toBe(true);
}

test('@mutate @monopmode OPMODE-MON-RB Switch to Gateway Mode applied, never kept: rolls back byte-exact (lab state, then services off at boot)', async ({
  page
}) => {
  test.setTimeout(900_000);
  await unkeptSwitch(page, 'lab');
  const off = ['firewall', 'odhcpd'].filter((v) => enabledAtBoot(v));
  try {
    for (const v of off) sh(AP, `/etc/init.d/${v} disable`);
    await unkeptSwitch(page, 'services off at boot');
  } finally {
    for (const v of off) trySh(AP, `/etc/init.d/${v} enable`);
  }
  expect(bootState(), 'lab boot state back').toBe('firewall=on odhcpd=on dnsmasq=on');
  proof('OPMODE-MON-RB', 'the switch really reaches the router while the countdown runs', 'Monitored AP');
  proof('OPMODE-MON-RB', 'not kept: every setting as before, the page says so', 'Monitored AP');
  proof('OPMODE-MON-RB', 'with firewall and DHCPv6 service off at boot they stay off', 'Monitored AP');
  proof('OPMODE-MON-RB', 'still monitored, the Gateway sees it online', 'Monitored AP');
});
