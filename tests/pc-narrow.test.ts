// U-PC-NARROW: beside the device list (≈820–1200 px) the Parental detail card is ~360 px wide, and the global
// .form-row (284 px label column) left the Blocked days chips ~60 px, so they stacked and spilled out of the card.
// The card is a size container that stacks its form rows when narrow (verified in the mock at 320/375/1024/1440).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/screens/ParentalControls.svelte', 'utf8');

test('U-PC-NARROW: the Parental detail panel is a size container', () => {
  assert.match(src, /<div class="panel pc-detail">/);
  assert.match(src, /\.pc-detail \{\s*container-type: inline-size;/);
});
test('U-PC-NARROW: form rows stack inside a narrow detail card', () => {
  assert.match(src, /@container \(max-width: 620px\) \{\s*\.pc-detail :global\(\.form-row\) \{\s*grid-template-columns: minmax\(0, 1fr\);/);
});
