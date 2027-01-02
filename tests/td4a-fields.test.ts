// U-TD4a follow-ups: PPPoE credentials are labelled and never autofilled with the admin's saved
// password; the AP overview poll never overlaps itself on a slow AP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

for (const f of ['src/components/wan/WanForm.svelte', 'src/components/setupWizard/WizStepInternet.svelte']) {
  test(`${f}: PPPoE username/password have real labels and new-password autocomplete`, () => {
    const s = readFileSync(f, 'utf8');
    assert.match(s, /const uid = \$props\.id\(\);/);
    for (const field of ['ppp-user', 'ppp-pass']) {
      assert.match(s, new RegExp(`for="\\{uid\\}-${field}"`), `${field} label`);
      assert.match(s, new RegExp(`id="\\{uid\\}-${field}"`), `${field} input`);
    }
    assert.match(s, /autocomplete="new-password"/);
    assert.doesNotMatch(s, /PasswordInput[^>]*autocomplete="off"/s);
  });
}

test('ApOverviewTab: port poll skips while a previous poll is still running', () => {
  const s = readFileSync('src/components/apDetail/ApOverviewTab.svelte', 'utf8');
  assert.match(s, /if \(polling \|\| /);
  assert.match(s, /polling = true;/);
  assert.match(s, /finally \{\s*polling = false;/);
});

test('LED Config: cards, loading and error share the centred 820px column (a lone card is not page-wide)', () => {
  const s = readFileSync('src/screens/Leds.svelte', 'utf8');
  assert.match(s, /\.led-col,\s*\.led-grid \{\s*max-width: 820px;\s*width: 100%;\s*margin-inline: auto;/);
  assert.equal((s.match(/class="panel led-col"/g) ?? []).length, 1);
  assert.match(s, /<Loading \/>/, 'loading takes the place and size of the cards (e2e/loading.spec.ts)');
});

test('DeviceDrawer: unsaved drafts are guarded on close, Escape and navigation; saves report success', () => {
  const s = readFileSync('src/components/DeviceDrawer.svelte', 'utf8');
  assert.match(s, /\$effect\(\(\) => registerUnsavedGuard\(guard\)\);/);
  assert.match(
    s,
    /isDirty: \(\) => !!\$inspectedDeviceMac && canEdit && \(nameDirty \|\| ipDirty \|\| bwDirty \|\| pDirty\)/
  );
  assert.match(s, /guardNavigation\(\(\) => inspectedDeviceMac\.set\(null\), \[guard\]\)/);
  assert.match(s, /if \(\$inspectedDeviceMac && e\.key === 'Escape'\) close\(\);/, 'Escape goes through the guard');
  for (const fn of ['doRename', 'doReserve']) {
    assert.match(s, new RegExp(`function ${fn}\\(\\): Promise<boolean>`), fn);
  }
  // Limits: runLimitStep answers false on a failure, so the prompt stays open (tests/limit-changes.test.ts).
  assert.match(s, /const doSaveBw = \(\) => change\(/);
  assert.match(s, /const doSaveParental = \(\) => change\(/);
  assert.match(s, /return runLimitStep\(step, /);
});
