<script lang="ts">
  import { tr } from '../../lib/i18n';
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
  <div class="panel-h"><h2>{tr('fwForwarding.whoCanReachWhatZone', 'Who can reach what (Zone Forwarding)')}</h2></div>
  <div class="panel-b">
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
      {#each forwards as f (f.id)}
        <span class="chip">
          {f.src} → {f.dest}
          {#if !$session.readOnly}<button
              class="chip-x"
              type="button"
              aria-label={tr('fwForwarding.removeForwarding', 'Remove forwarding {src} → {dest}', { src: f.src, dest: f.dest })}
              onclick={() => onDelete(f.id)}>✕</button
            >{/if}
        </span>
      {/each}
      {#if !forwards.length}<span class="hint">{tr('fwForwarding.noZoneForwardingsConfigured', 'No zone forwardings configured.')}</span>{/if}
    </div>
    {#if !$session.readOnly && zones.length >= 2}
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <select aria-label={tr('fwForwarding.forwardFromZone', 'Forward from zone')} bind:value={src}>
          {#each zones as z (z.id)}<option value={z.name}>{z.name}</option>{/each}
        </select>
        <span class="hint">→</span>
        <select aria-label={tr('fwForwarding.forwardToZone', 'Forward to zone')} bind:value={dest}>
          {#each zones as z (z.id)}<option value={z.name}>{z.name}</option>{/each}
        </select>
        <button class="btn sm" onclick={onAdd} disabled={busy}>{tr('fwForwarding.allowForwarding', '+ Allow forwarding')}</button>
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
