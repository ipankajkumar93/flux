<script lang="ts">
  // Join modal, Monitor with an address conflict: pick a free LAN address first.
  import Icon from '../Icon.svelte';
  import { pickNextFreeMeshIp } from '../../lib/meshCrypto';
  import { conflictText, type JoinPreview } from '../../lib/beaconsView';

  interface Props {
    joinPreview: JoinPreview | null;
    joining: boolean;
    monitorIp: string;
    monitorIpConflict: string;
  }

  let { joinPreview, joining, monitorIp = $bindable(), monitorIpConflict }: Props = $props();
</script>

<div class="caution" style="margin-bottom:12px">
  <Icon name="i-warn" size={18} />
  <span>
    This router’s IP (<span class="mono">{joinPreview?.current_ip}</span>) conflicts with the Gateway network ({conflictText(
      joinPreview?.ip_conflict || ''
    )}). Assign a conflict-free IP before connecting.
  </span>
</div>
<div class="form-row" style="grid-template-columns:1fr;gap:6px;padding:8px 0">
  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
    <label class="lbl" for="beacon-monitor-ip">Monitored AP LAN IP</label>
    {#if joinPreview}
      {@const jp = joinPreview}
      <button
        class="btn sm"
        type="button"
        onclick={() => {
          monitorIp = pickNextFreeMeshIp(jp.main_ip, jp.mask, jp.used_ips);
        }}
      >
        Auto-assign ({jp.suggested_ip})
      </button>
    {/if}
  </div>
  <input id="beacon-monitor-ip" type="text" class="mono" bind:value={monitorIp} disabled={joining} style="width:100%" />
  {#if monitorIpConflict !== 'ok'}
    <span class="hint" style="color:var(--crit)">{conflictText(monitorIpConflict)}</span>
  {/if}
</div>
