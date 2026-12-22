// Edge cases of the shared validators that the main suites don't reach: point-to-point and host
// subnets, DHCP pools that would wrap past 255.255.255.255, malformed masks and octets, and the
// password length cap. Each one guards a value that ends up in UCI.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dhcpOctetsToStartLimit,
  formatDhcpPoolRange,
  formatSubnetRange,
  inspectPassword,
  isDnsmasqServer,
  isIpv6,
  subnetsOverlap
} from '../src/lib/validate';

test('formatSubnetRange: prefix strings, bad masks and /31 + /32 (no network/broadcast to skip)', () => {
  assert.equal(formatSubnetRange('10.0.3.5', '24'), '10.0.3.0/24 (10.0.3.1 – 10.0.3.254)');
  assert.equal(
    formatSubnetRange('10.0.3.5', 'bogus'),
    '10.0.3.0/24 (10.0.3.1 – 10.0.3.254)',
    'a bad mask falls back to /24'
  );
  assert.equal(formatSubnetRange('10.0.3.5', null as unknown as string), '10.0.3.0/24 (10.0.3.1 – 10.0.3.254)');
  assert.equal(formatSubnetRange('10.0.0.1', 31), '10.0.0.0/31 (10.0.0.0 – 10.0.0.1)');
  assert.equal(formatSubnetRange('10.0.0.1', 32), '10.0.0.1/32 (10.0.0.1 – 10.0.0.1)');
});

test('DHCP pool: unset start means the default, a /32 pool is the one host, a wrapping limit is refused', () => {
  assert.equal(
    formatDhcpPoolRange('192.168.1.1', '24', null as unknown as string, '10'),
    '192.168.1.100 – 192.168.1.109'
  );
  assert.equal(formatDhcpPoolRange('10.0.0.1', 32, '1', '1'), '10.0.0.1 – 10.0.0.1');
  assert.equal(
    formatDhcpPoolRange('192.168.1.1', '24', '100', '4294967296'),
    '',
    'start + limit past 2^32 is not a pool'
  );
});

test('dhcpOctetsToStartLimit: rejects a bad mask or empty octet, and accepts both hosts of a /31', () => {
  assert.deepEqual(dhcpOctetsToStartLimit('192.168.1.1', 'junk', '100', '200'), {
    ok: false,
    error: 'Enter a valid subnet mask first'
  });
  const empty = dhcpOctetsToStartLimit('192.168.1.1', '24', null as unknown as string, '200');
  assert.equal(empty.ok, false);
  assert.deepEqual(dhcpOctetsToStartLimit('10.0.0.0', 31, '0', '1'), {
    ok: true,
    start: '0',
    limit: '2',
    fromIp: '10.0.0.0',
    toIp: '10.0.0.1'
  });
});

test('subnetsOverlap: an invalid mask (0.0.0.0 included) counts as /24', () => {
  assert.equal(subnetsOverlap('10.0.0.1', 'junk', '10.0.0.200', 'junk'), true);
  assert.equal(subnetsOverlap('10.0.0.1', 'junk', '10.0.1.1', 'junk'), false);
  assert.equal(subnetsOverlap('10.0.0.1', '0.0.0.0', '192.168.1.1', '255.255.255.0'), false);
});

test('isIpv6 refuses two "::"; isDnsmasqServer checks /domain/ names and allows local-only entries', () => {
  assert.equal(isIpv6('1::2::3'), false);
  assert.equal(isDnsmasqServer('/lan/'), true);
  assert.equal(isDnsmasqServer('/bad_domain!/1.1.1.1'), false);
  assert.equal(isDnsmasqServer('/lan/1.1.1.1#53'), true);
  assert.equal(isDnsmasqServer('/lan/1.1.1.1#99999'), false);
});

test('inspectPassword: a policy-valid password longer than maxLen is refused with the label', () => {
  const r = inspectPassword('Abcdef12345!xyz', { maxLen: 12, label: 'Wi-Fi password' });
  assert.deepEqual(r, { valid: false, problem: 'Wi-Fi password can be at most 12 characters.', disallowedHint: '' });
  assert.equal(inspectPassword('Abcdef12345!xyz').valid, true);
});
