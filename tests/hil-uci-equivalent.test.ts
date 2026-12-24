// HIL helper uciEquivalent: option position inside a section is ignored, but values, sections,
// section order and the order of a list's values all still count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { uciEquivalent } from './hil/lib/router';

const a = "package firewall\n\nconfig zone\n\toption name 'wan'\n\toption masq '1'\n\tlist network 'wan'\n\tlist network 'wwan'\n";
test('uciEquivalent ignores where an option sits in its section', () => {
  assert.ok(uciEquivalent(a, "package firewall\n\nconfig zone\n\toption name 'wan'\n\tlist network 'wan'\n\tlist network 'wwan'\n\toption masq '1'\n"));
});
test('uciEquivalent still sees values, list order, missing options and section order', () => {
  assert.ok(!uciEquivalent(a, a.replace("masq '1'", "masq '0'")), 'value');
  assert.ok(!uciEquivalent(a, a.replace("\toption masq '1'\n", '')), 'option removed');
  assert.ok(!uciEquivalent(a, "package firewall\n\nconfig zone\n\toption name 'wan'\n\toption masq '1'\n\tlist network 'wwan'\n\tlist network 'wan'\n"), 'list order');
  const two = "package p\n\nconfig a 'x'\n\toption k '1'\n\nconfig b 'y'\n\toption k '2'\n";
  assert.ok(!uciEquivalent(two, "package p\n\nconfig b 'y'\n\toption k '2'\n\nconfig a 'x'\n\toption k '1'\n"), 'section order');
});
