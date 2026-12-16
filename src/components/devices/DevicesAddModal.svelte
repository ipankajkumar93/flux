<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Devices → "+ Add static device": a DHCP reservation for a device that is not connected yet.
  import Modal from '../Modal.svelte';
  import { EXAMPLE } from '../../lib/defaults';
  import { reserveIp } from '../../lib/devices';
  import { toast } from '../../lib/toast';
  import { isIpv4, isMac } from '../../lib/validate';

  interface Props {
    open: boolean;
    /** Tell other screens and re-read the list. */
    onSaved: () => Promise<void>;
  }

  let { open = $bindable(), onSaved }: Props = $props();

  let addMac = $state('');
  let addIp = $state('');
  let addName = $state('');
  let busy = $state(false);

  async function saveManual() {
    if (!isMac(addMac)) {
      toast(tr('devicesAddModal.enterAValidMacAddress', 'Enter a valid MAC address (AA:BB:CC:DD:EE:FF)'), 'error');
      return;
    }
    if (!isIpv4(addIp)) {
      toast(tr('devicesAddModal.enterAValidIpv4Address', 'Enter a valid IPv4 address'), 'error');
      return;
    }
    busy = true;
    try {
      await reserveIp(addMac.trim(), addIp.trim(), addName.trim() || addMac.trim(), null);
      toast(tr('devicesAddModal.staticDeviceAdded', 'Static device added'));
      open = false;
      addMac = '';
      addIp = '';
      addName = '';
      await onSaved();
    } catch {
      toast(tr('devicesAddModal.couldNotAddStaticDevice', 'Could not add static device'), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  {open}
  title={tr('devicesAddModal.addStaticDevice', 'Add static device')}
  confirmLabel={tr('devicesAddModal.saveStaticDevice', 'Save Static device')}
  {busy}
  onCancel={() => (open = false)}
  onConfirm={saveManual}
>
  <div style="display:grid;gap:10px;margin-bottom:12px">
    <div>
      <label class="hint" for="ad-name" style="display:block;margin-bottom:4px">{tr('common.name', 'Name')}</label>
      <input id="ad-name" type="text" bind:value={addName} placeholder={tr('devicesAddModal.eGHomeNas', 'e.g. Home NAS')} style="width:100%" />
    </div>
    <div>
      <label class="hint" for="ad-mac" style="display:block;margin-bottom:4px">{tr('devicesAddModal.macAddress', 'MAC address')}</label>
      <input
        id="ad-mac"
        type="text"
        class="mono"
        bind:value={addMac}
        placeholder={tr('devicesAddModal.aaBbCcDdEe', 'AA:BB:CC:DD:EE:FF')}
        style="width:100%"
      />
    </div>
    <div>
      <label class="hint" for="ad-ip" style="display:block;margin-bottom:4px">{tr('devicesAddModal.ipv4Address', 'IPv4 address')}</label>
      <input id="ad-ip" type="text" class="mono" bind:value={addIp} placeholder={EXAMPLE.hostIp} style="width:100%" />
    </div>
  </div>
</Modal>
