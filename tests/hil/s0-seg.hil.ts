// Network Segments without VLAN Mode, as R1 is (Wi-Fi segments): SEG-01 templates | SEG-06 ranges | SEG-07 edit and
// delete | SEG-09 names and limits | SEG-10 next to offloading, SQM and policy routing | SEG-11 two Wi-Fi names | SEG-12
// the review. VLAN Mode itself: x-seg-vlan.
import { createServer, type Server } from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import { DUT, ON_AP, apBssidOf, expectColumn, uplinkOf } from './lib/dut';
import { onLan } from './lib/laptop';
import { watchGap } from './lib/laptopWifi';
import { REACHED, bytesArriving, dropClients, joinClient } from './lib/guests';
import { addPackage, dropPackages, packageState, type PackageState } from './lib/packages';
import { proof } from './lib/proof';
import { backTo, dnsmasqUp } from './lib/refused';
import { AP, GW, changedConfigs, configSnapshot, sh, trySh, uciChanges, uciGet, waitFor } from './lib/router';
import {
  KEY,
  applyWizard,
  cardOf,
  createSegment,
  deleteSegment,
  editSegment,
  joinSegment,
  keyBox,
  leaveSegments,
  next,
  openSegments,
  segSections,
  setRules,
  setting,
  toReview,
  unfold,
  wifiBox,
  type SegDevice,
  type Template
} from './lib/segPage';
import { force } from './lib/tamper';
import { openRoute, signIn } from './lib/ui';
import { probeWifi } from './lib/wifiClient';

test.skip(ON_AP, 'Gateway rows');
const main = (page: Page) => page.locator('.main');
const PORT = 18620;
let before: Record<string, string> = {};
let web: Server;
let packages: PackageState | null = null;
test.beforeAll(async () => {
  expectColumn();
  expect(uciChanges(GW), 'start clean').toBe('');
  before = configSnapshot(GW);
  web = createServer((_q, r) => void r.end('hil'));
  await new Promise<void>((ok, bad) => web.once('error', bad).listen(PORT, onLan().address, ok));
});
test.beforeEach(() => test.setTimeout(1_200_000));
test.afterEach(async ({ page }) => {
  leaveSegments();
  await backTo(page, before);
  if (packages) {
    dropPackages(packages, ['pbr']);
    packages = null;
  }
  expect(changedConfigs(before, configSnapshot(DUT)), 'configuration as before').toEqual([]);
  expect(await waitFor(() => !/brs-/.test(sh(GW, 'ls /sys/class/net')), 60_000), 'no bridge of a segment is left').toBe(
    true
  );
});
test.afterAll(() => web.close());

const lanPc = () => onLan().address;
const RESULTS = new Map<Template, { ip: string; dns: boolean; zones: number; same: boolean }>();
/** What a device of the segment can do: [internet, a computer of the main network, router pages, reached from the LAN]. */
interface Reach {
  internet: boolean;
  lan: boolean;
  router: boolean;
  fromLan: boolean;
}
const TEMPLATES: [Template, Reach, string][] = [
  [
    'Guest',
    { internet: true, lan: false, router: false, fromLan: false },
    'Guest: internet yes, main network and router pages no'
  ],
  [
    'IoT',
    { internet: true, lan: false, router: false, fromLan: true },
    'IoT: the main network reaches it, it does not reach the main network'
  ],
  [
    'Kids',
    { internet: true, lan: false, router: false, fromLan: false },
    'Kids: internet yes, main network and router pages no'
  ],
  [
    'Cameras',
    { internet: false, lan: false, router: false, fromLan: true },
    'Cameras: no internet, reachable from the main network'
  ],
  [
    'Servers',
    { internet: true, lan: false, router: false, fromLan: true },
    'Servers: internet yes, reachable from the main network, not the other way'
  ]
];
function reachOf(d: Awaited<ReturnType<typeof joinSegment>>): Reach {
  const pc = d.ping(lanPc());
  const http = d.opens(`http://${lanPc()}:${PORT}/`);
  expect(http, 'ping and web agree').toBe(pc);
  const router = [`https://${d.gw}/`, `https://${GW}/`, `http://${d.gw}/`].map((u) => d.opens(u));
  const ssh =
    trySh(AP, `curl -s -m 4 --http0.9 --interface ${d.ip} http://${d.gw}:22/ | head -c 7; true`)?.includes('SSH') ??
    false;
  expect(new Set([...router, ssh]).size, `router pages and SSH alike: ${JSON.stringify([...router, ssh])}`).toBe(1);
  return { internet: d.ping('1.1.1.1'), lan: pc, router: router[0]!, fromLan: d.fromLan() };
}
const zonesOf = (slug: string) => sh(GW, `uci show firewall | grep -c "network='seg_${slug}'$"; true`);
/** The card and the Review speak of the same access. */
function sameAccess(card: string, review: string): boolean {
  const internet =
    /Internet Allowed/.test(review) === /\bInternet\b/.test(card) &&
    /Local Only/.test(review) === /Local Only/.test(card);
  const said = [
    [/Completely isolated/, /\bIsolated\b/],
    [/Main LAN can reach devices here/, /One-way LAN/],
    [/Full two-way access/, /Two-way LAN/]
  ].filter(([r]) => r!.test(review));
  return internet && said.length === 1 && said[0]![1]!.test(card);
}
async function measure(page: Page, template: Template, name: string, rules?: Parameters<typeof setRules>[1]) {
  const ssid = `FluxHIL-${name}`;
  const { slug, review } = await createSegment(page, { template, name, ssid, ...(rules && { rules }) });
  const card = await cardOf(page, name).innerText();
  const bssid = apBssidOf(GW, ssid);
  const d = await joinSegment(slug, ssid);
  const reach = reachOf(d);
  RESULTS.set(template, {
    ip: d.gw,
    dns: d.asksDns('openwrt.org'),
    zones: Number(zonesOf(slug)),
    same: sameAccess(card, review)
  });
  leaveSegments();
  const p = probeWifi(AP, 'phy0', ssid, KEY, 'psk', true, bssid || apBssidOf(GW, ssid), '02:48:51:00:00:01');
  expect(p.lease, 'and gets an address of it by DHCP').toMatch(
    new RegExp(`^${d.gw.replace(/\.\d+$/, '').replace(/\./g, '\\.')}\\.`)
  );
  return reach;
}
for (const [template, want, text] of TEMPLATES)
  test(`@mutate @seg SEG-01 ${text}`, async ({ page }) => {
    await signIn(page, GW);
    expect(await measure(page, template, `Hil${template}`)).toEqual(want);
    proof('SEG-01', text);
  });
