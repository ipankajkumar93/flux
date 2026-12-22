// Join modal helpers moved to the libs in U-R5aa (one unwrap path for preview and join).
import test from 'node:test';
import assert from 'node:assert/strict';
import { wrapJoinCodeWithGatewayPw } from '../src/lib/meshCrypto';
import { unwrapJoinSecret } from '../src/lib/beaconsJoinRun';
import { adoptJoinProblem, type AdoptReview } from '../src/lib/beaconsJoin';
import { joinModalTitle } from '../src/lib/beaconsView';

test('unwrapJoinSecret: plain code keeps the PIN; a wrapped code carries the Gateway password', () => {
  assert.deepEqual(unwrapJoinSecret('FM3.plain', '48291037'), {
    ok: true,
    secret: { joinCode: 'FM3.plain', pin: '48291037' },
    gwPassword: ''
  });
  const w = unwrapJoinSecret(wrapJoinCodeWithGatewayPw('FM3.abc', '48291037', 'GwSecret!9'), '48291037');
  assert.equal(w.ok, true);
  assert.equal(w.ok && w.gwPassword, 'GwSecret!9');
  assert.equal(w.ok && w.secret.joinCode, 'FM3.abc');
  const bad = unwrapJoinSecret('FM3P.tampered', '00000000');
  assert.equal(bad.ok, false);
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
