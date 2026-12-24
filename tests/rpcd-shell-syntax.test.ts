// Every shell script Flux installs on the router must parse (`sh -n`). A stray apostrophe in a ucode comment
// inside a single-quoted block once broke flux.mesh entirely (rpcd dropped the object: "Mesh isn't set up").
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function shellScripts(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...shellScripts(p));
    else if (/^#!\/bin\/sh/.test(readFileSync(p, 'utf8').slice(0, 20))) out.push(p);
  }
  return out;
}

test('every router shell script parses (sh -n)', () => {
  const files = ['openwrt/files', 'openwrt/files-mesh'].flatMap((d) => shellScripts(d));
  assert.ok(files.some((f) => f.endsWith('rpcd/flux.mesh')), 'flux.mesh checked');
  for (const f of files) {
    try { execFileSync('sh', ['-n', f], { stdio: 'pipe' }); }
    catch (e) { assert.fail(`${f}: ${String((e as { stderr?: Buffer }).stderr ?? e)}`); }
  }
});
