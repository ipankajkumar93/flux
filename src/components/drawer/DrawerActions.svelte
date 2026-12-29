<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Device Inspector actions: pause / resume, block, kick from Wi-Fi, Wake-on-LAN. Shown right under the name.
  import Icon from '../Icon.svelte';
  import { monitoredDhcpOff } from '../../lib/meshMembership';

  interface Props {
    paused: boolean;
    blocked: boolean;
    canKick: boolean;
    busy: boolean;
    canEdit: boolean;
    onPause: () => void;
    onResume: () => void;
    onToggleBlock: () => void;
    doKick: () => void;
    doWake: () => void;
  }
  let {
    paused,
    blocked,
    canKick,
    busy,
    canEdit,
    onPause,
    onResume,
    onToggleBlock,
    doKick,
    doWake
  }: Props = $props();
</script>

<div class="acts">
    {#if paused}
      <button
        class="btn"
        type="button"
        onclick={onResume}
        disabled={busy || !canEdit}
      >
        <Icon name="i-play" size={14} /> {tr('drawerActions.resumeInternet', 'Resume Internet')}
      </button>
    {:else}
      <button
        class="btn primary"
        type="button"
        onclick={onPause}
        disabled={busy || !canEdit || $monitoredDhcpOff}
        title={$monitoredDhcpOff ? tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.') : undefined}
      >
        <Icon name="i-pause" size={14} /> {tr('drawerActions.pauseInternet', 'Pause Internet')}
      </button>
    {/if}
    <button
      class="btn {blocked ? '' : 'danger'}"
      type="button"
      onclick={onToggleBlock}
      disabled={busy || !canEdit || ($monitoredDhcpOff && !blocked)}
      title={$monitoredDhcpOff && !blocked ? tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.') : undefined}
    >
      <Icon name={blocked ? 'i-shield' : 'i-ban'} size={15} />
      {blocked ? tr('drawerActions.unblockInternet', 'Unblock Internet') : tr('drawerActions.blockInternet', 'Block Internet')}
    </button>
    {#if canKick}
      <button
        class="btn kick"
        type="button"
        onclick={doKick}
        disabled={busy}
        title={tr('common.disconnectFromWiFi', 'Disconnect from Wi-Fi')}
      >
        <Icon name="i-wifi-off" size={15} /> {tr('common.kick', 'Kick')}
      </button>
    {/if}
    <button
      class="btn wake"
      type="button"
      onclick={doWake}
      disabled={busy}
      title={tr('common.wakeOnLan', 'Wake-on-LAN')}
    >
      <Icon name="i-power" size={15} /> {tr('common.wake', 'Wake')}
    </button>
</div>

<style>
  .acts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  /* "Block Internet" fits half of a 320 px phone. */
  .acts .btn {
    min-width: 0;
    padding-inline: 4px;
  }
  /* No Kick on a wired device: Wake takes the whole row. */
  .acts .btn:last-child:nth-child(odd) {
    grid-column: 1 / -1;
  }
</style>
