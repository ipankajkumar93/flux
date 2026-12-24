// HIL firmware rows (FW-UPV upload, X3 sysupgrade) take the image only from HIL_FW_IMG: a stock default once
// replaced R2's wpad-mbedtls with wpad-basic-mbedtls (user, 2026-12-24). No image named = the row fails, nothing runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firmwareImage } from './hil/lib/firmware';

test('no HIL_FW_IMG: refuses and says how to name the image', () => {
  assert.throws(() => firmwareImage({}), /HIL_FW_IMG is not set\. Set HIL_FW_IMG to the exact sysupgrade image/);
  assert.throws(() => firmwareImage({ HIL_FW_IMG: '  ' }), /HIL_FW_IMG is not set/);
});

test('a missing file or a directory is refused; a named image is read with its sha256; HIL_FW_SHA pins it', () => {
  const d = mkdtempSync(join(tmpdir(), 'fwimg-'));
  assert.throws(() => firmwareImage({ HIL_FW_IMG: join(d, 'nope.bin') }), /no image file at/);
  assert.throws(() => firmwareImage({ HIL_FW_IMG: d }), /no image file at/);
  const f = join(d, 'own-sysupgrade.bin');
  writeFileSync(f, 'image-bytes');
  const sha = createHash('sha256').update('image-bytes').digest('hex');
  const img = firmwareImage({ HIL_FW_IMG: f });
  assert.equal(img.path, f);
  assert.equal(img.sha, sha);
  assert.equal(firmwareImage({ HIL_FW_IMG: f, HIL_FW_SHA: sha.toUpperCase() }).sha, sha);
  assert.throws(() => firmwareImage({ HIL_FW_IMG: f, HIL_FW_SHA: '0'.repeat(64) }), /is not HIL_FW_SHA/);
});

test('both firmware specs use the helper and carry no default image path', () => {
  for (const p of ['tests/hil/x-lifecycle.hil.ts', 'tests/hil/s0-gw-last.hil.ts']) {
    const src = readFileSync(p, 'utf8');
    assert.match(src, /firmwareImage\(\)/, p);
    assert.doesNotMatch(src, /HIL_FW_IMG \?\?|official\.bin/, p);
  }
});
