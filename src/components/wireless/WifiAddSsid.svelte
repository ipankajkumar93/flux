<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wireless band → "+ Add SSID" dialog. Applied under the page's rollback confirm (`onApplied`).
  import Modal from '../Modal.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import { toast } from '../../lib/toast';
  import { isSsidValid } from '../../lib/validate';
  import { addSsidToRadio, bandEncOptions, keyProblem, type WifiRadio } from '../../lib/wireless';
  import { defaultNewEnc } from '../../lib/wirelessView';

  interface Props {
    radio: WifiRadio;
    busy: boolean;
    /** Re-read selecting the new SSID, check the band broadcasts, start the rollback confirm. */
    onApplied: (name: string, radio: WifiRadio) => Promise<void>;
  }

  let { radio, busy = $bindable(), onApplied }: Props = $props();

  let open = $state(false);
  let newSsid = $state('');
  let newEnc = $state('sae-mixed');
  let newKey = $state('');
  let newIso = $state(false);

  const addInvalid = $derived(!isSsidValid(newSsid.trim()) || Boolean(keyProblem(newEnc, newKey, radio.band)));
  const addEncs = $derived(bandEncOptions(radio.band));

  export function show() {
    newSsid = '';
    newEnc = defaultNewEnc(radio.band);
    newKey = '';
    newIso = false;
    open = true;
  }

  async function createSsid() {
    if (busy) return;
    const r = radio;
    const trimmed = newSsid.trim();
    busy = true;
    try {
      await addSsidToRadio(r.id, trimmed, newEnc, newKey, newIso, 'lan', r.band);
      open = false;
      newSsid = '';
      newKey = '';
      newIso = false;
      await onApplied(trimmed, r);
    } catch (e: unknown) {
      toast((e instanceof Error && e.message) || 'Could not add Wi-Fi network', 'error');
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  {open}
  title={tr('wifiAddSsid.addAnotherWiFiNetwork', 'Add another Wi-Fi network (SSID)')}
  confirmLabel={tr('wifiAddSsid.createSsid', 'Create SSID')}
  {busy}
  confirmDisabled={addInvalid}
  onConfirm={createSsid}
  onCancel={() => (open = false)}
>
  <div style="display:grid;gap:10px;margin-bottom:10px">
    <div>
      <label class="hint" for="ns-ssid">{tr('extend.hiddenNamePh', 'Network name (SSID)')}</label><input
        id="ns-ssid"
        type="text"
        bind:value={newSsid}
        placeholder={tr('wifiAddSsid.eGHomeIot', 'e.g. Home-IoT')}
        style="width:100%"
      />
    </div>
    <div>
      <label class="hint" for="ns-enc">{tr('common.security', 'Security')}</label><select
        id="ns-enc"
        bind:value={newEnc}
        style="width:100%"
      >
        {#each addEncs as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
      </select>
    </div>
    {#if newEnc !== 'none' && newEnc !== 'owe'}
      <div>
        <label class="hint" for="ns-key">{tr('common.password', 'Password')}</label><PasswordInput
          id="ns-key"
          bind:value={newKey}
          policy={true}
          placeholder={tr('common.minimum12Characters', 'Minimum 12 characters')}
          style="width:100%"
        />
      </div>
    {/if}
    <label style="display:flex;gap:8px;align-items:center;font-size:13px">
      <input type="checkbox" bind:checked={newIso} />
      {tr('wifiAddSsid.isolateDevicesFromEachOther', 'Isolate devices from each other')}
    </label>
  </div>
</Modal>
