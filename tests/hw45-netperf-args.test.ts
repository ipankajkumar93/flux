import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = readFileSync('openwrt/files/usr/libexec/rpcd/flux.monitor', 'utf8');

// Regression (HW-45, HIL 2026-12-23, VERIFIED 25.12.7 speedtest-netperf): without -s/-c the script prints
// its usage and exits 1, so the netperf engine never produced a result; a refusing server still prints
// "Download: 0.00 Mbps" + a WARNING, which must not be recorded as a measurement.
test('HW-45: speedtest-netperf is run sequentially with room for a real run', () => {
  assert.match(SCRIPT, /"\$\{np\}" -H "\$\{host\}" -s -t "\$\{dur_s\}"/);
  assert.match(SCRIPT, /local hosts dur_s="4" lim_s="20"/);
  assert.match(SCRIPT, /Results may be inaccurate/);
  assert.match(readFileSync('src/lib/monitor.ts', 'utf8'), /Date\.now\(\) \+ 100_000/);
});

test('HW-45: the result check accepts a real run and rejects a refused one', () => {
  const start = SCRIPT.indexOf('			# A server that refuses netperf');
  const end = SCRIPT.indexOf('		done', start);
  const body = SCRIPT.slice(start, end).replace(/\t+break\n/, '\t\t\t\techo OK; exit 0\n');
  const dir = mkdtempSync(join(tmpdir(), 'hw45-'));
  const run = (out: string, down: string) => {
    const f = join(dir, 'c.sh');
    writeFileSync(f, `out='${out.replace(/'/g, '')}'\ndown_mbps='${down}'\nfor _ in 1; do\n${body}\ndone\necho "FAIL:$last_err"\n`);
    chmodSync(f, 0o755);
    return execFileSync('sh', [f], { encoding: 'utf8' }).trim();
  };
  assert.equal(run(' Download: 111.99 Mbps\n   Upload: 122.64 Mbps', '111.99'), 'OK');
  assert.equal(run(" Download:   0.00 Mbps\nWARNING: Results may be inaccurate since 'netperf' returned errors", '0.00'), 'FAIL:the server refused the test');
  assert.equal(run('Please select an idle latency test and/or speed test:\nUsage: x\n   [ -t duration ]', ''), 'FAIL:   [ -t duration ]');
});
