// COMBO-05: every scheduled job of Flux in the same minute (03:00) | COMBO-06: a device with a VPN rule, a forward and the
// guest Wi-Fi is blocked, then paused | COMBO-08: LuCI's own pages and Flux in turn on system, DHCP, firewall and Wi-Fi.
import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { putBoth, takeBoth, type Both } from './lib/both';
import { ON_AP, expectColumn } from './lib/dut';
import { addForward } from './lib/forwards';
import { joinLan, type LanDevice } from './lib/lanDevice';
import { run } from './lib/laptop';
import { askOutside, lanServer, stopLanServers } from './lib/outside';
import { makeNet } from './lib/ownNet';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { endOldClock, setClock, startOldClock } from './lib/routerClock';
import { AP, GW, dropLease, mainWifi, sh, shIn, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import { snapshotIds } from './lib/snapshots';
import { station, type Station } from './lib/station';
import { clickIfShown, openBand, openRoute, pickTab, signIn } from './lib/ui';
import {
  addClient,
  addRouteRule,
  deviceWay,
  forgetDeviceWays,
  startProvider,
  stopProviders,
  turnOnPbr
} from './lib/vpnProvider';
import { packRouter, unpackRouter } from './lib/wayBack';
import { WG_PKG, wgInstall } from './lib/wgPeer';

test.beforeAll(expectColumn);
test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
/** Some areas ask to keep the change, others save at once. */
const keep = (page: Page) =>
  clickIfShown(
    page.locator('[role="dialog"][aria-labelledby="ca-title"]').getByRole('button', { name: /^Keep/ }),
    45_000
  );
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test.describe('COMBO-05', () => {
  /** What Flux writes into the crontab, without the time and the mark. */
  const JOBS: Record<string, string> = {
    probe: '/usr/libexec/rpcd/flux.monitor call probe_now </dev/null >/dev/null 2>&1',
    speed: '/usr/libexec/rpcd/flux.monitor call run_speedtest </dev/null >/dev/null 2>&1',
    snapshot: '/usr/libexec/rpcd/flux.snapshot call create --cron',
    alerts: '/usr/libexec/rpcd/flux.alerts call check_mesh',
    usage: '/usr/libexec/flux/usage-save save </dev/null >/dev/null 2>&1',
    channel: '/usr/libexec/flux/auto-channel.uc </dev/null >/dev/null 2>&1',
    wifi: '/usr/libexec/flux/wifi-sched.uc',
    hours: '/usr/libexec/flux/tz-watch'
  };
  test.afterEach(async () => {
    test.setTimeout(900_000);
    endOldClock(GW);
    sh(GW, 'rm -f /tmp/hil-jobs');
    await unpackRouter(GW);
  });

  test('@mutate @combocron COMBO-05 all jobs at 03:00', async () => {
    test.setTimeout(1_200_000);
    const code = ['monitor', 'snapshots', 'alertsCron', 'usageSave', 'autoChannel', 'wifiSchedule', 'scheduleWatch']
      .map((f) => readFileSync(`src/lib/${f}.ts`, 'utf8'))
      .join('\n');
    for (const c of Object.values(JOBS)) expect(code, 'still what Flux writes').toContain(c.split(' ')[0]!);
    expect(sh(GW, 'date +%z'), 'the lab clock is UTC').toBe('+0000');
    await packRouter(GW, 30);
    sh(
      GW,
      `uci batch <<'X'
set flux.monitor.probe_enabled='1'
set flux.alerts=alerts
set flux.alerts.enabled='1'
set flux.alerts.ev_mesh_offline='1'
set flux.hil_sched=wifisched
set flux.hil_sched.ssid='FluxHIL-none'
set flux.hil_sched.enabled='1'
add_list flux.hil_sched.days='mon'
set flux.hil_sched.off_from='01:00'
set flux.hil_sched.off_to='01:05'
commit flux
X
rm -f /tmp/hil-jobs`
    );
    const lines = Object.entries(JOBS).map(([n, c]) => `0 3 * * * ${c}; echo "${n} $?" >> /tmp/hil-jobs`);
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const snapshots = snapshotIds(GW);
    const speeds = () => Number(sh(GW, 'cat /tmp/flux-speedtest.jsonl 2>/dev/null | wc -l'));
    const speed0 = speeds();
    shIn(GW, 'cat > /etc/crontabs/root', `${lines.join('\n')}\n`);
    startOldClock(GW);
    setClock(GW, `${day}T02:58:30`);
    sh(GW, '/etc/init.d/cron restart');
    expect(await waitFor(() => sh(GW, 'date +%H:%M') === '03:00', 150_000, 500), 'the minute has come').toBe(true);

    const misses: string[] = [];
    let asked = 0;
    while (sh(GW, 'date +%H:%M') === '03:00') {
      asked++;
      const web = run('curl', ['-sk', '-m', '5', '-o', '/dev/null', '-w', '%{http_code}', `https://${GW}/flux/`], 8000);
      const bus = trySh(GW, 'ubus -t 5 call uci configs >/dev/null && echo ok', 10_000);
      if (web !== '200' || bus !== 'ok') misses.push(`${sh(GW, 'date +%T')} web ${web} ubus ${bus}`);
      await pause(700);
    }
    expect(asked, 'asked often enough').toBeGreaterThan(10);
    expect(misses).toEqual([]);
    proof('COMBO-05', 'the router answers during that minute');

    const done = () => (trySh(GW, 'cat /tmp/hil-jobs 2>/dev/null; true') ?? '').split('\n').filter(Boolean);
    await waitFor(() => done().length >= lines.length, 180_000, 3000);
    expect(done().sort(), 'every job with its exit code').toEqual(
      Object.keys(JOBS)
        .map((n) => `${n} 0`)
        .sort()
    );
    expect(
      await waitFor(() => speeds() > speed0, 240_000, 5000),
      'the speed test in the background has its result'
    ).toBe(true);
    expect(snapshotIds(GW).filter((i) => !snapshots.includes(i)).length, 'new snapshots').toBeGreaterThan(0);
    proof('COMBO-05', 'all jobs of the same minute run to the end');

    await pause(70_000); // the minute after: a job that started twice would show now
    expect(done().length).toBe(lines.length);
    expect(speeds() - speed0, 'speed tests').toBe(1);
    expect(snapshotIds(GW).filter((i) => !snapshots.includes(i)).length, 'snapshots').toBe(1);
    proof('COMBO-05', 'none of them runs twice');

    // Persistent flock files are safe when unlocked; verify no lock is held and no *.tmp files remain (COMBO-05).
    expect(
      sh(
        GW,
        "for f in /var/lock/flux* /tmp/flux-*.lock /tmp/flux-alert-rl/*.lock; do [ -e \"$f\" ] || continue; flock -n \"$f\" true 2>/dev/null || echo \"HELD:$f\"; done; find /etc/flux /etc/config /tmp -maxdepth 3 -name '*flux*.tmp' 2>/dev/null; find /etc/flux -name '*.tmp'; true"
      ),
      'locks and files of a job that did not end'
    ).toBe('');
    const broken = shIn(
      GW,
      'cat > /tmp/hil-json.uc; ucode /tmp/hil-json.uc; rm -f /tmp/hil-json.uc',
      `import { glob, readfile } from 'fs';
for (let f in glob('/etc/flux/*.json', '/etc/flux/snapshots/*.json', '/etc/flux/usage/*.json', '/tmp/flux-*.json')) {
	let ok = false;
	try { json(readfile(f)); ok = true; } catch (e) {}
	if (!ok) print(f, "\\n");
}
for (let f in glob('/tmp/flux-*.jsonl'))
	for (let l in split(readfile(f), "\\n")) {
		if (l == '') continue;
		let ok = false;
		try { json(l); ok = true; } catch (e) {}
		if (!ok) print(f, "\\n");
	}
`
    );
    expect(broken, 'files that cannot be read').toBe('');
    proof('COMBO-05', 'no lock and no half file is left');
  });
});

test.describe('COMBO-06', () => {
  const PORT = 18_572;
  let before: Both;
  let packages: PackageState[] = [];
  let phone: LanDevice | null = null;
  let guest: Station | null = null;
  test.beforeEach(async () => {
    test.setTimeout(900_000);
    for (const ip of [GW, AP]) expect(uciChanges(ip), `${ip} starts clean`).toBe('');
    packages = [packageState(GW), packageState(AP)];
    await wgInstall(GW, true);
    await wgInstall(AP, false);
    addPackage(GW, 'pbr');
    before = takeBoth();
  });
  test.afterEach(async () => {
    test.setTimeout(900_000);
    trySh(GW, 'nft delete table inet hil_out 2>/dev/null; true');
    forgetDeviceWays();
    stopLanServers();
    await guest?.leave();
    guest = null;
    if (phone) {
      const { mac } = phone;
      await phone.stop();
      dropLease(GW, mac);
    }
    phone = null;
    stopProviders();
    putBoth(before);
    packages.forEach((p) => dropPackages(p, ['pbr', WG_PKG]));
  });

  test('@mutate @comboblock COMBO-06 blocked wins over VPN routing, guest and forward', async ({ page }) => {
    test.setTimeout(2_400_000);
    const MAC = '02:48:49:4c:06:06';
    await signIn(page, GW);
    const net = await makeNet(page, 'guest');
    await turnOnPbr(page);
    const id = await addClient(page, 'hil combo', startProvider(1).file);
    phone = await joinLan(MAC);
    const { ip } = phone;
    const server = lanServer(ip, true);
    await addRouteRule(page, ip, id);
    await addForward(page, { name: 'hil-combo', ip, port: String(PORT), inside: '18081', proto: 'tcp' });
    const works = () => deviceWay(ip) === 'through-1' && askOutside(PORT).trim() === server.mark;
    expect(await waitFor(works, 90_000, 3000), 'VPN rule and forward work before').toBe(true);
    const others = () => ({
      forward: sh(
        GW,
        'uci show firewall | grep -F "$(uci show firewall | sed -n "s/^\\(firewall\\.[^.]*\\)\\.name=.hil-combo.$/\\1/p")."'
      ),
      rules: sh(GW, 'uci show pbr')
    });
    const rules = others();
    // Counted before the address is rewritten: what of the device leaves the router, on any line but the LAN.
    sh(
      GW,
      `nft add table inet hil_out; nft add chain inet hil_out p '{ type filter hook postrouting priority 90; }'; nft add rule inet hil_out p ip saddr ${ip} oifname != br-lan counter`
    );
    const left = () => Number(/packets (\d+)/.exec(sh(GW, 'nft list table inet hil_out'))?.[1]);
    deviceWay(ip);
    expect(left(), 'the counter sees the device').toBeGreaterThan(0);

    const drawer = page.getByRole('dialog', { name: 'Device details' });
    const row = main(page)
      .locator('tr')
      .filter({ hasText: new RegExp(MAC, 'i') });
    const press = async (name: string, said: RegExp) => {
      await expect(async () => {
        await signIn(page, GW, 'devices');
        await page.reload();
        await expect(row.first()).toBeVisible({ timeout: 20_000 });
      }).toPass({ timeout: 120_000 });
      await row.first().locator('td').nth(1).click();
      await drawer.getByRole('button', { name, exact: true }).click();
      await expect(page.locator('.toast').filter({ hasText: said }).first()).toBeVisible({ timeout: 150_000 });
      expect(await waitFor(() => uciChanges(GW) === '', 30_000)).toBe(true);
    };
    const silent = (what: string) => {
      sh(GW, 'nft reset counters table inet hil_out >/dev/null 2>&1; true');
      const start = left();
      expect(deviceWay(ip), `${what}: a web page`).toBe('none');
      expect(deviceWay(ip, '9.9.9.9'), `${what}: another one`).toBe('none');
      expect(askOutside(PORT), `${what}: from outside through the forward`).toBe('');
      expect(left() - start, `${what}: packets that left the router`).toBe(0);
    };
    await press('Block Internet', / blocked/);
    silent('blocked');
    const chain = ['forward', 'forward_lan']
      .flatMap((c) => sh(GW, `nft list chain inet fw4 ${c}`).toLowerCase().split('\n'))
      .filter((l) => !l.includes('ct state'));
    const block = chain.findIndex((l) => l.includes(MAC) && /drop|reject/.test(l));
    const open = chain.findIndex((l) => !l.includes(MAC) && /accept/.test(l));
    expect(block, chain.join('\n')).toBeGreaterThan(-1);
    expect(open, 'the general way out').toBeGreaterThan(-1);
    expect(block, 'the block comes first').toBeLessThan(open);
    proof('COMBO-06', 'the firewall holds the rules in that order');

    // The same device on the guest Wi-Fi.
    forgetDeviceWays();
    stopLanServers();
    await phone.stop();
    phone = null;
    const joinGuest = () =>
      station({ on: AP, ssid: net.ssid, key: net.key, leaseFrom: GW, gateway: net.ip, mac: MAC, holdSec: 400 });
    guest = await joinGuest();
    expect(await waitFor(() => guest!.online(), 15_000), 'blocked on the guest network too').toBe(false);
    proof('COMBO-06', 'blocked wins over VPN routing, guest and forward: no packet gets out');
    await press('Unblock Internet', /unblocked/);
    expect(await waitFor(() => guest!.online(), 60_000), 'a guest again').toBe(true);
    await guest.leave();
    guest = null;

    dropLease(GW, MAC);
    phone = await joinLan(MAC);
    expect(phone.ip, 'the device has its address again: the rules name it').toBe(ip);
    server.mark = lanServer(ip, true).mark;
    expect(await waitFor(works, 90_000, 3000), 'unblocked: VPN and forward').toBe(true);
    await press('Pause Internet', /Paused /);
    silent('paused');
    await press('Resume Internet', /Resumed/);
    expect(await waitFor(works, 90_000, 3000), 'resumed: VPN and forward').toBe(true);
    expect(others()).toEqual(rules);
    proof('COMBO-06', 'paused, then resumed: the other rules work again unchanged');
  });
});

test.describe('COMBO-08', () => {
  test.beforeEach(async () => {
    await packRouter(GW, 40);
  });
  test.afterEach(async () => {
    test.setTimeout(900_000);
    await unpackRouter(GW);
  });
  /** LuCI names its fields by the internal name of a section. */
  const internal = (config: string, type: string) =>
    new RegExp(`^${config}\\.([^.=]+)=${type}$`, 'm').exec(sh(GW, `uci -X show ${config}`))![1]!;
  const field = (p: Page, config: string, section: string, option: string): Locator =>
    p.locator(`[id="widget.cbid.${config}.${section}.${option}"]`);
  async function luci(p: Page, path: string): Promise<void> {
    await p.goto(`https://${GW}/cgi-bin/luci/admin/${path}`);
    const login = p.locator('input[name="luci_password"]');
    if (await login.isVisible().catch(() => false)) {
      await login.fill('');
      await p.getByRole('button', { name: 'Log in' }).click();
    }
    await expect(p.locator('.cbi-page-actions .cbi-button-apply')).toBeVisible({ timeout: 60_000 });
  }
  const luciSave = (p: Page) => p.locator('.cbi-page-actions .cbi-button-save').click();
  async function luciApply(p: Page, ok: () => boolean): Promise<void> {
    await p.locator('.cbi-page-actions .cbi-button-apply').click();
    expect(await waitFor(ok, 60_000), 'LuCI has written it').toBe(true);
    await pause(40_000); // LuCI's own countdown: it has to hold
    expect(ok()).toBe(true);
  }
  interface Area {
    name: string;
    option: string;
    /** An option of the same section that Flux has no field for. */
    foreign: string;
    luciPath: string;
    luciField(p: Page): Promise<Locator>;
    /** After the field: closes LuCI's window for a single network. */
    luciDone?(p: Page): Promise<void>;
    values: [string, string];
    fluxOpen(p: Page): Promise<Locator>;
    fluxSave(p: Page): Locator;
  }

  test('@mutate @comboluci COMBO-08 LuCI and Flux in turn', async ({ page, browser }) => {
    test.setTimeout(2_400_000);
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const other = await ctx.newPage();
    const wifi = mainWifi(GW, 'radio0').replace(/^wireless\./, '');
    const [sys, dns, defaults] = [
      internal('system', 'system'),
      internal('dhcp', 'dnsmasq'),
      internal('firewall', 'defaults')
    ];
    const syn = uciGet(GW, `firewall.${defaults}.synflood_protect`) === '1';
    const text = (v: string) => (v === '1' || v === '0' ? v === '1' : v);
    const areas: Area[] = [
      {
        name: 'system',
        option: `system.${sys}.hostname`,
        foreign: `system.${sys}.hil_note`,
        luciPath: 'system/system',
        luciField: async (p) => field(p, 'system', sys, 'hostname'),
        values: ['HIL-from-luci', 'HIL-from-flux'],
        fluxOpen: async (p) => {
          await openRoute(p, 'administration');
          return main(p).getByRole('textbox', { name: 'Hostname' });
        },
        fluxSave: (p) =>
          main(p)
            .locator('.panel')
            .filter({ has: p.getByRole('heading', { name: 'General', exact: true }) })
            .getByRole('button', { name: 'Apply', exact: true })
      },
      {
        name: 'DHCP and DNS',
        option: `dhcp.${dns}.domain`,
        foreign: `dhcp.${dns}.hil_note`,
        luciPath: 'network/dns',
        luciField: async (p) => field(p, 'dhcp', dns, 'domain'),
        values: ['hilluci', 'hilflux'],
        fluxOpen: async (p) => {
          await openRoute(p, 'local-network');
          await pickTab(p, 'DNS & Local Names').click();
          return main(p).getByRole('textbox', { name: 'Local domain suffix' });
        },
        fluxSave: (p) => main(p).getByRole('button', { name: 'Save DNS' })
      },
      {
        name: 'firewall',
        option: `firewall.${defaults}.synflood_protect`,
        foreign: `firewall.${defaults}.hil_note`,
        luciPath: 'network/firewall',
        luciField: async (p) => field(p, 'firewall', defaults, 'synflood_protect'),
        values: syn ? ['0', '1'] : ['1', '0'],
        fluxOpen: async (p) => {
          await openRoute(p, 'firewall-offload');
          return main(p).getByRole('checkbox', { name: 'SYN-flood protection' });
        },
        fluxSave: (p) =>
          main(p)
            .locator('.panel')
            .filter({ has: p.getByRole('heading', { name: 'Performance & Hardening', exact: true }) })
            .getByRole('button', { name: 'Apply', exact: true })
      },
      {
        name: 'Wi-Fi',
        option: `wireless.${wifi}.hidden`,
        foreign: `wireless.${wifi}.hil_note`,
        luciPath: 'network/wireless',
        luciField: async (p) => {
          await p.locator(`[data-sid="${wifi}"]`).getByRole('button', { name: 'Edit' }).click();
          await expect(field(p, 'wireless', wifi, 'hidden')).toBeAttached({ timeout: 60_000 });
          return field(p, 'wireless', wifi, 'hidden');
        },
        luciDone: async (p) => {
          await p.locator('#modal_overlay').getByRole('button', { name: 'Save', exact: true }).click();
          await expect(p.locator('body.modal-overlay-active')).toHaveCount(0, { timeout: 30_000 });
        },
        values: ['1', '0'],
        fluxOpen: async (p) => {
          await openBand(p, '2.4 GHz');
          return main(p).getByRole('checkbox', { name: 'Hide SSID' });
        },
        fluxSave: (p) => main(p).getByRole('button', { name: 'Apply', exact: true })
      }
    ];
    const set = async (l: Locator, v: string) => {
      if (v === '1' || v === '0') await l.setChecked(v === '1', { force: true });
      else await l.fill(v);
    };
    const shows = async (l: Locator, v: string) => {
      const want = text(v);
      if (typeof want === 'boolean') await expect(l).toBeChecked({ checked: want, timeout: 30_000 });
      else await expect(l).toHaveValue(want, { timeout: 30_000 });
    };
    const now = (a: Area) => uciGet(GW, a.option) || '0';
    // Not every option is written when it is off: an absent one reads as 0.
    for (const a of areas) sh(GW, `uci set ${a.foreign}='kept-by-both'; uci commit ${a.option.split('.')[0]}`);

    await signIn(page, GW);
    for (const a of areas) {
      await luci(other, a.luciPath);
      await set(await a.luciField(other), a.values[0]);
      await a.luciDone?.(other);
      await luciApply(other, () => now(a) === a.values[0]);
      await page.reload();
      await signIn(page, GW);
      await shows(await a.fluxOpen(page), a.values[0]);
    }
    proof('COMBO-08', 'a value saved in LuCI is shown in Flux after a reload');

    for (const a of areas) {
      await set(await a.fluxOpen(page), a.values[1]);
      await a.fluxSave(page).click();
      await keep(page);
      expect(
        await waitFor(() => now(a) === a.values[1] && uciChanges(GW) === '', 90_000),
        `${a.name} saved in Flux`
      ).toBe(true);
    }
    for (const a of areas) expect(uciGet(GW, a.foreign), a.name).toBe('kept-by-both');
    proof('COMBO-08', 'a save in Flux keeps options Flux does not know');
    for (const a of areas) {
      await luci(other, a.luciPath);
      await shows(await a.luciField(other), a.values[1]);
    }
    proof('COMBO-08', 'a value saved in Flux is what LuCI shows');

    // Staged in LuCI, in the same files that Flux saves next.
    const [first, second] = [areas[0]!, areas[1]!];
    for (const [a, v] of [
      [first, 'HIL-staged'],
      [second, 'hilstaged']
    ] as const) {
      await luci(other, a.luciPath);
      await set(await a.luciField(other), v);
      await luciSave(other);
      await expect(other.locator('[data-indicator="uci-changes"]')).toBeVisible({ timeout: 30_000 });
    }
    const staged = () => sh(GW, 'cat /var/run/rpcd/uci-*/* 2>/dev/null; true');
    for (const v of ['HIL-staged', 'hilstaged']) expect(staged(), 'waits in the session of LuCI').toContain(v);
    await page.reload();
    await signIn(page, GW);
    for (const [a, v] of [
      [first, 'HIL-flux-two'],
      [second, 'hiltwo']
    ] as const) {
      await set(await a.fluxOpen(page), v);
      await a.fluxSave(page).click();
      await keep(page);
      expect(await waitFor(() => now(a) === v, 90_000), `${a.name} saved in Flux`).toBe(true);
    }
    await pause(10_000);
    for (const [a, v] of [
      [first, 'HIL-flux-two'],
      [second, 'hiltwo']
    ] as const)
      expect(now(a), 'only what was saved in Flux').toBe(v);
    for (const v of ['HIL-staged', 'hilstaged']) expect(staged(), 'still waits in LuCI').toContain(v);
    await other.reload();
    await expect(other.locator('[data-indicator="uci-changes"]')).toBeVisible({ timeout: 30_000 });
    proof('COMBO-08', 'a change LuCI has staged is neither lost nor applied by Flux');
    await ctx.close();
  });
});
