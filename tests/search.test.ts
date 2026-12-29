// Global search: every page's sub tabs and cards are found, with the way to them.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { QUICK_PAGES, buildPageSearchText, foldText, matchesQuery } from '../src/lib/nav';
import { fits } from '../src/lib/reveal';
import { buildEntries, searchEntries, type SearchIndex } from '../src/lib/search';

const index = JSON.parse(readFileSync('src/lib/searchIndex.json', 'utf8')) as SearchIndex;
const entries = buildEntries(index);
const first = (q: string) => searchEntries(entries, q)[0];

test('the index is up to date and covers every page', () => {
  const out = execFileSync(process.execPath, ['scripts/search-index.mjs', '--check'], { encoding: 'utf8' });
  assert.match(out, /up to date/);
  assert.deepEqual(Object.keys(index).sort(), QUICK_PAGES.map((p) => p.id).sort());
  assert.ok(entries.length > 150);
  for (const e of entries) assert.ok(e.label.length > 2 && e.path, `${e.page}: ${e.label}`);
});

test('cards and sub tabs are found with the way to them', () => {
  assert.deepEqual(
    [first('internet status light')?.page, first('internet status light')?.path],
    ['led-config', 'System & Admin › LED Config']
  );
  assert.deepEqual([first('routes arp')?.kind, first('routes arp')?.page], ['t', 'system-log']);
  assert.deepEqual([first('dns local names')?.kind, first('dns local names')?.path], ['t', 'Local Network']);
  assert.deepEqual(first('cron jobs')?.tabs, ['Scheduled Tasks']);
  assert.equal(first('smart wifi roaming')?.page, 'mesh-wi-fi'); // written by the Mesh plugin
  assert.equal(first('wireless backhaul')?.page, 'mesh-wi-fi');
});

test('menu and page names, Packet Steering included, are found', () => {
  const page = (q: string) => QUICK_PAGES.filter((p) => matchesQuery(buildPageSearchText(p), q)).map((p) => p.id);
  assert.deepEqual(page('packet steering'), ['packet-steering']);
  assert.deepEqual(page('traffic & performance'), ['live-monitor', 'speed-uptime', 'usage-history', 'sqm', 'packet-steering']);
});

test('page words narrow a common name; the name of a page alone does not list all its cards', () => {
  assert.equal(searchEntries(entries, 'routes zzzz').length, 0);
  assert.ok(searchEntries(entries, 'system log').every((e) => /system|log/i.test(e.label)));
});

test('spelling of Wi-Fi does not matter; one letter lists nothing yet', () => {
  assert.equal(foldText('Wi-Fi'), foldText('WiFi'));
  assert.ok(matchesQuery('Guest Wi-Fi', 'guest wifi'));
  assert.ok(searchEntries(entries, 'wifi').length > 0);
  assert.equal(searchEntries(entries, 'w').length, 0);
});

test('a text on the page is matched to its entry', () => {
  assert.equal(fits('Active Leases (12)', 'Active Leases'), 3);
  assert.equal(fits('Custom DHCP DNS (Option 6)', 'Custom DHCP DNS (Option 6)'), 3);
  assert.equal(fits('Enable 5 GHz radio', 'Enable … radio'), 2);
  assert.equal(fits('5 GHz — Wireless Settings', 'Wireless Settings'), 1);
  assert.equal(fits('WireGuard & OpenVPN', 'WireGuard'), 2);
  assert.equal(fits('Password', 'Passphrase'), 0);
  assert.equal(fits('', 'Password'), 0);
});
