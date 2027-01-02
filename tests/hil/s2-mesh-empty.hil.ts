// U-MESH-EMPTY HIL (ME1), user bug 2026-12-24: on the Gateway, deleting the 2.4 GHz network removed it on the
// Adopted AP, but then deleting the 5 GHz network (the last main one) never reached it: sync refused an empty
// profile. Fix (user decision "mirror it"): the Gateway sends an explicit no_networks profile and the AP removes
// its main Wi-Fi too; the delete dialog warns first. This replays the user's steps in the UI and checks R2's
// UCI + hostapd after each, then puts R1's two networks back and syncs R2 to its start state, byte-exact.
// Needs R1 = Gateway with main networks on both bands (one each), R2 = Adopted AP.
// Run: npm run hil -- --project=desktop --grep @meshempty
import { test, expect, type Page } from '@playwright/test';
import { AP, GW, sh, shIn, uciChanges, waitFor } from './lib/router';
import { proofBoth } from './lib/proof';
import { clickIfShown, keepChanges, openBand, openRoute, signIn, toasts, useGatewayPassword } from './lib/ui';

const main = (page: Page) => page.locator('.main');
const raw = (ip: string) => sh(ip, 'cat /etc/config/wireless; echo .').slice(0, -1);
const sortedUci = (ip: string) => sh(ip, 'uci show wireless | sort');
/** Main LAN AP SSIDs in UCI (as the Wi-Fi profile counts them). */
const lanAps = (ip: string) =>
  sh(
    ip,
    `for s in $(uci -q show wireless | sed -n "s/^wireless\\.\\([^.=]*\\)=wifi-iface$/\\1/p"); do m=$(uci -q get wireless.$s.mode); n=$(uci -q get wireless.$s.network); case " $n " in *" lan "*) [ "\${m:-ap}" = ap ] && uci -q get wireless.$s.ssid;; esac; done | sort; echo .`
  )
    .slice(0, -1)
    .split('\n')
    .filter(Boolean);
const onAir = (ip: string) =>
  sh(ip, "iw dev | sed -n 's/^\\s*ssid //p' | sort; echo .").slice(0, -1).split('\n').filter(Boolean);
/** Live SSIDs on one band (`2g` or `5g`) via network.wireless status + iw dev, so unified SSIDs tell bands apart. */
const onAirOf = (ip: string, band: string): string[] => {
  const [json = '{}', iw = ''] = sh(ip, 'ubus call network.wireless status; echo "===IW==="; iw dev').split('===IW===');
  const st = JSON.parse(json) as Record<
    string,
    { config?: { band?: string }; interfaces?: { ifname?: string }[] }
  >;
  const names = new Set(
    Object.values(st)
      .filter((r) => r.config?.band === band)
      .flatMap((r) => (r.interfaces ?? []).map((i) => i.ifname).filter(Boolean) as string[])
  );
  const out: string[] = [];
  let cur = '';
  for (const line of iw.split('\n')) {
    const m = /^\s*Interface\s+(\S+)/.exec(line);
    if (m) cur = m[1]!;
    const s = /^\s*ssid\s+(.+)$/.exec(line);
    if (s && names.has(cur)) out.push(s[1]!);
  }
  return out;
};

async function syncR2(page: Page) {
  await openRoute(page, 'beacons');
  const row = page.locator('.main tr').filter({ hasText: AP });
  await expect(row).toContainText('Out of sync', { timeout: 60_000 });
  await row.getByRole('button', { name: 'Sync now' }).click();
  await useGatewayPassword(page, 5000);
  // Signed in already in this tab: Sync now syncs directly, without the Sync Wi-Fi step.
  await clickIfShown(main(page).getByRole('button', { name: 'Sync Wi-Fi' }), 10_000);
  await clickIfShown(
    page
      .getByRole('dialog')
      .getByRole('button', { name: /Sync|Continue|Confirm/ })
      .last(),
    5000
  );
}

/** Wi-Fi & Mesh > Main Wi-Fi > band: delete its one network; returns the delete dialog's text. */
async function deleteOnly(page: Page, band: string): Promise<string> {
  await openBand(page, band);
  await main(page).getByRole('button', { name: 'Delete SSID' }).click();
  const dlg = page.getByRole('dialog').filter({ hasText: 'Delete Wi-Fi network?' });
  const text = (await dlg.innerText()).replace(/\s+/g, ' ');
  await dlg.getByRole('button', { name: 'Delete SSID' }).click();
  await keepChanges(page, 120_000);
  return text;
}