test('@mutate @seg SEG-01 Custom, every rule changed; then what is true for all templates', async ({ page }) => {
  await signIn(page, GW);
  // Its start: internet yes, isolated, no router pages. Everything the other way round:
  const got = await measure(page, 'Custom', 'HilCustom', { internet: false, lan: 'full', admin: true, isolate: true });
  expect(got).toEqual({ internet: false, lan: true, router: true, fromLan: true });
  const wifi = sh(
    GW,
    "uci show wireless | sed -n 's/^wireless\\.\\(seg_hilcustom_[a-z0-9_]*\\)=wifi-iface$/\\1/p'"
  ).split('\n');
  for (const w of wifi) expect(uciGet(GW, `wireless.${w}.isolate`)).toBe('1');
  proof('SEG-01', 'Custom with every rule changed: exactly those rules');
  expect(RESULTS.size, 'all six were measured in this run').toBe(6);
  const all = [...RESULTS.values()];
  for (const r of all) expect(r).toMatchObject({ dns: true, zones: 1 });
  expect(all.every((r) => r.ip !== GW && !r.ip.startsWith('192.168.1.'))).toBe(true);
  proof('SEG-01', 'every template: own address range, DNS answers, one zone');
  expect(
    [...RESULTS].filter(([, r]) => !r.same).map(([t]) => t),
    'card and Review differ'
  ).toEqual([]);
  proof('SEG-01', 'the card shows the same access as the Review');
});

// ---- SEG-06
async function toConnect(page: Page, name: string) {
  await openSegments(page);
  await main(page)
    .getByRole('button', { name: /^Custom\b/ })
    .first()
    .click();
  const d = page.getByRole('dialog', { name: 'New Network Segment' });
  await d.getByRole('textbox', { name: /Network Name/ }).fill(name);
  await next(d).click();
  await wifiBox(d).fill(`FluxHIL-${name}`);
  await keyBox(d).fill(KEY);
  await unfold(d);
  await expect(next(d), 'fine as it is').toBeEnabled();
  return d;
}
test('@mutate @seg SEG-06 A range that is in use is named and Next stays off', async ({ page }) => {
  await signIn(page, GW);
  const uplink = sh(GW, "ip -4 route get 1.1.1.1 | sed -n 's/.* src \\([0-9.]*\\).*/\\1/p'")
    .trim()
    .replace(/\.\d+$/, '.254');
  const refuses = async (ip: string, why: RegExp) => {
    const box = setting(d, 'Router address for this network');
    const good = await box.inputValue();
    await box.fill(ip);
    await expect(d.locator('.notice', { hasText: 'To continue:' }), ip).toContainText(why);
    await expect(next(d), ip).toBeDisabled();
    await box.fill(good);
    await expect(next(d)).toBeEnabled();
  };
  let d = await toConnect(page, 'HilRange');
  await refuses('192.168.1.1', /overlaps with .*lan/i);
  await refuses(uplink, new RegExp(`overlaps with .*${uplinkOf(GW).iface}`, 'i'));
  proof('SEG-06', 'the range of the LAN or the uplink is named and Next stays off');
  await d.getByRole('button', { name: 'Cancel' }).click();

  sh(
    GW,
    `uci batch <<'EOF'
set network.guest=interface
set network.guest.proto='static'
set network.guest.ipaddr='192.168.231.1/24'
commit network
EOF`
  );
  await createSegment(page, { template: 'Custom', name: 'HilOne', ssid: null, ip: '192.168.232.1' });
  await page.reload();
  d = await toConnect(page, 'HilTwo');
  await refuses('192.168.231.1', /overlaps with .*guest/i);
  await refuses('192.168.232.129', /overlaps with .*(HilOne|seg_hilone)/i);
  proof('SEG-06', 'the range of the guest network or another segment is named');
});

