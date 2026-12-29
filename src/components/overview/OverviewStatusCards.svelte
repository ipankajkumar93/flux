<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Overview: Internet, Wi-Fi, Devices and Speed cards (each opens its screen).
  import Icon from '../Icon.svelte';
  import PrivateNumbers from '../PrivateNumbers.svelte';
  import AutoRefreshBadge from '../AutoRefreshBadge.svelte';
  import WanSpeedGraph, { WAN_SAMPLE_MS } from '../WanSpeedGraph.svelte';
  import { formatUptime, isPrivateIp, bandClass, type WanStatus } from '../../lib/net';
  import type { Client } from '../../lib/clients';
  import type { WifiRadio } from '../../lib/wireless';
  import type { SpeedTestResult } from '../../lib/monitor';
  import { speedTestAgo } from '../../lib/overview';
  import { go } from '../../lib/stores';

  interface Props {
    wan: WanStatus | null;
    publicIp: string | null;
    outageCount: number;
    radios: WifiRadio[];
    clients: Client[];
    restrictedDevices: number;
    latestSpeedTest: SpeedTestResult | null;
  }

  let { wan, publicIp, outageCount, radios, clients, restrictedDevices, latestSpeedTest }: Props = $props();

  let wanDownMbps: number | null = $state(null);
  let wanUpMbps: number | null = $state(null);
  let wanRateAt = $state(0);

  const activeRadios = $derived(radios.filter((r) => !r.disabled));
  const primarySsid = $derived(activeRadios[0]?.ssid || radios[0]?.ssid || 'Not configured');
  const extraSsidsCount = $derived(Math.max(0, new Set(activeRadios.map((r) => r.ssid).filter(Boolean)).size - 1));
  const wifiClientsCount = $derived(clients.filter((c) => c.band === '24' || c.band === '5' || c.band === '6').length);
  const wiredClientsCount = $derived(clients.filter((c) => c.band === 'wired').length);
  const testAgo = $derived(latestSpeedTest ? speedTestAgo(latestSpeedTest.ts) : '');
</script>