test('@mutate @meshempty ME1 deleting the Gateway networks one by one: the Adopted AP follows each, the last one too', async ({
  page
}) => {
  test.setTimeout(900_000);
  const r1 = raw(GW);
  const gwAps = lanAps(GW);
  console.log(`ME1 start: R1 main ${gwAps.join(', ')} / R2 main ${lanAps(AP).join(', ')}`);
  test.skip(gwAps.length !== 2, 'R1 needs exactly two main networks (one per band)');
  expect(uciChanges(GW)).toBe('');
  expect(uciChanges(AP)).toBe('');
  await signIn(page, GW);
  if (JSON.stringify(lanAps(AP)) !== JSON.stringify(gwAps)) await syncR2(page);
  expect(
    await waitFor(() => JSON.stringify(lanAps(AP)) === JSON.stringify(gwAps), 180_000, 5000),
    'R2 mirrors R1 before the test'
  ).toBe(true);
  const r2 = raw(AP);
  const r2Uci = sortedUci(AP);
  const [n24, n5] = [
    sh(GW, 'uci -q get wireless.default_radio0.ssid'),
    sh(GW, 'uci -q get wireless.default_radio1.ssid')
  ];
  try {
    // 1. Delete the 2.4 GHz network: no last-network warning; the auto-sync removes it on R2 only.
    const d1 = await deleteOnly(page, '2.4 GHz');
    expect(d1, 'no warning for a non-last network').not.toContain('Adopted APs stop broadcasting');
    // A fresh tab has not confirmed R2 yet (S-10), so this first change leaves it Out of sync: confirm it once
    // with Sync now (as the user had); from then on the auto-sync reaches R2, which step 2 relies on.
    if (!(await waitFor(() => JSON.stringify(lanAps(AP)) === JSON.stringify([n5]), 60_000, 5000))) await syncR2(page);
    expect(
      await waitFor(() => JSON.stringify(lanAps(AP)) === JSON.stringify([n5]), 180_000, 5000),
      `R2 keeps only ${n5}`
    ).toBe(true);
    expect(
      await waitFor(() => !onAirOf(AP, '2g').includes(n24) && onAirOf(AP, '5g').includes(n5), 120_000, 3000),
      'R2 hostapd follows'
    ).toBe(true);
    proofBoth('ME1', '2.4 GHz deleted: the access point removes only that network');

    // 2. Delete the 5 GHz network, the last main one: the dialog warns, and R2 removes its main Wi-Fi too.
    const d2 = await deleteOnly(page, '5 GHz');
    console.log(`ME1 last-network dialog: ${d2}`);
    expect(d2).toContain('This is the last main Wi-Fi network, so Adopted APs stop broadcasting main Wi-Fi too.');
    proofBoth('ME1', 'the last network: the dialog warns that access points go silent too');
    expect(await waitFor(() => lanAps(AP).length === 0, 180_000, 5000), 'R2: no main LAN AP in UCI (auto-sync)').toBe(
      true
    );
    expect(await waitFor(() => !onAir(AP).some((s) => s === n24 || s === n5), 120_000, 3000), 'R2: none on air').toBe(
      true
    );
    proofBoth('ME1', 'the access point removes its last main network as well');
    const seen = (await toasts(page)).join(' | ');
    console.log(`ME1 toasts: ${seen}`);
    expect(sh(AP, 'uci -q get flux.mesh.profile_rev'), 'R2 stored the empty profile revision').toBe(
      String((JSON.parse(sh(GW, 'ubus call flux.mesh status')) as { profile_rev?: string }).profile_rev ?? '')
    );
    expect(uciChanges(GW) + uciChanges(AP), 'nothing staged').toBe('');
  } finally {
    // 3. Put R1 back (its own start bytes) and sync R2 through the UI to its start state.
    if (raw(GW) !== r1) shIn(GW, 'cat > /etc/config/wireless; wifi reload; ucode /usr/libexec/flux/ap-revive.uc watch', r1);
    expect(
      await waitFor(() => onAir(GW).includes(n24) && onAir(GW).includes(n5), 120_000, 3000),
      'R1 back on air'
    ).toBe(true);
    if (raw(AP) !== r2) {
      await page.reload();
      await syncR2(page);
    }
    const sameUci = await waitFor(() => sortedUci(AP) === r2Uci, 180_000, 5000);
    if (!sameUci) {
      const redact = (t: string) =>
        t
          .split('\n')
          .map((l) => (/\.key=/.test(l) ? l.replace(/=.*/, '=<redacted>') : l));
      const a = redact(r2Uci);
      const b = redact(sortedUci(AP));
      const diff = [
        ...a.filter((l) => !b.includes(l)).map((l) => `- ${l}`),
        ...b.filter((l) => !a.includes(l)).map((l) => `+ ${l}`)
      ];
      console.log(`ME1 R2 wireless UCI diff:\n${diff.slice(0, 40).join('\n')}`);
    }
    expect(sameUci, 'R2 wireless UCI matches the start').toBe(true);
    expect(
      await waitFor(() => onAirOf(AP, '2g').includes(n24) && onAirOf(AP, '5g').includes(n5), 120_000, 3000),
      'R2 broadcasts both again'
    ).toBe(true);
    proofBoth('ME1', 'put back: the access point broadcasts both again');
    console.log(`ME1 end: R1 ${onAir(GW).join(', ')} / R2 ${onAir(AP).join(', ')}`);
  }
});
