<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Bandwidth limit for the selected device (download / upload Mbps).
  import type { BwDraft } from '../../lib/deviceDrawer';
  import { session } from '../../lib/stores';
  import { monitoredDhcpOff } from '../../lib/meshMembership';

  interface Props {
    draft: BwDraft;
    hasRule: boolean;
    flowOffloading: boolean;
    busy: boolean;
    canEdit: boolean;
    dirty: boolean;
    onSave: () => void;
    onRemove: () => void;
  }
  let { draft = $bindable(), hasRule, flowOffloading, busy, canEdit, dirty, onSave, onRemove }: Props = $props();
  // HW-57: on a Monitored AP with DHCP off a limit can only be turned off (and saved) or removed.
  const locked = $derived($monitoredDhcpOff);
  const off = $derived(!canEdit || busy || !draft.enabled || locked);
</script>

<div class="pc-bw">
  <div class="pc-bw-head">
    <div>
      <b>{tr('common.bandwidthLimit', 'Bandwidth limit')}</b>
      <div class="hint" style={flowOffloading ? 'color:var(--warn-text);margin-top:2px' : 'margin-top:2px'}>
        {flowOffloading
          ? tr('parentalBandwidth.softwareFlowOffloadingIsActive', 'Software Flow Offloading is active in Firewall and may bypass this limit.')
          : tr('parentalBandwidth.softwareFlowOffloadingMayBypass', 'Software Flow Offloading may bypass this limit.')}
      </div>
    </div>
    <label class="toggle">
      <input aria-label={tr('parentalBandwidth.enableBandwidthLimit', 'Enable bandwidth limit')} type="checkbox" bind:checked={draft.enabled} disabled={!canEdit || busy || (locked && !draft.enabled)} />
      <span class="track"></span><span class="knob"></span>
    </label>
  </div>

  <div class="pc-bw-grid" class:pc-disabled={!draft.enabled} aria-disabled={!draft.enabled}>
    <div>
      <label class="hint" for="pc-bw-down" style="display:block;margin-bottom:5px">{tr('common.downloadMbps', 'Download (Mbps)')}</label>
      <input
        id="pc-bw-down"
        type="number"
        min="0.1"
        step="0.5"
        class="mono"
        bind:value={draft.down}
        placeholder={tr('parentalBandwidth.noLimit', 'No limit')}
        style="width:100%"
        disabled={off}
      />
    </div>
    <div>
      <label class="hint" for="pc-bw-up" style="display:block;margin-bottom:5px">{tr('common.uploadMbps', 'Upload (Mbps)')}</label>
      <input
        id="pc-bw-up"
        type="number"
        min="0.1"
        step="0.5"
        class="mono"
        bind:value={draft.up}
        placeholder={tr('parentalBandwidth.noLimit', 'No limit')}
        style="width:100%"
        disabled={off}
      />
    </div>
  </div>
  <p class="hint pc-bw-note">
    {tr(
      'parentalBandwidth.ipv6Note',
      'The download limit applies to the device’s IPv4 traffic; IPv6 downloads are not limited. The upload limit covers both.'
    )}
  </p>

  {#if !$session.readOnly}
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
      {#if hasRule}
        <button
          class="btn sm"
          style="min-width:auto;padding:0 14px"
          type="button"
          onclick={onRemove}
          disabled={busy || !canEdit}
        >
          {tr('common.remove', 'Remove')}
        </button>
      {/if}
      <button
        class="btn sm primary"
        style="min-width:auto;padding:0 16px"
        type="button"
        onclick={onSave}
        disabled={busy || !canEdit || !dirty || (locked && draft.enabled)}
      >
        {tr('common.save', 'Save')}
      </button>
    </div>
  {/if}
</div>

<style>
  .pc-bw-note {
    margin: 10px 0 0;
  }
  .pc-bw {
    margin-top: 20px;
    padding-top: 18px;
    border-top: 1px solid var(--line-soft);
  }
  .pc-bw-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  @media (max-width: 520px) {
    .pc-bw-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
