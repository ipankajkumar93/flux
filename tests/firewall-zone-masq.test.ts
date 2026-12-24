// HW-23 (approved 2026-12-23): turning a zone's NAT off removes `masq` (fw4's default is 0) instead of
// writing masq '0', as LuCI does, so on → off leaves /etc/config/firewall as it was. Found by HIL FZ1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveZone, type FwZone } from '../src/lib/firewall';
import { createMockRouter } from './helpers/mockRouter';

const zone = (id: string, masq: boolean): FwZone =>
  ({ id, name: id, input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT', masq, networks: [id] }) as unknown as FwZone;

test('saveZone: NAT on writes masq 1; off deletes the option; off without one writes nothing', async () => {
  const router = createMockRouter({
    uci: {
      firewall: {
        lan: { '.type': 'zone', name: 'lan', input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' },
        wan: { '.type': 'zone', name: 'wan', input: 'REJECT', output: 'ACCEPT', forward: 'DROP', masq: '1' }
      }
    }
  });
  try {
    await saveZone(zone('lan', true));
    assert.equal(router.uci.firewall!.lan!.masq, '1');
    await saveZone(zone('lan', false));
    assert.equal('masq' in router.uci.firewall!.lan!, false, 'lan back to no masq option');
    assert.deepEqual(
      { ...router.uci.firewall!.lan },
      { '.type': 'zone', name: 'lan', input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' },
      'byte-for-byte as before'
    );
    const mark = router.calls.length;
    await saveZone(zone('lan', false));
    assert.equal(
      router.calls.slice(mark).some((c) => c.object === 'uci' && c.method === 'delete'),
      false,
      'no delete of a missing option (rpcd would answer NOT_FOUND)'
    );
    await saveZone({ ...zone('wan', false), input: 'REJECT', forward: 'DROP' } as FwZone);
    assert.equal('masq' in router.uci.firewall!.wan!, false, 'wan NAT off');
  } finally {
    router.restore();
  }
});
