// The real UI as a list: every page, tab and dialog with its controls, for each role a router can have. It runs on
// the demo build (no router). Output: tests/hil/.results/ui/<role>-<page>.json, joined by scripts/hil/test-sheet.py.
// Run: npm run sheet:ui
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { HUBS } from '../../../src/lib/nav';
import { actionsIn, tabsIn } from '../lib/crawl';
import { ALL_ROUTES } from '../lib/routes';

const ROLES = {
  gateway: '',
  adopted: '?meshrole=adopt',
  monitored: '?meshrole=monitor',
  standalone: '?meshrole=standalone'
};
const OUT = 'tests/hil/.results/ui';
const DIALOG = '[role="dialog"], [role="alertdialog"]';
const HUB_TABS = new Set(Object.values(HUBS).flatMap((h) => h.tabs.map((t) => t.label)));
const HUB_OF: Record<string, string> = Object.fromEntries(
  Object.entries(HUBS).flatMap(([id, h]) => h.tabs.map((t) => [t.id, id]))
);
const clean = (s: string) => s.trim().replace(/\s+/g, ' ');

/** The demo answers within 80 ms: a page is ready when its controls stop changing. */
async function settle(page: Page): Promise<void> {
  let last = -1;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(250);
    const n = await page.locator('.main').locator('button, input, select, textarea').count();
    if (n === last) break;
    last = n;
  }
  await page.locator('.main details:not([open])').evaluateAll((all) => all.forEach((d) => d.setAttribute('open', '')));
  await page.waitForTimeout(50);
}

async function open(page: Page, query: string, route: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(`/${query}#${route}`);
  const signIn = page.getByRole('button', { name: /^Sign in/ });
  await expect(signIn.or(page.locator('.main h1').first()).first()).toBeVisible();
  if (await signIn.isVisible()) await signIn.click();
  await expect(page.locator('.main h1').first()).toBeVisible();
  await settle(page);
}

/** Presses every button of the open view once; a dialog that opens is recorded. The page is loaded again after a change. */
async function dialogs(
  page: Page,
  query: string,
  out: Record<string, string[]>,
  key: string,
  seen: Set<string>
): Promise<void> {
  const address = new URL(page.url()).hash.slice(1);
  // The top bar is the same everywhere: once is enough.
  const top = key === 'overview' ? ', .topbar button:visible:enabled' : '';
  const buttons = page.locator(`.main button:visible:enabled:not([role=tab])${top}`);
  const names = await buttons.evaluateAll((els) =>
    els.map((e) => (e.getAttribute('aria-label') ?? (e as HTMLElement).innerText).trim().replace(/\s+/g, ' '))
  );
  for (const [i, name] of names.entries()) {
    const kind = name.replace(/[\d.:]+/g, '#');
    if (!kind || kind === 'Logout' || seen.has(kind)) continue;
    seen.add(kind);
    const button = buttons.nth(i);
    const before = await page.locator('.main').innerText();
    await button.click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(350);
    const dialog = page.locator(DIALOG).first();
    if (await dialog.isVisible().catch(() => false))
      out[`${key} >> ${name.slice(0, 60)}`] = await actionsIn(page, DIALOG);
    else {
      const more = (await actionsIn(page).catch(() => [])).filter((a) => !out[key].includes(a));
      // A button that leads to another page: its controls are listed there.
      const stayed = new URL(page.url()).hash.slice(1) === address;
      if (stayed && more.length) out[`${key} >> ${name.slice(0, 60)}`] = more;
    }
    if (
      (await page
        .locator('.main')
        .innerText()
        .catch(() => '')) !== before ||
      (await dialog.isVisible().catch(() => false))
    )
      await open(page, query, address);
  }
}

