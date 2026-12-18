// U-UI-flowpalette: command-palette footer centred, single focus ring on top-bar buttons, topology flow beads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
const rule = (sel: string) => {
  const i = css.indexOf(`\n${sel}{`);
  assert.ok(i >= 0, `${sel} rule exists`);
  return css.slice(i, css.indexOf('}', i));
};

test('palette footer: shortcuts centred, taller bar', () => {
  const r = rule('.cmd-foot');
  assert.match(r, /justify-content:center/);
  assert.match(r, /padding:14px 17px/);
});

test('top-bar button keyboard focus shows one ring, not hover ring + outline (user report: two boxes after Ctrl+K)', () => {
  const r = rule('.tbtn:focus-visible');
  assert.match(r, /box-shadow:none/);
  assert.match(r, /border-color:var\(--line\)/);
  // declared after the shared hover/focus rule, so it wins while the pointer still hovers the button
  assert.ok(css.indexOf('\n.tbtn:focus-visible{') > css.indexOf('.tbtn:hover,.tbtn:focus-visible{'));
});

test('topology flow: continuous linear loop of one bead period, off under reduced motion', () => {
  const r = rule('.topo .flow');
  const dash = /stroke-dasharray:([\d.]+) ([\d.]+)/.exec(r);
  assert.ok(dash);
  const period = +dash[1]! + +dash[2]!;
  assert.match(r, /animation:topo-flow [\d.]+s linear infinite/);
  const kf = /@keyframes topo-flow\{from\{stroke-dashoffset:([\d.]+)\}to\{stroke-dashoffset:0\}\}/.exec(css);
  assert.ok(kf, 'offset falls to 0: beads move toward the path end (downward)');
  assert.equal(+kf[1]!, period, 'one bead period per loop, so the stream never jumps');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\{\.topo \.flow\{animation:none;display:none\}\}/);
});

test('topology: every link has a decorative flow overlay', () => {
  const topo = readFileSync(new URL('../src/components/overview/OverviewTopology.svelte', import.meta.url), 'utf8');
  const links = (topo.match(/class="link/g) ?? []).length;
  const flows = (topo.match(/<TopoFlow\b/g) ?? []).length;
  assert.equal(flows, links);
  const flow = readFileSync(new URL('../src/components/overview/TopoFlow.svelte', import.meta.url), 'utf8');
  assert.match(flow, /aria-hidden="true"/);
  assert.match(flow, /<svelte:options namespace="svg" \/>/);
});
