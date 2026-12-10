<script lang="ts">
  // Neutral empty state for Wi-Fi screens on a router that has no Wi-Fi radios
  // (wired-only hardware or a build without a wireless driver). Not an error.
  import Icon from './Icon.svelte';
  import { go } from '../lib/stores';
  export let what = 'Wi-Fi settings';
</script>

<div class="panel">
  <div class="panel-b nowifi">
    <Icon name="i-wifi" size={22} />
    <p class="nowifi-title">This router has no Wi-Fi radios</p>
    <p class="nowifi-text">
      {what} appear here once the router has Wi-Fi hardware with a wireless driver installed.
      Wired networks, segments and every other feature work as usual.
    </p>
    <button class="btn" on:click={() => go('lan')}>Open LAN settings</button>
  </div>
</div>

<style>
  .nowifi { text-align: center; padding: 36px 24px; display: flex; flex-direction: column; align-items: center; gap: 8px; color: var(--muted); }
  .nowifi-title { margin: 4px 0 0; color: var(--ink); font-weight: 500; font-size: 14px; }
  .nowifi-text { margin: 0 0 8px; max-width: 46ch; font-size: 13px; line-height: 1.5; }
</style>