// ---- SEG-07
test('@mutate @seg SEG-07 Rules, Wi-Fi name and password changed; deleted with a device on it', async ({ page }) => {
  await signIn(page, GW);
  const names = { old: 'FluxHIL-Seven', now: 'FluxHIL-Eight' };
  const KEY2 = 'Hil-Pass-67890!';
  const twin = await createSegment(page, { template: 'Custom', name: 'hils_room', ssid: null });
  const seg = await createSegment(page, { template: 'IoT', name: 'hils', ssid: names.old });
  const twinBefore = segSections(`${twin.slug}`);
  const cableLine = watchGap(GW, onLan().name);
  let d = await joinSegment(seg.slug, names.old);
  expect(reachOf(d)).toEqual({ internet: true, lan: false, router: false, fromLan: true });

  let dlg = await editSegment(page, 'hils');
  await next(dlg).click();
  await setRules(dlg, { internet: false, lan: 'none' });
  await next(dlg).click();
  await applyWizard(page, dlg, 'Save & apply');
  leaveSegments();
  d = await joinSegment(seg.slug, names.old);
  expect(reachOf(d)).toEqual({ internet: false, lan: false, router: false, fromLan: false });
  const fw = segSections(seg.slug).filter(
    (s) => s.startsWith(`firewall.seg_${seg.slug}`) && !s.includes(`seg_${twin.slug}`)
  );
  expect(fw.map((s) => s.split('=')[1]).sort()).toEqual(['rule', 'rule', 'zone']);
  expect(sh(GW, `nft list chain inet fw4 forward_seg_${seg.slug}`), 'no way out').not.toMatch(/accept_to_/);
  proof('SEG-07', 'rules changed: the firewall has exactly the new ones');
  leaveSegments();

  dlg = await editSegment(page, 'hils');
  await next(dlg).click();
  await wifiBox(dlg).fill(names.now);
  await keyBox(dlg).fill(KEY2);
  await next(dlg).click();
  await applyWizard(page, dlg, 'Save & apply');
  expect(await waitFor(() => apBssidOf(GW, names.now) !== '', 90_000)).toBe(true);
  expect(apBssidOf(GW, names.old), 'the old name is off the air').toBe('');
  const bssid = apBssidOf(GW, names.now);
  expect(probeWifi(AP, 'phy0', names.now, KEY, 'psk', false, bssid).joined, 'the old password').toBe(false);
  expect(probeWifi(AP, 'phy0', names.now, KEY2, 'psk', false, bssid).joined, 'the new one').toBe(true);
  proof('SEG-07', 'Wi-Fi name and password changed: devices join with the new ones only');

  const dev = await joinSegment(seg.slug, names.now, 0, KEY2);
  dev.ping(dev.gw);
  await page.reload();
  await openSegments(page);
  await expect(cardOf(page, 'hils')).toContainText('1 online', { timeout: 90_000 });
  const asked = await deleteSegment(page, 'hils');
  expect(asked).toMatch(/\b1\s+connected device/);
  expect(
    await waitFor(() => trySh(AP, 'iw dev hilg0 station dump | grep -c Station; true') === '0', 60_000),
    'the device is off'
  ).toBe(true);
  proof('SEG-07', 'deleted with a device on it: the question counts it, the device is off');
  const left = segSections(seg.slug).filter((s) => !twinBefore.includes(s));
  expect(left, 'sections').toEqual([]);
  expect(sh(GW, 'ls /sys/class/net').split('\n')).not.toContain(`brs-${seg.slug}`);
  expect(sh(GW, 'nft list table inet fw4')).not.toMatch(new RegExp(`(input|forward)_seg_${seg.slug}\\b(?!_)`));
  proof('SEG-07', 'no section is left in network, dhcp, wireless and firewall, no bridge and no zone in the kernel');
  expect(segSections(twin.slug)).toEqual(twinBefore);
  expect(sh(GW, `cat /sys/class/net/brs-${twin.slug}/operstate; ip -4 addr show dev brs-${twin.slug}`)).toContain(
    'inet '
  );
  await expect(cardOf(page, 'hils_room')).toBeVisible();
  proof('SEG-07', 'another segment whose name starts the same is not touched');
  const line = cableLine.stop();
  expect(line.answers, 'the router answered all the time').toBeGreaterThan(100);
  expect(line.longest, 'longest pause on the cable, in seconds').toBeLessThan(2);
  proof('SEG-07', 'the LAN is not interrupted');
});

