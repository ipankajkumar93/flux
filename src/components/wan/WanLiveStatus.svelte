<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Live WAN status (address, subnet, gateway, DNS, uptime), test and reconnect, and the ping result.
  import { formatUptime, type WanStatus } from '../../lib/net';
  import { session } from '../../lib/stores';
  import type { WanCfg } from '../../lib/wan';
  import { liveIpText, liveSubnetText, showPublicIpRow } from '../../lib/wanView';

  interface Props {
    cfg: WanCfg;
    live: WanStatus | null;
    publicIp: string | null;
    publicIpBusy: boolean;
    testing: boolean;
    busy: boolean;
    pingResult: string;
    pingOk: boolean | null;
    lookupPublicIp: () => void;
    onTest: () => void;
    onReconnect: () => void;
  }
  let {
    cfg,
    live,
    publicIp,
    publicIpBusy,
    testing,
    busy,
    pingResult,
    pingOk,
    lookupPublicIp,
    onTest,
    onReconnect
  }: Props = $props();
</script>

<div class="panel" style="max-width:720px;margin-bottom:16px">
  <div class="panel-h" style="flex-wrap:wrap">
    <h2>{cfg.wanDisabled ? tr('wanLiveStatus.internetViaLan', 'Internet via LAN') : tr('wanLiveStatus.liveWanStatus', 'Live WAN Status')}</h2>
    {#if cfg.iface && !cfg.wanDisabled}<span class="chip mono">{cfg.iface}</span>{/if}
    {#if live}
      <span class="statechip {live.up ? 'st-ok' : 'st-paused'}">{live.up ? tr('common.connected', 'Connected') : tr('common.disconnected', 'Disconnected')}</span>
    {/if}
    <div style="margin-left:auto;display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn sm" onclick={onTest} disabled={testing}>{testing ? tr('wanLiveStatus.testing', 'Testing…') : tr('wanLiveStatus.testInternet', 'Test internet')}</button>
      {#if !$session.readOnly}
        {#if !cfg.wanDisabled}<button class="btn sm" onclick={onReconnect} disabled={busy}>{tr('wanLiveStatus.reconnect', 'Reconnect')}</button>{/if}
      {/if}
    </div>
  </div>
  {#if live}
    <div class="panel-b">
      <div class="ro-box" style="width:100%">
        {#if showPublicIpRow(live, publicIp)}
          <div class="ro-row">
            <span class="ro-tag">{tr('wanLiveStatus.publicIp', 'Public IP')}</span>
            {#if publicIp}
              <span class="ro-val mono">{publicIp}</span>
            {:else}
              <span class="ro-val">
                <button
                  class="btn sm"
                  type="button"
                  onclick={lookupPublicIp}
                  disabled={publicIpBusy}
                  title={tr('wanLiveStatus.yourRouterIsBehindAnother', 'Your router is behind another router or carrier NAT. This asks api.ipify.org (an internet service) for your public address.')}
                >
                  {publicIpBusy ? tr('wanLiveStatus.lookingUp', 'Looking up…') : tr('wanLiveStatus.lookUp', 'Look up')}
                </button>
              </span>
            {/if}
          </div>
        {/if}
        <div class="ro-row">
          <span class="ro-tag">{tr('common.ipAddress', 'IP address')}</span>
          <span class="ro-val mono">{liveIpText(live)}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">{tr('common.subnet', 'Subnet')}</span>
          <span class="ro-val mono">{liveSubnetText(live)}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">{tr('common.gateway', 'Gateway')}</span>
          <span class="ro-val mono">{live.gateway ?? '—'}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">{tr('wanLiveStatus.activeDns', 'Active DNS')}</span>
          <span class="ro-val mono">{live.dns.join(', ') || '—'}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">{tr('common.uptime', 'Uptime')}</span>
          <span class="ro-val mono">{formatUptime(live.uptimeSec)}</span>
        </div>
      </div>
    </div>
  {/if}
</div>

{#if pingResult}
  <div class="panel" style="max-width:720px;margin-bottom:16px">
    <div class="panel-h">
      <h2>{tr('wanLiveStatus.connectivityTest', 'Connectivity test')}</h2>
      <span class="statechip {pingOk ? 'st-ok' : 'st-paused'}" style="margin-left:auto">
        {pingOk ? tr('wanLiveStatus.reachable', 'Reachable') : tr('wanLiveStatus.failed', 'Failed')}
      </span>
    </div>
    <div class="panel-b">
      <pre class="mono" style="margin:0;white-space:pre-wrap;font-size:12px">{pingResult}</pre>
    </div>
  </div>
{/if}
