import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FIRMWARE_PATH } from '../src/lib/firmware';

// Regression (HW-48, HIL 2026-12-23, VERIFIED 25.12.7): rpcd's rpc-sys (rpcsys.so) checks, flashes and
// cleans /tmp/firmware.bin only; Flux uploaded to /tmp/firmware.img, so every image was refused, Flash was
// never offered and the upload stayed in RAM. Same image as .bin: upgrade_test code 0.
test('HW-48: the firmware upload goes where rpc-sys looks, and only that path is writable', () => {
  assert.equal(FIRMWARE_PATH, '/tmp/firmware.bin');
  const src = readFileSync('src/lib/firmware.ts', 'utf8');
  assert.match(src, /fd\.append\('filename', FIRMWARE_PATH\)/);
  const acl = JSON.parse(readFileSync('openwrt/files/usr/share/rpcd/acl.d/flux.json', 'utf8')) as Record<string, { write?: { file?: Record<string, string[]> } }>;
  const files = Object.values(acl).flatMap((g) => Object.keys(g.write?.file ?? {}));
  assert.ok(files.includes('/tmp/firmware.bin'));
  assert.ok(!files.includes('/tmp/firmware.img'));
});

test('HW-48: a refused image is removed right away', () => {
  const svelte = readFileSync('src/screens/Firmware.svelte', 'utf8');
  assert.match(svelte, /stage = 'invalid';[\s\S]{0,200}await cleanFirmware\(\)/);
});
