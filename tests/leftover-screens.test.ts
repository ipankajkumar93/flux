import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fade } from '../src/lib/trafficMonitorView';
import { readSource } from './helpers/source';

test('the Live Monitor chart takes its fill from the theme colours', () => {
  assert.equal(fade('#1f9d55', 0.44), '#1f9d5570');
  assert.equal(fade('#1f9d55', 0.01), '#1f9d5503');
  assert.equal(fade('red', 0.5), 'red');
  assert.doesNotMatch(readSource('src/screens/TrafficMonitor.svelte'), /rgba\(/);
  const css = readFileSync('src/app.css', 'utf8');
  for (const token of ['good', 'accent'])
    assert.equal([...css.matchAll(new RegExp(`--${token}:#[0-9a-f]{6};`, 'g'))].length, 2, `${token}: light and dark`);
});

test('after Start or Restart the interface list is read until the interface is where the button wanted it (HW-117)', () => {
  const s = readSource('src/components/lan/LanIfacesTab.svelte');
  assert.match(s, /void followIface\(name, action\)/);
  assert.match(s, /return ifaceSettled\(action,/);
  assert.match(s, /onDestroy\(\(\) => watch\+\+\)/);
});

// User decision 2026-12-26.
test('one name for the all-band view everywhere: Unified Wi-Fi', () => {
  const texts = Object.values(JSON.parse(readFileSync('src/locales/en.json', 'utf8')) as Record<string, string>);
  assert.deepEqual(
    texts.filter((t) => /All Bands|All combined|On Some Bands Only/.test(t)),
    []
  );
  for (const t of ['Unified Wi-Fi', 'Separate Wi-Fi per Band', 'Add Unified Wi-Fi'])
    assert.ok(texts.includes(t), t);
});
