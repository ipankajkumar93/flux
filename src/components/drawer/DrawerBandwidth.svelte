<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Per-device bandwidth limit (download / upload Mbps) with its on/off toggle.
  import type { BwDraft } from '../../lib/deviceDrawer';
  import { monitoredDhcpOff } from '../../lib/meshMembership';

  interface Props {
    draft: BwDraft;
    busy: boolean;
    canEdit: boolean;
    hasRule: boolean;
    dirty: boolean;
    flowOffloading: boolean;
    onSave: () => void;
    onRemove: () => void;
  }
  let { draft = $bindable(), busy, canEdit, hasRule, dirty, flowOffloading, onSave, onRemove }: Props = $props();
  // HW-57: on a Monitored AP with DHCP off a limit can only be turned off (and saved) or removed.
  const locked = $derived($monitoredDhcpOff);
</script>

<!-- Bandwidth limit -->
<div class="panel" style="box-shadow:none">
  <div class="panel-b" style="padding:14px;display:grid;gap:10px">
    <div class="dr-head">
      <span style="font-weight:600;font-size:14.5px">{tr('common.bandwidthLimit', 'Bandwidth limit')}</span>
      <label class="toggle">
        <input aria-label={tr('drawerBandwidth.enableBandwidthLimit', 'Enable bandwidth limit')} type="checkbox" bind:checked={draft.enabled} disabled={busy || !canEdit || (locked && !draft.enabled)} />
        <span class="track"></span><span class="knob"></span>
      </label>
    </div>
    <div class="hint" style={flowOffloading ? 'color:var(--warn-text)' : ''}>
      {flowOffloading
        ? tr('drawerBandwidth.softwareFlowOffloadingIsActive', 'Software Flow Offloading is active in Firewall and may bypass this limit.')
        : tr('drawerBandwidth.softwareFlowOffloadingMayBypass', 'Software Flow Offloading may bypass this limit.')}
    </div>
    <div class="dr-grid2" class:dr-disabled={!draft.enabled} aria-disabled={!draft.enabled}>
      <div>
        <label class="hint" for="dr-bw-down" style="display:block;margin-bottom:5px">{tr('common.downloadMbps', 'Download (Mbps)')}</label>
        <input
          id="dr-bw-down"
          type="number"
          min="0.1"
          step="0.5"
          class="mono"
          bind:value={draft.down}
          placeholder={tr('drawerBandwidth.noLimit', 'No limit')}
          style="width:100%"
          disabled={busy || !canEdit || !draft.enabled || locked}
        />
      </div>
      <div>
        <label class="hint" for="dr-bw-up" style="display:block;margin-bottom:5px">{tr('common.uploadMbps', 'Upload (Mbps)')}</label>
        <input
          id="dr-bw-up"
          type="number"
          min="0.1"
          step="0.5"
          class="mono"
          bind:value={draft.up}
          placeholder={tr('drawerBandwidth.noLimit', 'No limit')}
          style="width:100%"
          disabled={busy || !canEdit || !draft.enabled || locked}
        />
      </div>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:2px">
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
  </div>
</div>
