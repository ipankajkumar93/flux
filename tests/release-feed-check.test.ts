// U-REL-FEED-CHECK (user-approved 2026-12-24): v0.3.0's release run was green, yet GitHub Pages kept serving the
// older apk feed, so routers never saw the update. The release workflow now fails unless the LIVE feed lists and
// serves the new version (after the deploy, polling past the Pages cache).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const wf = readFileSync('.github/workflows/release.yml', 'utf8');
const pagesWf = readFileSync('.github/workflows/pages.yml', 'utf8');
const stepAt = pagesWf.indexOf('- name: Verify the live apk feed serves this version');

test('the live-feed check runs right after the Pages deploy, only for a release', () => {
  assert.ok(stepAt > pagesWf.indexOf('uses: actions/deploy-pages@'), 'after Deploy');
  const step = pagesWf.slice(stepAt, stepAt + 2500);
  assert.match(step, /if: inputs\.release_run_id != ''/);
  assert.match(step, /VERSION: \$\{\{ inputs\.version \}\}/);
  assert.match(step, /seq 1 30[\s\S]*sleep 30/, 'polls 15 min (Pages caches 10 min)');
  assert.match(step, /manifest\.txt\?v=/, 'cache-busting query');
});

/** The step's own script, run against a fake curl (no network): exit code + output. */
function runCheck(version: string, built: string[], live: string[], served = true) {
  const d = mkdtempSync(join(tmpdir(), 'feedcheck-'));
  const body = pagesWf.slice(stepAt).split('run: |\n')[1]!.split('\n')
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
  assert.match(wf, /uses: softprops\/action-gh-release@[0-9a-f]{40} # v3\b/);
  assert.doesNotMatch(wf, /action-gh-release@v[12]\b/);
});

