import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { downloadBackup } from '../src/lib/firmware';
import { setDdnsEnabled } from '../src/lib/ddns';
import { createMockRouter } from './helpers/mockRouter';

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? sources(join(dir, d.name)) : /\.(ts|svelte)$/.test(d.name) ? [join(dir, d.name)] : []
  );
}

// U-R2: every file.exec goes through src/lib/exec.ts (one success rule). mockUbus.ts is the fixture.
test('no direct file.exec calls outside exec.ts', () => {
  const offenders = sources('src')
    .filter((f) => !/[/\\](exec|mockUbus)\.ts$/.test(f))
    .filter((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .some((l) => !/^\s*\/\//.test(l) && /['"]file['"],\s*['"]exec['"]/.test(l))
    ); // VERIFY curl comments document the raw call and are allowed
  assert.deepEqual(offenders, []);
});

test('backup: the /tmp archive is removed even when sysupgrade fails', async () => {
  const router = createMockRouter({
    handlers: { 'file.exec': (p) => (p.command === 'sysupgrade' ? { code: 1, stderr: 'no space' } : { code: 0 }) }
  });
  try {
    await downloadBackup().catch(() => {});
    assert.ok(router.calls.some((c) => c.object === 'file' && c.method === 'exec' && c.params.command === 'rm'));
  } finally {
    router.restore();
  }
});

test('DDNS: a non-zero reload exit is reported as a warning (was ignored)', async () => {
  const router = createMockRouter({
    uci: { ddns: { myddns: { '.type': 'service', enabled: '0' } } },
    handlers: {
      'file.exec': (p) => (p.command === '/etc/init.d/ddns' ? { code: 1, stderr: 'ddns: bad config' } : { code: 0 })
    }
  });
  try {
    const warnings = await setDdnsEnabled('myddns', true);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /bad config/);
  } finally {
    router.restore();
  }
});
