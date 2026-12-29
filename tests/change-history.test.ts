// U-TD2: undo history. UCI file parser, restore planner (old file text → staged edits), line diff,
// the mock helper (parity with openwrt/files/usr/libexec/rpcd/flux.history), and the apply hooks:
// begin before every apply, record after a confirmed or plain apply, never blocking it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMockRouter } from './helpers/mockRouter';
import { uciApply, uciSet } from '../src/lib/ubus';
import { applyWithVerifiedConfirm } from '../src/lib/confirm';
import {
  hasSecretLines,
  historyPageLabel,
  laterChangesTouching,
  lineDiff,
  maskUciLine,
  planRestore,
  riskyUndoConfigs,
  type HistoryEntry,
  type RestoreOp
} from '../src/lib/changeHistory';
import { parseUciFile, type UciFileSection } from '../src/lib/uciText';
import { createMockHistory, uciFileText } from '../src/lib/mockHistory';
import type { UciSection } from '../src/lib/schemas';

test('parseUciFile: quoting, lists, anonymous sections, comments and package lines', () => {
  const text = [
    'package firewall',
    '# a comment',
    'config defaults',
    "\toption input 'REJECT'",
    '',
    "config zone 'lan'",
    '\toption name lan',
    "\tlist network 'lan'",
    '\tlist network "guest"',
    "\toption note 'it'\\''s'  # trailing comment",
    "\toption empty ''"
  ].join('\n');
  const s = parseUciFile(text);
  assert.deepEqual(s, [
    { type: 'defaults', name: undefined, values: { input: 'REJECT' } },
    { type: 'zone', name: 'lan', values: { name: 'lan', network: ['lan', 'guest'], note: "it's", empty: '' } }
  ]);
});

test('parseUciFile refuses what it does not understand (a restore never guesses)', () => {
  assert.throws(() => parseUciFile("config x 'a'\n\tbogus line"), /line 2: not a UCI line/);
  assert.throws(() => parseUciFile("config x 'a\n"), /line 1: unterminated quote/);
  assert.throws(() => parseUciFile("option a 'b'"), /line 1: not a UCI line/, 'option before any config');
});

test('uciFileText ↔ parseUciFile round-trip (quotes, lists, anonymous)', () => {
  const table = {
    '@system[0]': { '.type': 'system', hostname: "o'neil", zone: 'UTC' },
    lan: { '.type': 'zone', network: ['lan', 'iot'], name: 'lan' }
  };
  assert.deepEqual(parseUciFile(uciFileText(table)), [
    { type: 'system', name: undefined, values: { hostname: "o'neil", zone: 'UTC' } },
    { type: 'zone', name: 'lan', values: { network: ['lan', 'iot'], name: 'lan' } }
  ]);
});

/** Applies restore ops to a copy of `current`, the way rpcd would stage them. */
function simulate(current: Record<string, UciSection>, ops: RestoreOp[]): Record<string, UciSection> {
  let t: [string, Record<string, unknown>][] = Object.entries(structuredClone(current)).sort(
    ([, a], [, b]) => (a['.index'] ?? 0) - (b['.index'] ?? 0)
  );
  const names = new Map<string, string>();
  let seq = 0;
  for (const o of ops) {
    if (o.op === 'delete') t = t.filter(([n]) => n !== o.section);
    else if (o.op === 'unset') delete t.find(([n]) => n === o.section)![1][o.option];
    else if (o.op === 'set') Object.assign(t.find(([n]) => n === o.section)![1], o.values);
    else if (o.op === 'add') {
      const name = o.name ?? `cfgnew${seq++}`;
      assert.ok(!t.some(([n]) => n === name), `add collides with existing ${name}`);
      names.set(o.key, name);
      t.push([name, { '.type': o.type, '.anonymous': o.name === undefined, ...o.values }]);
    } else {
      const order = o.sections.map((s) => names.get(s) ?? s);
      t.sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
    }
  }
  return Object.fromEntries(t.map(([n, s], i) => [n, { ...s, '.index': i } as UciSection]));
}
/** The sections as file-shaped objects (what a restore must reproduce exactly). */
function asFile(cfg: Record<string, UciSection>): UciFileSection[] {
  return Object.entries(cfg)
    .sort(([, a], [, b]) => (a['.index'] ?? 0) - (b['.index'] ?? 0))
    .map(([n, s]) => ({
      type: String(s['.type']),
      name: s['.anonymous'] ? undefined : n,
      values: Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('.'))) as Record<
        string,
        string | string[]
      >
    }));
}

