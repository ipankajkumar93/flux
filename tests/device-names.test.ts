import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { addStaticDevice, deviceNameProblem, renameDevice, reserveIp } from '../src/lib/devices';
import { asHostname, isPrivateMac } from '../src/lib/validate';

const MAC = '02:48:49:4C:09:01';
const LONG = `a${'b'.repeat(61)}c`;
const lab = () =>
  createMockRouter({
    uci: {
      dhcp: {
        h1: { '.type': 'host', mac: MAC, name: 'printer' },
        h2: { '.type': 'host', mac: '80:CA:52:00:00:02', name: 'Laptop' }
      }
    }
  });

test('HW-88: a name dnsmasq cannot start with is refused before anything is written', async () => {
  const router = lab();
  const writes = () =>
    router.calls.filter((c) => c.object === 'uci' && ['set', 'add', 'delete', 'apply'].includes(c.method)).length;
  try {
    await assert.rejects(() => renameDevice(MAC, `${LONG}d`, 'h1'), /63/);
    await assert.rejects(() => renameDevice(MAC, '\u{1F600}', 'h1'), /letters/i);
    await assert.rejects(() => addStaticDevice('02:48:49:4C:09:03', '192.168.1.50', `${LONG}d`), /63/);
    assert.equal(writes(), 0);
    assert.equal(router.uci.dhcp.h1.name, 'printer', 'the old name stays');
    assert.equal(await renameDevice(MAC, LONG, 'h1'), '', 'exactly 63 characters is fine');
    assert.equal(router.uci.dhcp.h1.name, LONG);
  } finally {
    router.restore();
  }
});

test('HW-88: a long name the device gives itself is shortened when its address is reserved', async () => {
  const router = lab();
  try {
    await reserveIp(MAC, '192.168.1.50', `${'x'.repeat(62)}-y`, 'h1');
    assert.equal(router.uci.dhcp.h1.name, 'x'.repeat(62));
  } finally {
    router.restore();
  }
});

test('HW-89: the page says when a name is saved differently or used twice', async () => {
  const router = lab();
  try {
    assert.match(await renameDevice(MAC, 'Müllers Küche', 'h1'), /Mullers-Kuche/);
    assert.equal(router.uci.dhcp.h1.name, 'Mullers-Kuche');
    assert.match(await renameDevice(MAC, 'laptop', 'h1'), /also the name of 80:CA:52:00:00:02/);
    assert.equal(await renameDevice(MAC, '', 'h1'), '', 'clearing a name needs no remark');
  } finally {
    router.restore();
  }
});

test('asHostname, deviceNameProblem, isPrivateMac', () => {
  assert.equal(asHostname(' Straße 5 '), 'Strasse-5');
  assert.equal(asHostname('../$(reboot)\\n'), 'reboot-n');
  assert.equal(deviceNameProblem(''), '');
  assert.equal(deviceNameProblem('tv'), '');
  assert.ok(deviceNameProblem('---'));
  for (const m of ['02:00:5e:00:00:01', 'da:a1:19:00:00:01', 'F6:00:00:00:00:01'])
    assert.equal(isPrivateMac(m), true, m);
  for (const m of ['80:CA:52:FD:54:6B', '00:11:22:33:44:55', '']) assert.equal(isPrivateMac(m), false, m);
});
