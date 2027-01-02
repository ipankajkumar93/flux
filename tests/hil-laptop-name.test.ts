// The hardware tests must never rename the computer they run on (2026-12-31: it was called "hilbox" after a test name).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { NAME_ERROR, clearLeaseName, fixedName, isLeftover, leaseName } from './hil/lib/laptopName';

const MAC = '02:48:49:4c:00:01';
const LEASES = `1798757969 ${MAC} 192.168.1.132 hilbox 01:${MAC}\n1798750849 02:48:49:4c:00:42 192.168.1.121 * 01:02`;

test('a computer has a fixed name only when /etc/hostname really sets one', () => {
  for (const none of ['', '\n', '  \n', '# a comment\n', 'localhost\n', 'localhost.localdomain\n'])
    assert.equal(fixedName(none), '', JSON.stringify(none));
  assert.equal(fixedName('fedora\n'), 'fedora');
  assert.equal(fixedName('# set by hand\nlocalhosting.lan\n'), 'localhosting.lan');
});

test('the lease name of one device, whatever the case of its MAC', () => {
  assert.equal(leaseName(LEASES, MAC.toUpperCase()), 'hilbox');
  assert.equal(leaseName(LEASES, '02:48:49:4c:00:42'), '*');
  assert.equal(leaseName(LEASES, '02:48:49:4c:00:99'), '');
  assert.equal(leaseName('', MAC), '');
});

test('only a foreign name is a leftover', () => {
  for (const fine of ['', '*', 'fedora', 'Fedora']) assert.equal(isLeftover(fine, 'fedora.lan'), false, fine);
  for (const left of ['hilbox', 'hil-same', 'hil-dv3-lap', 'fedora2'])
    assert.equal(isLeftover(left, 'fedora'), true, left);
});

test('clearing a lease name takes nothing but a MAC address', async () => {
  for (const bad of ['', '*', `${MAC}"; reboot; "`]) await assert.rejects(clearLeaseName('192.0.2.1', bad), /bad MAC/);
});

test('every hardware run is guarded, and the round stops at its error', () => {
  assert.match(readFileSync('playwright.hil.config.ts', 'utf8'), /globalSetup: '\.\/tests\/hil\/lib\/laptopName\.ts'/);
  assert.equal(NAME_ERROR, 'COMPUTER NAME', 'AUDIT/hil-run/run.sh looks for these words');
});

test('no hardware test gives the address of this computer a DNS name', () => {
  const dir = 'tests/hil/';
  const named = readdirSync(dir)
    .filter((f) => f.endsWith('.hil.ts'))
    .filter((f) => /name: 'IP address' \}\)\.fill\('192\.168\.1\.132'\)/.test(readFileSync(dir + f, 'utf8')));
  assert.deepEqual(named, []);
});