const current: Record<string, UciSection> = {
  cfg01: { '.type': 'defaults', '.anonymous': true, '.index': 0, input: 'ACCEPT', synflood: '1' },
  lan: { '.type': 'zone', '.anonymous': false, '.index': 1, name: 'lan', network: ['lan'] },
  cfg03: { '.type': 'rule', '.anonymous': true, '.index': 2, name: 'B' },
  cfg04: { '.type': 'rule', '.anonymous': true, '.index': 3, name: 'A' },
  extra: { '.type': 'zone', '.anonymous': false, '.index': 4, name: 'extra' }
};
const oldText = [
  'config defaults',
  "\toption input 'REJECT'",
  "config zone 'lan'",
  "\toption name 'lan'",
  "\tlist network 'lan'",
  "\tlist network 'guest'",
  'config rule',
  "\toption name 'A'",
  'config rule',
  "\toption name 'B'",
  'config rule',
  "\toption name 'C'",
  "config forwarding 'fw1'",
  "\toption src 'lan'"
].join('\n');

test('planRestore: staging the plan reproduces the old file exactly (values, lists, deletes, adds, order)', () => {
  const old = parseUciFile(oldText);
  const ops = planRestore(old, current);
  assert.deepEqual(asFile(simulate(current, ops)), old);
  assert.ok(
    ops.some((o) => o.op === 'delete' && o.section === 'extra'),
    'section added since is deleted'
  );
  assert.ok(
    ops.some((o) => o.op === 'unset' && o.option === 'synflood'),
    'option added since is removed'
  );
  assert.ok(
    ops.some((o) => o.op === 'add' && o.name === 'fw1'),
    'section removed since comes back'
  );
});

test('planRestore: nothing to do when nothing changed; a type change replaces the named section', () => {
  const same = parseUciFile(uciFileText({ lan: { '.type': 'zone', name: 'lan' } }));
  assert.deepEqual(planRestore(same, { lan: { '.type': 'zone', '.anonymous': false, '.index': 0, name: 'lan' } }), []);
  const ops = planRestore(parseUciFile("config interface 'x'\n\toption proto 'dhcp'"), {
    x: { '.type': 'device', '.anonymous': false, '.index': 0, name: 'br-x' }
  });
  assert.deepEqual(
    ops.map((o) => o.op),
    ['delete', 'add']
  );
  assert.deepEqual(asFile(simulate({ x: { '.type': 'device', '.anonymous': false, '.index': 0 } }, ops)), [
    { type: 'interface', name: 'x', values: { proto: 'dhcp' } }
  ]);
});

test('lineDiff marks removed and added lines and keeps the rest', () => {
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nx\nc'), [
    { kind: 'same', text: 'a' },
    { kind: 'del', text: 'b' },
    { kind: 'add', text: 'x' },
    { kind: 'same', text: 'c' }
  ]);
  assert.deepEqual(lineDiff('', ''), [{ kind: 'same', text: '' }]);
});

