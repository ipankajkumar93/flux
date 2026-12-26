<script lang="ts">
  // Wi-Fi Schedule tab inside Wi-Fi & Mesh (U-TD5B): per-SSID quiet hours. On a Gateway it can also
  // edit a Monitored AP's own schedules (U-SCHED-AP); Adopted APs get copies of this router's.
  import { onMount } from 'svelte';
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { errorText } from '../lib/errors';
  import { toast } from '../lib/toast';
  import { defaultUbusClient } from '../lib/ubus';
  import { getBeaconClient } from '../lib/beaconSession';
  import { loadWireless } from '../lib/wireless';
  import { scheduleNetworks } from '../lib/wifiSchedule';
  import { apClockWarning, scheduleTargets, type MeshTarget } from '../lib/wifiScheduleMesh';
  import WifiSchedulePanel from '../components/wireless/WifiSchedulePanel.svelte';
  import LuciMap from '../components/LuciMap.svelte';

  let networks = $state<{ ssid: string; network: string }[]>([]);
  let loading = $state(true);
  let error = $state('');
  let targets = $state<MeshTarget[]>([]);
  /** '' = this router, else a Monitored AP's IP. */
  let target = $state('');
  let clockWarn = $state('');

  const monitored = $derived(targets.filter((t) => t.kind === 'mon'));
  const adopted = $derived(targets.filter((t) => t.kind === 'adopt'));
  const client = $derived(target ? getBeaconClient(target) : defaultUbusClient);

  async function load() {
    loading = true;
    error = '';
    clockWarn = '';
    try {
      const c = client;
      const radios = await loadWireless(c);
      networks = scheduleNetworks(radios.flatMap((r) => r.ssids));
      if (target) clockWarn = await apClockWarning(c);
    } catch (e) {
      error = errorText(e, tr('wifisched.wirelessLoadFailed', 'Could not read the Wi-Fi networks.'));
    } finally {
      loading = false;
    }
  }
  onMount(async () => {
    try {
      targets = await scheduleTargets();
    } catch {
      toast(tr('mesh.apListFailed', 'Could not read the list of access points. Reload the page.'), 'error');
    }
    await load();
  });

  function pick(ip: string) {
    target = ip;
    void load();
  }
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

{#if monitored.length > 0}
  <div class="panel wsp-col wsp-gap">
    <div class="panel-b wsp-target">
      <label class="lbl" for="wsp-router">{tr('wifisched.router', 'Router')}</label>
      <select id="wsp-router" value={target} onchange={(e) => pick((e.currentTarget as HTMLSelectElement).value)}>
        <option value="">{tr('wifisched.thisRouter', 'This router')}</option>
        {#each monitored as m (m.ip)}
          <option value={m.ip} disabled={!m.signedIn}>
            {m.signedIn
              ? tr('wifisched.monitoredAp', '{name} (Monitored AP)', { name: m.name })
              : tr('wifisched.monitoredApSignIn', '{name} (Monitored AP, sign in on the Beacons page first)', {
                  name: m.name
                })}
          </option>
        {/each}
      </select>
      <p class="hint wsp-msg">
        {tr(
          'wifisched.routerHint',
          'Monitored access points keep their own schedules. Adopted access points follow this router’s.'
        )}
      </p>
    </div>
  </div>
{/if}

{#if clockWarn && !loading}
  <div class="panel wsp-col wsp-gap">
    <div class="panel-b"><p class="wsp-warn" role="status">{clockWarn}</p></div>
  </div>
{/if}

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
  {#key target}
    <WifiSchedulePanel {networks} {client} onAp={target !== ''} adopted={target ? [] : adopted} />
  {/key}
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
  .wsp-gap {
    margin-bottom: 14px;
  }
  .wsp-target {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 14px;
  }
  .wsp-target .lbl {
    font-weight: 600;
  }
  .wsp-target select {
    flex: 1 1 240px;
    max-width: 420px;
  }
  .wsp-target .hint {
    flex-basis: 100%;
  }
  .wsp-warn {
    margin: 0;
    color: var(--warn-text);
  }
</style>
