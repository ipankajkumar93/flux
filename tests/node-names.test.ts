// One source of truth for router names: a rename anywhere shows on every screen at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'svelte/store';
import { nodeNames, nodeNameOf, noteNodeName, noteNodeNames, noteSelfIp, noteSelfName } from '../src/lib/nodeNames';
import { logout } from '../src/lib/ubus';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('nodeNames: records live names, ignores junk, no churn on repeats, cleared on logout', async () => {
  let updates = 0;
  const stop = nodeNames.subscribe(() => updates++);
  noteNodeName('192.168.1.2', 'upstairs-ap');
  noteNodeName('192.168.1.2', 'upstairs-ap'); // poll repeats the same name: no re-render
  noteNodeName('not-an-ip', 'x');
  noteNodeName('192.168.1.3', '   ');
  assert.equal(updates, 2, 'initial + one real change');
  assert.equal(get(nodeNameOf)('192.168.1.2', 'old'), 'upstairs-ap');
  assert.equal(get(nodeNameOf)('192.168.1.9', 'fallback'), 'fallback');

  noteNodeNames([{ ip: '192.168.1.4', name: 'garage' }, { ip: '', name: 'x' }]);
  assert.equal(get(nodeNameOf)('192.168.1.4'), 'garage');

  noteSelfName('ignored-before-self-ip-known');
  noteSelfIp('192.168.1.1');
  noteSelfName('gateway-renamed');
  assert.equal(get(nodeNameOf)('192.168.1.1'), 'gateway-renamed');

  await logout().catch(() => {});
  assert.deepEqual(get(nodeNames), {});
  stop();
});

test('every screen that shows router names reads them from the shared store', () => {
  for (const f of ['src/screens/Beacons.svelte', 'src/screens/Devices.svelte', 'src/screens/NetworkMap.svelte', 'src/screens/ConfigHealth.svelte', 'src/components/ApDetailPage.svelte']) {
    assert.match(read(f), /\$nodeNameOf\(/, f);
  }
  // Writers: local rename, Manage rename, mesh poll, fleet snapshot.
  assert.match(read('src/screens/Administration.svelte'), /noteSelfName\(cfg\.hostname\)/);
  assert.match(read('src/components/ApDetailPage.svelte'), /noteNodeName\(beacon\.ip, h\)/);
  assert.match(read('src/screens/Beacons.svelte'), /noteNodeNames\(nextNodes\)/);
  assert.match(read('src/lib/fleet.ts'), /noteNodeName\(ip, liveHost\)/);
  assert.doesNotMatch(read('src/components/ApDetailPage.svelte'), /beacon\.name = /, 'no local prop mutation');
  // Router side reports the running hostname first.
  const mesh = read('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh');
  assert.match(mesh.slice(mesh.indexOf('_hostname() {')), /^_hostname\(\) \{\n\tlocal h\n\th="\$\(cat \/proc\/sys\/kernel\/hostname/);
});
