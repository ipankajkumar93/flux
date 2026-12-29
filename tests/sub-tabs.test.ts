// Every tab and sub tab is part of the address (user decision 2026-12-29), so Back and Forward return to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { bandSlugs, pickTab, ssidIndex, ssidPart } from '../src/lib/subTabs';
import { HUBS, addressOf, locatePage, nav } from '../src/lib/nav';

test('a tab that does not exist falls back to the default', () => {
  assert.equal(pickTab('leases', ['ip', 'leases']), 'leases');
  assert.equal(pickTab('nope', ['ip', 'leases']), 'ip');
  assert.equal(pickTab(undefined, ['hours', 'days'], 'days'), 'days');
});

test('bands and networks have stable parts', () => {
  assert.deepEqual(bandSlugs(['2.4 GHz', '5 GHz', '5 GHz']), ['2.4ghz', '5ghz', '5ghz-2']);
  assert.deepEqual([ssidPart(0), ssidPart(2)], [[], ['ssid-3']]);
  assert.deepEqual(
    [
      ssidIndex(undefined, 3),
      ssidIndex('ssid-3', 3),
      ssidIndex('ssid-4', 3),
      ssidIndex('ssid-0', 3),
      ssidIndex('x', 0)
    ],
    [0, 2, 0, 0, 0]
  );
});

test('an address leads to page, hub tab and inner tabs, and is written the same way', () => {
  for (const [address, place] of [
    ['overview', { id: 'overview', tab: '', sub: [] }],
    ['local-network/active-leases', { id: 'local-network', tab: '', sub: ['active-leases'] }],
    ['wi-fi-mesh/main-wi-fi/5ghz', { id: 'wi-fi-mesh', tab: 'main-wi-fi', sub: ['5ghz'] }]
  ] as const) {
    const [id = '', ...parts] = address.split('/');
    assert.deepEqual(locatePage(id, parts), place);
    assert.equal(addressOf({ ...place, sub: [...place.sub] }), address);
  }
  assert.deepEqual(locatePage('main-wi-fi'), { id: 'wi-fi-mesh', tab: 'main-wi-fi', sub: [] }, 'go() needs no menu');
});

/** The label as an address part: "Internet (WAN)" is internet, "Wi-Fi & Mesh" is wi-fi-mesh. */
const slug = (label: string) =>
  label
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

test('RULE: the id of every menu entry and tab is its label', () => {
  const entries = [...nav.flatMap((g) => g.items), ...Object.values(HUBS).flatMap((h) => h.tabs)];
  assert.ok(entries.length > 50);
  for (const { id, label } of entries) assert.equal(id, slug(label));
  assert.equal(new Set(entries.map((e) => e.id)).size, entries.length, 'no id twice');
});

/** Tab strips that are not views of a page. */
const EXEMPT: Record<string, string> = {
  'Hub.svelte': 'hub tabs: go()',
  'SwDialog.svelte': 'steps of a dialog',
  'WifiBandPanel.svelte': 'Wireless.svelte switches (onSelectSsid)',
  'ApBandSsids.svelte': 'ApWifiTab.svelte switches (bind:selectedSsid)'
};
test('RULE: a component with a tab strip switches it through goSub', () => {
  const files = (readdirSync('src', { recursive: true }) as string[]).filter((f) => f.endsWith('.svelte'));
  let strips = 0;
  for (const f of files) {
    const s = readFileSync(join('src', f), 'utf8');
    if (!/use:tabStrip|role="tablist"/.test(s)) continue;
    strips++;
    if (EXEMPT[f.split('/').at(-1) ?? '']) continue;
    assert.match(s, /\bgoSub\(/, `${f}: put the open tab in the address (src/lib/subTabs.ts)`);
    assert.match(s, /\$subPath/, `${f}: read the open tab from the address`);
  }
  assert.ok(strips > 14, `the scan still finds the strips (${strips})`);
});
