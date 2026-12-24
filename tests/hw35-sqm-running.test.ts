import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { SQM_RUNNER, loadQos, sqmStateFile } from '../src/lib/qos';

const SQM = { q1: { '.type': 'queue', enabled: '1', interface: 'phy1-sta0', download: '30000', upload: '20000', script: 'piece_of_cake.qos', qdisc: 'cake' } };

// Regression (HW-35, HIL 2026-12-23, VERIFIED 25.12.7): `rc list` always reports sqm running:false (its
// init starts no procd instance), so the SQM card said "Enabled (stopped)" while cake was shaping.
test('HW-35: SQM is running when sqm-scripts keeps its state file for the queue\'s interface', async () => {
  const rc = { 'rc.list': () => ({ sqm: { start: 50, enabled: true, running: false } }) };
  const shaping = createMockRouter({ uci: { sqm: SQM }, stats: { [SQM_RUNNER]: { type: 'file' }, [sqmStateFile('phy1-sta0')]: { type: 'file' } }, handlers: rc });
  try {
    const st = await loadQos();
    assert.equal(st.installed, true);
    assert.equal(st.running, true, 'state file → running despite rc running:false');
  } finally {
    shaping.restore();
  }
  const stopped = createMockRouter({ uci: { sqm: SQM }, stats: { [SQM_RUNNER]: { type: 'file' } }, handlers: rc });
  try {
    assert.equal((await loadQos()).running, false, 'no state file → stopped');
  } finally {
    stopped.restore();
  }
  const off = createMockRouter({ uci: { sqm: { q1: { ...SQM.q1, enabled: '0' } } }, stats: { [SQM_RUNNER]: { type: 'file' }, [sqmStateFile('phy1-sta0')]: { type: 'file' } }, handlers: rc });
  try {
    assert.equal((await loadQos()).running, false, 'a disabled queue is never shown running');
  } finally {
    off.restore();
  }
  assert.equal(sqmStateFile('eth1'), '/var/run/sqm/eth1.state');
});

// Regression (HW-36, HIL 2026-12-23): apk keeps a changed /etc/config/sqm after `apk del sqm-scripts`;
// Flux took the config for an installed shaper and kept offering SQM (Apply then failed on its init).
test('HW-36: a leftover /etc/config/sqm without sqm-scripts reads as not installed', async () => {
  const r = createMockRouter({ uci: { sqm: SQM } });
  try {
    const st = await loadQos();
    assert.equal(st.installed, false);
    assert.equal(st.running, false);
  } finally {
    r.restore();
  }
});
