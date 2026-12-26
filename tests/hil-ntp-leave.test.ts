// HIL HW-11: a mesh join points NTP at the Gateway (opt-in "Auto-sync clock"); leaving must give the
// router its own NTP setup back. Runs the real flux.mesh functions against a key/value `uci` stub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SRC = readFileSync('openwrt/files-mesh/usr/libexec/rpcd/flux.mesh', 'utf8');
const fn = (name: string) => {
  const m = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm').exec(SRC);
  assert.ok(m, `${name} found`);
  return m[0];
};

type Kv = Record<string, string>;
/** Runs `calls` on a uci store (key -> value; lists space-separated); returns the store after. */
function run(calls: string, store: Kv): Kv {
  const dir = mkdtempSync(join(tmpdir(), 'flux-ntp-'));
  const st = join(dir, 'st');
  writeFileSync(st, Object.entries(store).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  const script = `
ST=${st}; CFG=flux
uci() {
  [ "$1" = "-q" ] && shift
  case "$1" in
    get) v=$(grep -m1 "^$2=" "$ST" | cut -d= -f2-); [ -n "$v" ] || grep -q "^$2=" "$ST" || return 1; echo "$v" ;;
    show) grep "^$2\\." "$ST" ;;
    set) k=\${2%%=*}; v=\${2#*=}; grep -v "^$k=" "$ST" > "$ST.n"; echo "$k=$v" >> "$ST.n"; mv "$ST.n" "$ST" ;;
    add_list) k=\${2%%=*}; v=\${2#*=}; o=$(grep -m1 "^$k=" "$ST" | cut -d= -f2-); grep -v "^$k=" "$ST" > "$ST.n"; echo "$k=\${o:+$o }$v" >> "$ST.n"; mv "$ST.n" "$ST" ;;
    delete) grep -v -e "^$2=" -e "^$2\\." "$ST" > "$ST.n"; mv "$ST.n" "$ST" ;;
    commit) : ;;
  esac
}
${fn('_sync_ntp_and_tz')}
${fn('_restore_ntp')}
${calls}
`;
  execFileSync('sh', ['-c', script]);
  return Object.fromEntries(readFileSync(st, 'utf8').trim().split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}
const sys = (kv: Kv) => Object.fromEntries(Object.entries(kv).filter(([k]) => k.startsWith('system.')));
const flux = (kv: Kv) => Object.keys(kv).filter((k) => k.startsWith('flux.mesh.ntp'));

const OWN: Kv = { 'system.sys': 'system', 'system.ntp': 'timeserver', 'system.ntp.server': 'time.example.org 1.pool.ntp.org' };

test('HW-11: join points NTP at the Gateway; leave gives the router its own servers back exactly', () => {
  const joined = run('_sync_ntp_and_tz 192.168.1.1 "" "" 0', OWN);
  assert.equal(joined['system.ntp.server'], '192.168.1.1 time.example.org 1.pool.ntp.org');
  assert.equal(joined['system.ntp.enabled'], '1');
  const left = run('_sync_ntp_and_tz 192.168.1.1 "" "" 0; _restore_ntp 0', OWN);
  assert.deepEqual(sys(left), sys(OWN), 'system back byte-for-byte (no enabled option added)');
  assert.deepEqual(flux(left), [], 'record forgotten');
});

test('HW-11: a router with no NTP section gets none back; a second sync keeps the first record', () => {
  const bare: Kv = { 'system.sys': 'system' };
  const left = run('_sync_ntp_and_tz 192.168.1.1 "" "" 0; _sync_ntp_and_tz 192.168.1.1 "" "" 0; _restore_ntp 0', bare);
  assert.deepEqual(sys(left), sys(bare));
});

test('HW-11: an NTP change by the owner after joining is kept; a snapshot restore only forgets the record', () => {
  const edited = run('_sync_ntp_and_tz 192.168.1.1 "" "" 0; uci set system.ntp.server="my.ntp"; _restore_ntp 0', OWN);
  assert.equal(edited['system.ntp.server'], 'my.ntp');
  assert.deepEqual(flux(edited), []);
  const snap = run('_sync_ntp_and_tz 192.168.1.1 "" "" 0; _restore_ntp 1', OWN);
  assert.equal(snap['system.ntp.server'], '192.168.1.1 time.example.org 1.pool.ntp.org', 'snapshot path leaves system to the snapshot');
  assert.deepEqual(flux(snap), []);
});

test('HW-11: leave calls _restore_ntp on both paths', () => {
  const leave = /\n\t\t\tleave\)[\s\S]*?;;/.exec(SRC)?.[0] ?? '';
  assert.match(leave, /if _restore_pre_adopt_snapshot; then restored=1; _restore_ntp 1; else _restore_ntp 0; fi/);
  assert.match(leave, /else\s+_restore_ntp 0/);
});
