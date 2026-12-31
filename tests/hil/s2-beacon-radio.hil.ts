// Beacons > Manage > Radio Tuning of an Adopted AP, from the Gateway (BCN-15). The radio changed is R2's 2.4 GHz one;
// the device that must come back is the Gateway's 2.4 GHz radio as a client of R2.
import { expect, test, type Page } from '@playwright/test';
import { qrSvgData, wifiQrPayload } from '../../src/lib/qr';
import { apBssidOf } from './lib/dut';
import { diffFlat, uciFlat } from './lib/diff';
import {
  letItExpire,
  main,
  manageBand,
  manageTab,
  needMode,
  onAir,
  openManage,
  putLab,
  takeLab,
  type Lab
} from './lib/manage';
import { proofBoth } from './lib/proof';
import { AP, GW, changedConfigs, configSnapshot, mainWifi, sh, uciGet, waitFor } from './lib/router';
import { clickIfShown, keepChanges, openRoute } from './lib/ui';
import { cleanupProbe, probeWifi } from './lib/wifiClient';

const RADIO = 'wireless.radio0';
let lab: Lab;
test.beforeEach(() => {
  needMode('adopt');
  lab = takeLab();
});
test.afterEach(() => {
  if (!lab) return;
  test.setTimeout(test.info().timeout + 180_000);
  cleanupProbe(GW);
  putLab(lab);
});

const applyButton = (page: Page) => main(page).getByRole('button', { name: 'Apply', exact: true });
const power = (page: Page) => main(page).locator('#ap-wifi-tx');
async function apply(page: Page): Promise<void> {
  await expect(applyButton(page)).toBeEnabled();
  await applyButton(page).click();
  await clickIfShown(page.getByRole('button', { name: 'Apply with rollback timer' }), 5000);
}
async function applyAndKeep(page: Page): Promise<void> {
  await apply(page);
  await keepChanges(page, 150_000);
}
async function openAdvanced(page: Page): Promise<void> {
  await main(page)
    .locator('details.adv')
    .evaluateAll((ds) => ds.forEach((d) => ((d as HTMLDetailsElement).open = true)));
}
/** What differs on R2 from `start`, as "option" names of radio0; anything else fails. */
function radioChanges(start: Map<string, string>): string[] {
  const d = diffFlat(start, uciFlat(AP, ['wireless']));
  const names = [...d.added, ...d.changed, ...d.removed].map((l) => l.split(/[=:]/)[0]!.trim());
  expect(
    names.filter((n) => !n.startsWith(`${RADIO}.`)),
    'only the 2.4 GHz radio is changed'
  ).toEqual([]);
  return names.map((n) => n.slice(RADIO.length + 1)).sort();
}
function join(): void {
  const sec = mainWifi(AP, 'radio0');
  const ssid = uciGet(AP, `${sec}.ssid`);
  // Right after the radio starts a first try can go wrong; every device tries again by itself.
  let got = probeWifi(GW, 'phy0', ssid, uciGet(AP, `${sec}.key`), 'psk', true, apBssidOf(AP, ssid, 'phy0'));
  for (let i = 0; i < 2 && !(got.joined && got.lease !== ''); i++)
    got = probeWifi(GW, 'phy0', ssid, uciGet(AP, `${sec}.key`), 'psk', true, apBssidOf(AP, ssid, 'phy0'));
  expect(got.joined && got.lease !== '', `a device joins R2 and gets an address\n${got.detail}`).toBe(true);
}

