<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Segment wizard step 2: the segment's Wi-Fi names (optional), their security and bands.
  import PasswordInput from '../PasswordInput.svelte';
  import { WIFI_ENC_LABELS, type RadioInfo, type Segment } from '../../lib/segmentsModel';
  import { newSsid, toggleSsidRadio } from '../../lib/segmentWizard';
  import Notice from '../Notice.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    form: Segment;
    /** Radios found on the router. */
    radios: RadioInfo[];
    /** Same radios with the edited segment's own SSIDs left out of the counts. */
    radioCounts: RadioInfo[];
  }

  let { form = $bindable(), radios, radioCounts }: Props = $props();

  function addSsid() {
    form.ssids = [...form.ssids, newSsid(form, radios)];
  }

  function removeSsid(idx: number) {
    form.ssids = form.ssids.filter((_, i) => i !== idx);
  }
</script>

<section class="sw-section" aria-labelledby="sw-wifi-h">
  <div class="sw-wifi-head">
    <div>
      <strong id="sw-wifi-h">{tr('common.wiFi', 'Wi-Fi')}</strong>
      <div class="muted">{tr('swWifiSection.optionalSkipOrRemoveAll', 'Optional — skip or remove all SSIDs for a wired-only network.')}</div>
    </div>
    <button type="button" class="btn sm" disabled={!radios.length} onclick={addSsid}> {tr('swWifiSection.addWiFiName', '+ Add Wi-Fi Name')} </button>
  </div>

  {#if !radios.length}
    <Notice class="u-m-0">{tr('swWifiSection.noWiFiRadiosFound', 'No Wi-Fi radios found. Continue to ports or review.')}</Notice>
  {:else if !form.ssids.length}
    <div class="pm-empty">{tr('swWifiSection.noWiFiNetworksAdded', 'No Wi-Fi networks added — this segment will apply to wired ports only.')}</div>
  {:else}
    <div class="sw-ssid-list">
      {#each form.ssids as s, idx (idx)}
        <div class="sw-ssid-card">
          <div class="sw-ssid-top">
            <strong>{tr('swWifiSection.wiFiNetwork', 'Wi-Fi Network #{v}', { v: idx + 1 })}</strong>
            <button type="button" class="btn sm danger" onclick={() => removeSsid(idx)}><Icon name="i-trash" size={14} /> {tr('common.remove', 'Remove')}</button>
          </div>

          <div class="sw-field-row">
            <label class="sw-field">
              <span>{tr('swWifiSection.wiFiNameSsid', 'Wi-Fi Name (SSID)')}</span>
              <input type="text" bind:value={s.ssid} maxlength={32} placeholder={tr('swWifiSection.mynetworkIot', 'MyNetwork-IoT')} />
            </label>
            <label class="sw-field">
              <span>{tr('common.security', 'Security')}</span>
              <select bind:value={s.encryption}>
                {#each WIFI_ENC_LABELS as opt (opt.value)}
                  <option value={opt.value}>{opt.label}</option>
                {/each}
              </select>
            </label>
            {#if s.encryption !== 'none' && s.encryption !== 'owe'}
              <label class="sw-field">
                <span>{tr('common.password', 'Password')}</span>
                <PasswordInput
                  bind:value={s.key}
                  policy={true}
                  placeholder={tr('common.minimum12Characters', 'Minimum 12 characters')}
                  style="width:100%"
                />
              </label>
            {/if}
          </div>

          <div class="sw-bands">
            <span class="sw-k">{tr('swWifiSection.broadcastOnBands', 'Broadcast on bands:')}</span>
            {#each radioCounts as r (r.id)}
              {@const checked = s.radios.includes(r.id)}
              {@const projected = r.existingOtherSsids + form.ssids.filter((x) => x.radios.includes(r.id)).length}
              <label class="sw-band-chip" class:on={checked}>
                <input
                  type="checkbox"
                  {checked}
                  onchange={() => (form.ssids = toggleSsidRadio(form.ssids, idx, r.id))}
                />
                <span>{r.bandLabel} ({r.id})</span>
                <small class:over={projected > r.maxSsids}>{projected}/{r.maxSsids}</small>
              </label>
            {/each}
          </div>

          <div class="sw-flags">
            <label><input type="checkbox" bind:checked={s.hidden} /> {tr('swWifiSection.hideWiFiName', 'Hide Wi-Fi name')}</label>
            <label><input type="checkbox" bind:checked={s.isolate} /> {tr('swWifiSection.isolateWirelessClients', 'Isolate wireless clients')}</label>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</section>

<style>
  .sw-ssid-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .sw-ssid-card {
    padding: 12px;
    border-radius: 10px;
    border: 1px solid var(--line);
    background: var(--panel-2);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .sw-ssid-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .sw-bands {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: 12px;
  }
  .sw-k {
    font-weight: 600;
    color: var(--ink-dim);
    margin-right: 4px;
  }
  .sw-band-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 8px;
    border-radius: 999px;
    background: var(--panel);
    border: 1px solid var(--line);
    cursor: pointer;
  }
  .sw-band-chip.on {
    border-color: var(--accent);
  }
  .sw-band-chip small {
    color: var(--muted);
  }
  .sw-band-chip small.over {
    color: var(--crit-text);
    font-weight: 700;
  }
  .sw-flags {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    font-size: 12.5px;
    color: var(--ink-dim);
  }
  .sw-flags label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }
</style>