// ---- SEG-09
test('@mutate @seg SEG-09 Names: length, empty, signs, one that exists', async ({ page }) => {
  await signIn(page, GW);
  await openSegments(page);
  await main(page)
    .getByRole('button', { name: /New Segment/ })
    .click();
  const d = page.getByRole('dialog', { name: 'New Network Segment' });
  const box = d.getByRole('textbox', { name: /Network Name/ });
  await box.fill('ABCDEFGHIJKLMNOP');
  await expect(box).toHaveValue('ABCDEFGHIJK');
  await expect(d).toContainText('Maximum 11 characters reached');
  await expect(next(d)).toBeEnabled();
  for (const v of ['', '   ', '!!!', '---']) {
    await box.fill(v);
    await expect(next(d), `"${v}"`).toBeDisabled();
  }
  proof('SEG-09', '11 characters at most, empty and sign-only names are refused');
  await d.getByRole('button', { name: 'Cancel' }).click();
  await createSegment(page, { template: 'Custom', name: 'HilNine', ssid: null });
  await main(page)
    .getByRole('button', { name: /New Segment/ })
    .click();
  for (const v of ['HilNine', 'hilnine', 'HILNINE!']) {
    await box.fill(v);
    await expect(d, v).toContainText('already exists');
    await expect(next(d), v).toBeDisabled();
  }
  proof('SEG-09', 'a name that exists is refused');
});
test('@mutate @seg SEG-09 Names that would share internal ids', async ({ page }) => {
  await signIn(page, GW);
  await createSegment(page, { template: 'IoT', name: 'hx', ssid: null });
  await expect(cardOf(page, 'hx')).toBeVisible({ timeout: 40_000 });
  const first = segSections('hx');
  const wrong: string[] = [];
  for (const tail of ['lan', 'wan', 'dns', 'dhcp', 'dev', 'vlan', 'admin', 'to_lan']) {
    await openSegments(page);
    await main(page)
      .getByRole('button', { name: /New Segment/ })
      .click();
    const d = page.getByRole('dialog', { name: 'New Network Segment' });
    await d.getByRole('textbox', { name: /Network Name/ }).fill(`hx_${tail}`);
    // Wait for async existingSegments conflict check instead of a fixed 200ms sleep (SEG-09).
    await expect(next(d)).toBeDisabled({ timeout: 2500 }).catch(() => {});
    if (await next(d).isDisabled()) {
      await d.getByRole('button', { name: 'Cancel' }).click();
      continue;
    }
    await d.getByRole('button', { name: 'Cancel' }).click();
    // Taken: then both have to be complete next to each other, and the first one must outlive the second.
    const values = () => Object.fromEntries(first.map((s) => [s, sh(GW, `uci show ${s.split('=')[0]}`)]));
    const was = values();
    await createSegment(page, { template: 'IoT', name: `hx_${tail}`, ssid: null });
    const same = () => JSON.stringify(values()) === JSON.stringify(was);
    if (!same()) wrong.push(`hx_${tail} changes hx`);
    else {
      await deleteSegment(page, `hx_${tail}`);
      if (!same()) wrong.push(`deleting hx_${tail} changes hx`);
    }
    await backTo(page, before);
    await createSegment(page, { template: 'IoT', name: 'hx', ssid: null });
    await expect(cardOf(page, 'hx')).toBeVisible({ timeout: 40_000 });
  }
  expect(wrong).toEqual([]);
  proof('SEG-09', 'names that would share internal ids (x and x_lan) are refused or do not touch each other');
});
test('@mutate @seg SEG-09 More Wi-Fi names than the radio can run', async ({ page }) => {
  await signIn(page, GW);
  const d = await toConnect(page, 'HilMany');
  const add = d.getByRole('button', { name: '+ Add Wi-Fi Name' });
  const said = d.locator('.notice', { hasText: 'To continue:' });
  for (let n = 1; n < 20; n++) {
    await add.click();
    await wifiBox(d, n).fill(`FluxHIL-M${n}`);
    await keyBox(d, n).fill(KEY);
    if (/supports at most/.test((await said.allInnerTexts()).join(' '))) break;
  }
  await expect(said).toContainText(/supports at most \d+ SSIDs/);
  await expect(next(d)).toBeDisabled();
  const told = Number(/supports at most (\d+)/.exec(await said.innerText())![1]);
  const real = Number(
    /#{[^}]*\bAP\b[^}]*} <= (\d+)/.exec(
      sh(GW, "iw phy phy0 info | sed -n '/valid interface combinations/,/Supported commands\\|HT Capability/p'")
    )?.[1]
  );
  expect(real, 'the limit the driver states').toBeGreaterThan(0);
  expect(told).toBeLessThanOrEqual(real);
  await d.getByRole('button', { name: 'Cancel' }).click();
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
  proof('SEG-09', 'more Wi-Fi names than the radio can run are refused with the number');
});
test('@mutate @seg SEG-09 A lease time, a pool or a DNS server that dnsmasq cannot read', async ({ page }) => {
  await signIn(page, GW);
  const d = await toConnect(page, 'HilBad');
  const refused = async (label: string, values: string[]) => {
    const box = setting(d, label);
    const good = await box.inputValue();
    const taken: string[] = [];
    for (const v of values) {
      await box.fill(v);
      if (await next(d).isEnabled()) taken.push(`${label} "${v}"`);
    }
    await box.fill(good);
    await expect(next(d)).toBeEnabled();
    return taken;
  };
  const taken = [
    ...(await refused('Start IP offset', ['0', '1', '254', '-5', '2.5'])),
    ...(await refused('Max devices in pool', ['0', '251', '-1']))
  ];
  // The lease time is a list: anything else can only come from a page changed in the browser.
  const lease = d.locator('.sw-field').filter({ hasText: 'Lease duration' }).locator('select');
  for (const v of ['abc', '12 hours', '-1h', '1s', '0', '9999999w']) {
    await force(lease, v);
    if (await next(d).isEnabled()) taken.push(`Lease duration "${v}"`);
  }
  await lease.selectOption('12h');
  await expect(next(d)).toBeEnabled();
  const dns = d.locator('.sw-field, div').filter({ hasText: 'Custom DNS (optional)' }).last().getByRole('textbox');
  await dns.fill('dns.example');
  await dns.press('Enter');
  await expect(d.locator('details').filter({ hasText: 'Network settings' })).not.toContainText('dns.example');
  await dns.fill('');
  expect(taken, 'values the form must refuse').toEqual([]);
  await d.getByRole('button', { name: 'Cancel' }).click();
  expect(changedConfigs(before, configSnapshot(GW))).toEqual([]);
  proof('SEG-09', 'a lease time, a pool or a DNS server that dnsmasq cannot read is refused');
});
test('@mutate @seg SEG-09 Eight segments side by side', async ({ page }) => {
  await signIn(page, GW);
  const slugs: string[] = [];
  for (let i = 1; i <= 8; i++)
    slugs.push((await createSegment(page, { template: 'Custom', name: `Hil8${i}`, ssid: null })).slug);
  expect(new Set(slugs).size).toBe(8);
  const ips = slugs.map((s) => uciGet(GW, `network.seg_${s}.ipaddr`));
  expect(new Set(ips.map((x) => x.replace(/\.\d+(\/.*)?$/, ''))).size, 'a range of its own each').toBe(8);
  const conf = sh(GW, 'cat /var/etc/dnsmasq.conf.*');
  const nft = sh(GW, 'nft list table inet fw4');
  for (const [i, s] of slugs.entries()) {
    expect(sh(GW, `ip -4 addr show dev brs-${s}`)).toContain(`inet ${ips[i]!.split('/')[0]}/`);
    expect(conf).toContain(`dhcp-range=set:seg_${s},`);
    expect(nft).toContain(`chain input_seg_${s} {`);
    expect(sh(GW, `nslookup openwrt.org ${ips[i]!.split('/')[0]} >/dev/null 2>&1 && echo ok; true`)).toBe('ok');
    await expect(cardOf(page, `Hil8${i + 1}`)).toBeVisible();
  }
  expect(dnsmasqUp()).toBe('up');
  proof('SEG-09', 'eight segments without Wi-Fi run side by side');
});

