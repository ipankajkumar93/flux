<script lang="ts">
  // Device Inspector actions: pause / resume, block, Parental Controls page, kick from Wi-Fi, Wake-on-LAN.
  import Icon from '../Icon.svelte';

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

<div style="display:grid;gap:8px">
  <div style="display:flex;gap:8px">
    {#if paused}
      <button
        class="btn"
        style="flex:1;min-width:0;padding:0 10px"
        type="button"
        onclick={onResume}
        disabled={busy || !canEdit}
      >
        <Icon name="i-play" size={14} /> Resume Internet
      </button>
    {:else}
      <button
        class="btn primary"
        style="flex:1;min-width:0;padding:0 10px"
        type="button"
        onclick={onPause}
        disabled={busy || !canEdit}
      >
        <Icon name="i-pause" size={14} /> Pause Internet
      </button>
    {/if}
    <button
      class="btn {blocked ? '' : 'danger'}"
      style="flex:1;min-width:0;padding:0 10px"
      type="button"
      onclick={onToggleBlock}
      disabled={busy || !canEdit}
    >
      <Icon name="i-shield" size={15} />
      {blocked ? 'Unblock Internet' : 'Block Internet'}
    </button>
  </div>
  <button class="btn" type="button" onclick={onOpenParental}>
    <Icon name="i-kids" size={16} /> Open Parental Controls page
  </button>
  <div style="display:flex;gap:8px">
    {#if canKick}
      <button
        class="btn danger"
        style="flex:1;min-width:0"
        type="button"
        onclick={doKick}
        disabled={busy}
        title="Disconnect from Wi-Fi"
      >
        <Icon name="i-wifi" size={15} /> Kick
      </button>
    {/if}
    <button
      class="btn wake"
      style="flex:1;min-width:0"
      type="button"
      onclick={doWake}
      disabled={busy}
      title="Wake-on-LAN"
    >
      <Icon name="i-power" size={15} /> Wake
    </button>
  </div>
</div>
