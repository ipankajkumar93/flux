<script lang="ts">
  // Zone forwardings (who can reach what): remove one, or allow a new source → destination pair.
  import type { FwForward, FwZone } from '../../lib/firewall';
  import { session } from '../../lib/stores';

  interface Props {
    forwards: FwForward[];
    zones: FwZone[];
    src: string;
    dest: string;
    busy: boolean;
    onAdd: () => void;
    onDelete: (id: string) => void;
  }
  let { forwards, zones, src = $bindable(), dest = $bindable(), busy, onAdd, onDelete }: Props = $props();
</script>

<div class="panel" style="margin-bottom:18px">
  <div class="panel-h"><h2>Who can reach what (Zone Forwarding)</h2></div>
  <div class="panel-b">
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
      {#each forwards as f (f.id)}
        <span class="chip">
          {f.src} → {f.dest}
          {#if !$session.readOnly}<button class="chip-x" type="button" onclick={() => onDelete(f.id)}>✕</button>{/if}
        </span>
      {/each}
      {#if !forwards.length}<span class="hint">No zone forwardings configured.</span>{/if}
    </div>
    {#if !$session.readOnly && zones.length >= 2}
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <select aria-label="Forward from zone" bind:value={src}>
          {#each zones as z (z.id)}<option value={z.name}>{z.name}</option>{/each}
        </select>
        <span class="hint">→</span>
        <select aria-label="Forward to zone" bind:value={dest}>
          {#each zones as z (z.id)}<option value={z.name}>{z.name}</option>{/each}
        </select>
        <button class="btn sm" onclick={onAdd} disabled={busy}>+ Allow forwarding</button>
      </div>
    {/if}
  </div>
</div>

<style>
  .chip-x {
    background: none;
    border: 0;
    color: var(--muted);
    cursor: pointer;
    padding: 0 2px;
    font-size: 11px;
  }
</style>