test('mock helper: begin/record/list/get, outside edits, refusals (parity with the rpcd helper)', () => {
  const uci: Record<string, Record<string, Record<string, unknown>>> = {
    system: { '@system[0]': { '.type': 'system', hostname: 'a' } }
  };
  let t = 1000;
  const h = createMockHistory(
    () => uci,
    () => t
  );
  assert.deepEqual(h.call('record', {}), { ok: false, error: 'nothing pending' });
  assert.deepEqual(h.call('begin', { configs: ['../x'] }), { ok: false, error: 'invalid configs' });
  assert.deepEqual(h.call('begin', { configs: ['system', 'nosuch'] }), { ok: true, outside: 0 });
  uci.system!['@system[0]']!.hostname = 'b';
  assert.deepEqual(h.call('record', { page: 'Admin <b>' }), { ok: true, id: '1000-0' });
  h.call('begin', { configs: ['system'] });
  assert.deepEqual(h.call('record', {}), { ok: true, id: null }, 'no change → no entry');
  uci.system!['@system[0]']!.hostname = 'luci';
  t = 2000;
  assert.deepEqual(h.call('begin', { configs: ['system'] }), { ok: true, outside: 1 });
  const list = h.call('list', {}) as { entries: { id: string; kind: string; page: string; configs: string[] }[] };
  assert.deepEqual(
    list.entries.map((e) => [e.id, e.kind, e.page, e.configs]),
    [
      ['2000-0', 'outside', '', ['system']],
      ['1000-0', 'flux', 'Admin b', ['system']]
    ]
  );
  const got = h.call('get', { id: '1000-0' }) as { configs: { before: string; after: string }[] };
  assert.match(got.configs[0]!.before, /hostname 'a'/);
  assert.match(got.configs[0]!.after, /hostname 'b'/);
  assert.deepEqual(h.call('get', { id: '1;id' }), { ok: false, error: 'invalid id' });
  assert.deepEqual(h.call('get', { id: '9-9' }), { ok: false, error: 'not found' });
});

test('helper and mock use the same refusals, page filter and caps', () => {
  const helper = readFileSync(new URL('../openwrt/files/usr/libexec/rpcd/flux.history', import.meta.url), 'utf8');
  const mock = readFileSync(new URL('../src/lib/mockHistory.ts', import.meta.url), 'utf8');
  for (const s of ["'invalid configs'", "'nothing pending'", "'invalid id'", "'not found'"]) {
    assert.ok(helper.includes(s) && mock.includes(s), `both say ${s}`);
  }
  assert.ok(
    helper.includes('/[^A-Za-z0-9 _.,:()&\\/+-]/g') && mock.includes('/[^A-Za-z0-9 _.,:()&/+-]/g'),
    'same page filter'
  );
  assert.match(helper, /const MAX_ENTRIES = 100;/);
  assert.match(mock, /const MAX_ENTRIES = 100;/);
  const acl = JSON.parse(
    readFileSync(new URL('../openwrt/files/usr/share/rpcd/acl.d/flux.json', import.meta.url), 'utf8')
  );
  assert.deepEqual(acl.flux.read.ubus['flux.history'], ['list', 'get']);
  assert.deepEqual(acl.flux.write.ubus['flux.history'], ['begin', 'record']);
  assert.deepEqual(
    acl['flux-readonly'].read.ubus['flux.history'],
    ['list'],
    'read-only users never get config text (secrets)'
  );
  const mk = readFileSync(new URL('../openwrt/Makefile', import.meta.url), 'utf8');
  assert.match(
    mk,
    /\$\(INSTALL_BIN\) \.\/files\/usr\/libexec\/rpcd\/flux\.history \$\(1\)\/usr\/libexec\/rpcd\/flux\.history/
  );
});

const historyCalls = (router: ReturnType<typeof createMockRouter>) =>
  router.calls
    .filter((c) => c.object === 'flux.history' || (c.object === 'uci' && /^(apply|confirm)$/.test(c.method)))
    .map((c) => `${c.object}.${c.method}`);

test('verified apply: begin before uci apply, record after uci confirm', async () => {
  const router = createMockRouter({ uci: { system: { '@system[0]': { '.type': 'system', hostname: 'a' } } } });
  try {
    await uciSet('system', '@system[0]', { hostname: 'b' });
    await applyWithVerifiedConfirm({ configs: ['system'] });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(historyCalls(router), ['flux.history.begin', 'uci.apply', 'uci.confirm', 'flux.history.record']);
    assert.deepEqual(router.calls.find((c) => c.method === 'begin')!.params, { configs: ['system'] });
  } finally {
    router.restore();
  }
});

test('plain apply records too; a failing history helper never blocks the apply', async () => {
  const router = createMockRouter({
    uci: { system: { '@system[0]': { '.type': 'system', hostname: 'a' } } },
    handlers: {
      'flux.history.begin': () => {
        throw Object.assign(new Error('Object not found'), { code: 4 });
      },
      'flux.history.record': () => {
        throw Object.assign(new Error('Object not found'), { code: 4 });
      }
    }
  });
  try {
    await uciSet('system', '@system[0]', { hostname: 'b' });
    await uciApply();
    assert.deepEqual(historyCalls(router), ['flux.history.begin', 'uci.apply', 'flux.history.record']);
  } finally {
    router.restore();
  }
});

