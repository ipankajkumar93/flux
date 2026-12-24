// U-REL-FEED-CHECK (user-approved 2026-12-24): v0.3.0's release run was green, yet GitHub Pages kept serving the
// older apk feed, so routers never saw the update. The release workflow now fails unless the LIVE feed lists and
// serves the new version (after the deploy, polling past the Pages cache).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const wf = readFileSync('.github/workflows/release.yml', 'utf8');
const stepAt = wf.indexOf('- name: Verify the live apk feed serves this version');

test('the live-feed check runs right after the Pages deploy, only when a feed was built', () => {
  assert.ok(stepAt > wf.indexOf('uses: actions/deploy-pages@v5'), 'after Deploy');
  const step = wf.slice(stepAt, stepAt + 2500);
  assert.match(step, /if: hashFiles\('_site\/apk\/manifest\.txt'\) != ''/);
  assert.match(step, /VERSION: \$\{\{ needs\.build\.outputs\.version \}\}/);
  assert.match(step, /seq 1 30[\s\S]*sleep 30/, 'polls 15 min (Pages caches 10 min)');
  assert.match(step, /manifest\.txt\?v=/, 'cache-busting query');
});

/** The step's own script, run against a fake curl (no network): exit code + output. */
function runCheck(version: string, built: string[], live: string[], served = true) {
  const d = mkdtempSync(join(tmpdir(), 'feedcheck-'));
  const body = wf.slice(stepAt).split('run: |\n')[1]!.split('\n')
    .filter((_, i, a) => i <= a.findIndex((l) => l === '          exit 1'))
    .map((l) => l.replace(/^ {10}/, '')).join('\n')
    .replace('seq 1 30', 'seq 1 2').replace('sleep 30', 'sleep 0');
  mkdirSync(join(d, '_site/apk'), { recursive: true });
  writeFileSync(join(d, '_site/apk/manifest.txt'), built.join('\n') + '\n');
  mkdirSync(join(d, 'bin'));
  writeFileSync(join(d, 'bin/curl'), `#!/bin/sh\ncase "$*" in *-fsSI*) ${served ? 'exit 0' : 'exit 22'};; *manifest.txt*) printf '${live.join('\\n')}\\n';; esac\n`, { mode: 0o755 });
  writeFileSync(join(d, 'check.sh'), body);
  try {
    const out = execFileSync('bash', ['check.sh'], { cwd: d, encoding: 'utf8', env: { ...process.env, PATH: `${d}/bin:${process.env.PATH}`, VERSION: version, PAGE_URL: 'https://example.invalid/flux/' } });
    return { code: 0, out };
  } catch (e) {
    const x = e as { status: number; stdout: string };
    return { code: x.status, out: x.stdout };
  }
}

test('passes only when the live feed lists and serves the new flux package', () => {
  const v3 = ['flux-0.3.0-r1.apk', 'flux-full-0.3.0-r1.apk', 'flux-mesh-0.3.0-r1.apk'];
  const v2 = ['flux-0.2.3-r1.apk', 'flux-full-0.2.3-r1.apk', 'flux-mesh-0.2.3-r1.apk'];
  assert.equal(runCheck('0.3.0', v3, v3).code, 0);
  const stale = runCheck('0.3.0', v3, v2);
  assert.equal(stale.code, 1, 'the v0.3.0 case: live feed still 0.2.3');
  assert.match(stale.out, /Feed not updated/);
  assert.equal(runCheck('0.3.0', ['flux-full-0.3.0-r1.apk'], v3).code, 1, 'built feed without flux itself');
  assert.equal(runCheck('0.3.0', v3, ['flux-full-0.3.0-r1.apk']).code, 1, 'flux-full is not mistaken for flux');
  assert.equal(runCheck('0.3.0', v3, ['flux-0x3y0-r1.apk']).code, 1, 'dots are literal');
  assert.match(runCheck('0.3.0', v3, v3, false).out, /Feed incomplete/);
});

test('no deprecated Node 20 action: the release uses action-gh-release v3 (node24); v2 ran on node20', () => {
  assert.match(wf, /uses: softprops\/action-gh-release@v3\b/);
  assert.doesNotMatch(wf, /action-gh-release@v[12]\b/);
});

test('release title is set explicitly: action-gh-release v3 leaves an omitted name empty (v0.3.1 showed the merge commit subject)', () => {
  assert.match(wf, /uses: softprops\/action-gh-release@v3\b[\s\S]*?\n {10}name: \$\{\{ github\.ref_name \}\}\n/);
});
