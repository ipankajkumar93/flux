<script lang="ts">
  export let intervalLabel: string;
  export let active = true;
  export let refreshing = false;
  export let prefix = 'Auto';
  export let updatedAt = 0;

  $: formattedTime = updatedAt
    ? new Date(updatedAt).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
  $: tip = active
    ? `${prefix}-refreshes every ${intervalLabel}${formattedTime ? ` · Last updated ${formattedTime}` : ''}`
    : 'Auto-refresh is paused';
</script>

<span
  class="ar-pill"
  class:active
  class:paused={!active}
  class:syncing={refreshing}
  title={tip}
  aria-label={tip}
>
  <i class="ar-dot" aria-hidden="true"></i>
  <span>{active ? `${prefix} · ${intervalLabel}` : `${prefix} · Off`}</span>
</span>
