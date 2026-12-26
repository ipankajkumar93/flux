<script lang="ts">
  import { tr } from '../../lib/i18n';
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

<div class="caution u-mb-12">
  <Icon name="i-warn" size={18} />
  <span>
    {tr('beaconsMonitorIp.thisRouterSIp', 'This router’s IP (')}<span class="mono">{joinPreview?.current_ip}</span>{tr('beaconsMonitorIp.conflictsWithTheGatewayNetwork', ') conflicts with the Gateway network ({v}). Assign a conflict-free IP before connecting.', { v: conflictText(
      joinPreview?.ip_conflict || ''
    ) })}
  </span>
</div>
<div class="form-row u-cols-1fr u-gap-6 u-p-8-0">
  <div class="u-flex u-items-center u-justify-space-between u-gap-8">
    <label class="lbl" for="beacon-monitor-ip">{tr('beaconsMonitorIp.monitoredApLanIp', 'Monitored AP LAN IP')}</label>
    {#if joinPreview}
      {@const jp = joinPreview}
      <button
        class="btn sm"
        type="button"
        onclick={() => {
          monitorIp = pickNextFreeMeshIp(jp.main_ip, jp.mask, jp.used_ips);
        }}
      >
        {tr('beaconsMonitorIp.autoAssign', 'Auto-assign ({suggested_ip})', { suggested_ip: jp.suggested_ip })}
      </button>
    {/if}
  </div>
  <input id="beacon-monitor-ip" type="text" class="mono u-w-100p" bind:value={monitorIp} disabled={joining} />
  {#if monitorIpConflict !== 'ok'}
    <span class="hint u-c-crit-text">{conflictText(monitorIpConflict)}</span>
  {/if}
</div>
