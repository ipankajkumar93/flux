// The privacy list (src/lib/privacyList.ts): what the eye button hides, and what it must leave readable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitNumbers } from '../src/lib/privacyNumbers';
import { readdirSync, readFileSync } from 'node:fs';
import { forgetPrivate, learnPrivate } from '../src/lib/privacy';
import { forgetNames, isPrivateText, learnNames, onLearned } from '../src/lib/privacyMatch';

test('shapes: every address, subnet, range and key is private', () => {
  for (const t of [
    'aa:bb:cc:dd:ee:0f',
    'Device AA-BB-CC-DD-EE-0F joined',
    'WAN 203.0.113.45/24',
    '192.168.1.1',
    '192.168.1.100 – 192.168.1.249',
    '255.255.255.0',
    '192.168.1.',
    'Gateway 10.0.0.1.',
    'DNS 8.8.8.8, 1.1.1.1',
    'from 81.2.69.142:51820',
    '2a02:8109:9c40:1a00::1',
    '2a02:8109:9c40:1a00:1:2:3:4',
    'fd00:f1ac::60',
    'fe80::a8bb:ccff:fedd:ee0f',
    '::1',
    'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=',
    'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIabc me@laptop'
  ])
    assert.equal(isPrivateText(t), true, t);
});

test('shapes: times, dates, versions and ordinary words stay readable', () => {
  for (const t of [
    '',
    '12:30:45',
    '2026-12-29 12:30:45',
    '21:00–07:00',
    'OpenWrt 25.12.6',
    'Updated to 25.12.7.',
    'r32000-1.2.3',
    '300.1.2.3',
    '1.2.3.4.5',
    'a :: b',
    '264.4 / 53.2 Mbps',
    'Wi-Fi & Mesh',
    'DHCP and DNS'
  ])
    assert.equal(isPrivateText(t), false, t);
});

test('names: learned from listed fields and named objects of any reply, then found inside other text', () => {
  forgetNames();
  const reply = {
    values: {
      radio: { '.type': 'wifi-iface', ssid: 'Attic Net (5G)' },
      wan: { proto: 'pppoe', username: 'kunde4711@isp.example' },
      sys: { '.type': 'system', hostname: 'OpenWrt' },
      p1: { '.type': 'person', name: 'Maya' },
      zone: { '.type': 'zone', name: 'garden' }
    },
    hints: { 'AA:BB:CC:DD:EE:01': { name: 'krish-phone.lan' } },
    nodes: [{ mac: 'AA:BB:CC:DD:EE:02', name: 'loft-ap' }]
  };
  let heard = 0;
  const stop = onLearned(() => heard++);
  learnNames(reply);
  stop();
  learnNames({});
  assert.equal(heard, 1);
  for (const t of [
    'Attic Net (5G)',
    'Delete "attic net (5g)"?',
    'kunde4711@isp.example',
    "Maya's rules",
    'krish-phone',
    'loft-ap: online'
  ])
    assert.equal(isPrivateText(t), true, t);
  for (const t of ['OpenWrt', 'garden', 'Mayan calendar', 'Loft']) assert.equal(isPrivateText(t), false, t);
  forgetNames();
  assert.equal(isPrivateText('loft-ap'), false, 'forgotten at logout');
});

test('names: odd and hostile replies do no harm', () => {
  forgetNames();
  const loop: Record<string, unknown> = { ssid: ['One Net', 5, null, ''] };
  loop.self = loop;
  for (const r of [null, undefined, 'text', 7, [], { ssid: null }, { hostname: '*' }, { ssid: '(((.*' }, loop])
    learnNames(r);
  assert.equal(isPrivateText('One Net'), true);
  assert.equal(isPrivateText('(((.*'), true);
  assert.equal(isPrivateText('Overview'), false);
  learnNames({ ssid: 'Z' });
  assert.equal(isPrivateText('Z'), true, 'a one-letter name only as the whole text');
  assert.equal(isPrivateText('Zone Z'), false);
  forgetNames();
});

test('one central list: every reply passes it, no screen has its own', () => {
  const ubus = readFileSync('src/lib/ubus.ts', 'utf8');
  assert.match(ubus, /return learnPrivate\(data\)/);
  assert.equal((ubus.match(/learnPrivate\(mockCall\(/g) ?? []).length, 2);
  assert.match(
    readFileSync('src/main.ts', 'utf8'),
    /startPrivacy\(\)\.then\(\(\) => mount\(App/,
    'watching before the first screen'
  );
  assert.match(readFileSync('src/components/QrCode.svelte', 'utf8'), /data-private-content/);
});

test('replies that arrive before the matching is loaded are learned too; logout forgets them', async () => {
  forgetNames();
  const reply = { hostname: 'early-bird' };
  assert.equal(learnPrivate(reply), reply, 'returned unchanged');
  learnPrivate({ hostname: 'second-bird' });
  for (let i = 0; i < 100 && !isPrivateText('second-bird'); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(isPrivateText('early-bird'), true);
  assert.equal(isPrivateText('second-bird'), true);
  forgetPrivate();
  assert.equal(isPrivateText('early-bird'), false);
});

test('counts and uptimes: only the numbers are private, the words stay', () => {
  const hidden = (t: string) =>
    splitNumbers(t)
      .filter((p) => p.number)
      .map((p) => p.text);
  assert.deepEqual(hidden('14 online'), ['14']);
  assert.deepEqual(hidden(' · Up 6d 4h 23m'), ['6d', '4h', '23m']);
  assert.deepEqual(hidden('Active Leases (10)'), ['10']);
  assert.deepEqual(hidden('3 / 14'), ['3', '14']);
  assert.deepEqual(hidden('—'), []);
  for (const t of ['14 online', 'Up 6d 4h', '', '7'])
    assert.equal(
      splitNumbers(t)
        .map((p) => p.text)
        .join(''),
      t
    );
});

test('every uptime on a page is shown with PrivateNumbers', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.svelte'));
  for (const f of files)
    for (const line of readFileSync(`src/${f}`, 'utf8').split('\n'))
      if (line.includes('formatUptime(')) assert.match(line, /PrivateNumbers|^\s*text=/, `${f}: ${line.trim()}`);
});

test('the router model, shown as its name in the top bar, is private', () => {
  forgetNames();
  learnNames({ model: 'GL.iNet GL-MT6000', board_name: 'glinet,gl-mt6000', release: { version: '25.12.7' } });
  assert.equal(isPrivateText('GL.iNet GL-MT6000'), true);
  assert.equal(isPrivateText('Taken on GL.iNet GL-MT6000 (25.12.7)'), true);
  assert.equal(isPrivateText('OpenWrt 25.12.7'), false);
  forgetNames();
});
