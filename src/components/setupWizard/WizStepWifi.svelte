<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Step 3: bands, SSID, security and key for the primary Wi-Fi across the chosen radios.
  import { bandsText, sixGhzNote, ssidHint, step3Problem, toggledBandIds } from '../../lib/setupWizardView';
  import type { WBand, WifiRadio } from '../../lib/wireless';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    radios: WifiRadio[];
    selectedRadioIds: string[];
    selectedRadios: WifiRadio[];
    scope: WBand;
    encOptions: { v: string; label: string }[];
    ssid: string;
    wifiEnc: string;
    wifiKey: string;
    setBandIds: (ids: string[]) => void;
    onBack: () => void;
    onNext: () => void;
  }
  let {
    radios,
    selectedRadioIds,
    selectedRadios,
    scope,
    encOptions,
    ssid = $bindable(),
    wifiEnc = $bindable(),
    wifiKey = $bindable(),
    setBandIds,
    onBack,
    onNext
  }: Props = $props();

  const allBandsSelected = $derived(radios.length > 0 && selectedRadios.length === radios.length);
  const has6 = $derived(selectedRadios.some((x) => x.band === '6'));
  const note = $derived(sixGhzNote(has6, selectedRadios.length, wifiEnc));
</script>

{#if !radios.length}
  <p class="hint">{tr('wizStepWifi.noWiFiRadiosDetected', 'No Wi-Fi radios detected on this router.')}</p>
{:else}
  {#if radios.length > 1}
    <div class="form-row">
      <div class="lbl">{tr('wizStepWifi.wiFiBands', 'Wi-Fi bands')}<small>{tr('wizStepWifi.broadcastOnOneBandAny', 'Broadcast on one band, any supported combination, or all combined')}</small></div>
      <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:8px">
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button
            type="button"
            class="btn sm {allBandsSelected ? 'primary' : ''}"
            onclick={() => setBandIds(radios.map((x) => x.id))}
          >
            {tr('wizStepWifi.allCombined', 'All combined ({v})', { v: bandsText(radios) })}
          </button>
          {#each radios as rr, i (i)}
            <button
              type="button"
              class="btn sm {selectedRadioIds.length === 1 && selectedRadioIds[0] === rr.id ? 'primary' : ''}"
              onclick={() => setBandIds([rr.id])}
            >
              {tr('wizStepWifi.only', '{bandLabel} only', { bandLabel: rr.bandLabel })}
            </button>
          {/each}
        </div>
        {#if radios.length > 2}
          <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:13px">
            {#each radios as rr, i (i)}
              <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">
                <input
                  type="checkbox"
                  checked={selectedRadioIds.includes(rr.id)}
                  onchange={() => setBandIds(toggledBandIds(radios, selectedRadioIds, rr.id))}
                />
                <span>{rr.bandLabel} ({rr.id})</span>
              </label>
            {/each}
          </div>
        {/if}
        {#if !selectedRadios.length}<span class="hint" style="color:var(--crit-text)">
            {tr('wizStepWifi.chooseAtLeastOneBand', 'Choose at least one band to continue.')}
          </span>{/if}
      </div>
    </div>
  {/if}
  <div class="form-row">
    <div class="lbl">{tr('wizStepWifi.wiFiNameSsid', 'Wi-Fi name (SSID)')}<small>{ssidHint(selectedRadios, radios)}</small></div>
    <div class="ctl"><input type="text" bind:value={ssid} /></div>
  </div>
  <div class="form-row">
    <div class="lbl">{tr('common.security', 'Security')}</div>
    <div class="ctl">
      <select bind:value={wifiEnc}>
        {#each encOptions as o (o.v)}<option value={o.v}>{o.label}</option>{/each}
      </select>
      {#if note}
        <span class="hint">{note}</span>
      {/if}
    </div>
  </div>
  {#if wifiEnc !== 'none' && wifiEnc !== 'owe'}
    <div class="form-row">
      <div class="lbl">{tr('wizStepWifi.wiFiPassword', 'Wi-Fi password')}</div>
      <div class="ctl">
        <PasswordInput
          bind:value={wifiKey}
          policy={true}
          placeholder={tr('common.minimum12Characters', 'Minimum 12 characters')}
          style="width:min(300px,100%);min-width:0"
        />
      </div>
    </div>
  {/if}
{/if}
<div class="form-actions">
  <button class="btn" onclick={onBack}>{tr('common.back', '‹ Back')}</button>
  <button
    class="btn primary"
    onclick={onNext}
    disabled={Boolean(step3Problem(radios.length, selectedRadios.length, ssid, wifiEnc, wifiKey, scope))}
  >
    {tr('wizStepWifi.nextReview', 'Next: Review ›')}
  </button>
</div>