/** Screens that exist only after something was made or opened. Each step is a button name, or [field label, text]. */
const JOURNEYS: {
  page: string;
  name: string;
  route: string;
  steps: (string | RegExp | [RegExp, string])[];
  tabs?: boolean;
}[] = [
  { page: 'guest-wi-fi', name: 'made', route: 'guest-wi-fi', steps: ['Create guest network', /^Keep/] },
  { page: 'iot-wi-fi', name: 'made', route: 'iot-wi-fi', steps: ['Create IoT Wi-Fi', /^Keep/] },
  { page: 'network-segments', name: 'wizard 2', route: 'network-segments', steps: ['+ New Segment', 'Next'] },
  {
    page: 'network-segments',
    name: 'wizard 3',
    route: 'network-segments',
    steps: ['+ New Segment', 'Next', [/^Password/, 'Secret-Wifi-2026'], 'Next']
  },
  {
    page: 'network-segments',
    name: 'made',
    route: 'network-segments',
    steps: ['+ New Segment', 'Next', [/^Password/, 'Secret-Wifi-2026'], 'Next', /^(Create|Apply|Finish)/, /^Keep/]
  },
  { page: 'wireguard-openvpn', name: 'server', route: 'wireguard-openvpn', steps: ['Create WireGuard server'] },
  {
    page: 'wireguard-openvpn',
    name: 'device',
    route: 'wireguard-openvpn',
    steps: ['Create WireGuard server', '+ Add device', [/name/i, 'phone'], /^(Add|Create|Generate|Save)/]
  },
  { page: 'wireguard-openvpn', name: 'OpenVPN server', route: 'wireguard-openvpn', steps: ['OpenVPN'] },
  {
    page: 'wireguard-openvpn',
    name: 'routing',
    route: 'wireguard-openvpn/vpn-routing',
    steps: ['Turn on policy routing', 'Turn on']
  },
  {
    page: 'dynamic-dns',
    name: 'made',
    route: 'dynamic-dns',
    steps: [
      '+ Add a hostname',
      [/^Hostname/, 'home.example.org'],
      [/^Username/, 'me'],
      [/^Password/, 'Secret-123456'],
      'Add hostname'
    ]
  },
  {
    page: 'port-forwarding',
    name: 'made',
    route: 'port-forwarding',
    steps: [
      '+ Open access',
      'Minecraft',
      [/^Target device IP/, '192.168.1.110'],
      'Open access',
      'Apply with rollback timer',
      /^Keep/
    ]
  },
  { page: 'dmz', name: 'made', route: 'dmz', steps: [[/^Exposed IP/, '192.168.1.110'], 'Enable DMZ', /^Keep/] },
  {
    page: 'firewall-offload',
    name: 'rule',
    route: 'firewall-offload',
    steps: ['+ Add rule', [/^Rule name/, 'Test'], 'Save', /^Keep/]
  },
  { page: 'extend-wi-fi', name: 'scan', route: 'extend-wi-fi', steps: ['Scan', /^CafeWiFi/] },
  {
    page: 'services-tasks',
    name: 'task',
    route: 'services-tasks/scheduled-tasks',
    steps: [[/^Command/, 'logger hi'], 'Add task']
  },
  {
    page: 'parental-controls',
    name: 'person',
    route: 'parental-controls/people',
    steps: ['Add person', [/^Name/, 'Kim'], /^iPad Pro/, /^Save/]
  },
  {
    page: 'alerts',
    name: 'Telegram',
    route: 'alerts',
    steps: [[/^Bot token/, '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ'], [/^Chat ID/, '-100123'], /^Save$/]
  },
  { page: 'devices', name: 'drawer', route: 'devices', steps: [/^Krish's iPhone 15/] },
  { page: 'beacons', name: 'join code', route: 'beacons', steps: ['Add', /^Without the password/, /join code$/i] },
  { page: 'mesh-wi-fi', name: 'backhaul', route: 'mesh-wi-fi/wireless-backhaul', steps: [] },
  { page: 'beacons', name: 'Manage an Adopted AP', route: 'beacons', steps: ['Manage', 'Sign in'], tabs: true },
  {
    page: 'beacons',
    name: 'Manage a Monitored AP',
    route: 'beacons',
    steps: ['Manage', 'Cancel', /^upstairs-router/, 'Sign in'],
    tabs: true
  }
];

for (const j of JOURNEYS)
  test(`gateway journey ${j.page} ${j.name}`, async ({ page }) => {
    test.setTimeout(300_000);
    await open(page, '', j.route);
    const out: Record<string, string[]> = {};
    const place = `${HUB_OF[j.page] ? `${HUB_OF[j.page]}/` : ''}${j.page} >> ${j.name}`;
    const missed: string[] = [];
    const root = async () => ((await page.locator(DIALOG).first().isVisible()) ? DIALOG : '.main');
    const keep = async (key: string) => {
      out[key] = [
        ...new Set([...(await actionsIn(page)), ...((await root()) === DIALOG ? await actionsIn(page, DIALOG) : [])])
      ];
    };
    for (const [i, step] of j.steps.entries()) {
      const box = page.locator(await root()).last();
      const hit = Array.isArray(step)
        ? box.getByLabel(step[0]).first()
        : box
            .getByRole('button', { name: step, exact: typeof step === 'string' })
            .or(box.getByRole('checkbox', { name: step }))
            .or(box.getByRole('radio', { name: step }))
            .or(box.getByRole('tab', { name: step }))
            .or(box.getByRole('row', { name: step }))
            .last();
      const done = Array.isArray(step) ? hit.fill(step[1]) : hit.click({ timeout: 9000 });
      await done.catch(() => missed.push(String(step)));
      await page.waitForTimeout(700);
      await settle(page);
      await keep(`${place} ${i + 1}`);
    }
    await keep(place);
    if (j.tabs) {
      const names = (await Promise.all((await tabsIn(page)).map((t) => t.innerText().then(clean)))).filter(
        (n) => n && !HUB_TABS.has(n)
      );
      for (const name of names) {
        await page
          .locator('.main')
          .getByRole('tab', { name, exact: true })
          .first()
          .click()
          .catch(() => missed.push(name));
        await page.waitForTimeout(700);
        await settle(page);
        await keep(`${place}: ${name}`);
      }
    }
    if (missed.length) console.log(`${j.page} ${j.name}: not found: ${missed.join(', ')}`);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(`${OUT}/gateway-${j.page}-${j.name.replace(/\W+/g, '-')}.json`, JSON.stringify(out, null, 1));
  });

for (const [role, query] of Object.entries(ROLES))
  for (const route of ALL_ROUTES)
    test(`${role} ${route}`, async ({ page }) => {
      test.setTimeout(900_000);
      const out: Record<string, string[]> = {};
      const seen = new Set<string>();
      const visited = new Set<string>();
      // Tabs, then their sub tabs, by address.
      const walk = async (depth: number): Promise<void> => {
        const key = new URL(page.url()).hash.slice(1) || route;
        if (visited.has(key)) return;
        visited.add(key);
        out[key] = await actionsIn(page);
        await dialogs(page, query, out, key, seen);
        if (depth > 2) return;
        // The menu's own tab strip belongs to other pages.
        const names = (await Promise.all((await tabsIn(page)).map((t) => t.innerText().then(clean)))).filter(
          (n) => n && !HUB_TABS.has(n)
        );
        for (const name of names) {
          const tab = page.locator('.main').getByRole('tab', { name, exact: true }).first();
          if (!(await tab.isVisible().catch(() => false))) continue;
          await tab.click().catch(() => {});
          await settle(page);
          const here = new URL(page.url()).hash.slice(1);
          if (here !== key) await walk(depth + 1);
          else out[`${key} [${name}]`] = await actionsIn(page); // a tab that is not in the address
          await open(page, query, key);
        }
      };
      await open(page, query, route);
      await walk(route in HUBS ? 3 : 1); // a hub's tabs are routes of their own
      mkdirSync(OUT, { recursive: true });
      writeFileSync(`${OUT}/${role}-${route}.json`, JSON.stringify(out, null, 1));
    });
