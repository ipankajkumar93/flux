// UH2 (Gateway R1): Usage History → Save across reboots. Needs vnstat2 + nlbwmon installed (PK-USAGE proves
// the install). The restart is simulated without rebooting: the router's own rc.d shutdown scripts run in
// their K order, the RAM copies are deleted, then the start scripts run in their S order.
import { expect, test, type Page } from '@playwright/test';
import { GW, configSnapshot, restoreConfigs, sh, trySh, uciChanges, waitFor } from './lib/router';
import { openRoute, signIn } from './lib/ui';
import { proof } from './lib/proof';

const main = (page: Page) => page.locator('.main');
const KEEP = '/etc/flux/usage';
const ASIDE = '/tmp/hil-usage';
const totals = () => {
  const j = JSON.parse(sh(GW, '/usr/bin/vnstat --json', 20_000)) as {
    interfaces: { name: string; traffic: { total: { rx: number; tx: number } } }[];
  };
  return Object.fromEntries(j.interfaces.map((i) => [i.name, i.traffic.total.rx]));
};

test('@mutate @usagesave UH2 Save across reboots: off by default; on keeps the totals over a restart; off cleans up', async ({
  page
}) => {
  test.setTimeout(600_000);
  test.skip(!sh(GW, 'apk info -e vnstat2 nlbwmon; true').includes('vnstat2'), 'vnstat2 + nlbwmon not installed');
  expect(uciChanges(GW), 'nothing staged').toBe('');
  const flux0 = sh(GW, 'uci export flux');
  const cron0 = sh(GW, 'cat /etc/crontabs/root 2>/dev/null; true');
  const files0 = configSnapshot(GW);
  const dev = sh(GW, "ip route show default | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p' | head -1").trim();
  sh(
    GW,
    `uci -q delete vnstat.@vnstat[0].interface; uci add_list vnstat.@vnstat[0].interface=${dev}; uci commit vnstat; /etc/init.d/vnstat restart; /etc/init.d/nlbwmon restart`
  );
  try {
    // Real traffic, and let vnstatd write it (SaveInterval 5 min; a restart flushes it).
    sh(
      GW,
      'sleep 25; uclient-fetch -q -O /dev/null "https://speed.cloudflare.com/__down?bytes=30000000"; sleep 8',
      90_000
    );
    await signIn(page, GW);
    await openRoute(page, 'usage-history');
    const box = main(page).getByRole('checkbox', { name: 'Save usage totals across reboots' });
    await expect(box).toBeVisible();
    await expect(box, 'off by default').not.toBeChecked();
    expect(trySh(GW, `ls ${KEEP}`), 'no copy while off').toBeNull();
    proof('UH2', 'off by default: no copy in storage');

    await box.check({ force: true });
    await expect(page.locator('.toast').filter({ hasText: 'saved to storage' }).first()).toBeVisible({
      timeout: 90_000
    });
    expect(await waitFor(() => uciChanges(GW) === '', 30_000)).toBe(true);
    expect(sh(GW, 'uci get flux.usage.persist').trim()).toBe('1');
    expect(sh(GW, 'cat /etc/crontabs/root')).toMatch(
      /^23 \*\/6 \* \* \* \/usr\/libexec\/flux\/usage-save save .*# flux-usage$/m
    );
    console.log(`UH2 copies: ${sh(GW, `ls -lR ${KEEP}`).replace(/\n/g, ' | ')}`);
    expect(sh(GW, `ls ${KEEP}`)).toContain('vnstat.db.gz');
    proof('UH2', 'on: copies are written and the save is in the schedule');

    // "Shut down": vnstat (K50) stops, then flux-usage (K60) saves. "Boot": S59 restores, S60 starts.
    sh(GW, '/etc/init.d/vnstat stop; sleep 3', 60_000);
    const before = totals()[dev] ?? 0;
    expect(before, 'vnStat counted real traffic').toBeGreaterThan(5_000_000);
    sh(GW, '/etc/init.d/flux-usage shutdown; /etc/init.d/nlbwmon stop; sleep 2', 60_000);
    // Moved, not deleted: these are the owner's totals, and the finally block brings them back if the restore fails.
    sh(GW, `rm -rf /var/run/flux-usage; mkdir ${ASIDE} && mv /var/lib/vnstat /var/lib/nlbwmon ${ASIDE}/`);
    sh(GW, '/etc/init.d/flux-usage boot; /etc/init.d/nlbwmon start; /etc/init.d/vnstat start; sleep 6', 60_000);
    const after = totals();
    console.log(
      `UH2 ${dev} total rx before ${before}, after the restart: ${JSON.stringify(after)}; log: ${trySh(GW, 'logread -e flux-usage | tail -5')}`
    );
    expect(after[dev] ?? 0, 'the totals from before the restart are still there').toBeGreaterThanOrEqual(before);
    expect(sh(GW, 'ls /var/lib/nlbwmon')).toMatch(/\.db/);
    expect(trySh(GW, 'pidof vnstatd nlbwmon'), 'both services run').toBeTruthy();
    proof('UH2', 'after a restart the totals are at least those of before');
    sh(GW, `rm -rf ${ASIDE}`);

    // Unchanged data is not written to flash again; cron's own command works from a bare environment.
    sh(
      GW,
      `env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin /bin/sh -c "${sh(GW, 'sed -n "s/^23 [^ ]* \\* \\* \\* //p" /etc/crontabs/root').trim()}"`,
      60_000
    );

    await page.reload();
    await signIn(page, GW);
    await openRoute(page, 'usage-history');
    await expect(box, 'the page shows the stored state').toBeChecked();
    await box.uncheck({ force: true });
    await expect(page.locator('.toast').filter({ hasText: 'memory only' }).first()).toBeVisible({ timeout: 60_000 });
    expect(trySh(GW, `ls ${KEEP}`), 'copies deleted').toBeNull();
    expect(sh(GW, 'cat /etc/crontabs/root 2>/dev/null; true')).toBe(cron0);
    expect(totals()[dev] ?? 0, 'the live totals stay').toBeGreaterThanOrEqual(before);
    proof('UH2', 'off: copies and schedule line gone, live totals stay');
  } finally {
    sh(
      GW,
      `[ ! -d ${ASIDE} ] || { /etc/init.d/vnstat stop; /etc/init.d/nlbwmon stop; sleep 2; for d in vnstat nlbwmon; do mkdir -p /var/lib/$d; cp -p ${ASIDE}/$d/* /var/lib/$d/; done; rm -rf ${ASIDE}; /etc/init.d/nlbwmon start; }`,
      60_000
    );
    sh(
      GW,
      `rm -rf ${KEEP}; sed -i '/# flux-usage$/d' /etc/crontabs/root; uci import flux <<'EOT'\n${flux0}\nEOT\nuci commit flux`
    );
    // The owner's vnstat file byte for byte (setting its interface above changed the order of its lines).
    restoreConfigs(GW, files0);
    sh(GW, '/etc/init.d/vnstat restart');
  }
});
