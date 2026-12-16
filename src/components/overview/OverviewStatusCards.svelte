<script lang="ts">
  // Overview: Internet, Wi-Fi, Devices and Speed cards (each opens its screen).
  import Icon from '../Icon.svelte';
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

<button class="hcard" type="button" onclick={() => go('wan')}>
  <div class="hcard-top">
    <div class="hcard-id">
      <span class="hcard-ic {wan?.up ? 'tone-good' : 'tone-crit'}"><Icon name="i-wan" size={18} /></span>
      <span class="hcard-title">Internet</span>
    </div>
    <span class="statechip {wan?.up ? 'st-ok' : 'st-paused'}">{wan?.up ? 'Online' : 'Offline'}</span>
  </div>
  <div>
    <div class="hcard-hero">
      <span class="hero-main mono">
        {wan?.up ? (isPrivateIp(wan?.ipv4) ? (publicIp ?? wan?.ipv4) : (wan?.ipv4 ?? 'Connected')) : 'Disconnected'}
      </span>
      {#if wan?.proto}<small class="mono">{wan.proto}</small>{/if}
    </div>
    {#if wan?.up && isPrivateIp(wan?.ipv4) && publicIp && wan?.ipv4 && publicIp !== wan.ipv4}
      <div class="hcard-sub mono" style="margin-top:4px">WAN IP: {wan.ipv4}</div>
    {/if}
  </div>
  <div class="hcard-foot">
    <span class="hcard-sub mono">
      {wan?.gateway ? `GW ${wan.gateway}` : 'WAN link'}{wan?.uptimeSec
        ? ` · Up ${formatUptime(wan.uptimeSec)}`
        : ''}{outageCount > 0 ? ` · ${outageCount} outage${outageCount === 1 ? '' : 's'}` : ''}
    </span>
    <span class="hcard-chev" aria-hidden="true">›</span>
  </div>
</button>

<button class="hcard" type="button" onclick={() => go('wireless')}>
  <div class="hcard-top">
    <div class="hcard-id">
      <span class="hcard-ic tone-cyan"><Icon name="i-wifi" size={18} /></span>
      <span class="hcard-title">Wi-Fi</span>
    </div>
    <span class="statechip {activeRadios.length ? 'st-ok' : 'st-sched'}">
      {activeRadios.length}/{radios.length || 0} radios
    </span>
  </div>
  <div class="hcard-hero">
    <span class="hero-main">{primarySsid}</span>
    {#if extraSsidsCount > 0}<small>+{extraSsidsCount} more</small>{/if}
  </div>
  <div class="hcard-foot">
    <div class="hcard-chips">
      {#if activeRadios.length}
        {#each activeRadios as r (r.id)}<span class="bandchip {bandClass[r.band]}">{r.bandLabel}</span>{/each}
      {:else}
        <span class="hcard-sub">No active Wi-Fi radios</span>
      {/if}
    </div>
    <span class="hcard-chev" aria-hidden="true">›</span>
  </div>
</button>

<button class="hcard" type="button" onclick={() => go('devices')}>
  <div class="hcard-top">
    <div class="hcard-id">
      <span class="hcard-ic tone-indigo"><Icon name="i-clients" size={18} /></span>
      <span class="hcard-title">Devices</span>
    </div>
    <span class="statechip st-ok">{clients.length} online</span>
  </div>
  <div class="hcard-hero">
    <span class="hero-main">{clients.length}</span>
    <small>connected now</small>
  </div>
  <div class="hcard-foot">
    <div class="hcard-chips">
      <span class="bandchip b5">{wifiClientsCount} Wi-Fi</span>
      <span class="bandchip bwired">{wiredClientsCount} Wired</span>
      {#if restrictedDevices > 0}
        <span class="statechip st-sched">{restrictedDevices} managed</span>
      {/if}
    </div>
    <span class="hcard-chev" aria-hidden="true">›</span>
  </div>
</button>

<button class="hcard" type="button" onclick={() => go('speedlog')}>
  <div class="hcard-top">
    <div class="hcard-id">
      <span class="hcard-ic tone-teal"><Icon name="i-qos" size={18} /></span>
      <span class="hcard-title">Speed</span>
    </div>
    <span style="display:inline-flex;align-items:center;gap:6px">
      <AutoRefreshBadge intervalMs={WAN_SAMPLE_MS} prefix="Live" active={Boolean(wan?.device)} updatedAt={wanRateAt} />
      <span class="chip mono" style="margin:0">{wan?.device || 'wan'}</span>
    </span>
  </div>
  <WanSpeedGraph
    device={wan?.up ? wan?.device || '' : ''}
    bind:down={wanDownMbps}
    bind:up={wanUpMbps}
    bind:updatedAt={wanRateAt}
  />
  <div class="rate-row">
    <div class="rate down" title="Download">
      <span class="rate-ic" aria-hidden="true">↓</span>
      <span class="sr-only">Download</span>
      <span class="rate-v mono">{wanDownMbps != null ? wanDownMbps.toFixed(1) : '—'}</span>
      <span class="rate-u">Mbps</span>
    </div>
    <div class="rate up" title="Upload">
      <span class="rate-ic" aria-hidden="true">↑</span>
      <span class="sr-only">Upload</span>
      <span class="rate-v mono">{wanUpMbps != null ? wanUpMbps.toFixed(1) : '—'}</span>
      <span class="rate-u">Mbps</span>
    </div>
  </div>
  <div class="hcard-foot">
    {#if latestSpeedTest}
      <span
        class="lt"
        title="Last speed test: download {Math.round(latestSpeedTest.downMbps)} Mbps, upload {Math.round(
          latestSpeedTest.upMbps
        )} Mbps"
      >
        <span class="lt-tag">Last test</span>
        <span class="lt-v down mono">
          <span class="lt-ar" aria-hidden="true">↓</span><span class="sr-only">Download</span>{Math.round(
            latestSpeedTest.downMbps
          )}
        </span>
        <span class="lt-v up mono">
          <span class="lt-ar" aria-hidden="true">↑</span><span class="sr-only">Upload</span>{Math.round(
            latestSpeedTest.upMbps
          )}
        </span>
        <span class="lt-meta">
          Mbps{latestSpeedTest.pingMs > 0 ? ` · ${Math.round(latestSpeedTest.pingMs)} ms` : ''}{testAgo
            ? ` · ${testAgo}`
            : ''}
        </span>
      </span>
    {:else}
      <span class="hcard-sub">Live throughput · Speed &amp; Uptime log</span>
    {/if}
    <span class="hcard-chev" aria-hidden="true">›</span>
  </div>
</button>
