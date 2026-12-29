<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Per-device bandwidth limit (download / upload Mbps) with its on/off toggle.
  import type { BwDraft } from '../../lib/deviceDrawer';
  import { monitoredDhcpOff } from '../../lib/meshMembership';
  import Icon from '../Icon.svelte';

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
<div class="panel u-shadow-none">
  <div class="panel-b u-p-14 u-grid u-gap-10">
    <div class="dr-head">
      <span class="u-fw-600 u-fs-14-5">{tr('common.bandwidthLimit', 'Bandwidth limit')}</span>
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
        <label class="hint u-block u-mb-5" for="dr-bw-down">{tr('common.downloadMbps', 'Download (Mbps)')}</label>
        <input
          id="dr-bw-down"
          type="number"
          min="0.1"
          step="0.5"
          class="mono u-w-100p"
          bind:value={draft.down}
          placeholder={tr('drawerBandwidth.noLimit', 'No limit')}
          disabled={busy || !canEdit || !draft.enabled || locked}
        />
      </div>
      <div>
        <label class="hint u-block u-mb-5" for="dr-bw-up">{tr('common.uploadMbps', 'Upload (Mbps)')}</label>
        <input
          id="dr-bw-up"
          type="number"
          min="0.1"
          step="0.5"
          class="mono u-w-100p"
          bind:value={draft.up}
          placeholder={tr('drawerBandwidth.noLimit', 'No limit')}
          disabled={busy || !canEdit || !draft.enabled || locked}
        />
      </div>
    </div>
    <div class="u-flex u-justify-flex-end u-gap-8 u-mt-2">
      {#if hasRule}
        <button
          class="btn sm u-min-w-auto u-p-0-14"
          type="button"
          onclick={onRemove}
          disabled={busy || !canEdit}
        >
          <Icon name="i-trash" size={14} />
          {tr('common.remove', 'Remove')}
        </button>
      {/if}
      <button
        class="btn sm primary u-min-w-auto u-p-0-16"
        type="button"
        onclick={onSave}
        disabled={busy || !canEdit || !dirty || (locked && draft.enabled)}
      >
        {tr('common.save', 'Save')}
      </button>
    </div>
  </div>
</div>