test('@mutate @bcnradio BCN-15 channel, width, power and the radio switch of an Adopted AP', async ({ page }) => {
  test.setTimeout(1_500_000);
  const start = uciFlat(AP, ['wireless']);
  await openManage(page, 'overview');
  await manageBand(page, '2.4 GHz');
  await openAdvanced(page);

  const sec = mainWifi(AP, 'radio0');
  const ssid = uciGet(AP, `${sec}.ssid`);
  expect(ssid, "R2 runs the Gateway's name").toBe(uciGet(GW, `${mainWifi(GW, 'radio0')}.ssid`));
  await expect(main(page).locator('dl dt', { hasText: ssid }).first()).toBeVisible();
  await expect(main(page)).toContainText('Managed by Gateway');
  for (const id of ['#ap-ssid', '#ap-key', '#ap-enc'])
    await expect(main(page).locator(id), `${id} is not offered`).toHaveCount(0);
  await expect(main(page).getByRole('button', { name: /Add SSID|Delete SSID/ })).toHaveCount(0);
  await expect(main(page).locator('details.adv select:not(#ap-wifi-tx)').first(), 'country').toBeDisabled();
  proofBoth('BCN-15', "names, passwords and security are shown as the Gateway's and cannot be changed");

  // Revert.
  const chan0 = await main(page).locator('#ap-wifi-ch').inputValue();
  const power0 = await power(page).inputValue();
  const chan = chan0 === '6' ? '11' : '6';
  await expect(applyButton(page)).toBeDisabled();
  await main(page).locator('#ap-wifi-ch').selectOption(chan);
  await power(page).selectOption('10');
  await expect(applyButton(page)).toBeEnabled();
  await main(page).getByRole('button', { name: 'Revert', exact: true }).click();
  await expect(main(page).locator('#ap-wifi-ch')).toHaveValue(chan0);
  await expect(power(page)).toHaveValue(power0);
  await expect(applyButton(page)).toBeDisabled();
  expect(changedConfigs(lab.ap, configSnapshot(AP)), 'nothing written').toEqual([]);
  proofBoth('BCN-15', 'Revert in the panel puts the fields back and writes nothing');

  // Channel, width and power together.
  const width = main(page).getByLabel('Channel width');
  const width0 = (await width.locator('option:checked').innerText()).trim();
  const widthTo = width0.startsWith('20') ? '40' : '20';
  await main(page).locator('#ap-wifi-ch').selectOption(chan);
  await width.selectOption({ label: `${widthTo} MHz` });
  await power(page).selectOption('10');
  await applyAndKeep(page);
  expect(radioChanges(start).filter((o) => o !== 'noscan')).toEqual(['channel', 'htmode', 'txpower']);
  expect(uciGet(AP, `${RADIO}.channel`)).toBe(chan);
  expect(uciGet(AP, `${RADIO}.htmode`)).toMatch(new RegExp(`${widthTo}$`));
  expect(uciGet(AP, `${RADIO}.txpower`)).toBe('10');
  expect(
    await waitFor(() => {
      const air = onAir(AP, 'phy0');
      return air?.channel === chan && air.power <= 10;
    }, 90_000),
    `channel ${chan} with at most 10 dBm on air`
  ).toBe(true);
  // A radio falls back to 20 MHz next to other networks: the width it was told to use is in hostapd.
  const ht = sh(AP, "sed -n 's/^ht_capab=//p' /var/run/hostapd-phy0.conf | head -1");
  expect(/\[HT40[+-]\]/.test(ht), `hostapd is set to ${widthTo} MHz (${ht})`).toBe(widthTo === '40');
  proofBoth('BCN-15', "channel, width and power are set on the access point's radio and on air");

  // Power 0 is a value, not "nothing".
  await manageBand(page, '2.4 GHz');
  await openAdvanced(page);
  await power(page).selectOption('0');
  await applyAndKeep(page);
  expect(uciGet(AP, `${RADIO}.txpower`)).toBe('0');
  expect(await waitFor(() => (onAir(AP, 'phy0')?.power ?? 99) <= 3, 60_000), 'lowest power on air').toBe(true);
  await manageBand(page, '2.4 GHz');
  await openAdvanced(page);
  await expect(power(page)).toHaveValue('0');
  await power(page).selectOption('');
  await applyAndKeep(page);
  expect(sh(AP, `uci -q get ${RADIO}.txpower || echo none`)).toBe('none');
  expect(await waitFor(() => (onAir(AP, 'phy0')?.power ?? 0) > 10, 60_000), 'full power again').toBe(true);
  proofBoth('BCN-15', 'power 0 is written and sent as 0 dBm; Auto removes the option');

  // The radio switch.
  await manageBand(page, '2.4 GHz');
  const on = main(page).getByRole('checkbox', { name: 'Enable 2.4 GHz radio' });
  await on.uncheck({ force: true });
  await applyAndKeep(page);
  expect(uciGet(AP, `${RADIO}.disabled`)).toBe('1');
  expect(await waitFor(() => !sh(AP, 'iw dev').includes('phy0-ap0'), 60_000), 'the band is off').toBe(true);
  expect(onAir(AP, 'phy1'), '5 GHz stays on').not.toBeNull();
  await manageBand(page, '2.4 GHz');
  await on.check({ force: true });
  await applyAndKeep(page);
  expect(uciGet(AP, `${RADIO}.disabled`)).not.toBe('1');
  expect(await waitFor(() => onAir(AP, 'phy0') !== null, 90_000), 'the band is on').toBe(true);
  join();
  proofBoth('BCN-15', 'the radio switch turns the band off and on again; its clients come back');

  // The name and password that a phone gets from the code.
  await manageBand(page, '2.4 GHz');
  await main(page).getByRole('button', { name: 'Share QR' }).click();
  const dialog = page.getByRole('dialog', { name: 'Join Wi-Fi via QR Code' });
  await expect(dialog).toContainText(ssid);
  const payload = wifiQrPayload(
    ssid,
    uciGet(AP, `${sec}.key`),
    uciGet(AP, `${sec}.encryption`),
    uciGet(AP, `${sec}.hidden`) === '1'
  );
  const drawn = await dialog
    .locator('svg[role=img] path')
    .evaluateAll((ps) => ps.map((p) => p.getAttribute('d')).join(''));
  expect(drawn === qrSvgData(payload)!.path, "the code is that of R2's name and password").toBe(true);
  proofBoth('BCN-15', 'Share QR holds the name and password that join this access point');
  await dialog.getByRole('button', { name: 'Done' }).click();

  expect(changedConfigs(lab.gw, configSnapshot(GW)), "the Gateway's files").toEqual([]);
  await openRoute(page, 'beacons');
  const row = main(page).locator('tr').filter({ hasText: AP });
  await expect(row).toContainText('In sync', { timeout: 60_000 });
  await expect(row).not.toContainText('Out of sync');
  proofBoth('BCN-15', "the access point stays in sync; the Gateway's own wireless settings are unchanged");
});

test('@mutate @bcnradio BCN-15 radio settings of an Adopted AP that are not kept', async ({ page }) => {
  test.setTimeout(500_000);
  await openManage(page, 'overview');
  await manageBand(page, '2.4 GHz');
  const air0 = onAir(AP, 'phy0')!;
  const chan = air0.channel === '6' ? '11' : '6';
  await main(page).locator('#ap-wifi-ch').selectOption(chan);
  await apply(page);
  expect(await waitFor(() => onAir(AP, 'phy0')?.channel === chan, 60_000), 'the new channel is on air').toBe(true);
  await letItExpire(page, lab.ap);
  expect(
    await waitFor(() => {
      const now = onAir(AP, 'phy0');
      return now?.channel === air0.channel && now.width === air0.width;
    }, 90_000),
    'the old radio settings are on air'
  ).toBe(true);
  await manageTab(page, 'overview');
  await manageBand(page, '2.4 GHz');
  await expect(main(page).locator('#ap-wifi-ch')).not.toHaveValue(chan);
  proofBoth('BCN-15', 'not kept in time: the old radio settings are on air again');
});