// ---- SEG-10
test('@mutate @seg SEG-10 Offloading, SQM and policy routing do not open a segment', async ({ page }) => {
  await signIn(page, GW);
  packages = packageState(GW);
  const ssid = 'FluxHIL-Ten';
  const { slug } = await createSegment(page, { template: 'Guest', name: 'HilTen', ssid });
  let d = await joinSegment(slug, ssid);
  const want: Reach = { internet: true, lan: false, router: false, fromLan: false };
  expect(reachOf(d)).toEqual(want);
  sh(
    GW,
    "uci set firewall.@defaults[0].flow_offloading='1'; uci set firewall.@defaults[0].flow_offloading_hw='1'; uci commit firewall; /etc/init.d/firewall restart >/dev/null 2>&1"
  );
  expect(sh(GW, 'nft list flowtables; nft list table inet fw4'), 'offloading runs').toContain('flowtable');
  // A flow that is offloaded and long: then the question again.
  sh(
    AP,
    `curl -s -m 20 --interface ${d.ip} -o /dev/null 'https://speed.cloudflare.com/__down?bytes=20000000'; true`,
    40_000
  );
  expect(reachOf(d)).toEqual(want);
  proof('SEG-10', 'offloading on: a device in the segment still cannot reach the main network');
  sh(
    GW,
    'uci revert firewall; uci -q delete firewall.@defaults[0].flow_offloading; uci -q delete firewall.@defaults[0].flow_offloading_hw; uci commit firewall; /etc/init.d/firewall restart >/dev/null 2>&1; true'
  );

  const dev = sh(GW, "ip -4 route get 1.1.1.1 | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p'").trim();
  sh(
    GW,
    `uci batch <<'EOF'
set sqm.hil=queue
set sqm.hil.enabled='1'
set sqm.hil.interface='${dev}'
set sqm.hil.download='20000'
set sqm.hil.upload='10000'
set sqm.hil.qdisc='cake'
set sqm.hil.script='piece_of_cake.qos'
commit sqm
EOF
/etc/init.d/sqm restart >/dev/null 2>&1`,
    60_000
  );
  try {
    expect(sh(GW, `tc qdisc show dev ${dev}`)).toContain('cake');
    expect(reachOf(d)).toEqual(want);
    const mbps =
      (Number(
        sh(
          AP,
          `curl -s -m 30 --interface ${d.ip} -o /dev/null -w '%{speed_download}' 'https://speed.cloudflare.com/__down?bytes=10000000'; true`,
          40_000
        )
      ) *
        8) /
      1e6;
    expect(mbps, 'the internet of the segment works').toBeGreaterThan(1);
    expect(mbps).toBeLessThan(21);
    proof('SEG-10', 'SQM on: internet of the segment works, isolation holds');
  } finally {
    sh(GW, 'uci delete sqm.hil; uci commit sqm; /etc/init.d/sqm restart >/dev/null 2>&1; true', 60_000);
  }
  leaveSegments();
  addPackage(GW, 'pbr');
  const pbrRestart = sh(
    GW,
    `uci batch <<'EOF'
set pbr.config.enabled='1'
set pbr.hil=policy
set pbr.hil.name='hil'
set pbr.hil.interface='${uplinkOf(GW).iface}'
set pbr.hil.src_addr='${d.ip}'
commit pbr
EOF
/etc/init.d/pbr enable; /etc/init.d/pbr restart 2>&1; echo "STATUS:"; /etc/init.d/pbr status 2>&1; true`,
    120_000
  );
  try {
    const hasMark = await waitFor(() => sh(GW, 'ip rule show').includes('fwmark'), 30_000, 1500);
    if (!hasMark) console.log('SEG-10 pbr diag:', pbrRestart, '\nip rule:\n', sh(GW, 'ip rule show'));
    expect(hasMark, 'pbr runs').toBe(true);
    d = await joinSegment(slug, ssid);
    expect(reachOf(d)).toEqual(want);
    proof('SEG-10', 'policy routing on: isolation holds');
  } finally {
    trySh(GW, '/etc/init.d/pbr stop', 60_000);
  }
});

