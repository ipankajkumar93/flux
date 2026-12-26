<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Step 3: bands, SSID, security and key for the primary Wi-Fi across the chosen radios.
  import { bandsText, sixGhzNote, ssidHint, step3Problem, toggledBandIds, unifyNotice } from '../../lib/setupWizardView';
  import type { WBand, WifiRadio } from '../../lib/wireless';
  import { go } from '../../lib/stores';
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
    /** HW-16: 'gateway' on an Adopted AP (read-only), 'off' when no main network is on. */
    mode?: 'own' | 'gateway' | 'off';
    gatewayIp?: string;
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
    mode = 'own',
    gatewayIp = '',
    onBack,
    onNext
  }: Props = $props();

  const allBandsSelected = $derived(radios.length > 0 && selectedRadios.length === radios.length);
  const has6 = $derived(selectedRadios.some((x) => x.band === '6'));
  const note = $derived(sixGhzNote(has6, selectedRadios.length, wifiEnc));
  // HW-15: bands with their own names start with one band selected; say why.
  const namesDiffer = $derived(radios.some((r) => r.ssids[0]?.ssid !== radios[0]?.ssids[0]?.ssid));
  const unify = $derived(unifyNotice(radios));
</script>

{#if mode === 'gateway'}
  <p class="u-m-0-0-6"><span class="statechip st-ok">{tr('common.managedByGateway', 'Managed by Gateway')}</span></p>
  <p class="u-m-8-0-0">{tr('wizStepWifi.setOnTheGateway', 'Wi-Fi names, passwords and country are set on the Gateway{v} and synced to this access point. The wizard leaves them as they are.', { v: gatewayIp ? ` (${gatewayIp})` : '' })}</p>
{:else if mode === 'off'}
  <p class="u-m-0-0-8">{tr('wizStepWifi.wiFiIsOff', 'Wi-Fi is off on this router. The wizard does not turn it on and leaves its settings as they are.')}</p>
  <button type="button" class="btn sm" onclick={() => go('wireless')}>{tr('wizStepWifi.openMainWiFi', 'Open Main Wi-Fi')}</button>
{:else if !radios.length}
  <p class="hint">{tr('wizStepWifi.noWiFiRadiosDetected', 'No Wi-Fi radios detected on this router.')}</p>
{:else}
  {#if radios.length > 1}
    <div class="form-row">
      <div class="lbl">{tr('wizStepWifi.wiFiBands', 'Wi-Fi bands')}<small>{tr('wizStepWifi.broadcastOnOneBandAny', 'Broadcast on one band, any supported combination, or all combined')}</small></div>
      <div class="ctl u-flex-column u-items-flex-start u-gap-8">
        <div class="u-flex u-gap-8 u-flex-wrap">
          <button
            type="button"
            class="btn sm {allBandsSelected ? 'primary' : ''} u-ws-normal u-max-w-100p u-h-auto u-min-h-36 u-p-8-16 u-lh-1-3"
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
          <div class="u-flex u-gap-12 u-flex-wrap u-fs-13">
            {#each radios as rr, i (i)}
              <label class="u-inline-flex u-items-center u-gap-6 u-cursor-pointer">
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
        {#if namesDiffer && selectedRadios.length === 1}<span class="hint">
            {tr('wizStepWifi.bandsHaveOwnNames', 'Your bands have their own names: change one band here, or pick All combined to give them one name.')}
          </span>{/if}
        {#if !selectedRadios.length}<span class="hint u-c-crit-text">
            {tr('wizStepWifi.chooseAtLeastOneBand', 'Choose at least one band to continue.')}
          </span>{/if}
      </div>
    </div>
  {/if}
  {#if unify && allBandsSelected}
    <div class="caution" role="status">
      <span>
        {#if unify.namesDiffer}
          {tr('wizStepWifi.unifyNames', 'Your bands now use different names ({names}). Continuing gives every band the one name below; devices on the other names will need to reconnect.', { names: unify.names.join(', ') })}
        {:else}
          {tr('wizStepWifi.unifySecurity', 'Your bands now use different passwords or security. Continuing gives every band the settings below; some devices will need to reconnect.')}
        {/if}
      </span>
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
    disabled={mode === 'own' && Boolean(step3Problem(radios.length, selectedRadios.length, ssid, wifiEnc, wifiKey, scope))}
  >
    {tr('wizStepWifi.nextReview', 'Next: Review ›')}
  </button>
</div>
