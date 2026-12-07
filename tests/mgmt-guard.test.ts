import test from 'node:test';
import assert from 'node:assert/strict';
import { assessLanRisk, assessWirelessRisk, isSameSubnet } from '../src/lib/mgmtGuard';
import { t, registerMessages, locale } from '../src/lib/i18n';

test('subnet check and LAN IP / DHCP anti-lockout risk detection', () => {
  assert.equal(isSameSubnet('192.168.1.1', '255.255.255.0', '192.168.1.45'), true);
  assert.equal(isSameSubnet('192.168.1.1', '255.255.255.0', '192.168.2.1'), false);

  const safe = assessLanRisk({
    prevIp: '192.168.1.1',
    prevMask: '255.255.255.0',
    nextIp: '192.168.1.1',
    nextMask: '255.255.255.0',
    prevDhcp: true,
    nextDhcp: true,
    browserHost: '192.168.1.1'
  });
  assert.equal(safe.hasRisk, false);

  const ipChange = assessLanRisk({
    prevIp: '192.168.1.1',
    prevMask: '255.255.255.0',
    nextIp: '192.168.10.1',
    nextMask: '255.255.255.0',
    prevDhcp: true,
    nextDhcp: false,
    browserHost: '192.168.1.1',
    protocol: 'https:'
  });
  assert.equal(ipChange.hasRisk, true);
  assert.equal(ipChange.newUrl, 'https://192.168.10.1/flux/');
  assert.equal(ipChange.warnings.length, 3);
});

test('wireless management-path risk warns on active radio or LAN SSID disable', () => {
  const r1 = assessWirelessRisk({
    bandLabel: '5 GHz',
    radioDisabled: true,
    prevRadioDisabled: false,
    ssids: [{ ssid: 'Home-5G', network: 'lan', disabled: false, prevDisabled: false, connectedClients: 3 }]
  });
  assert.equal(r1.hasRisk, true);
  assert.match(r1.warnings[0], /3 currently associated/);

  const r2 = assessWirelessRisk({
    bandLabel: '2.4 GHz',
    radioDisabled: false,
    prevRadioDisabled: false,
    ssids: [{ ssid: 'Guest', network: 'guest', disabled: true, prevDisabled: false, connectedClients: 0 }]
  });
  assert.equal(r2.hasRisk, false);
});

test('i18n helper interpolates variables and falls back safely', () => {
  assert.equal(t('confirm.revertingIn', { seconds: 42 }), 'Reverting in 42s');
  registerMessages('es', { 'common.apply': 'Aplicar' });
  locale.set('es');
  assert.equal(t('common.apply'), 'Aplicar');
  assert.equal(t('confirm.title'), 'Keep these changes?');
  locale.set('en');
});
