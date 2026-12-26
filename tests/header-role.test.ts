// U-HDR-ROLE: the header says whether this router is the Gateway, an Adopted AP or a Monitored AP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { meshMembership, meshRoleLabel, noteMeshStatus } from '../src/lib/meshMembership';
import { createMockRouter } from './helpers/mockRouter';
import { readSource } from './helpers/source';

const pick = (role: string, mode: string) => {
  const l = meshRoleLabel({ role, mode });
  return l && [l.text, l.cls];
};

test('each mesh role gets its app-wide name and colour', () => {
  assert.deepEqual(pick('controller', ''), ['Gateway', 'st-gw']);
  assert.deepEqual(pick('agent', 'adopt'), ['Adopted AP', 'st-ok']);
  assert.deepEqual(pick('agent', ''), ['Adopted AP', 'st-ok']); // older agents report no mode
  assert.deepEqual(pick('agent', 'monitor'), ['Monitored AP', 'st-sched']);
});

test('no label outside a mesh, before the first read, or for a role Flux does not know', () => {
  assert.equal(meshRoleLabel({ role: 'standalone', mode: '' }), null);
  assert.equal(meshRoleLabel({ role: '', mode: '' }), null);
  assert.equal(meshRoleLabel({ role: 'bogus', mode: 'monitor' }), null);
});

test('a status another page read refreshes the membership only when role or mode changed', async () => {
  const router = createMockRouter({ handlers: { 'flux.mesh.status': () => ({ role: 'controller', mode: '' }) } });
  const asked = () => router.calls.filter((c) => c.object === 'flux.mesh' && c.method === 'status').length;
  try {
    meshMembership.set({ role: 'standalone', mode: '', gatewayIp: '', loaded: true });
    noteMeshStatus({ role: 'standalone' });
    noteMeshStatus({});
    noteMeshStatus(null);
    assert.equal(asked(), 0);
    noteMeshStatus({ role: 'controller' });
    for (let i = 0; i < 50 && get(meshMembership).role !== 'controller'; i++)
      await new Promise((r) => setTimeout(r, 5));
    assert.equal(asked(), 1);
    assert.equal(pick(get(meshMembership).role, get(meshMembership).mode)?.[0], 'Gateway');
  } finally {
    router.restore();
  }
});

test('the header shows the label and the pages that change the role report it', () => {
  const top = readSource('src/components/Topbar.svelte');
  assert.match(top, /meshRoleLabel\(\$meshMembership\)/);
  assert.match(top, /\{#if role\}<span class="statechip role-chip \{role\.cls\}"/);
  assert.match(readSource('src/screens/Beacons.svelte'), /noteMeshStatus\(meshStatus\)/);
  assert.match(readSource('src/components/MeshMembershipBanner.svelte'), /noteMeshStatus\(st\)/);
});
