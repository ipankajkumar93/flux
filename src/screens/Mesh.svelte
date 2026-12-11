<script lang="ts">
  import PluginHost from '../components/PluginHost.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { plugins } from '../lib/plugins';

  $: meshPlugin = $plugins.find((p) => p.id === 'mesh');
</script>

{#if meshPlugin}
  <PluginHost plugin={meshPlugin} />
{:else}
  <div class="page-head">
    <div>
      <div class="breadcrumb">Wi-Fi &amp; Mesh</div>
      <h1>Mesh Wi-Fi</h1>
      <p>Blanket your home in one Wi-Fi name, with devices roaming smoothly between routers.</p>
    </div>
  </div>
  <div class="panel" style="max-width:720px">
    <div class="panel-b">
      <p style="margin:0 0 6px"><b>Mesh plugin is not loaded.</b></p>
      <p class="hint" style="margin:0">
        Install <span class="mono">flux-mesh</span> on your router and refresh to configure multi-router Wi-Fi mesh.
      </p>
    </div>
  </div>
{/if}

<LuciMap maxWidth="720px" rows={[
  { what: 'Shared Mesh SSID, password & 802.11r/k/v fast-roaming flags', luci: 'Network → Wireless → [Radio] → [SSID] → Edit', config: '/etc/config/wireless' },
  { what: 'Steering daemon & discovery (usteer / uMDNS)', luci: 'System → Startup (usteer / umdns)', config: '/etc/config/usteer · /etc/config/flux' }
]} />
