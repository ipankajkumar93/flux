<script lang="ts">
  // Wi-Fi Schedule tab inside Wi-Fi & Mesh (U-TD5B): per-SSID quiet hours.
  import { onMount } from 'svelte';
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { errorText } from '../lib/errors';
  import { loadWireless } from '../lib/wireless';
  import { scheduleNetworks } from '../lib/wifiSchedule';
  import WifiSchedulePanel from '../components/wireless/WifiSchedulePanel.svelte';
  import LuciMap from '../components/LuciMap.svelte';

  let networks = $state<{ ssid: string; network: string }[]>([]);
  let loading = $state(true);
  let error = $state('');

  async function load() {
    loading = true;
    error = '';
    try {
      const radios = await loadWireless();
      networks = scheduleNetworks(radios.flatMap((r) => r.ssids));
    } catch (e) {
      error = errorText(e, tr('wifisched.wirelessLoadFailed', 'Could not read the Wi-Fi networks.'));
    } finally {
      loading = false;
    }
  }
  onMount(load);
</script>

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>
      {tr(
        'wifisched.pageIntro',
        'Automatically turn Wi-Fi networks off during quiet hours (supports overnight schedules). Client links and mesh backhaul are never affected.'
      )}
    </p>
  </div>
</div>

{#if loading}
  <div class="panel wsp-col"><div class="panel-b"><div class="skel wsp-skel"></div></div></div>
{:else if error}
  <div class="panel wsp-col">
    <div class="panel-b">
      <p class="hint wsp-msg" role="alert">
        {error} <button class="link-btn" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>
      </p>
    </div>
  </div>
{:else if networks.length === 0}
  <div class="panel wsp-col">
    <div class="panel-b wsp-empty">
      <p class="hint wsp-msg">{tr('wifisched.noSsids', 'No Wi-Fi access-point networks found on this router.')}</p>
    </div>
  </div>
{:else}
  <WifiSchedulePanel {networks} />
{/if}

<LuciMap
  maxWidth="900px"
  rows={[
    {
      what: tr('wifisched.luciWhat', 'Per-SSID quiet-hours schedule'),
      luci: tr('wifisched.luciWhere', 'System → Scheduled Tasks (Flux cron)'),
      config: '/etc/config/flux (wifisched) · /etc/crontabs/root'
    }
  ]}
/>

<style>
  .wsp-col {
    max-width: 900px;
    width: 100%;
    margin-inline: auto;
  }
  .wsp-skel {
    height: 120px;
  }
  .wsp-empty {
    text-align: center;
    padding: 32px;
  }
  .wsp-msg {
    margin: 0;
  }
</style>
