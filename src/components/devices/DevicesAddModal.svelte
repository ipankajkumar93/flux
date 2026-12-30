<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Devices → "+ Add static device": a DHCP reservation for a device that is not connected yet.
  import Modal from '../Modal.svelte';
  import { EXAMPLE } from '../../lib/defaults';
  import { addStaticDevice } from '../../lib/devices';
  import { failText, toast } from '../../lib/toast';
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
      await addStaticDevice(addMac.trim(), addIp.trim(), addName.trim() || addMac.trim());
      toast(tr('devicesAddModal.staticDeviceAdded', 'Static device added'));
      open = false;
      addMac = '';
      addIp = '';
      addName = '';
      await onSaved();
    } catch (e) {
      toast(failText(tr('devicesAddModal.couldNotAddStaticDevice', 'Could not add static device'), e), 'error');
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
  <div class="u-grid u-gap-10 u-mb-12">
    <div>
      <label class="hint u-block u-mb-4" for="ad-name">{tr('common.name', 'Name')}</label>
      <input id="ad-name" type="text" bind:value={addName} placeholder={tr('devicesAddModal.eGHomeNas', 'e.g. Home NAS')} class="u-w-100p" />
    </div>
    <div>
      <label class="hint u-block u-mb-4" for="ad-mac">{tr('devicesAddModal.macAddress', 'MAC address')}</label>
      <input
        id="ad-mac"
        type="text"
        class="mono u-w-100p"
        bind:value={addMac}
        placeholder={tr('devicesAddModal.aaBbCcDdEe', 'AA:BB:CC:DD:EE:FF')}
      />
    </div>
    <div>
      <label class="hint u-block u-mb-4" for="ad-ip">{tr('devicesAddModal.ipv4Address', 'IPv4 address')}</label>
      <input id="ad-ip" type="text" class="mono u-w-100p" bind:value={addIp} placeholder={EXAMPLE.hostIp} />
    </div>
  </div>
</Modal>
