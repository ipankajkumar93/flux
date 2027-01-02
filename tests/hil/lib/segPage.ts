// Internet > Network Segments: the wizard, the cards, and devices inside a segment. A device is a Wi-Fi client on R2's
// 2.4 GHz radio with an address of the segment; only what it sends itself goes through R1.
import { expect, type Locator, type Page } from '@playwright/test';
import { apBssidOf } from './dut';
import { dropClients, joinClient } from './guests';
import { onLan, run } from './laptop';
import { AP, GW, sh, trySh, uciChanges, uciGet, waitFor } from './router';
import { keepChanges, openRoute } from './ui';

export const KEY = 'Hil-Pass-12345!';
const main = (page: Page) => page.locator('.main');
export type Template = 'Guest' | 'IoT' | 'Kids' | 'Cameras' | 'Servers' | 'Custom';
export interface Rules {
  internet?: boolean;
  lan?: 'none' | 'lan_to_seg' | 'full';
  admin?: boolean;
  isolate?: boolean;
}
export interface SegForm {
  template: Template;
  name: string;
  /** null = without Wi-Fi */
  ssid: string | null;
  key?: string;
  security?: string;
  ip?: string;
  vlan?: number;
  rules?: Rules;
}

export const next = (d: Locator) => d.getByRole('button', { name: /^Next/ });
export const wifiBox = (d: Locator, n = 0) => d.locator('.sw-section').first().getByPlaceholder('MyNetwork-IoT').nth(n);
export const keyBox = (d: Locator, n = 0) =>
  d.locator('.sw-section').first().locator('.sw-field').filter({ hasText: 'Password' }).nth(n).locator('input');
export async function unfold(d: Locator): Promise<void> {
  const dets = d.locator('details');
  const count = await dets.count();
  for (let i = 0; i < count; i++) {
    const det = dets.nth(i);
    if (!(await det.evaluate((x) => (x as HTMLDetailsElement).open))) {
      await det.locator('summary').first().click();
    }
  }
}
export const setting = (d: Locator, label: string) =>
  d
    .locator('details')
    .filter({ hasText: 'Network settings' })
    .locator('.sw-field')
    .filter({ hasText: label })
    .locator('input')
    .first();

export async function openSegments(page: Page): Promise<void> {
  await openRoute(page, 'network-segments');
  await expect(main(page).getByRole('button', { name: /New Segment/ })).toBeVisible({ timeout: 40_000 });
}
/** Only this radio (2.4 GHz of R1) carries the name, so that a client on R2 can hear it. */
async function onlyRadio0(d: Locator, n = 0): Promise<void> {
  const chips = d.locator('.sw-section').first().locator('.sw-band-chip');
  const per = (await chips.count()) / (await d.getByPlaceholder('MyNetwork-IoT').count());
  for (let i = n * per; i < (n + 1) * per; i++) {
    const chip = chips.nth(i);
    const want = (await chip.innerText()).includes('(radio0)');
    const box = chip.locator('input');
    if ((await box.isChecked()) !== want) await box.setChecked(want, { force: true });
  }
}
export async function setRules(d: Locator, r: Rules): Promise<void> {
  await unfold(d);
  const box = (text: string) => d.locator('label.sw-check').filter({ hasText: text }).locator('input');
  if (r.internet !== undefined) await box('Allow Internet access').setChecked(r.internet);
  if (r.lan) await d.locator(`input[name="inter"][value="${r.lan}"]`).check();
  if (r.isolate !== undefined) await box('Prevent devices on the same Wi-Fi').setChecked(r.isolate);
  if (r.admin !== undefined) await box('open Router Admin').setChecked(r.admin);
}
/** Fills the wizard up to its Review; nothing is applied. */
export async function toReview(page: Page, f: SegForm): Promise<Locator> {
  await openSegments(page);
  await main(page)
    .getByRole('button', { name: new RegExp(`^${f.template}\\b`) })
    .first()
    .click();
  const d = page.getByRole('dialog', { name: 'New Network Segment' });
  await d.getByRole('textbox', { name: /Network Name/ }).fill(f.name);
  await next(d).click();
  if (f.ssid === null) {
    while (await d.locator('.sw-section').first().getByRole('button', { name: 'Remove' }).count())
      await d.locator('.sw-section').first().getByRole('button', { name: 'Remove' }).first().click();
  } else {
    if ((await wifiBox(d).count()) === 0) {
      await d.getByRole('button', { name: '+ Add Wi-Fi Name' }).click();
    }
    await wifiBox(d).fill(f.ssid);
    await d
      .locator('.sw-section')
      .first()
      .locator('select')
      .first()
      .selectOption(f.security ?? 'psk2'); // the devices of joinSegment speak WPA2
    await keyBox(d).fill(f.key ?? KEY);
    await onlyRadio0(d);
  }
  await unfold(d);
  if (f.ip) await setting(d, 'Router address for this network').fill(f.ip);
  if (f.vlan) await setting(d, 'VLAN Number').fill(String(f.vlan));
  if (f.rules) await setRules(d, f.rules);
  await next(d).click();
  await expect(d.getByRole('button', { name: 'Create & apply' })).toBeVisible();
  return d;
}
export async function applyWizard(page: Page, d: Locator, button = 'Create & apply'): Promise<void> {
  await d.getByRole('button', { name: button }).click();
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(GW) === '', 60_000), 'nothing left staged').toBe(true);
}
export async function createSegment(page: Page, f: SegForm): Promise<{ slug: string; review: string }> {
  const ids = () => segSections().flatMap((s) => /^network\.seg_(\w+)=interface$/.exec(s)?.[1] ?? []);
  const old = ids();
  const d = await toReview(page, f);
  const review = await d.innerText();
  await applyWizard(page, d);
  await expect(cardOf(page, f.name)).toBeVisible({ timeout: 60_000 });
  const made = ids().filter((s) => !old.includes(s));
  expect(made, 'one new segment').toHaveLength(1);
  return { slug: made[0]!, review };
}
export const cardOf = (page: Page, name: string) =>
  main(page)
    .locator('.panel')
    .filter({ has: page.getByRole('heading', { name, exact: true, level: 2 }) });
