<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Device Inspector actions: pause / resume, block, Parental Controls page, kick from Wi-Fi, Wake-on-LAN.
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
    onOpenParental: () => void;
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
    onOpenParental,
    doKick,
    doWake
  }: Props = $props();
</script>

<div class="u-grid u-gap-8">
  <div class="u-flex u-gap-8">
    {#if paused}
      <button
        class="btn u-flex-1 u-min-w-0 u-p-0-10"
        type="button"
        onclick={onResume}
        disabled={busy || !canEdit}
      >
        <Icon name="i-play" size={14} /> {tr('drawerActions.resumeInternet', 'Resume Internet')}
      </button>
    {:else}
      <button
        class="btn primary u-flex-1 u-min-w-0 u-p-0-10"
        type="button"
        onclick={onPause}
        disabled={busy || !canEdit || $monitoredDhcpOff}
        title={$monitoredDhcpOff ? tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.') : undefined}
      >
        <Icon name="i-pause" size={14} /> {tr('drawerActions.pauseInternet', 'Pause Internet')}
      </button>
    {/if}
    <button
      class="btn {blocked ? '' : 'danger'} u-flex-1 u-min-w-0 u-p-0-10"
      type="button"
      onclick={onToggleBlock}
      disabled={busy || !canEdit || ($monitoredDhcpOff && !blocked)}
      title={$monitoredDhcpOff && !blocked ? tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.') : undefined}
    >
      <Icon name="i-shield" size={15} />
      {blocked ? tr('drawerActions.unblockInternet', 'Unblock Internet') : tr('drawerActions.blockInternet', 'Block Internet')}
    </button>
  </div>
  <button class="btn" type="button" onclick={onOpenParental}>
    <Icon name="i-kids" size={16} /> {tr('drawerActions.openParentalControlsPage', 'Open Parental Controls page')}
  </button>
  <div class="u-flex u-gap-8">
    {#if canKick}
      <button
        class="btn danger u-flex-1 u-min-w-0"
        type="button"
        onclick={doKick}
        disabled={busy}
        title={tr('common.disconnectFromWiFi', 'Disconnect from Wi-Fi')}
      >
        <Icon name="i-wifi" size={15} /> {tr('common.kick', 'Kick')}
      </button>
    {/if}
    <button
      class="btn wake u-flex-1 u-min-w-0"
      type="button"
      onclick={doWake}
      disabled={busy}
      title={tr('common.wakeOnLan', 'Wake-on-LAN')}
    >
      <Icon name="i-power" size={15} /> {tr('common.wake', 'Wake')}
    </button>
  </div>
</div>
