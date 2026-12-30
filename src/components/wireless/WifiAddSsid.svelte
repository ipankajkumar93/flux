<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wireless band → "+ Add SSID" dialog. Applied under the page's rollback confirm (`onApplied`).
  import Modal from '../Modal.svelte';
  import Notice from '../Notice.svelte';
  import PasswordInput from '../PasswordInput.svelte';
  import { toast } from '../../lib/toast';
  import { isSsidValid } from '../../lib/validate';
  import { addSsidToRadio, apLimitProblem, bandEncOptions, keyProblem, type WifiRadio } from '../../lib/wireless';
  import { defaultNewEnc, otherPasswordWarning } from '../../lib/wirelessView';

  interface Props {
    radio: WifiRadio;
    /** Every band, to compare the password of the same name. */
    radios: WifiRadio[];
    busy: boolean;
    /** Re-read selecting the new SSID, check the band broadcasts, start the rollback confirm. */
    onApplied: (name: string, radio: WifiRadio) => Promise<void>;
  }

  let { radio, radios, busy = $bindable(), onApplied }: Props = $props();

  let open = $state(false);
  let newSsid = $state('');
  let newEnc = $state('sae-mixed');
  let newKey = $state('');
  let newIso = $state(false);

  const full = $derived(apLimitProblem(radio, 1));
  const addInvalid = $derived(
    Boolean(full) || !isSsidValid(newSsid.trim()) || Boolean(keyProblem(newEnc, newKey, radio.band))
  );
  const otherPassword = $derived(
    addInvalid ? '' : otherPasswordWarning(radios, radio.id, { ssid: newSsid.trim(), encryption: newEnc, key: newKey })
  );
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
  {#if full}<Notice role="note">{full}</Notice>{/if}
  <div class="u-grid u-gap-10 u-mb-10">
    <div>
      <label class="hint" for="ns-ssid">{tr('extend.hiddenNamePh', 'Network name (SSID)')}</label><input
        id="ns-ssid"
        type="text"
        bind:value={newSsid}
        placeholder={tr('wifiAddSsid.eGHomeIot', 'e.g. Home-IoT')}
        class="u-w-100p"
      />
    </div>
    <div>
      <label class="hint" for="ns-enc">{tr('common.security', 'Security')}</label><select
        id="ns-enc"
        bind:value={newEnc}
        class="u-w-100p"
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
    <label class="u-flex u-gap-8 u-items-center u-fs-13">
      <input type="checkbox" bind:checked={newIso} />
      {tr('wifiAddSsid.isolateDevicesFromEachOther', 'Isolate devices from each other')}
    </label>
  </div>
  {#if otherPassword}<Notice role="note">{otherPassword}</Notice>{/if}
</Modal>