<button class="hcard" type="button" onclick={() => go('connection-vlan')}>
  <div class="hcard-top">
    <div class="hcard-id">
      <span class="hcard-ic {wan?.up ? 'tone-good' : 'tone-crit'}"><Icon name="i-wan" size={18} /></span>
      <span class="hcard-title">{tr('common.internet', 'Internet')}</span>
    </div>
    <span class="statechip {wan?.up ? 'st-ok' : 'st-paused'}">{wan?.up ? tr('common.online', 'Online') : tr('common.offline', 'Offline')}</span>
  </div>
  <div>
    <div class="hcard-hero">
      <span class="hero-main mono">
        {wan?.up ? (isPrivateIp(wan?.ipv4) ? (publicIp ?? wan?.ipv4) : (wan?.ipv4 ?? tr('common.connected', 'Connected'))) : tr('common.disconnected', 'Disconnected')}
      </span>
      {#if wan?.proto}<small class="mono">{wan.proto}</small>{/if}
    </div>
    {#if wan?.up && isPrivateIp(wan?.ipv4) && publicIp && wan?.ipv4 && publicIp !== wan.ipv4}
      <div class="hcard-sub mono u-mt-4">{tr('overviewStatusCards.wanIp', 'WAN IP: {ipv4}', { ipv4: wan.ipv4 })}</div>
    {/if}
  </div>
  <div class="hcard-foot">
    <span class="hcard-sub mono">
      <span>{wan?.gateway ? `GW ${wan.gateway}` : tr('overviewStatusCards.wanLink', 'WAN link')}</span>{#if wan?.uptimeSec}<PrivateNumbers
          text={` · Up ${formatUptime(wan.uptimeSec)}`}
        />{/if}{outageCount > 0 ? ` · ${outageCount} outage${outageCount === 1 ? '' : 's'}` : ''}
    </span>
    <span class="hcard-chev" aria-hidden="true">›</span>
  </div>
</button>

<button class="hcard" type="button" onclick={() => go('main-wi-fi')}>
  <div class="hcard-top">
    <div class="hcard-id">
      <span class="hcard-ic tone-cyan"><Icon name="i-wifi" size={18} /></span>
      <span class="hcard-title">{tr('common.wiFi', 'Wi-Fi')}</span>
    </div>
    <span class="statechip {activeRadios.length ? 'st-ok' : 'st-sched'}">
      {tr('overviewStatusCards.radios', '{count}/{v} radios', { count: activeRadios.length, v: radios.length || 0 })}
    </span>
  </div>
  <div class="hcard-hero">
    <span class="hero-main">{primarySsid}</span>
    {#if extraSsidsCount > 0}<small>{tr('overviewStatusCards.more', '+{extraSsidsCount} more', { extraSsidsCount })}</small>{/if}
  </div>
  <div class="hcard-foot">
    <div class="hcard-chips">
      {#if activeRadios.length}
        {#each activeRadios as r (r.id)}<span class="bandchip {bandClass[r.band]}">{r.bandLabel}</span>{/each}
      {:else}
        <span class="hcard-sub">{tr('overviewStatusCards.noActiveWiFiRadios', 'No active Wi-Fi radios')}</span>
      {/if}
    </div>
    <span class="hcard-chev" aria-hidden="true">›</span>
  </div>
</button>

<button class="hcard" type="button" onclick={() => go('devices')}>
  <div class="hcard-top">
    <div class="hcard-id">
      <span class="hcard-ic tone-indigo"><Icon name="i-devices" size={18} /></span>
      <span class="hcard-title">{tr('common.devices', 'Devices')}</span>
    </div>
    <span class="statechip st-ok"><PrivateNumbers text={tr('overviewStatusCards.online', '{count} online', { count: clients.length })} /></span>
  </div>
  <div class="hcard-hero">
    <span class="hero-main"><PrivateNumbers text={clients.length} /></span>
    <small>{tr('overviewStatusCards.connectedNow', 'connected now')}</small>
  </div>
  <div class="hcard-foot">
    <div class="hcard-chips">
      <span class="bandchip b5"><PrivateNumbers text={tr('overviewStatusCards.wiFi', '{wifiClientsCount} Wi-Fi', { wifiClientsCount })} /></span>
      <span class="bandchip bwired"><PrivateNumbers text={tr('overviewStatusCards.wired', '{wiredClientsCount} Wired', { wiredClientsCount })} /></span>
      {#if restrictedDevices > 0}
        <span class="statechip st-sched"><PrivateNumbers text={tr('overviewStatusCards.managed', '{restrictedDevices} managed', { restrictedDevices })} /></span>
      {/if}
    </div>
    <span class="hcard-chev" aria-hidden="true">›</span>
  </div>
</button>

<button class="hcard" type="button" onclick={() => go('speed-uptime')}>
  <div class="hcard-top">
    <div class="hcard-id">
      <span class="hcard-ic tone-teal"><Icon name="i-gauge" size={18} /></span>
      <span class="hcard-title">{tr('overviewStatusCards.speed', 'Speed')}</span>
    </div>
    <span class="u-inline-flex u-items-center u-gap-6">
      <AutoRefreshBadge intervalMs={WAN_SAMPLE_MS} prefix={tr('overviewStatusCards.live', 'Live')} active={Boolean(wan?.device)} updatedAt={wanRateAt} />
      <span class="chip mono u-m-0">{wan?.device || tr('common.wan', 'wan')}</span>
    </span>
  </div>
  <WanSpeedGraph
    device={wan?.up ? wan?.device || '' : ''}
    bind:down={wanDownMbps}
    bind:up={wanUpMbps}
    bind:updatedAt={wanRateAt}
  />
  <div class="rate-row">
    <div class="rate down" title={tr('common.download', 'Download')}>
      <span class="rate-ic" aria-hidden="true">↓</span>
      <span class="sr-only">{tr('common.download', 'Download')}</span>
      <span class="rate-v mono">{wanDownMbps != null ? wanDownMbps.toFixed(1) : '—'}</span>
      <span class="rate-u">{tr('common.mbps', 'Mbps')}</span>
    </div>
    <div class="rate up" title={tr('common.upload', 'Upload')}>
      <span class="rate-ic" aria-hidden="true">↑</span>
      <span class="sr-only">{tr('common.upload', 'Upload')}</span>
      <span class="rate-v mono">{wanUpMbps != null ? wanUpMbps.toFixed(1) : '—'}</span>
      <span class="rate-u">{tr('common.mbps', 'Mbps')}</span>
    </div>
  </div>
  <div class="hcard-foot">
    {#if latestSpeedTest}
      <span
        class="lt"
        title={tr('overviewStatusCards.lastSpeedTestDownloadMbps', 'Last speed test: download {v} Mbps, upload {v2} Mbps', { v: Math.round(latestSpeedTest.downMbps), v2: Math.round(
          latestSpeedTest.upMbps
        ) })}
      >
        <span class="lt-tag">{tr('overviewStatusCards.lastTest', 'Last test')}</span>
        <span class="lt-v down mono">
          <span class="lt-ar" aria-hidden="true">↓</span><span class="sr-only">{tr('common.download', 'Download')}</span>{Math.round(
            latestSpeedTest.downMbps
          )}
        </span>
        <span class="lt-v up mono">
          <span class="lt-ar" aria-hidden="true">↑</span><span class="sr-only">{tr('common.upload', 'Upload')}</span>{Math.round(
            latestSpeedTest.upMbps
          )}
        </span>
        <span class="lt-meta">
          {tr('overviewStatusCards.mbps', 'Mbps{v}{v2}', { v: latestSpeedTest.pingMs > 0 ? ` · ${Math.round(latestSpeedTest.pingMs)} ms` : '', v2: testAgo
            ? ` · ${testAgo}`
            : '' })}
        </span>
      </span>
    {:else}
      <span class="hcard-sub">{tr('overviewStatusCards.liveThroughputSpeedUptimeLog', 'Live throughput · Speed & Uptime log')}</span>
    {/if}
    <span class="hcard-chev" aria-hidden="true">›</span>
  </div>
</button>
