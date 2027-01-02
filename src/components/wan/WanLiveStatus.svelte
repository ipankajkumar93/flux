<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Live WAN status (address, subnet, gateway, DNS, uptime), test and reconnect, and the ping result.
  import { formatUptime, type WanStatus } from '../../lib/net';
  import { session } from '../../lib/stores';
  import type { WanCfg } from '../../lib/wan';
  import { subnetParts } from '../../lib/validate';
  import { liveIpText, PROTO_LABEL, showPublicIpRow } from '../../lib/wanView';
  import Facts from '../Facts.svelte';
  import Notice from '../Notice.svelte';
  import PrivateNumbers from '../PrivateNumbers.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    cfg: WanCfg;
    live: WanStatus | null;
    publicIp: string | null;
    publicIpBusy: boolean;
    testing: boolean;
    busy: boolean;
    pingResult: string;
    pingOk: boolean | null;
    pppoeError?: string;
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
    pppoeError = '',
    lookupPublicIp,
    onTest,
    onReconnect
  }: Props = $props();

  const subnet = $derived(subnetParts(live?.ipv4, live?.ipv4Mask));
</script>

<div class="panel detail u-max-w-720 u-mb-16">
  <div class="panel-h u-flex-wrap">
    <h2>{cfg.wanDisabled ? tr('wanLiveStatus.internetViaLan', 'Internet via LAN') : tr('wanLiveStatus.liveWanStatus', 'Live WAN Status')}</h2>
    {#if cfg.iface && !cfg.wanDisabled}<span class="chip mono">{cfg.iface}</span>{/if}
    {#if live}
      <span class="statechip {live.up ? 'st-ok' : 'st-paused'}">{live.up ? tr('common.connected', 'Connected') : tr('common.disconnected', 'Disconnected')}</span>
    {/if}
    <div class="u-ml-auto u-flex u-gap-8 u-flex-wrap">
      <button class="btn sm" onclick={onTest} disabled={testing}>{testing ? tr('wanLiveStatus.testing', 'Testing…') : tr('wanLiveStatus.testInternet', 'Test internet')}</button>
      {#if !$session.readOnly}
        {#if !cfg.wanDisabled}<button class="btn sm" onclick={onReconnect} disabled={busy}>{tr('wanLiveStatus.reconnect', 'Reconnect')}</button>{/if}
      {/if}
    </div>
  </div>
  {#if live}
    <div class="panel-b">
      {#if !cfg.wanDisabled}
        <div class="big">
          <div class="devicon"><Icon name="d-cloud" size={24} /></div>
          <div class="u-min-w-0">
            <b>{PROTO_LABEL[live.proto] ?? live.proto}</b>
            <div class="m">{tr('wanLiveStatus.connectionType', 'Connection type')}</div>
          </div>
        </div>
      {/if}
      {#if pppoeError}
        <Notice tone="warn" class="u-mb-12">{pppoeError}</Notice>
      {/if}
      <Facts pairs divided={!cfg.wanDisabled}>
        {#if showPublicIpRow(live, publicIp)}
          <dt>{tr('wanLiveStatus.publicIp', 'Public IP')}</dt>
          <dd>
            {#if publicIp}
              {publicIp}
            {:else}
              <button
                  class="btn sm fact-btn"
                  type="button"
                  onclick={lookupPublicIp}
                  disabled={publicIpBusy}
                  title={tr('wanLiveStatus.yourRouterIsBehindAnother', 'Your router is behind another router or carrier NAT. This asks api.ipify.org (an internet service) for your public address.')}
                >
                  {publicIpBusy ? tr('wanLiveStatus.lookingUp', 'Looking up…') : tr('wanLiveStatus.lookUp', 'Look up')}
                </button>
            {/if}
          </dd>
        {/if}
        <dt>{tr('common.ipAddress', 'IP address')}</dt>
        <dd>{liveIpText(live)}</dd>
        <dt>{tr('common.subnet', 'Subnet')}</dt>
        <dd>{subnet.net || '—'}{#if subnet.range}<small>{subnet.range}</small>{/if}</dd>
        <dt>{tr('common.gateway', 'Gateway')}</dt>
        <dd>{live.gateway ?? '—'}</dd>
        <dt>{tr('wanLiveStatus.activeDns', 'Active DNS')}</dt>
        <dd>{live.dns.join(', ') || '—'}</dd>
        <dt>{tr('common.uptime', 'Uptime')}</dt>
        <dd><PrivateNumbers text={formatUptime(live.uptimeSec)} /></dd>
      </Facts>
    </div>
  {/if}
</div>

{#if pingResult}
  <div class="panel u-max-w-720 u-mb-16">
    <div class="panel-h">
      <h2>{tr('wanLiveStatus.connectivityTest', 'Connectivity test')}</h2>
      <span class="statechip {pingOk ? 'st-ok' : 'st-paused'} u-ml-auto">
        {pingOk ? tr('wanLiveStatus.reachable', 'Reachable') : tr('wanLiveStatus.failed', 'Failed')}
      </span>
    </div>
    <div class="panel-b">
      <pre class="mono u-m-0 u-ws-pre-wrap u-fs-12">{pingResult}</pre>
    </div>
  </div>
{/if}
