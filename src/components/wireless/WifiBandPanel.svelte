<script lang="ts">
  // Wireless → one band: radio on/off, SSID sub-tabs, the selected SSID's settings, Revert / Apply.
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import WifiFrequency from './WifiFrequency.svelte';
  import WifiRadioAdvanced from './WifiRadioAdvanced.svelte';
  import WifiSsidAccess from './WifiSsidAccess.svelte';
  import WifiSsidFields from './WifiSsidFields.svelte';
  import { session } from '../../lib/stores';
  import type { NetworkRangeSummary } from '../../lib/net';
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
</script>

<div class="panel" style="max-width:820px">
  <div class="panel-h" style="flex-wrap:wrap">
    <div style="display:flex;align-items:center;gap:10px">
      <span class="hcard-ic tone-cyan" style="width:32px;height:32px;border-radius:9px" aria-hidden="true">
        <Icon name="i-wifi" size={17} />
      </span>
      <h2>{r.bandLabel} — Wireless Settings</h2>
    </div>
    <div style="display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap">
      <span class="statechip {r.disabled ? 'st-paused' : 'st-ok'}">
        {r.disabled ? 'Radio Off' : 'Radio On'}
      </span>
      <label class="toggle" aria-label="Enable {r.bandLabel} radio">
        <input
          type="checkbox"
          checked={!r.disabled}
          disabled={$session.readOnly}
          onchange={(e) => (r.disabled = !e.currentTarget.checked)}
        />
        <span class="track"></span><span class="knob"></span>
      </label>
      <Help text="Switches this Wi-Fi band on or off. Turning it off disconnects every device using it." />
    </div>
  </div>

  <div class="panel-b">
    <div class="ssid-subtabs-wrap">
      {#if r.ssids.length}
        <div class="seg" role="tablist" aria-label="Wi-Fi networks (SSIDs)" style="margin:0">
          {#each r.ssids as ss, si (si)}
            <button
              type="button"
              role="tab"
              aria-selected={si === ssidSel}
              class:active={si === ssidSel}
              onclick={() => onSelectSsid(si)}
            >
              {ss.ssid || `Network ${si + 1}`}
            </button>
          {/each}
        </div>
      {/if}
      {#if !$session.readOnly && !managedByGateway}
        <button class="btn sm" type="button" onclick={onAddSsid}>+ Add SSID</button>
      {/if}
    </div>

    {#if !r.ssids.length}
      <p class="hint" style="margin:6px 0 14px;text-align:center">
        No Wi-Fi networks (SSIDs) on this band. Click <strong>+ Add SSID</strong> above to create one.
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
              <Icon name="i-qr" size={14} /> Share QR
            </button>
            {#if !$session.readOnly && !managedByGateway}
              <button class="btn danger" type="button" onclick={() => onDelete(s.ifaceId)}> Delete SSID </button>
            {/if}
          </div>
        {/if}
        {#if !$session.readOnly}
          <div class="wifi-foot-right">
            <button class="btn" type="button" onclick={onRevert} disabled={!dirty || busy}>Revert</button>
            <button class="btn primary" type="button" onclick={onApply} disabled={!dirty || busy || bandInvalid}>
              {busy ? 'Applying…' : 'Apply'}
            </button>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>
