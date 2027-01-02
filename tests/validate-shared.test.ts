import test from 'node:test';
import assert from 'node:assert/strict';
import { hostnameProblem, isDnsmasqServer, isCidr6, isSafeUciText } from '../src/lib/validate';
import { readSource } from './helpers/source';

test('hostnameProblem: RFC 1123 router hostname', () => {
  for (const ok of ['OpenWrt', 'living-room-ap', 'r1', 'a'.repeat(63)]) assert.equal(hostnameProblem(ok), '', ok);
  for (const bad of ['', 'has space', 'under_score', '-lead', 'trail-', '-', 'a'.repeat(64), 'dot.ted', 'üml']) {
    assert.notEqual(hostnameProblem(bad), '', bad);
  }
});

test('HW-189: ApAdminTab reuses shared hostnameProblem and guards missing adminSys', () => {
  const src = readSource('src/components/apDetail/ApAdminTab.svelte');
  assert.match(src, /hostnameProblem\(/);
  assert.doesNotMatch(src, /\^\[a-zA-Z0-9-\]\+\$/);
  assert.match(src, /LoadFailed/);
});

test('isDnsmasqServer: dnsmasq `server` syntax', () => {
  for (const ok of [
    '1.1.1.1',
    '127.0.0.1#5053',
    '/lan.example/192.168.9.1',
    '/example.com/',
    '2606:4700:4700::1111',
    '::1#5353',
    '/corp/10.0.0.53#53'
  ]) {
    assert.equal(isDnsmasqServer(ok), true, ok);
  }
  for (const bad of ['', 'not a server', '1.2.3.4#99999', '/dom/1.2.3.400', '1.2.3.4;rm', '1.2.3.4\nx'])
    assert.equal(isDnsmasqServer(bad), false, bad);
});

test('isCidr6 and isSafeUciText', () => {
  assert.equal(isCidr6('fd00::/64'), true);
  assert.equal(isCidr6('2001:db8::1/128'), true);
  assert.equal(isCidr6('fd00::/129'), false);
  assert.equal(isCidr6('10.0.0.0/8'), false);
  assert.equal(isSafeUciText('Living room TV'), true);
  assert.equal(isSafeUciText('evil\nname'), false);
  assert.equal(isSafeUciText('tab\there'), false);
  assert.equal(isSafeUciText('x'.repeat(256)), false);
});
