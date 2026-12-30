<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wireless band: Mode, Channel and Width (LuCI's operating frequency row).
  import Help from '../Help.svelte';
  import { session } from '../../lib/stores';
  import {
    channelOptionLabel,
    channelOptions,
    liveChannelNote,
    liveWidthNote,
    supportedWifiModes,
    switchWifiMode,
    widthOptionsForMode,
    wifiModeFromHtmode,
    type WifiMode,
    type WifiRadio
  } from '../../lib/wireless';

  interface Props {
    radios: WifiRadio[];
    sel: number;
  }

  let { radios = $bindable(), sel }: Props = $props();

  // Rendered only while radios[sel] exists (the band panel is inside {:else if r}).
  const r = $derived(radios[sel]!);
  const selectedMode = $derived(wifiModeFromHtmode(r.htmode));
  const modeChoices = $derived(supportedWifiModes(r.supportedHwmodes, r.supportedHtmodes, r.band, r.htmode));
  const widthChoices = $derived(widthOptionsForMode(selectedMode, r.band, r.supportedHtmodes, r.htmode));
  // Compared with the saved setting only: while the user edits Width the note would be about the old value.
  const liveNote = $derived(liveWidthNote({ band: r.band, htmode: r.savedHtmode ?? r.htmode, activeHtmode: r.activeHtmode }));

  const channelNote = $derived(liveChannelNote(r));

  function onModeChange(nextMode: WifiMode) {
    r.htmode = switchWifiMode(r.htmode, nextMode, r.band, r.supportedHtmodes);
  }
</script>

<div class="form-row">
  <div class="lbl">
    {tr('wifiFrequency.operatingFrequency', 'Operating frequency')}<Help
      text={tr(
        'wifiFrequency.modeChannelFrequencyAndChannel',
        'Mode, channel (frequency), and channel width matching LuCI. Auto picks the clearest legal channel for your region.'
      )}
    />
  </div>
  <div class="ctl freq-ctl">
    <label class="freq-field">
      <span class="hint">{tr('common.mode', 'Mode')}</span>
      <select
        value={selectedMode}
        onchange={(e) => onModeChange(e.currentTarget.value as WifiMode)}
        disabled={$session.readOnly}
      >
        {#each modeChoices as m (m)}<option value={m}>{m}</option>{/each}
      </select>
    </label>
    <label class="freq-field">
      <span class="hint">{tr('common.channel', 'Channel')}</span>
      <select bind:value={r.channel} disabled={$session.readOnly}>
        {#each channelOptions(r.band, r.channel, r.legalChannels) as c, i (i)}<option value={c.channel}>
            {channelOptionLabel(c)}
          </option>{/each}
      </select>
    </label>
    <label class="freq-field">
      <span class="hint">{tr('common.width', 'Width')}</span>
      <select bind:value={r.htmode} disabled={$session.readOnly}>
        {#each widthChoices as w (w.value)}<option value={w.value}>{w.label}</option>{/each}
      </select>
    </label>
    {#if channelNote}<p class="hint live-width" role="status">{channelNote}</p>{/if}
    {#if liveNote}<p class="hint live-width" role="status">{liveNote}</p>{/if}
  </div>
</div>

<style>
  .freq-ctl {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    align-items: flex-end;
  }
  .freq-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .freq-field .hint {
    font-size: 12px;
  }
  .live-width {
    flex-basis: 100%;
    margin: 0;
    color: var(--warn-text, var(--muted));
  }
</style>
