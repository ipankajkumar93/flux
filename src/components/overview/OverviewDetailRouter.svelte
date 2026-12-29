<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Overview detail for this router: what it is, how it reaches the internet, how it is doing.
  import Icon from '../Icon.svelte';
  import PrivateNumbers from '../PrivateNumbers.svelte';
  import Facts from '../Facts.svelte';
  import { formatUptime, isPrivateIp, type BoardInfo, type SysInfo, type WanStatus } from '../../lib/net';
  import { ipWithMask } from '../../lib/overview';
  import { subnetParts } from '../../lib/validate';

  interface Props {
    board: BoardInfo | null;
    sys: SysInfo | null;
    wan: WanStatus | null;
    deviceCount: number;
    activeDns: string[];
    publicIp: string | null;
    /** Why no device has a known band, or ''. */
    wifiProblem: string;
  }
  let { board, sys, wan, deviceCount, activeDns, publicIp, wifiProblem }: Props = $props();

  const subnet = $derived(subnetParts(wan?.ipv4, wan?.ipv4Mask));
</script>

<div class="big">
  <div class="devicon"><Icon name="d-router" size={24} /></div>
  <div class="u-min-w-0">
    <b>{board?.model ?? tr('common.router', 'Router')}</b>
    <div class="m">{board?.hostname ?? tr('overviewDetail.openwrt', 'openwrt')}</div>
  </div>
</div>

<div class="wrap">
  <div class="groups">
    <Facts divided title={tr('common.internet', 'Internet')} icon="i-wan" tone="good">
      {#if wan?.up && isPrivateIp(wan?.ipv4) && publicIp && publicIp !== wan?.ipv4}
        <dt>{tr('overviewDetail.publicIp', 'Public IP')}</dt>
        <dd>{publicIp}</dd>
      {/if}
      <dt>{tr('overviewDetail.wanIp', 'WAN IP')}</dt>
      <dd>{ipWithMask(wan?.ipv4, wan?.ipv4Mask)}</dd>
      <dt>{tr('common.subnet', 'Subnet')}</dt>
      <dd>
        {subnet.net || '—'}{#if subnet.range}<small>{subnet.range}</small>{/if}
      </dd>
      <dt>{tr('common.gateway', 'Gateway')}</dt>
      <dd>{wan?.gateway ?? '—'}</dd>
      <dt>{tr('overviewDetail.activeDns', 'Active DNS')}</dt>
      <dd>{activeDns.join(', ') || '—'}</dd>
    </Facts>

    <Facts divided title={tr('overviewDetail.system', 'System')} icon="i-cpu" tone="slate">
      <dt>{tr('common.firmware', 'Firmware')}</dt>
      <dd>{board?.firmware ?? '—'}</dd>
      <dt>{tr('common.uptime', 'Uptime')}</dt>
      <dd><PrivateNumbers text={formatUptime(sys?.uptimeSec ?? 0)} /></dd>
      <dt>{tr('common.devices', 'Devices')}</dt>
      <dd><PrivateNumbers text={tr('overviewDetail.online', '{count} online', { count: deviceCount })} /></dd>
    </Facts>
  </div>
</div>
{#if wifiProblem}
  <div class="hint u-mt-10">
    {tr('overviewDetail.wiFiStatusUnavailable', 'Wi-Fi status unavailable: {diag}', { diag: wifiProblem })}
  </div>
{/if}

<style>
  /* Under the map (tablets) the card is wide: the two groups go side by side. */
  .wrap {
    container-type: inline-size;
  }
  @container (min-width: 560px) {
    .groups {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      column-gap: 32px;
    }
  }
</style>