// ---- SEG-11
test('@mutate @seg SEG-11 Two Wi-Fi names in one segment, one hidden, isolated, different security', async ({
  page
}) => {
  await signIn(page, GW);
  const [A, B] = ['FluxHIL-ElevA', 'FluxHIL-ElevB'];
  const KEY_B = 'Hil-Other-2468!';
  const d = await toConnect(page, 'HilEleven');
  await wifiBox(d).fill(A);
  const wifi = d.locator('.sw-section').first();
  await d.getByRole('button', { name: '+ Add Wi-Fi Name' }).click();
  await wifiBox(d, 1).fill(B);
  await wifi.locator('select').nth(0).selectOption('psk2');
  await wifi.locator('select').nth(1).selectOption('sae');
  await keyBox(d, 0).fill(KEY);
  await keyBox(d, 1).fill(KEY_B);
  await wifi.locator('label').filter({ hasText: 'Hide Wi-Fi name' }).nth(1).locator('input').check();
  await wifi.locator('label').filter({ hasText: 'Isolate wireless clients' }).nth(0).locator('input').check();
  await wifi.locator('label').filter({ hasText: 'Isolate wireless clients' }).nth(1).locator('input').check();
  for (const chip of await wifi.locator('.sw-band-chip').all())
    await chip.locator('input').setChecked((await chip.innerText()).includes('(radio0)'), { force: true });
  await next(d).click();
  await applyWizard(page, d);
  const slug = 'hileleven';
  expect(await waitFor(() => apBssidOf(GW, A) !== '' && apBssidOf(GW, B) !== '', 90_000), 'both on the air').toBe(true);
  const secs = segSections(slug).filter((s) => s.endsWith('=wifi-iface'));
  expect(secs).toHaveLength(2);
  const devs = [A, B].map((s) => sh(GW, `iw dev | awk '/Interface/{i=$2} /ssid ${s}$/{print i}'`));
  const members = sh(GW, `ls /sys/class/net/brs-${slug}/brif`).split('\n');
  expect(members.sort()).toEqual([...devs].sort());
  proof('SEG-11', 'two names in one segment: one Wi-Fi network each, both in its bridge');
  const net = uciGet(GW, `network.seg_${slug}.ipaddr`)
    .split('/')[0]!
    .replace(/\.\d+$/, '.');
  const a = probeWifi(AP, 'phy0', A, KEY, 'psk', true, apBssidOf(GW, A), '02:48:51:00:00:0a');
  const b = probeWifi(AP, 'phy0', B, KEY_B, 'sae', true, apBssidOf(GW, B), '02:48:51:00:00:0b');
  for (const p of [a, b]) expect(p.lease.startsWith(net), p.detail.slice(-200)).toBe(true);
  proof('SEG-11', 'devices on both get addresses of the segment');
  // R2's own radio looks around without asking for a name; keep stderr visible if hilscan fails to come up (SEG-11).
  const scan = sh(
    AP,
    'iw phy phy0 interface add hilscan type managed 2>&1 && (ip link set hilscan up 2>&1 && iw dev hilscan scan flush 2>&1; rc=$?; iw dev hilscan del 2>/dev/null; exit $rc); true',
    60_000
  );
  expect(scan, 'control: the other name is seen').toContain(A);
  expect(scan).not.toContain(B);
  expect(b.joined).toBe(true);
  proof('SEG-11', 'hidden: not in a scan, but a device that knows it joins');
  for (const [ssid, key, how] of [
    [A, KEY_B, 'psk'],
    [B, KEY, 'sae'],
    [B, KEY_B, 'psk']
  ] as const)
    expect(
      probeWifi(AP, 'phy0', ssid, key, how, false, apBssidOf(GW, ssid)).joined,
      `${ssid} with ${key === KEY ? 'the first' : 'the second'} password, ${how}`
    ).toBe(false);
  proof('SEG-11', 'different security: each name joins with its own password only');
  const lan = net.slice(0, -1);
  const arrives = () => {
    const [one, two] = [0, 1].map((n) => joinClient(AP, n, 'phy0', apBssidOf(GW, A), A, KEY, lan));
    try {
      return bytesArriving(AP, one!.dev, two!, AP, lan);
    } finally {
      dropClients(AP);
    }
  };
  expect(arrives(), 'nothing of the first arrives at the second').toBeLessThan(REACHED);
  for (const s of secs) expect(uciGet(GW, `${s.split('=')[0]}.isolate`)).toBe('1');
  // Control: without isolation the same packets arrive.
  sh(GW, `${secs.map((x) => `uci set ${x.split('=')[0]}.isolate=0`).join('; ')}; uci commit wireless; wifi reload`);
  await page.waitForTimeout(15_000);
  expect(await waitFor(() => apBssidOf(GW, A) !== '', 90_000)).toBe(true);
  expect(arrives(), 'control: not isolated').toBeGreaterThanOrEqual(REACHED);
  proof('SEG-11', 'isolated: two devices on it do not reach each other');
});

