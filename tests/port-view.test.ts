// Overview "Physical Ports": shared rendering helpers + pager over Gateway and every node.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readSource, untr } from './helpers/source';
import { formatPortTitle, isWanPort, portActivity, portSpeedLabel, portTier, sortPorts } from '../src/lib/portView';

const read = (p: string) => untr(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const port = (name: string, up = true, speedMbps: number | null = 1000, rx = 0, tx = 0) =>
  ({ name, up, speedMbps, mac: '', learnedMacs: [], rxBytes: rx, txBytes: tx });

test('port helpers: WAN first, natural order, labels, tiers, activity', () => {
  assert.deepEqual(sortPorts([port('lan10'), port('lan2'), port('wan')]).map((p) => p.name), ['wan', 'lan2', 'lan10']);
  assert.deepEqual(sortPorts([port('eth1'), port('lan1')], 'eth1').map((p) => p.name), ['eth1', 'lan1'], 'named WAN device first');
  assert.equal(isWanPort('eth1', 'eth1'), true);
  assert.equal(formatPortTitle('lan3'), 'LAN 3');
  assert.equal(formatPortTitle('wan'), 'WAN');
  assert.equal(portSpeedLabel(true, 2500), '2.5 G');
  assert.equal(portSpeedLabel(false, 1000), '');
  assert.deepEqual(portTier(true, 100), { cls: 't-100m', bars: 2 });
  // Same 0–4 scale as the Connected devices signal column (signalBars).
  assert.deepEqual(portTier(true, 1000), { cls: 't-1g', bars: 4 });
  assert.deepEqual(portTier(true, 10), { cls: 't-10m', bars: 1 });
  const rack = read('src/components/PortRack.svelte');
  assert.match(rack, /class="sig port-sig"[\s\S]*signalBars\(tier\.bars\)/, 'ports use the shared signal icon');
  assert.deepEqual(portTier(false, 1000), { cls: 't-down', bars: 0 });
  const first = portActivity([port('lan1', true, 1000, 10, 10)], {});
  assert.equal(first.active.lan1, false, 'no previous sample yet');
  const second = portActivity([port('lan1', true, 1000, 50, 10)], first.totals);
  assert.equal(second.active.lan1, true);
});

test('Overview ports card pages through the Gateway and every node, with sign-in awareness', () => {
  const map = readSource('src/screens/NetworkMap.svelte');
  assert.match(map, /portPageIdx = stepIndex\(shownIdx, dir, portPages\.length\)/, 'wraps both ways (stepIndex is unit-tested)');
  assert.match(map, /\{ ip: gatewayIp, name: gatewayApLabel, cls: roleCls\(gatewayIp \|\| 'gateway'\), self: true \}/, 'page 1 is this router');
  assert.match(map, /getHardwareTelemetry\(getBeaconClient\(ip\)\)/, "node ports via the node's own session");
  assert.match(map, /state: 'locked'/);
  assert.match(map, /Sign in to <b>\{portPage\?\.name\}<\/b> to see its ports/);
  assert.match(map, /<span class="\{portPage\?\.cls\}/, 'name in the node role colour');
  assert.match(map, /aria-label="Previous router"/);
  assert.match(read('src/components/PortRack.svelte'), /createPortLedStore\(\)/);
});
