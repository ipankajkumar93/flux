import test from 'node:test';
import assert from 'node:assert/strict';
import { rowLabelText } from '../src/lib/a11y';

test('form-row label text drops help icons and hints', () => {
  const fake = (text: string, extras: string[]) => ({
    cloneNode: () => ({
      querySelectorAll: () => extras.map(() => ({ remove: () => { text = text.replace(/\?|Optional/g, ''); } })),
      get textContent() { return text; }
    })
  }) as any;
  assert.equal(rowLabelText(fake('Hostname ?', ['help'])), 'Hostname');
  assert.equal(rowLabelText(null), '');
});
