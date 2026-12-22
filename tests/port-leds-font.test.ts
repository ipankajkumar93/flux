// Overview port LED patterns + bundled Inter font.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { readSource } from './helpers/source';
import {
  makePortLedSeed, createPortLedStore, ledStyle, IDLE_PATTERNS, BUSY_PATTERNS, GREEN_BASE_S, AMBER_BASE_S
} from '../src/lib/portLeds';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

function seq(vals: number[]) { let i = 0; return () => vals[i++ % vals.length]; }

test('LED seeds: idle/busy pools, ±10 % cycle, negative phase within one cycle', () => {
  for (let k = 0; k < 200; k++) {
    const s = makePortLedSeed();
    assert.ok((IDLE_PATTERNS as readonly string[]).includes(s.idle.cls));
    assert.ok((BUSY_PATTERNS as readonly string[]).includes(s.busy.cls));
    for (const [a, base] of [[s.amber, AMBER_BASE_S], [s.idle, GREEN_BASE_S[s.idle.cls as keyof typeof GREEN_BASE_S]], [s.busy, GREEN_BASE_S[s.busy.cls as keyof typeof GREEN_BASE_S]]] as const) {
      assert.ok(a.dur >= base * 0.9 - 0.01 && a.dur <= base * 1.1 + 0.01, `dur ${a.dur} vs ${base}`);
      assert.ok(a.delay <= 0 && -a.delay <= a.dur, `delay ${a.delay}`);
    }
  }
  // rand() = 0.999… must not index past the pool
  const hi = makePortLedSeed(() => 0.9999999);
  assert.equal(hi.idle.cls, IDLE_PATTERNS.at(-1));
  assert.equal(hi.busy.cls, BUSY_PATTERNS.at(-1));
  assert.equal(makePortLedSeed(seq([0])).idle.cls, IDLE_PATTERNS[0]);
});

test('LED store keeps one seed per port (no reshuffle on refresh)', () => {
  const led = createPortLedStore();
  assert.equal(led('lan1'), led('lan1'));
  assert.notEqual(led('lan1'), led('lan2'));
  assert.equal(ledStyle('amber', { cls: '', dur: 6.1, delay: -2.3 }), '--amber-dur:6.1s;--amber-delay:-2.3s');
});

test('amber keyframes blink 2, then 4, then 3 times; four green patterns exist', () => {
  const css = read('src/app.css');
  const kf = css.match(/@keyframes pled-amber\{(.*?)\}\}/)?.[1] ?? '';
  const states = [...kf.matchAll(/opacity:([\d.]+)/g)].map((m) => Number(m[1]));
  // count off-pulses between long "on" holds by walking keyframe offsets
  const offs = [...kf.matchAll(/([\d.]+)%\{opacity:([\d.]+)\}/g)].map((m) => ({ at: Number(m[1]), on: Number(m[2]) === 1 }));
  const groups: number[] = [];
  let count = 0, lastAt = 0;
  for (const f of offs) {
    if (!f.on) {
      if (count && f.at - lastAt > 10) { groups.push(count); count = 0; }
      count++;
    }
    lastAt = f.at;
  }
  if (count) groups.push(count);
  assert.deepEqual(groups, [2, 4, 3]);
  assert.equal(states.at(-1), 1, 'ends lit (reduced-motion shows a steady LED)');
  assert.match(css, /animation:pled-amber var\(--amber-dur,6s\) steps\(1,end\) var\(--amber-delay,0s\) infinite/);
  for (const g of ['g-heart', 'g-double', 'g-chatter', 'g-burst']) assert.match(css, new RegExp(`@keyframes pled-${g}\\{`), g);
  // The jack markup lives in PortRack (used for the Gateway and every node).
  const nm = read('src/components/PortRack.svelte');
  assert.match(nm, /\{@const g = active\[p\.name\] \? led\.busy : led\.idle\}/);
  assert.match(nm, /<span class="pled pled-act \{g\.cls\}" style=\{ledStyle\('green', g\)\}><\/span>/);
});

test('Inter is bundled locally and is the only UI font', () => {
  const css = read('src/app.css');
  assert.match(css, /@font-face\{\s*font-family:'Inter';[\s\S]*?src:url\('\.\/assets\/fonts\/inter-latin-wght-normal\.woff2'\) format\('woff2'\);/);
  assert.match(css, /--font-body:'Inter',sans-serif;/);
  assert.ok(statSync(new URL('../src/assets/fonts/inter-latin-wght-normal.woff2', import.meta.url)).size > 30_000);
  assert.match(read('src/assets/fonts/Inter-OFL.txt'), /SIL Open Font License/);
  for (const f of ['src/app.css', 'src/screens/TrafficMonitor.svelte', 'index.html']) {
    const s = f.endsWith('.svelte') ? readSource(f) : read(f);
    assert.doesNotMatch(s, /system-ui|Segoe UI|Roboto|Helvetica|ui-monospace|Menlo|Consolas/, f);
    assert.doesNotMatch(s, /fonts\.googleapis|fonts\.gstatic|https?:\/\/[^'"]*\.woff2/, `${f}: no remote fonts`);
  }
});
