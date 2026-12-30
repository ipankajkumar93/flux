// A text that could not be read must never be saved back as empty (block lists, SSH keys); an SSH port that the
// router's own web page uses is refused; every scheduled line Flux wrote is protected.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { badDomainLine, loadAdblockLists, saveAdblockLists } from '../src/lib/protection';
import { loadSsh, saveSsh } from '../src/lib/system';
import { loadCronTasks } from '../src/lib/services';
import { createMockRouter, ubusError } from './helpers/mockRouter';

test('block lists: a missing file is an empty list, any other failed read is an error', async () => {
  const files: Record<string, unknown> = { allowlist: { data: 'ok.example\n' }, blacklist: ubusError(4) };
  const router = createMockRouter({
    handlers: {
      'file.stat': () => ubusError(4),
      'file.read': (p) => files[String(p.path).split('.').pop()!]
    }
  });
  try {
    assert.deepEqual(await loadAdblockLists(), { allow: 'ok.example\n', block: '' });
    for (const code of [6, 9]) {
      files.blacklist = ubusError(code);
      await assert.rejects(() => loadAdblockLists());
    }
  } finally {
    router.restore();
  }
});

test('block lists: a line that is no domain is named and nothing is written', async () => {
  for (const ok of ['', 'ads.example.com', '# mine\n\nads.example.com # shop\r\nmy_ads.example.com\n'])
    assert.equal(badDomainLine(ok), '', ok);
  for (const bad of [
    'https://ads.example.com/x',
    'two words',
    '10.0.0.1',
    '2001:db8::1',
    '/a.org/',
    '$(reboot)',
    '||ads.com^'
  ])
    assert.equal(badDomainLine('fine.example\n' + bad), bad);
  const router = createMockRouter({ files: { '/etc/adblock/adblock.allowlist': 'keep.example\n' } });
  try {
    await assert.rejects(() => saveAdblockLists('', 'http://x.example/'), /is not a domain/);
    assert.equal(router.files['/etc/adblock/adblock.allowlist'], 'keep.example\n');
    await saveAdblockLists('a.example\r\nb.example', '');
    assert.equal(router.files['/etc/adblock/adblock.allowlist'], 'a.example\nb.example\n');
  } finally {
    router.restore();
  }
});

test('SSH: keys that could not be read are never written back', async () => {
  const uci = { dropbear: { main: { '.type': 'dropbear', Port: '22' } } };
  const denied = createMockRouter({ uci, handlers: { 'file.read': () => ubusError(6) } });
  try {
    const ssh = await loadSsh();
    assert.equal(ssh.keysUnread, true);
    await assert.rejects(() => saveSsh({ ...ssh, port: '2222' }), /could not be read/);
    assert.ok(!denied.calls.some((c) => c.method === 'write' || c.method === 'set'));
  } finally {
    denied.restore();
  }
  const none = createMockRouter({ uci });
  try {
    const ssh = await loadSsh();
    assert.equal(ssh.keysUnread, undefined);
    assert.equal(ssh.keys, '');
  } finally {
    none.restore();
  }
});

test('SSH: a port of the router itself is refused before anything is written', async () => {
  const router = createMockRouter({
    uci: {
      dropbear: { main: { '.type': 'dropbear', Port: '22' } },
      uhttpd: {
        main: { '.type': 'uhttpd', listen_http: ['0.0.0.0:80', '[::]:80'], listen_https: '0.0.0.0:8443 [::]:8443' }
      }
    }
  });
  try {
    const ssh = await loadSsh();
    for (const port of ['80', '8443']) await assert.rejects(() => saveSsh({ ...ssh, port }), /web page of this router/);
    await assert.rejects(() => saveSsh({ ...ssh, port: '53' }), /DNS server/);
    assert.ok(!router.calls.some((c) => c.method === 'write' || c.method === 'set'));
    await saveSsh({ ...ssh, port: '443' });
    assert.equal(router.uci.dropbear!.main!.Port, '443');
  } finally {
    router.restore();
  }
});

test('every scheduled line that Flux writes is protected; a line of the user is not', async () => {
  // The uninstall script knows them all.
  const marks = [...new Set(readFileSync('openwrt/Makefile', 'utf8').match(/# flux-[a-z-]+/g))].filter(
    (m) => !m.startsWith('# flux-full')
  );
  assert.ok(marks.length >= 9, marks.join());
  const mine = '5 5 * * * /root/backup.sh # flux is nice';
  const router = createMockRouter({
    files: { '/etc/crontabs/root': [...marks.map((m) => `1 2 * * * /bin/true ${m}`), mine].join('\n') + '\n' }
  });
  try {
    const tasks = await loadCronTasks();
    assert.deepEqual(
      tasks.filter((t) => !t.isSystemManaged).map((t) => t.raw),
      [mine]
    );
    assert.equal(tasks.length, marks.length + 1);
  } finally {
    router.restore();
  }
});
