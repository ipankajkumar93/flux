<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wireless → one band: radio on/off, SSID sub-tabs, the selected SSID's settings, Revert / Apply.
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import WifiFrequency from './WifiFrequency.svelte';
  import WifiRadioAdvanced from './WifiRadioAdvanced.svelte';
  import WifiSsidAccess from './WifiSsidAccess.svelte';
  import WifiSsidFields from './WifiSsidFields.svelte';
  import { session } from '../../lib/stores';
  import type { NetworkRangeSummary } from '../../lib/net';
  import { mainPositions } from '../../lib/wifiOwner';
  import type { WifiRadio } from '../../lib/wireless';

  interface Props {
    radios: WifiRadio[];
    sel: number;
    ssidSel: number;
    countries: { code: string; name: string }[];
    netInfo: NetworkRangeSummary | undefined;
    managedByGateway: boolean;
    revertTick: number;
    dirty: boolean;
    busy: boolean;
    bandInvalid: boolean;
    onSelectSsid: (si: number) => void;
    onAddSsid: () => void;
    onShareQr: () => void;
    onDelete: (ifaceId: string) => void;
    onRevert: () => void;
    onApply: () => void;
  }

  let {
    radios = $bindable(),
    sel,
    ssidSel,
    countries,
    netInfo,
    managedByGateway,
    revertTick,
    dirty,
    busy,
    bandInvalid,
    onSelectSsid,
    onAddSsid,
    onShareQr,
    onDelete,
    onRevert,
    onApply
  }: Props = $props();

  // Rendered only while radios[sel] exists (the page renders this inside {:else if r}).
  const r = $derived(radios[sel]!);
  const s = $derived(r.ssids[ssidSel]);
  const mine = $derived(mainPositions(r));
</script>

<div class="panel u-max-w-820">
  <div class="panel-h u-flex-wrap">
    <div class="u-flex u-items-center u-gap-10">
      <span class="hcard-ic tone-cyan u-w-32 u-h-32 u-radius-9" aria-hidden="true">
        <Icon name="i-wifi" size={17} />
      </span>
      <h2>{tr('wifiBandPanel.wirelessSettings', '{bandLabel} — Wireless Settings', { bandLabel: r.bandLabel })}</h2>
    </div>
    <div class="u-flex u-items-center u-gap-8 u-ml-auto u-flex-wrap">
      <span class="statechip {r.disabled ? 'st-paused' : 'st-ok'}">
        {r.disabled ? tr('wifiBandPanel.radioOff', 'Radio Off') : tr('wifiBandPanel.radioOn', 'Radio On')}
      </span>
      <label class="toggle">
        <input
          aria-label={tr('wifiBandPanel.enableRadio', 'Enable {bandLabel} radio', { bandLabel: r.bandLabel })}
          type="checkbox"
          checked={!r.disabled}
          disabled={$session.readOnly}
          onchange={(e) => (r.disabled = !e.currentTarget.checked)}
        />
        <span class="track"></span><span class="knob"></span>
      </label>
      <Help
        text={tr(
          'wifiBandPanel.switchesThisWiFiBand',
          'Switches this Wi-Fi band on or off. Turning it off disconnects every device using it.'
        )}
      />
    </div>
  </div>

  <div class="panel-b">
    <div class="ssid-subtabs-wrap">
      {#if mine.length}
        <div
          class="seg u-m-0"
          role="tablist"
          aria-label={tr('wifiBandPanel.wiFiNetworksSsids', 'Wi-Fi networks (SSIDs)')}
        >
          {#each mine as si, n (si)}
            <button
              type="button"
              role="tab"
              aria-selected={si === ssidSel}
              class:active={si === ssidSel}
              onclick={() => onSelectSsid(si)}
            >
              {r.ssids[si]?.ssid || `Network ${n + 1}`}
            </button>
          {/each}
        </div>
      {/if}
      {#if !$session.readOnly && !managedByGateway}
        <button class="btn sm" type="button" onclick={onAddSsid}>{tr('wifiBandPanel.addSsid', '+ Add SSID')}</button>
      {/if}
    </div>

    {#if !mine.length}
      <p class="hint u-m-6-0-14 u-text-center">
        {tr('wifiBandPanel.noWiFiNetworksSsids', 'No Wi-Fi networks (SSIDs) on this band. Click')}
        <strong>{tr('wifiBandPanel.addSsid', '+ Add SSID')}</strong>
        {tr('wifiBandPanel.aboveToCreateOne', 'above to create one.')}
      </p>
      <WifiFrequency bind:radios {sel} />
      <WifiRadioAdvanced bind:radios {sel} {countries} {managedByGateway} />
    {:else if s}
      {#key s.ifaceId || ssidSel}
        <div class="page-enter">
          <WifiSsidFields bind:radios {sel} {ssidSel} {netInfo} {managedByGateway} />
          <WifiFrequency bind:radios {sel} />
          <WifiRadioAdvanced bind:radios {sel} {countries} {managedByGateway}>
            <WifiSsidAccess bind:radios {sel} {ssidSel} {managedByGateway} resetKey={revertTick} />
          </WifiRadioAdvanced>
        </div>
      {/key}
    {/if}

    {#if s || !$session.readOnly}
      <div class="form-actions wifi-foot">
        {#if s}
          <div class="wifi-foot-left">
            <button class="btn" type="button" onclick={onShareQr}>
              <Icon name="i-qr" size={14} />
              {tr('common.shareQr', 'Share QR')}
            </button>
            {#if !$session.readOnly && !managedByGateway}
              <button class="btn danger" type="button" onclick={() => onDelete(s.ifaceId)}>
                <Icon name="i-trash" size={14} />
                {tr('common.deleteSsid', 'Delete SSID')}
              </button>
            {/if}
          </div>
        {/if}
        {#if !$session.readOnly}
          <div class="wifi-foot-right">
            <button class="btn" type="button" onclick={onRevert} disabled={!dirty || busy}>
              {tr('wifiBandPanel.revert', 'Revert')}
            </button>
            <button class="btn primary" type="button" onclick={onApply} disabled={!dirty || busy || bandInvalid}>
              {busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}
            </button>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>