test('release title is set explicitly: action-gh-release v3 leaves an omitted name empty (v0.3.1 showed the merge commit subject)', () => {
  assert.match(wf, /uses: softprops\/action-gh-release@[0-9a-f]{40} # v3\b[\s\S]*?\n {10}name: \$\{\{ github\.ref_name \}\}\n/);
});

const flows = ['ci', 'pages', 'release'].map((f) => [f, readFileSync(`.github/workflows/${f}.yml`, 'utf8')] as const);

test('every action is pinned to a commit, with its version as a comment (S-02)', () => {
  for (const [f, text] of flows) {
    for (const line of text.split('\n').filter((l) => /^\s*(- )?uses:/.test(l))) {
      if (line.includes('uses: ./')) continue;
      assert.match(line, /uses: [\w./-]+@[0-9a-f]{40} # v\d+/, `${f}.yml: ${line.trim()}`);
    }
  }
});

test('a release runs all CI checks first, and only the release job may write (S-01)', () => {
  assert.match(wf, /\n {2}verify:\n[^]*?uses: \.\/\.github\/workflows\/ci\.yml\n/);
  assert.match(wf, /\n {2}build:\n[^]*?needs: verify\n/);
  assert.match(wf, /\npermissions:\n {2}contents: read\n/);
  assert.equal(wf.match(/contents: write/g)?.length, 1);
  assert.ok(wf.indexOf('contents: write') > wf.indexOf('\n  release:\n'), 'granted inside the release job');
  // Both would share one concurrency group on a pull request and cancel each other; ci.yml covers those.
  assert.doesNotMatch(wf, /^ {2}pull_request:/m);
  const ci = flows[0]![1];
  assert.match(ci, /^ {2}workflow_call:/m);
  assert.match(ci, /^ {2}pull_request:/m);
  for (const step of ['svelte-check', 'eslint .', 'npm test', 'npm run coverage', 'npm run build:gz', 'npm run e2e']) assert.ok(ci.includes(step), step);
});

test('one Node version everywhere; the dev server listens on this computer only (S-03)', () => {
  for (const [f, text] of flows) for (const m of text.matchAll(/node-version: (\S+)/g)) assert.equal(m[1], '26', f);
  const vite = readFileSync('vite.config.ts', 'utf8');
  assert.match(vite, /host: 'localhost'/);
  assert.doesNotMatch(vite, /0\.0\.0\.0|allowedHosts/);
});

// U-REL-PAGES (user 2026-12-28): Pages knows a deployment by its commit, so the deploy of a release tag did nothing
// when the merge had already deployed site/ from that commit. v0.4.0, v0.4.3 and v0.4.4 hung at the live check.
test('only pages.yml deploys; a release starts it on the default branch, one deploy at a time', () => {
  assert.doesNotMatch(wf, /actions\/(deploy-pages|upload-pages-artifact|configure-pages)@/);
  assert.match(pagesWf, /uses: actions\/deploy-pages@/);
  assert.match(pagesWf, /\nconcurrency:\n {2}group: pages\n {2}cancel-in-progress: false\n/);
  assert.match(wf, /BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.equal(wf.match(/actions: write/g)?.length, 1);
  assert.ok(wf.indexOf('actions: write') > wf.indexOf('\n  pages:\n'), 'granted inside the pages job');
  // Every input that is sent exists, and the release feed and the kept feed exclude each other.
  for (const [, name] of wf.matchAll(/inputs\[(\w+)\]=/g)) assert.match(pagesWf, new RegExp(`\\n {6}${name}:\\n`), name);
  assert.match(pagesWf, /name: Use the release feed\n {8}if: inputs\.release_run_id != ''/);
  assert.match(pagesWf, /name: Preserve live apk feed[^\n]*\n {8}if: inputs\.release_run_id == ''/);
  assert.match(pagesWf, /name: flux-apk\n/);
  assert.match(wf, /name: flux-\$\{\{ matrix\.fmt \}\}/);
});

/** The release's "start and wait" script against a fake gh: the answers of successive status reads. */
function runDispatch(states: string[], startOk = true) {
  const d = mkdtempSync(join(tmpdir(), 'dispatch-'));
  const body = wf.slice(wf.indexOf('- name: Start "Deploy Pages" and wait for it')).split('run: |\n')[1]!
    .split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n')
    .replace('seq 1 180', 'seq 1 6').replace('sleep 15', 'sleep 0');
  mkdirSync(join(d, 'bin'));
  writeFileSync(join(d, 'states'), states.join('\n') + '\n');
  // The run shows up only at the second look, and only when its title is asked for as pages.yml writes it.
  writeFileSync(join(d, 'bin/gh'), `#!/bin/bash
echo "$*" >> calls
case "$*" in
  *dispatches*) exit ${startOk ? 0 : 1} ;;
  *pages.yml/runs*) [ -e looked ] || { touch looked; exit 0; }
    case "$*" in *'"Deploy release 0.5.0 (run 77-2)"'*) echo 4242 ;; esac ;;
  *actions/runs/4242*) head -n1 states; sed -i 1d states ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(d, 'start.sh'), body);
  const env = { ...process.env, PATH: `${d}/bin:${process.env.PATH}`, REPO: 'o/r', BRANCH: 'master', VERSION: '0.5.0', GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '2' };
  const r = spawnSync('bash', ['start.sh'], { cwd: d, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, calls: readFileSync(join(d, 'calls'), 'utf8') };
}

test('the release waits for the deploy it started and takes over its result', () => {
  assert.match(pagesWf, /run-name: .*format\('Deploy release \{0\} \(run \{1\}-\{2\}\)', inputs\.version, inputs\.release_run_id, inputs\.release_attempt\)/);
  const ok = runDispatch(['queued ', 'in_progress ', 'completed success']);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /Pages serves v0\.5\.0/);
  assert.match(ok.calls, /ref=master .*release_run_id\]=77 .*release_attempt\]=2 .*version\]=0\.5\.0/);
  const failed = runDispatch(['in_progress ', 'completed failure']);
  assert.equal(failed.code, 1);
  assert.match(failed.out, /Pages deploy failed::failure/);
  assert.equal(runDispatch(['completed cancelled']).code, 1);
  const never = runDispatch(Array(9).fill('queued '));
  assert.equal(never.code, 1);
  assert.match(never.out, /not finished/);
  const refused = runDispatch([], false);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /Pages not started/);
});
