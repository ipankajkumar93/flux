// HW-51 (HIL R2, 2026-12-23): on an access point no interface has the WAN role, so 99-flux-wan never
// alerts "Internet goes down or comes back". The active connectivity probe now alerts on its own
// down/up transitions, unless 99-flux-wan already holds a WAN interface down (no duplicate on a Gateway).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseProbeEnabled, wanAlertNeedsProbe } from '../src/lib/alerts';

const SCRIPT = readFileSync('openwrt/files/usr/libexec/rpcd/flux.monitor', 'utf8');

/** One shell function of flux.monitor, from `name() {` to its closing brace. */
function fn(name: string): string {
  const start = SCRIPT.indexOf(`\n${name}() {`);
  assert.ok(start >= 0, name);
  const end = SCRIPT.indexOf('\n}\n', start);
  return SCRIPT.slice(start + 1, end + 3);
}

/** Runs do_probe_now with stubbed ping/uci/log and a stub notify that records its arguments. */
function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'hw51-'));
  const downDir = join(dir, 'wan-down');
  mkdirSync(downDir);
  const calls = join(dir, 'calls');
  const notify = join(dir, 'notify');
  writeFileSync(notify, `#!/bin/sh\nprintf '%s|%s\\n' "$1" "$2" >> '${calls}'\n`);
  chmodSync(notify, 0o755);
  const script = join(dir, 'run.sh');
  writeFileSync(
    script,
    [
      `PROBE_STATE='${join(dir, 'probe.state')}'`,
      `WAN_DOWN_DIR='${downDir}'`,
      `NOTIFY_BIN="\${NOTIFY_OVERRIDE:-${notify}}"`,
      `PROBE_NOTIFIED='${join(dir, 'probe.notified')}'`,
      `RAM_WAN='${join(dir, 'events.jsonl')}'`,
      `FLASH_WAN='${join(dir, 'flash.json')}'`,
      'uci() { echo 1.1.1.1; }',
      'valid_host() { return 0; }',
      'run_ping() { [ "$PING_OK" = 1 ] && echo "round-trip min/avg/max = 1.0/2.5/4.0 ms"; }',
      `append_capped_jsonl() { printf '%s\\n' "$3" >> "$1"; }`,
      '_last_wan_event_info() { :; }',
      fn('_probe_notify_down'),
      fn('_probe_notify_up'),
      fn('_record_probe_up_if_open'),
      fn('do_probe_now'),
      'do_probe_now >/dev/null',
      'wait'
    ].join('\n')
  );
  const probe = (ok: boolean, env: Record<string, string> = {}) =>
    execFileSync('sh', [script], { env: { ...process.env, PING_OK: ok ? '1' : '0', ...env }, encoding: 'utf8' });
  const sent = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);
  return { dir, downDir, probe, sent };
}

test('HW-51: the probe alerts wan_down when it goes down and wan_up when it comes back, once each', () => {
  const h = harness();
  h.probe(true);
  assert.deepEqual(h.sent(), [], 'up while up: no alert');
  h.probe(false);
  assert.deepEqual(h.sent(), ['wan_down|Internet is down (no reply from 1.1.1.1)']);
  h.probe(false);
  assert.equal(h.sent().length, 1, 'still down: no second alert');
  h.probe(true);
  assert.deepEqual(h.sent(), [
    'wan_down|Internet is down (no reply from 1.1.1.1)',
    'wan_up|Internet is back (1.1.1.1 answers again)'
  ]);
  h.probe(true);
  assert.equal(h.sent().length, 2, 'still up: no second alert');
  // The outage is still logged as before.
  const log = readFileSync(join(h.dir, 'events.jsonl'), 'utf8');
  assert.match(log, /"action":"down".*"source":"probe"/);
  assert.match(log, /"action":"up".*"source":"probe"/);
});

test('HW-51: no probe alert while 99-flux-wan holds a WAN interface down (it alerts that outage itself)', () => {
  const h = harness();
  writeFileSync(join(h.downDir, 'wan'), '1798000000\n');
  h.probe(false);
  assert.deepEqual(h.sent(), [], 'WAN already down: no duplicate wan_down');
  h.probe(true);
  assert.deepEqual(h.sent(), [], 'recovery of an outage the probe did not alert: no wan_up');
});

test('HW-51: without the notify helper the probe only logs (same guard as 99-flux-wan)', () => {
  const h = harness();
  const env = { NOTIFY_OVERRIDE: join(h.dir, 'missing-notify') };
  h.probe(false, env);
  h.probe(true, env);
  assert.deepEqual(h.sent(), []);
  assert.ok(!existsSync(join(h.dir, 'probe.notified')), 'no open alert left behind');
  // Runs in the background like 99-flux-wan, so rpcd never waits on the network send.
  assert.match(fn('_probe_notify_down'), /"\$\{NOTIFY_BIN\}" wan_down "[^"]*" >\/dev\/null 2>&1 <\/dev\/null &/);
  assert.match(fn('_probe_notify_up'), /"\$\{NOTIFY_BIN\}" wan_up "[^"]*" >\/dev\/null 2>&1 <\/dev\/null &/);
  assert.match(readFileSync('openwrt/Makefile', 'utf8'), /\/tmp\/flux-wan-probe\.notified/);
});

test('HW-51: the Alerts hint shows only on an access point with the probe off', () => {
  const loaded = (role: string) => ({ role, loaded: true });
  assert.equal(wanAlertNeedsProbe(loaded('agent'), false), true);
  assert.equal(wanAlertNeedsProbe(loaded('agent'), true), false);
  for (const role of ['controller', 'standalone', ''])
    assert.equal(wanAlertNeedsProbe(loaded(role), false), false, role);
  assert.equal(wanAlertNeedsProbe({ role: 'agent', loaded: false }, false), false, 'not before membership is known');
  assert.equal(parseProbeEnabled({ monitor: { probe_enabled: '1' } }), true);
  assert.equal(parseProbeEnabled({ monitor: { probe_enabled: '0' } }), false);
  assert.equal(parseProbeEnabled({}), false);
  const card = readFileSync('src/components/alerts/AlertEventsCard.svelte', 'utf8');
  assert.match(card, /\{#if wanNeedsProbe\}[\s\S]*alerts\.wanNeedsProbe[\s\S]*go\('speed-uptime'\)/);
  assert.match(
    readFileSync('src/screens/Alerts.svelte', 'utf8'),
    /wanNeedsProbe=\{wanAlertNeedsProbe\(\$meshMembership, probeEnabled\)\}/
  );
});
