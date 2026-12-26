// Join modal helpers moved to the libs in U-R5aa (one unwrap path for preview and join).
import test from 'node:test';
import assert from 'node:assert/strict';
import { addPasswordToJoinCode, generateJoinKey } from '../src/lib/meshCrypto';
import { unwrapJoinSecret } from '../src/lib/beaconsJoinRun';
import { adoptJoinProblem, type AdoptReview } from '../src/lib/beaconsJoin';
import { joinModalTitle } from '../src/lib/beaconsView';

test('unwrapJoinSecret: a plain code keeps the key; a code with password carries the Gateway password', () => {
  const key = generateJoinKey();
  assert.deepEqual(unwrapJoinSecret('FM5.plain', key), { ok: true, secret: { joinCode: 'FM5.plain', key }, gwPassword: '' });
  const w = unwrapJoinSecret(addPasswordToJoinCode('FM5.abc', key, 'GwSecret!9'), key);
  assert.equal(w.ok && w.gwPassword, 'GwSecret!9');
  assert.deepEqual(w.ok && w.secret, { joinCode: 'FM5.abc', key });
  const bad = unwrapJoinSecret('FM5P.tampered', key);
  assert.ok(!bad.ok && bad.message.length > 0);
});

test('adoptJoinProblem: review first, then the static addresses', () => {
  const okReview = { ipConflict: 'ok', gwDiffers: false, invalid: false } as AdoptReview;
  assert.equal(adoptJoinProblem(okReview, 'dhcp', '', ''), '');
  assert.equal(adoptJoinProblem(okReview, 'static', 'x', ''), 'Enter a valid router address');
  assert.equal(adoptJoinProblem(okReview, 'static', '192.168.1.2', 'y'), 'Enter a valid Gateway address');
  assert.equal(
    adoptJoinProblem({ ...okReview, invalid: true, ipConflict: 'unknown-kind' }, 'static', '192.168.1.2', ''),
    'Resolve LAN IP / Gateway validation errors first'
  );
  assert.notEqual(adoptJoinProblem({ ...okReview, invalid: true, ipConflict: 'gateway' }, 'static', 'x', ''), '');
});

test('join modal title per step', () => {
  assert.equal(joinModalTitle('choose'), 'Add router to mesh');
  assert.equal(joinModalTitle('adopt'), 'Adopt router (Wired Access Point)');
  assert.equal(joinModalTitle('monitor_conflict'), 'Resolve Monitored AP IP conflict');
});