// ---- SEG-12
test('@mutate @seg SEG-12 Nothing before Create, details, Cancel, Back, staged changes of others', async ({ page }) => {
  await signIn(page, GW);
  const untouched = (when: string) => {
    expect(changedConfigs(before, configSnapshot(GW)), when).toEqual([]);
    expect(segSections(), when).toEqual([]);
  };
  const form = { template: 'Guest' as const, name: 'HilTwelve', ssid: 'FluxHIL-Twelve', ip: '192.168.233.1' };
  let d = await toReview(page, form);
  untouched('in the Review');
  expect(uciChanges(GW)).toBe('');
  proof('SEG-12', 'nothing is written before Create');

  const tech = d.getByRole('button', { name: /Technical Details/ });
  await tech.click();
  await expect(d).toContainText('Created interface "seg_hiltwelve" in network', { timeout: 30_000 });
  untouched('with the details open');
  await d.getByRole('button', { name: 'Cancel' }).click();
  expect(await waitFor(() => uciChanges(GW) === '', 20_000), 'nothing staged').toBe(true);
  untouched('after Cancel');
  proof('SEG-12', 'Cancel after looking at the details leaves nothing staged');

  d = await toReview(page, form);
  await d.getByRole('button', { name: 'Back' }).click();
  await wifiBox(d).fill('FluxHIL-Changed');
  await unfold(d);
  await setting(d, 'Router address for this network').fill('192.168.234.1');
  await next(d).click();
  await tech.click();
  await expect(d).toContainText('Created interface "seg_hiltwelve" in network', { timeout: 30_000 });
  const lines = [...(await d.innerText()).matchAll(/Created [\w-]+ "([\w]+)" in (\w+)/g)]
    .map((m) => `${m[2]}.${m[1]}`)
    .sort();
  await applyWizard(page, d);
  expect(
    segSections()
      .map((s) => s.split('=')[0])
      .sort()
  ).toEqual(lines);
  proof('SEG-12', 'the technical details equal what is in the files after Create');
  const all = Object.values(configSnapshot(GW)).join('\n');
  expect(all).toContain('FluxHIL-Changed');
  expect(all).toContain('192.168.234.1');
  expect(all).not.toContain('FluxHIL-Twelve');
  expect(all).not.toContain('192.168.233.1');
  proof('SEG-12', 'Back and a change: the new value is applied, the old one nowhere');
  await deleteSegment(page, 'HilTwelve');

  // Someone else's: a value staged from another page of the same sign-in.
  const host = uciGet(GW, 'system.@system[0].hostname');
  d = await toReview(page, form);
  await page.evaluate(async () => {
    const sid = sessionStorage.getItem('flux-session');
    const params = [
      sid,
      'uci',
      'set',
      { config: 'system', section: '@system[0]', values: { hostname: 'FluxHIL-other' } }
    ];
    await fetch('/ubus', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params }) });
  });
  expect(uciChanges(GW)).toContain('FluxHIL-other');
  await d.getByRole('button', { name: 'Create & apply' }).click();
  await expect(
    page.locator('.toast').filter({ hasText: 'Other changes are waiting to be applied' }).first()
  ).toContainText('system', { timeout: 30_000 });
  expect(uciGet(GW, 'system.@system[0].hostname'), 'not applied').toBe(host);
  expect(uciChanges(GW), 'not dropped').toContain('FluxHIL-other');
  expect(segSections()).toEqual([]);
  proof('SEG-12', 'changes someone else has staged are not applied and not dropped: refused with their names');
  sh(GW, 'rm -f /var/run/rpcd/uci-*/system');
  await openRoute(page, 'overview');
});

