import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readSource } from './helpers/source';

// The same action looks the same everywhere: Kick is soft red (.kick), Wake soft green (.wake).
test('Kick and Wake buttons share one style on Devices, the device drawer and Beacons > Manage', () => {
  for (const f of ['src/screens/Devices.svelte', 'src/components/DeviceDrawer.svelte', 'src/components/ApDetailPage.svelte']) {
    const src = readSource(f);
    // Whole <button>…</button> elements, so attributes wrapped over several lines still count.
    const lines = src.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
    const kicks = lines.filter((l) => /\bdoKick\b/.test(l));
    const wakes = lines.filter((l) => /\bdoWake\b/.test(l));
    assert.ok(kicks.length && wakes.length, f);
    for (const k of kicks) assert.match(k, /class="btn[^"]*\bkick\b/, `${f}: ${k}`);
    for (const w of wakes) assert.match(w, /class="btn[^"]*\bwake\b/, `${f}: ${w}`);
  }
  assert.match(readFileSync('src/app.css', 'utf8'), /\.btn\.wake\{[\s\S]*\.btn\.kick\{/);
});
