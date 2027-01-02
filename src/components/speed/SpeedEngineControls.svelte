<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Speed test engine, test server (with quick picks) and the warnings that go with them.
  import type { MonitorConfig, MonitorSnapshot, SpeedBackend } from '../../lib/monitor';
  import { IPERF_HOSTS, NETPERF_HOSTS, autoEngineLabel, usesServer } from '../../lib/speedUptimeView';
  import { go, session } from '../../lib/stores';
  import Notice from '../Notice.svelte';

  interface Props {
    cfg: MonitorConfig;
    snap: MonitorSnapshot;
    engine: SpeedBackend;
    busy: boolean;
    dnsWarn: boolean;
  }
  let { cfg = $bindable(), snap, engine, busy, dnsWarn }: Props = $props();
  const hosts = $derived(engine === 'netperf' ? NETPERF_HOSTS : IPERF_HOSTS);
</script>

<div class="sp-controls">
  <div class="sp-ctl">
    <label class="hint" for="sp-engine">{tr('speedEngineControls.engine', 'Engine')}</label>
    <select id="sp-engine" bind:value={cfg.speedBackend} disabled={busy}>
      <option value="auto">{tr('speedEngineControls.auto', 'Auto ({v})', { v: autoEngineLabel(snap.tools) })}</option>
      {#if snap.tools.http}<option value="http">{tr('speedEngineControls.builtInHttpsCloudflare', 'Built-in HTTPS (Cloudflare)')}</option>{/if}
      {#if snap.tools.netperf}<option value="netperf">{tr('speedEngineControls.speedtestNetperf', 'speedtest-netperf')}</option>{/if}
      {#if snap.tools.iperf3}<option value="iperf3">{tr('speedEngineControls.iperf3', 'iperf3')}</option>{/if}
      {#if snap.tools.cli}<option value="cli">{tr('speedEngineControls.speedtestCli', 'speedtest CLI')}</option>{/if}
    </select>
  </div>
  {#if usesServer(engine)}
    <div class="sp-ctl u-flex-1-1-240">
      <label class="hint" for="sp-server">
        {tr('speedEngineControls.testServer2', 'Test server ({v})', { v: engine === 'netperf' ? 'blank = auto bufferbloat.net mirrors' : 'iperf3 host' })}
      </label>
      <input
        id="sp-server"
        type="text"
        class="mono"
        class:field-err={dnsWarn}
        bind:value={cfg.iperfServer}
        placeholder={engine === 'netperf'
          ? tr('speedEngineControls.netperfBufferbloatNetAuto', 'netperf.bufferbloat.net (auto)')
          : tr('speedEngineControls.eG1921681', 'e.g. 192.168.1.10 or ping.online.net:5201')}
        disabled={busy}
      />
    </div>
  {:else}
    <div class="sp-ctl u-flex-1-1-240">
      <span class="hint">{tr('speedEngineControls.testServer', 'Test server')}</span>
      <div
        class="mono u-p-9-12 u-border-1-solid-line-soft u-radius-10 u-bg-panel-2 u-fs-13-5 u-c-ink-dim"
      >
        {tr('speedEngineControls.speedCloudflareComBuiltIn', 'speed.cloudflare.com (built-in HTTPS)')}
      </div>
    </div>
  {/if}
</div>
{#if usesServer(engine)}
  <div class="sp-presets">
    <span class="hint">{tr('speedEngineControls.quickServers', 'Quick servers:')}</span>
    {#each hosts as host (host)}
      <button
        type="button"
        class="btn sm ghost u-min-w-auto u-h-28 u-p-0-10 u-fs-12"
        onclick={() => {
          cfg.iperfServer = host;
        }}
      >
        {host}
      </button>
    {/each}
    {#if cfg.iperfServer}
      <button
        type="button"
        class="btn sm ghost u-min-w-auto u-h-28 u-p-0-10 u-fs-12"
        onclick={() => {
          cfg.iperfServer = '';
        }}
      >
        {tr('common.clear', 'Clear')}
      </button>
    {/if}
  </div>
{/if}
{#if dnsWarn}
  <p class="hint u-c-crit-text u-m-6-0-12">
    <b>{cfg.iperfServer.trim()}</b> {tr('speedEngineControls.isADnsPingIp', 'is a DNS/ping IP and does not run an iperf3/netperf speed server. Clear it or switch Engine to')} <b>{tr('speedEngineControls.builtInHttpsCloudflare', 'Built-in HTTPS (Cloudflare)')}</b>.
  </p>
{/if}
{#if engine === 'http' && snap.tools.http && snap.tools.curl === false}
  <Notice class="u-m-6-0-12">
    <b>{tr('speedEngineControls.downloadOnlyMode', 'Download-only mode:')}</b> {tr('speedEngineControls.builtIn', 'Built-in')} <span class="mono">{tr('speedEngineControls.uclientFetch', 'uclient-fetch')}</span> {tr('speedEngineControls.cannotUploadBinaryPayloadsTo', 'cannot upload binary payloads to Cloudflare. Install')} <span class="mono">{tr('speedEngineControls.curl', 'curl')}</span> {tr('speedEngineControls.forUploadSpeedTests', 'for upload speed tests.')}
    {#snippet action()}
      {#if !$session.readOnly}<button class="btn sm" type="button" onclick={() => go('software')}>
        {tr('speedEngineControls.installCurl', 'Install curl ›')}
      </button>{/if}
    {/snippet}
  </Notice>
{/if}

<style>
  .sp-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 14px;
    margin-bottom: 10px;
    align-items: flex-end;
  }
  .sp-ctl {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1 1 190px;
    min-width: min(190px, 100%);
  }
  .sp-ctl select,
  .sp-ctl input {
    width: 100%;
  }
  .sp-presets {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin-bottom: 14px;
  }
</style>
