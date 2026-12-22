import test from 'node:test';
import assert from 'node:assert/strict';
import { createMockRouter } from './helpers/mockRouter';
import { readSource } from './helpers/source';
import { stageSystem } from '../src/lib/system';
import { stageWan } from '../src/lib/wan';
import { stagePrimarySsidAcrossRadios } from '../src/lib/wireless';

// Hardware (25.12.6): the wizard applied system, WAN and Wi-Fi separately; rpcd allows only one
// pending rollback, and an unchanged run failed with "No pending configuration changes to apply".
test('wizard steps only stage; the wizard applies once with rollback', async () => {
  let applies = 0;
  const r = createMockRouter({
    uci: {
      system: { sys: { '.type': 'system', hostname: 'gw', zonename: 'UTC', timezone: 'UTC' } },
      network: { wan: { '.type': 'interface', proto: 'dhcp', device: 'wan' } },
      wireless: {
        radio0: { '.type': 'wifi-device', band: '2g' },
        ap0: { '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Old', encryption: 'psk2', key: 'oldpassword1' }
      }
    },
    handlers: { 'uci.apply': () => { applies++; return {}; } }
  });
  try {
    await stageSystem({ id: 'sys', hostname: 'gw2', zonename: 'UTC', timezone: 'UTC' } as unknown as Parameters<typeof stageSystem>[0]);
    await stageWan({ proto: 'dhcp', username: '', password: '', ipaddr: '', netmask: '255.255.255.0', gateway: '', peerdns: true, dns: '', device: 'wan', vlanId: '', macaddr: '', mtu: '' } as unknown as Parameters<typeof stageWan>[0]);
    await stagePrimarySsidAcrossRadios(
      [{ id: 'radio0', band: '24', ssids: [{ ifaceId: 'ap0' }] } as unknown as Parameters<typeof stagePrimarySsidAcrossRadios>[0][number]], 'NewName', 'psk2', 'NewPassw0rd!x', 'IN'
    );
    assert.equal(applies, 0, 'staging must not apply');
  } finally {
    r.restore();
  }
  const src = readSource('src/screens/SetupWizard.svelte');
  assert.equal((src.match(/uciApplyRollback\(/g) || []).length, 1, 'exactly one apply in the wizard');
  assert.match(src, /e instanceof UbusError && e\.code === 5/, 'unchanged settings are not an error');
});
