<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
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
      <div class="breadcrumb">{$pageMeta.crumb}</div>
      <h1>{$pageMeta.title}</h1>
      <p>{tr('mesh.blanketYourHomeInOne', 'Blanket your home in one Wi-Fi name, with devices roaming smoothly between routers.')}</p>
    </div>
  </div>
  <div class="panel" style="max-width:720px">
    <div class="panel-b">
      <p style="margin:0 0 6px"><b>{tr('mesh.meshPluginIsNotLoaded', 'Mesh plugin is not loaded.')}</b></p>
      <p class="hint" style="margin:0">
        {tr('common.install', 'Install')} <span class="mono">{tr('mesh.fluxMesh', 'flux-mesh')}</span> {tr('mesh.onYourRouterAndRefresh', 'on your router and refresh to configure multi-router Wi-Fi mesh.')}
      </p>
    </div>
  </div>
  <!-- With the plugin loaded, it renders its own "Where to verify in LuCI" (one section, not two). -->
  <LuciMap maxWidth="720px" rows={[
    { what: 'Fast roaming (802.11r/k) per Wi-Fi network', luci: 'Network → Wireless → [Radio] → [SSID] → Edit → WLAN roaming', config: '/etc/config/wireless' },
    { what: 'Band Steering & Roaming Assistant (usteer)', luci: 'Network → Usteer (luci-app-usteer)', config: '/etc/config/usteer' }
  ]} />
{/if}
