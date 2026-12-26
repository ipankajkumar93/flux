// S-36: flashing asks first, and wiping the settings needs a typed word.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSource } from './helpers/source';

const src = readSource('src/screens/Firmware.svelte');

test('"Flash now" opens a dialog; only its confirm button flashes', () => {
  assert.match(src, /onclick=\{\(\) => \(flashOpen = true\)\} disabled=\{\$session\.readOnly\}/);
  assert.doesNotMatch(src, /onclick=\{doFlash\}/);
  assert.equal((src.match(/onConfirm=\{doFlash\}/g) ?? []).length, 1);
  assert.match(src, /if \(stage !== 'ready' \|\| \$session\.readOnly\) return;/);
});

test('without "Keep settings" the dialog says what is erased and needs ERASE; a backup is one click away', () => {
  const dlg = src.slice(src.indexOf('open={flashOpen}'), src.indexOf('open={!!restoreFile}'));
  assert.match(dlg, /requireText=\{keep \? '' : 'ERASE'\}/);
  assert.match(dlg, /All settings, passwords, Wi-Fi networks and extra packages are erased/);
  assert.match(dlg, /onclick=\{doBackup\}/);
  assert.doesNotMatch(src, /192\.168\.1\.1/, 'the default address comes from defaults.ts');
});
