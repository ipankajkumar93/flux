<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Speed test engine, test server (with quick picks) and the warnings that go with them.
  import type { MonitorConfig, MonitorSnapshot, SpeedBackend } from '../../lib/monitor';
  import { IPERF_HOSTS, NETPERF_HOSTS, autoEngineLabel, usesServer } from '../../lib/speedUptimeView';
  import { go, session } from '../../lib/stores';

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
  <label class="sp-ctl">
    <span class="hint">{tr('speedEngineControls.engine', 'Engine')}</span>
    <select bind:value={cfg.speedBackend} disabled={busy}>
      <option value="auto">{tr('speedEngineControls.auto', 'Auto ({v})', { v: autoEngineLabel(snap.tools) })}</option>
      {#if snap.tools.http}<option value="http">{tr('speedEngineControls.builtInHttpsCloudflare', 'Built-in HTTPS (Cloudflare)')}</option>{/if}
      {#if snap.tools.netperf}<option value="netperf">{tr('speedEngineControls.speedtestNetperf', 'speedtest-netperf')}</option>{/if}
      {#if snap.tools.iperf3}<option value="iperf3">{tr('speedEngineControls.iperf3', 'iperf3')}</option>{/if}
      {#if snap.tools.cli}<option value="cli">{tr('speedEngineControls.speedtestCli', 'speedtest CLI')}</option>{/if}
    </select>
  </label>
  {#if usesServer(engine)}
    <label class="sp-ctl" style="flex:1 1 240px">
      <span class="hint">
        {tr('speedEngineControls.testServer2', 'Test server ({v})', { v: engine === 'netperf' ? 'blank = auto bufferbloat.net mirrors' : 'iperf3 host' })}
      </span>
      <input
        type="text"
        class="mono"
        class:field-err={dnsWarn}
        bind:value={cfg.iperfServer}
        placeholder={engine === 'netperf'
          ? tr('speedEngineControls.netperfBufferbloatNetAuto', 'netperf.bufferbloat.net (auto)')
          : tr('speedEngineControls.eG1921681', 'e.g. 192.168.1.10 or ping.online.net:5201')}
        disabled={busy}
      />
    </label>
  {:else}
    <div class="sp-ctl" style="flex:1 1 240px">
      <span class="hint">{tr('speedEngineControls.testServer', 'Test server')}</span>
      <div
        class="mono"
        style="padding:9px 12px;border:1px solid var(--line-soft);border-radius:10px;background:var(--panel-2);font-size:13.5px;color:var(--ink-dim)"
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
        class="btn sm ghost"
        style="min-width:auto;height:28px;padding:0 10px;font-size:12px"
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
        class="btn sm ghost"
        style="min-width:auto;height:28px;padding:0 10px;font-size:12px"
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
  <p class="hint" style="color:var(--crit-text);margin:6px 0 12px">
    <b>{cfg.iperfServer.trim()}</b> {tr('speedEngineControls.isADnsPingIp', 'is a DNS/ping IP and does not run an iperf3/netperf speed server. Clear it or switch Engine to')} <b>{tr('speedEngineControls.builtInHttpsCloudflare', 'Built-in HTTPS (Cloudflare)')}</b>.
  </p>
{/if}
{#if engine === 'http' && snap.tools.http && snap.tools.curl === false}
  <div class="caution" style="margin:6px 0 12px;justify-content:space-between;flex-wrap:wrap;gap:10px">
    <span>
      <b>{tr('speedEngineControls.downloadOnlyMode', 'Download-only mode:')}</b> {tr('speedEngineControls.builtIn', 'Built-in')} <span class="mono">{tr('speedEngineControls.uclientFetch', 'uclient-fetch')}</span> {tr('speedEngineControls.cannotUploadBinaryPayloadsTo', 'cannot upload binary payloads to Cloudflare. Install')} <span class="mono">{tr('speedEngineControls.curl', 'curl')}</span> {tr('speedEngineControls.forUploadSpeedTests', 'for upload speed tests.')}
    </span>
    {#if !$session.readOnly}<button class="btn sm primary" type="button" onclick={() => go('software')}>
        {tr('speedEngineControls.installCurl', 'Install curl ›')}
      </button>{/if}
  </div>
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
