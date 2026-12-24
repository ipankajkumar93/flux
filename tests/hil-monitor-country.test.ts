// HIL HW-8: joining as a Monitored AP must not overwrite or clear the router's own Wi-Fi country.
// Runs the real shell function from flux.mesh against a stub `uci` (state in a temp file).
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

/** Runs `call` with radios {name: country|''}; returns the countries after and whether Wi-Fi reloaded. */
function run(call: string, radios: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'flux-country-'));
  const state = join(dir, 'state');
  writeFileSync(state, Object.entries(radios).map(([r, c]) => `${r}=${c}`).join('\n') + '\n');
  const script = `
STATE=${state}; LOG=${dir}/log
uci() {
  [ "$1" = "-q" ] && shift
  case "$1" in
    show) while IFS== read -r r c; do [ -n "$r" ] && echo "wireless.$r=wifi-device"; done < "$STATE" ;;
    get) r=\${2#wireless.}; r=\${r%.country}; sed -n "s/^$r=//p" "$STATE" ;;
    set) kv=\${2#wireless.}; r=\${kv%%.country=*}; v=\${kv#*=}; sed -i "s/^$r=.*/$r=$v/" "$STATE" ;;
    delete) r=\${2#wireless.}; r=\${r%.country}; sed -i "s/^$r=.*/$r=/" "$STATE" ;;
    commit) echo commit >> "$LOG" ;;
  esac
}
wifi() { echo "wifi $*" >> "$LOG"; }
# HW-30: flux.mesh reloads Wi-Fi through _wifi_reload (tested in ap-revive.test.ts); here only the reload counts.
_wifi_reload() { wifi reload; }
ubus() { :; }
${fn('_wifi_devices')}
${fn('_apply_country_only')}
${fn('_fill_missing_country')}
${call}
`;
  execFileSync('sh', ['-c', script]);
  const after = Object.fromEntries(readFileSync(state, 'utf8').trim().split('\n').map((l) => l.split('=')));
  let log = '';
  try { log = readFileSync(join(dir, 'log'), 'utf8'); } catch { /* nothing written */ }
  return { after, reloaded: log.includes('wifi reload') };
}

test('HW-8 _fill_missing_country: fills only empty radios, never overwrites, never clears', () => {
  assert.deepEqual(run('_fill_missing_country IN', { radio0: '', radio1: 'US' }), { after: { radio0: 'IN', radio1: 'US' }, reloaded: true });
  assert.deepEqual(run('_fill_missing_country IN', { radio0: 'DE', radio1: 'US' }), { after: { radio0: 'DE', radio1: 'US' }, reloaded: false });
  assert.deepEqual(run("_fill_missing_country ''", { radio0: 'DE', radio1: '' }), { after: { radio0: 'DE', radio1: '' }, reloaded: false });
});

test('HW-8 the stub reproduces the old behaviour: _apply_country_only overwrites and clears', () => {
  assert.deepEqual(run('_apply_country_only IN', { radio0: 'DE', radio1: '' }).after, { radio0: 'IN', radio1: 'IN' });
  assert.deepEqual(run("_apply_country_only ''", { radio0: 'DE', radio1: 'US' }).after, { radio0: '', radio1: '' });
});

test('HW-8 the Monitored join uses _fill_missing_country; Adopted keeps the full country sync', () => {
  const monitor = /elif \[ "\$monitor" = "1" \][\s\S]*?json_add_string mode monitor/.exec(SRC)?.[0] ?? '';
  assert.match(monitor, /_fill_missing_country "\$country"/);
  assert.doesNotMatch(monitor, /_apply_country_only/);
});
