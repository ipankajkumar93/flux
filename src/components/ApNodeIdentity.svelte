<script lang="ts">
  // Router / access-point identity cell matching BeaconsList (icon tile + name + mono IP).
  import Icon from './Icon.svelte';

  interface Props {
    name: string;
    ip?: string | undefined;
    icon?: string;
  }
  let { name, ip = '', icon = 'd-router' }: Props = $props();
</script>

<div class="cname u-min-w-0">
  <span class="mi" aria-hidden="true"><Icon name={icon} size={17} /></span>
  <span class="ap-id-text">
    <b>{name}</b>
    {#if ip}<small class="mono">{ip}</small>{/if}
  </span>
</div>
