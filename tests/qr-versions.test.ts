import test from 'node:test';
import assert from 'node:assert/strict';
import { qrSvgData, wifiQrPayload } from '../src/lib/qr';

const darkSet = (path: string) => new Set([...path.matchAll(/M(\d+),(\d+)/g)].map((m) => `${m[1]},${m[2]}`));

// Found by decoding Flux's QR output with jsQR: every version >= 7 (> ~134 bytes: WireGuard client
// configs, long Wi-Fi names + passwords) failed to scan because the alignment patterns on the
// timing line (row/column 6) were skipped.
test('QR codes of version 7+ draw the alignment patterns that sit on the timing lines', () => {
  for (const len of [140, 200, 260]) {
    const q = qrSvgData('Ab3;'.repeat(80).slice(0, len));
    assert.ok(q, `${len} bytes encodes`);
    const ver = (q!.size - 17) / 4;
    assert.ok(ver >= 7, `${len} bytes is version ${ver}`);
    const dark = darkSet(q!.path);
    const mid = { 7: 22, 8: 24, 9: 26, 10: 28 }[ver]!;
    for (const [cx, cy] of [[6, mid], [mid, 6]]) {
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        assert.equal(dark.has(`${cx + dx},${cy + dy}`), ring !== 1, `v${ver} alignment at ${cx},${cy} (+${dx},${dy})`);
      }
    }
  }
});

test('Wi-Fi QR payload escapes special characters per the WIFI: scheme', () => {
  assert.equal(wifiQrPayload('Café; "Home"', String.raw`p@ss;w,o:rd"\x`, 'psk2', true), String.raw`WIFI:T:WPA;S:Café\; \"Home\";P:p@ss\;w\,o\:rd\"\\x;H:true;;`);
  assert.equal(wifiQrPayload('Guest', 'ignored', 'none'), 'WIFI:T:nopass;S:Guest;P:;H:false;;');
});
