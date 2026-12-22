import test from 'node:test';
import assert from 'node:assert/strict';
import { labelGivesName, pickOpener, rowLabelText, trapTarget } from '../src/lib/a11y';

test('form-row label text drops help icons and hints', () => {
  const fake = (text: string, extras: string[]) => ({
    cloneNode: () => ({
      querySelectorAll: () => extras.map(() => ({ remove: () => { text = text.replace(/\?|Optional/g, ''); } })),
      get textContent() { return text; }
    })
  }) as unknown as Parameters<typeof rowLabelText>[0];
  assert.equal(rowLabelText(fake('Hostname ?', ['help'])), 'Hostname');
  assert.equal(rowLabelText(null), '');
});

test('U-X2: an empty toggle-switch <label> does not count as a name, so the row label is used', () => {
  const label = (text: string, attrs: Record<string, string> = {}) => ({
    textContent: text,
    getAttribute: (k: string) => attrs[k] ?? null
  });
  assert.equal(labelGivesName(label('  ')), false, '<label class="toggle"> with only input + spans');
  assert.equal(labelGivesName(label('Enable NTP client')), true);
  assert.equal(labelGivesName(label('', { 'aria-label': 'Enable 5 GHz radio' })), true);
  assert.equal(labelGivesName(label('', { 'aria-labelledby': 'x' })), true);
});

test('U-X4: Tab wraps inside a modal and is pulled back in from outside', () => {
  const [a, b, c] = ['a', 'b', 'c'];
  const items = [a, b, c];
  assert.equal(trapTarget(items, c, false), a, 'Tab on the last control wraps to the first');
  assert.equal(trapTarget(items, a, true), c, 'Shift+Tab on the first wraps to the last');
  assert.equal(trapTarget(items, b, false), null, 'middle: browser moves normally');
  assert.equal(trapTarget(items, 'outside', false), a, 'focus outside the dialog comes back to the first');
  assert.equal(trapTarget(items, null, true), c);
  assert.equal(trapTarget([], a, false), null);
});

test('pickOpener: a control clicked within the last second, else the focused control (Safari does not focus clicked buttons)', () => {
  const body = 'body', btn = 'btn', clicked = 'clicked';
  assert.equal(pickOpener(btn, body, clicked, 50), clicked, 'a fresh click beats an older focused control');
  assert.equal(pickOpener(btn, body, clicked, 5000), btn, 'keyboard-opened: the focused control');
  assert.equal(pickOpener(body, body, clicked, 50), clicked);
  assert.equal(pickOpener(null, body, clicked, 1000), clicked);
  assert.equal(pickOpener(body, body, clicked, 5000), null, 'an old click is not the opener');
});
