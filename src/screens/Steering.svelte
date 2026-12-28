<script lang="ts">
  import LuciMap from '../components/LuciMap.svelte';
  import PacketSteering from '../components/traffic/PacketSteering.svelte';
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
</script>

<div class="page-head">
  <div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('steering.lead', 'How this router shares network work between its CPU cores.')}</p>
  </div>
</div>

<PacketSteering />

<LuciMap
  maxWidth="720px"
  rows={[
    {
      what: 'Packet Steering',
      luci: 'Network → Interfaces → Global network options',
      config: '/etc/config/network'
    }
  ]}
/>
