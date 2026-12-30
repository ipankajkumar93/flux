// The HIL helpers must never write an empty config to a real router (2026-12-26: a failed beforeAll did).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { assertNotEmptyConfig, assertOwnerPackagesStay } from './hil/lib/router';

test('an empty restore is refused, a real one passes', () => {
  for (const c of ["uci import wireless <<'EOF'\n\nEOF\nuci commit wireless; wifi reload; true", "cat > /etc/config/usteer <<'EOF'\n  \nEOF", 'uci -m import dhcp <<EOF\nEOF']) {
    assert.throws(() => assertNotEmptyConfig(c), /empty config/, c);
  }
  assert.throws(() => assertNotEmptyConfig('cat > /etc/config/wireless; wifi reload', '\n'), /empty config/);
  assert.throws(() => assertNotEmptyConfig('uci import network', ''), /empty config/);
  assert.doesNotThrow(() => assertNotEmptyConfig("uci import wireless <<'EOF'\npackage wireless\n\nEOF\nuci commit wireless"));
  assert.doesNotThrow(() => assertNotEmptyConfig('cat > /etc/config/usteer', 'config usteer\n'));
  assert.doesNotThrow(() => assertNotEmptyConfig('cat > /tmp/x', ''));
});

test('every HIL file writes to the router through the guarded helpers', () => {
  const dir = 'tests/hil/';
  const files = [...readdirSync(dir), ...readdirSync(`${dir}lib`).map((f) => `lib/${f}`)].filter((f) => f.endsWith('.ts') && f !== 'lib/router.ts');
  const direct = files.filter((f) => readFileSync(dir + f, 'utf8').split('\n').some((l) => /(execFile|spawn)Sync\('ssh'/.test(l) && /uci (-\S+ )*import|\/etc\/config\//.test(l)));
  assert.deepEqual(direct, []);
});

test('no test can remove the packages of the owner from the Gateway, nor what they collected', () => {
  for (const c of [
    'apk del curl',
    '/etc/init.d/sqm stop; apk del sqm-scripts',
    "apk del hil-x 'vnstat2'",
    'rm -f /etc/config/vnstat /etc/config/nlbwmon; true',
    'rm -rf /tmp/x /var/lib/nlbwmon'
  ])
    assert.throws(() => assertOwnerPackagesStay('192.168.1.1', c), /refused/, c);
  for (const c of ['apk del --simulate curl', 'apk del adblock; echo curl', 'rm -f /tmp/hil; cat /etc/config/sqm', 'curl -s x'])
    assert.doesNotThrow(() => assertOwnerPackagesStay('192.168.1.1', c), c);
  assert.doesNotThrow(() => assertOwnerPackagesStay('192.168.1.2', 'apk del curl'), 'the access point has none of them');
});
