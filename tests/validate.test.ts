import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isIpv4, isCidr4, isNetmask, subnetsOverlap, isIpv6, isMac,
  isHostnameOrIp, isPkgName, isSsidValid, isPortOrRange, isIntIn,
  isLeaseTime, isUciSectionName, isIfname, isVlanId, inspectPassword, PASSWORD_POLICY_MESSAGE
} from '../src/lib/validate';

test('IPv4, CIDR, netmask and subnet overlap checks', () => {
  assert.equal(isIpv4('192.168.1.1'), true);
  assert.equal(isIpv4('256.0.0.1'), false);
  assert.equal(isCidr4('192.168.1.0/24'), true);
  assert.equal(isCidr4('192.168.1.0/33'), false);

  assert.equal(isNetmask('255.255.255.0'), true);
  assert.equal(isNetmask('255.255.0.0'), true);
  assert.equal(isNetmask('0.0.0.0'), false);
  assert.equal(isNetmask('255.0.255.0'), false);

  assert.equal(subnetsOverlap('192.168.1.1', '255.255.255.0', '192.168.1.50', '255.255.255.0'), true);
  assert.equal(subnetsOverlap('192.168.1.1', '255.255.255.0', '192.168.3.1', '255.255.255.0'), false);
});

test('IPv6 validator accepts valid addresses + zone IDs and rejects malformed ones', () => {
  assert.equal(isIpv6('2606:4700:4700::1111'), true);
  assert.equal(isIpv6('::1'), true);
  assert.equal(isIpv6('fe80::1%eth0'), true);
  assert.equal(isIpv6('2001:0db8:85a3:0000:0000:8a2e:0370:7334'), true);

  assert.equal(isIpv6('192.168.1.1'), false);
  assert.equal(isIpv6('2001:::1'), false);
  assert.equal(isIpv6('1:2:3:4:5:6:7:8:9'), false);
  assert.equal(isIpv6('fe80::1%'), false);
});

test('OpenWrt UCI section, Linux IFNAMSIZ, VLAN ID, SSID, port & lease checks', () => {
  assert.equal(isUciSectionName('lan'), true);
  assert.equal(isUciSectionName('guest_net_1'), true);
  assert.equal(isUciSectionName('bad-name'), false);
  assert.equal(isUciSectionName('LAN'), false);

  assert.equal(isIfname('br-lan'), true);
  assert.equal(isIfname('eth0.10'), true);
  assert.equal(isIfname('abcdefghijklmno'), true); // 15 chars
  assert.equal(isIfname('abcdefghijklmnop'), false); // 16 chars exceeds IFNAMSIZ
  assert.equal(isIfname('..'), false);
  // Phase 6 (property test finding): a name is never read as an option by the scripts it reaches.
  assert.equal(isIfname('-x'), false);
  assert.equal(isIfname('--help'), false);
  assert.equal(isIfname('.hidden'), false);
  assert.equal(isIfname('phy0-ap0'), true);
  assert.equal(isIfname('wg0'), true);

  assert.equal(isVlanId(1), true);
  assert.equal(isVlanId('4094'), true);
  assert.equal(isVlanId(0), false);
  assert.equal(isVlanId(4095), false);

  assert.equal(isSsidValid('HomeWiFi'), true);
  assert.equal(isSsidValid('a'.repeat(32)), true);
  assert.equal(isSsidValid('a'.repeat(33)), false);
  assert.equal(isSsidValid('📶'.repeat(8)), true); // 8 * 4 bytes = 32 bytes
  assert.equal(isSsidValid('📶'.repeat(9)), false); // 36 bytes

  assert.equal(isMac('aa:bb:cc:11:22:33'), true);
  assert.equal(isHostnameOrIp('openwrt.org'), true);
  assert.equal(isPkgName('luci-app-sqm'), true);
  assert.equal(isPortOrRange('8000-8080'), true);
  assert.equal(isPortOrRange('8080-8000'), false);
  assert.equal(isIntIn('42', 1, 100), true);
  assert.equal(isLeaseTime('12h'), true);
});

test('Password inspection enforces 12+ length, character classes, unified message & shell safety', () => {
  assert.equal(inspectPassword('ValidPass12!').valid, true);
  assert.equal(inspectPassword('Short11Abc!').valid, false);
  assert.equal(inspectPassword('Short11Abc!').problem, PASSWORD_POLICY_MESSAGE);
  assert.equal(inspectPassword('Short1!').valid, false);
  assert.equal(inspectPassword('Bad$Pass`123').valid, false);
  assert.notEqual(inspectPassword('Bad$Pass`123').disallowedHint, '');
  assert.equal(inspectPassword('NoSpecial1234').valid, false);
  assert.equal(inspectPassword('NoSpecial1234').problem, PASSWORD_POLICY_MESSAGE);
  assert.equal(inspectPassword('nouppercase1!').problem, PASSWORD_POLICY_MESSAGE);
  assert.equal(inspectPassword('NOLOWERCASE1!').problem, PASSWORD_POLICY_MESSAGE);
  assert.equal(inspectPassword('NoNumbersHere!').problem, PASSWORD_POLICY_MESSAGE);
});
