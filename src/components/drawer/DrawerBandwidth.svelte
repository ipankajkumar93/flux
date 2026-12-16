<script lang="ts">
  // Per-device bandwidth limit (download / upload Mbps) with its on/off toggle.
  import type { BwDraft } from '../../lib/deviceDrawer';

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
</script>

<!-- Bandwidth limit -->
<div class="panel" style="box-shadow:none">
  <div class="panel-b" style="padding:14px;display:grid;gap:10px">
    <div class="dr-head">
      <span style="font-weight:600;font-size:14.5px">Bandwidth limit</span>
      <label class="toggle" aria-label="Enable bandwidth limit">
        <input type="checkbox" bind:checked={draft.enabled} disabled={busy || !canEdit} />
        <span class="track"></span><span class="knob"></span>
      </label>
    </div>
    <div class="hint" style={flowOffloading ? 'color:var(--warn)' : ''}>
      {flowOffloading
        ? 'Software Flow Offloading is active in Firewall and may bypass this limit.'
        : 'Software Flow Offloading may bypass this limit.'}
    </div>
    <div class="dr-grid2" class:dr-disabled={!draft.enabled} aria-disabled={!draft.enabled}>
      <div>
        <label class="hint" for="dr-bw-down" style="display:block;margin-bottom:5px">Download (Mbps)</label>
        <input
          id="dr-bw-down"
          type="number"
          min="0.1"
          step="0.5"
          class="mono"
          bind:value={draft.down}
          placeholder="No limit"
          style="width:100%"
          disabled={busy || !canEdit || !draft.enabled}
        />
      </div>
      <div>
        <label class="hint" for="dr-bw-up" style="display:block;margin-bottom:5px">Upload (Mbps)</label>
        <input
          id="dr-bw-up"
          type="number"
          min="0.1"
          step="0.5"
          class="mono"
          bind:value={draft.up}
          placeholder="No limit"
          style="width:100%"
          disabled={busy || !canEdit || !draft.enabled}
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
          Remove
        </button>
      {/if}
      <button
        class="btn sm primary"
        style="min-width:auto;padding:0 16px"
        type="button"
        onclick={onSave}
        disabled={busy || !canEdit || !dirty}
      >
        Save
      </button>
    </div>
  </div>
</div>