test('route and screen wiring: System hub tab, lazy loader, read-only guard, and secret masking', async () => {
  const { readFileSync } = await import('node:fs');
  const navSrc = readFileSync('src/lib/nav.ts', 'utf8');
  const shellSrc = readFileSync('src/components/Shell.svelte', 'utf8');
  const screenSrc = readFileSync('src/screens/ChangeHistory.svelte', 'utf8');
  const diffSrc = readFileSync('src/components/history/HistoryDiff.svelte', 'utf8');

  assert.match(navSrc, /id:\s*'change-history',\s*label:\s*'Change History'/);
  assert.match(shellSrc, /'change-history':\s*\(\)\s*=>\s*import\('\.\.\/screens\/ChangeHistory\.svelte'\)/);
  assert.match(shellSrc, /const page = activePageId;\s*untrack\(\(\) => setHistoryPage\(page\)\)/);
  assert.match(screenSrc, /if \(readOnly\) return;/);
  assert.match(screenSrc, /<LuciMap/);
  assert.match(readFileSync('src/components/history/HistoryItem.svelte', 'utf8'), /\{#if !readOnly\}/);
  assert.match(diffSrc, /maskUciLine/);
  assert.match(diffSrc, /hasSecretLines\(c\.before, c\.after\)/);
  for (const f of [screenSrc, diffSrc]) {
    assert.doesNotMatch(f, /var\(--card|var\(--mono\)/, 'only real design tokens');
    assert.doesNotMatch(f, /style="/, 'no inline styles');
  }
});

test('secret masking: every credential option is masked, other lines untouched, Reveal offered', () => {
  const secret = [
    "\toption key 'hunter2hunter2'",
    "\toption key1 's:abcde'",
    "\toption sae_password 'x'",
    "\toption private_key 'AAAA='",
    "\toption preshared_key 'BBBB='",
    "\toption password 'p'",
    "\toption auth_secret 'r'",
    "\toption api_token 't'",
    "\tlist pin '1234'",
    '\toption psk "x y"'
  ];
  for (const l of secret) assert.match(maskUciLine(l), /'••••••'$/, l);
  assert.doesNotMatch(maskUciLine("\toption key 'hunter2hunter2'"), /hunter2/);
  for (const l of ["\toption ssid 'Home'", "\toption encryption 'sae'", "config wifi-iface 'key'", "\toption keyboard 'x'"]) {
    assert.equal(maskUciLine(l), l, l);
  }
  // The regression: a multi-line file must be detected (the old check never matched, so Reveal never showed).
  assert.equal(hasSecretLines("config wifi-iface 'a'\n\toption ssid 'x'\n\toption key 'secretsecret'\n"), true);
  assert.equal(hasSecretLines("config wifi-iface 'a'\n\toption ssid 'x'\n"), false);
});

test('undo consequences: later changes to the same configs, risky configs, readable page names', () => {
  const e = (id: string, ts: number, configs: string[]): HistoryEntry => ({ id, ts, user: 'root', page: '', kind: 'flux', configs });
  const target = e('100-0', 100, ['wireless']);
  const all = [e('90-0', 90, ['wireless']), target, e('110-0', 110, ['network']), e('120-0', 120, ['wireless', 'dhcp']), e('100-1', 100, ['wireless'])];
  assert.deepEqual(laterChangesTouching(all, target).map((x) => x.id), ['120-0', '100-1']);
  assert.deepEqual(riskyUndoConfigs(['flux', 'network', 'wireless']), ['network', 'wireless']);
  assert.deepEqual(riskyUndoConfigs(['flux', 'sqm']), []);
  assert.equal(historyPageLabel('wi-fi-schedule'), 'Wi-Fi Schedule');
  assert.equal(historyPageLabel('alerts'), 'Alerts');
  assert.equal(historyPageLabel('Some old title'), 'Some old title');
  assert.equal(historyPageLabel(''), '');
  const screen = readFileSync('src/screens/ChangeHistory.svelte', 'utf8');
  assert.match(screen, /history\.undoStagedFirst/, 'undo refused while staged edits wait');
  assert.match(screen, /message=\{undoMessage\}/);
});
