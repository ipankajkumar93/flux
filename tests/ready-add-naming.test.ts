// U-UI-ready-add: the card offers Adopted or Monitored, so it says "Ready to add" / "Add", not "adopt".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Ready to add card uses neutral "Add" wording', () => {
  const src = readFileSync('src/components/beacons/ReadyToAdoptCard.svelte', 'utf8');
  for (const label of ["'Ready to add'", "'Add…'", "'Add')", "'Adding…'", "'Could not add this router.'"]) {
    assert.ok(src.includes(label), `missing ${label}`);
  }
  for (const old of ["'Ready to adopt'", "'Adopt…'", "'Adopt')", "'Adopting…'", 'Only adopt a router']) {
    assert.ok(!src.includes(old), `old label still present: ${old}`);
  }
});