// ---- SEG-13
const template = (page: Page, name: string) =>
  page.locator('.seg-preset-btn').filter({ has: page.getByText(name, { exact: true }) });
/** Bytes of `from`'s pings that arrive at the device `to`: R1 knows where it is, only its firewall is in between. */
function arrives(from: SegDevice, to: SegDevice, toSlug: string): number {
  const ghost = to.ip.replace(/\d+$/, '77'); // both devices are on R2, which would answer for its own addresses itself
  const dev = sh(AP, `ip -o -4 addr | awk '$4 ~ /^${to.ip.replace(/\./g, '[.]')}\\//{print $2; exit}'`).trim();
  const mac = sh(AP, `cat /sys/class/net/${dev}/address`).trim();
  const bridge = uciGet(GW, `network.seg_${toSlug}.device`);
  const rx = () => Number(sh(AP, `cat /sys/class/net/${dev}/statistics/rx_bytes`));
  sh(GW, `ip neigh replace ${ghost} lladdr ${mac} dev ${bridge} nud permanent`);
  try {
    const n = rx();
    sh(AP, `ping -c 10 -s 1000 -W 1 -I ${from.ip} ${ghost} >/dev/null 2>&1; true`, 60_000);
    return rx() - n;
  } finally {
    trySh(GW, `ip neigh del ${ghost} dev ${bridge}`);
  }
}
test('@mutate @seg SEG-13 The templates stay, and one that is used offers the next free name', async ({ page }) => {
  await signIn(page, GW);
  await openSegments(page);
  await expect(page.locator('.seg-preset-btn')).toHaveCount(6);
  const first = await createSegment(page, { template: 'Guest', name: 'Guest', ssid: 'FluxHIL-GuestA' });
  await openSegments(page);
  await expect(page.locator('.seg-preset-btn'), 'after one from a template').toHaveCount(6);
  await expect(template(page, 'Guest 2')).toBeVisible();
  await expect(template(page, 'Guest'), 'the used name is not offered').toHaveCount(0);
  for (const other of ['IoT', 'Kids', 'Cameras', 'Servers', 'Custom'])
    await expect(template(page, other)).toBeVisible();
  await expect(template(page, 'Guest 2')).toContainText('Wi-Fi Only');
  await template(page, 'Guest 2').click();
  const d = page.getByRole('dialog', { name: 'New Network Segment' });
  await expect(d.getByRole('textbox', { name: /Network Name/ })).toHaveValue('Guest 2');
  await d.getByRole('button', { name: 'Cancel' }).click();
  proof(
    'SEG-13',
    'a used template offers the next free name, the wizard starts with it, and other templates keep theirs'
  );

  const second = await createSegment(page, { template: 'Guest', name: 'Guest 2', ssid: 'FluxHIL-GuestB' });
  expect([first.slug, second.slug]).toEqual(['guest', 'guest_2']);
  expect(sh(GW, "uci show network | grep -c '=bridge-vlan'; true").trim(), 'no VLAN on the switch').toBe('0');
  proof('SEG-13', 'without VLAN Mode the card says Wi-Fi Only and the segment gets no VLAN');

  const a = await joinSegment(first.slug, 'FluxHIL-GuestA', 0);
  const b = await joinSegment(second.slug, 'FluxHIL-GuestB', 1);
  expect(a.gw, 'own ranges').not.toBe(b.gw);
  for (const dev of [a, b]) expect([dev.asksDns('openwrt.org'), dev.ping('1.1.1.1')], dev.ip).toEqual([true, true]);
  expect([a.ping(b.gw), b.ping(a.gw)], 'the router address of the other segment').toEqual([false, false]);
  expect(arrives(a, b, second.slug), 'from the first to the second').toBeLessThan(5000);
  expect(arrives(b, a, first.slug), 'from the second to the first').toBeLessThan(5000);
  expect([zonesOf(first.slug).trim(), zonesOf(second.slug).trim()]).toEqual(['1', '1']);
  proof(
    'SEG-13',
    'the same template twice: both segments give addresses from their own range and do not reach each other'
  );
  leaveSegments();

  await deleteSegment(page, 'Guest');
  await openSegments(page);
  await expect(template(page, 'Guest')).toBeVisible();
  await expect(template(page, 'Guest 2')).toHaveCount(0);
  await expect(cardOf(page, 'Guest 2')).toBeVisible();
  proof('SEG-13', 'after deleting the first segment its plain name is offered again');
  await deleteSegment(page, 'Guest 2');

  await createSegment(page, { template: 'Custom', name: 'Servers', ssid: null });
  await openSegments(page);
  await expect(page.locator('.seg-preset-btn'), 'after one made by hand').toHaveCount(6);
  proof('SEG-13', 'the templates stay on the page after a segment from a template and after one made by hand');
  await expect(template(page, 'Servers 2')).toBeVisible();
  await expect(template(page, 'Servers')).toHaveCount(0);
  await expect(template(page, 'Custom')).toBeVisible();
  proof('SEG-13', 'a name typed by hand counts as used too');
  await deleteSegment(page, 'Servers');
});