export async function editSegment(page: Page, name: string): Promise<Locator> {
  await openSegments(page);
  await cardOf(page, name).getByRole('button', { name: 'Edit' }).click();
  return page.getByRole('dialog', { name: /^Edit / });
}
export async function deleteSegment(page: Page, name: string): Promise<string> {
  await openSegments(page);
  await cardOf(page, name).getByRole('button', { name: 'Delete' }).click();
  const ask = page.getByRole('dialog', { name: 'Delete Network Segment?' });
  const text = await ask.innerText();
  await ask.getByRole('button', { name: 'Delete & Apply (60s Rollback)' }).click();
  await keepChanges(page, 150_000);
  expect(await waitFor(() => uciChanges(GW) === '', 60_000)).toBe(true);
  return text;
}

export interface SegDevice {
  ip: string;
  gw: string;
  ping(to: string): boolean;
  opens(url: string): boolean;
  asksDns(name: string): boolean;
  /** This computer on the main network reaches it. */
  fromLan(): boolean;
}
/** Device `n` (0-2) joins the Wi-Fi of the segment and stays. */
export async function joinSegment(slug: string, ssid: string, n = 0, key = KEY): Promise<SegDevice> {
  const gw = uciGet(GW, `network.seg_${slug}.ipaddr`).split('/')[0]!;
  const net = gw.replace(/\.\d+$/, '');
  expect(await waitFor(() => apBssidOf(GW, ssid) !== '', 90_000), `${ssid} is on the air`).toBe(true);
  const c = joinClient(AP, n, 'phy0', apBssidOf(GW, ssid), ssid, key, net);
  const ip = `${net}.${240 + n}`;
  const table = 184 + n;
  // The second rule: also what does not name its own address (nslookup) goes to the router through the segment.
  sh(
    AP,
    `ip route add default via ${gw} dev ${c.dev} src ${ip} onlink table ${table}; ip rule add from ${ip} lookup ${table} prio ${table}; ip rule add to ${gw}/32 lookup ${table} prio ${table + 6}
nft insert rule inet fw4 input iifname "${c.dev}" accept comment \\"hil_seg\\"`
  );
  const wire = onLan().name;
  return {
    ip,
    gw,
    ping: (to) => trySh(AP, `ping -c 2 -W 2 -I ${ip} ${to} >/dev/null 2>&1 && echo ok`) === 'ok',
    opens: (url) => trySh(AP, `curl -s -k -m 5 --interface ${ip} -o /dev/null '${url}' && echo ok`) === 'ok',
    asksDns: (name) =>
      /Address.*\d+\.\d+\.\d+\.\d+/.test(
        (trySh(AP, `nslookup ${name} ${gw} 2>&1; true`) ?? '').replace(/.*:53.*/g, '')
      ),
    fromLan: () => run('ping', ['-c', '2', '-W', '2', '-I', wire, ip]).includes('bytes from')
  };
}
export function leaveSegments(): void {
  trySh(
    AP,
    `for t in 184 185 186 190 191 192; do while ip rule del prio $t 2>/dev/null; do :; done; ip route flush table $t 2>/dev/null; done
for h in $(nft -a list chain inet fw4 input | sed -n 's/.*comment "hil_seg" # handle \\([0-9]*\\)$/\\1/p'); do nft delete rule inet fw4 input handle $h; done; true`
  );
  dropClients(AP);
}
/** Every section of the four configs that belongs to a segment, `config.section=type`. */
export const segSections = (slug = ''): string[] =>
  sh(
    GW,
    `for c in network dhcp wireless firewall; do uci show $c; done | grep -E '^[a-z]+\\.seg_${slug}[a-z0-9_]*=' ; true`
  )
    .split('\n')
    .filter(Boolean);
