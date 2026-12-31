<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Overview: detail of what the topology selected (this router, Internet, a device or a node).
  import Icon from '../Icon.svelte';
  import PrivateNumbers from '../PrivateNumbers.svelte';
  import OverviewDetailBeacon from './OverviewDetailBeacon.svelte';
  import OverviewDetailRouter from './OverviewDetailRouter.svelte';
  import Facts from '../Facts.svelte';
  import {
    bandClass,
    bandName,
    formatUptime,
    getPublicIp,
    isCgnatIp,
    isPrivateIp,
    type BoardInfo,
    type SysInfo,
    type WanStatus
  } from '../../lib/net';
  import type { Client } from '../../lib/clients';
  import type { FleetBeaconNode } from '../../lib/fleet';
  import type { LimitMaps } from '../../lib/fleetControls';
  import { detailTitle, deviceBadges, ipWithMask, signalBars, type ApInfo } from '../../lib/overview';
  import { subnetParts } from '../../lib/validate';
  import { go, inspectedDeviceMac } from '../../lib/stores';

  interface Props {
    selected: string;
    board: BoardInfo | null;
    sys: SysInfo | null;
    wan: WanStatus | null;
    clients: Client[];
    fleetBeacons: FleetBeaconNode[];
    limits: LimitMaps;
    activeDns: string[];
    diag: string;
    gatewayApLabel: string;
    apInfoFor: (mac: string) => ApInfo | null;
    publicIp: string | null;
  }

  let {
    selected,
    board,
    sys,
    wan,
    clients,
    fleetBeacons,
    limits,
    activeDns,
    diag,
    gatewayApLabel,
    apInfoFor,
    publicIp = $bindable()
  }: Props = $props();

  let publicIpBusy = $state(false);
  // Asks a third-party service, so only on an explicit click (never automatically).
  async function lookupPublicIp() {
    publicIpBusy = true;
    try {
      publicIp = await getPublicIp();
    } finally {
      publicIpBusy = false;
    }
  }

  const selClient = $derived(clients.find((c) => c.id === selected) || null);
  const selBeacon = $derived(
    selected.startsWith('beacon:') ? fleetBeacons.find((b) => b.ip === selected.slice(7)) || null : null
  );
  const subnet = $derived(subnetParts(wan?.ipv4, wan?.ipv4Mask));
  const title = $derived(detailTitle(selected, selBeacon ? selBeacon.name : null));
</script>

<div class="panel detail">
  <div class="panel-h">
    <h2>{title}</h2>
    {#if selected === 'router' || selected === 'internet'}
      <span class="statechip {wan?.up ? 'st-ok' : 'st-paused'} u-ml-auto">
        {wan?.up ? tr('common.connected', 'Connected') : tr('common.disconnected', 'Disconnected')}
      </span>
    {:else if selBeacon}
      <span class="statechip {selBeacon.mode === 'monitor' ? 'st-sched' : 'st-ok'} u-ml-auto">
        {selBeacon.mode === 'monitor' ? tr('common.monitoredAp', 'Monitored AP') : tr('common.adoptedAp', 'Adopted AP')}
      </span>
    {:else if selClient}
      <span class="statechip st-ok u-ml-auto">{tr('common.online', 'Online')}</span>
    {/if}
  </div>
  <div class="panel-b">
    {#if selected === 'router'}
      <OverviewDetailRouter
        {board}
        {sys}
        {wan}
        deviceCount={clients.length}
        {activeDns}
        {publicIp}
        wifiProblem={clients.length && clients.every((c) => c.band === '?') ? diag : ''}
      />
    {:else if selected === 'internet'}
      <div class="big">
        <div class="devicon"><Icon name="d-cloud" size={24} /></div>
        <div>
          <b>{tr('overviewDetail.wan', 'WAN · {v}', { v: wan?.up ? 'Connected' : 'Offline' })}</b>
          <div class="m">{wan?.proto || tr('common.wan', 'wan')}</div>
        </div>
      </div>
      <Facts divided>
        {#if isPrivateIp(wan?.ipv4)}
          <dt>{tr('overviewDetail.publicIp', 'Public IP')}</dt>
          <dd>
            {#if publicIp}
              {publicIp}
            {:else}
              <button
                  class="btn sm fact-btn"
                  type="button"
                  onclick={lookupPublicIp}
                  disabled={publicIpBusy}
                  title={tr('overviewDetail.yourRouterIsBehindAnother', 'Your router is behind another router or carrier NAT. This asks api.ipify.org (an internet service) for your public address.')}
                >
                  {publicIpBusy ? tr('overviewDetail.lookingUp', 'Looking up…') : tr('overviewDetail.lookUp', 'Look up')}
                </button>
            {/if}
          </dd>
          <dt>{tr('overviewDetail.wanIp', 'WAN IP')}</dt>
        {:else}
          <dt>{tr('common.ipAddress', 'IP address')}</dt>
        {/if}
        <dd>{ipWithMask(wan?.ipv4, wan?.ipv4Mask)}</dd>
        <dt>{tr('common.subnet', 'Subnet')}</dt>
        <dd>{subnet.net || '—'}{#if subnet.range}<small>{subnet.range}</small>{/if}</dd>
        <dt>{tr('common.gateway', 'Gateway')}</dt>
        <dd>{wan?.gateway ?? '—'}</dd>
        <dt>{tr('overviewDetail.activeDns', 'Active DNS')}</dt>
        <dd>{wan?.dns?.join(', ') || '—'}</dd>
        <dt>{tr('common.uptime', 'Uptime')}</dt>
        <dd><PrivateNumbers text={formatUptime(wan?.uptimeSec ?? 0)} /></dd>
      </Facts>
      {#if isPrivateIp(wan?.ipv4)}
        <div class="hint u-mt-14">
          {#if isCgnatIp(wan?.ipv4 ?? '')}
            {tr('overviewDetail.yourIspPutsThisRouter', 'Your ISP puts this router behind carrier-grade NAT. Port forwarding and DMZ cannot be reached from outside; Tailscale or outbound WireGuard still work.')}
          {:else}
            {tr('overviewDetail.behindAnotherRouter', 'This router is behind another router (double NAT). Port forwarding and DMZ cannot be reached from outside unless you forward the ports on that router too.')}
          {/if}
        </div>
      {/if}
      <div class="u-mt-12">
        <button class="btn sm" type="button" onclick={() => go('speed-uptime')}>{tr('overviewDetail.speedUptime', 'Speed & Uptime ›')}</button>
      </div>
    {:else if selClient}
      {@const ap = apInfoFor(selClient.mac)}
      {@const badges = deviceBadges(limits, selClient.mac)}
      <div class="big">
        <div class="devicon"><Icon name={selClient.kind} size={24} /></div>
        <div>
          <b>{selClient.name}</b>
          <div class="m mono">{selClient.mac}</div>
        </div>
      </div>
      <Facts divided>
        <dt>{tr('common.apNode', 'AP / Node')}</dt>
        <dd>{ap?.apName || gatewayApLabel}</dd>
        <dt>{tr('common.connection', 'Connection')}</dt>
        <dd><span class="bandchip {bandClass[selClient.band]}">{bandName[selClient.band]}</span></dd>
        <dt>{tr('common.ipAddress', 'IP address')}</dt>
        <dd>{selClient.ip}</dd>
        <dt>{tr('common.signal', 'Signal')}</dt>
        <dd>
          <span class="sig">
            {#each signalBars(selClient.signal) as on, bi (bi)}<i class:on style="height:{(bi + 1) * 3 + 2}px"></i>{/each}
          </span>
        </dd>
        {#if badges.length}
          <dt>{tr('overviewDetail.controls', 'Controls')}</dt>
          <dd class="u-flex u-gap-5 u-flex-wrap">
            {#each badges as b (b.text)}<span class="statechip {b.cls}" title={b.title}>{b.text}</span>{/each}
          </dd>
        {/if}
      </Facts>
      <button
        class="btn primary u-w-100p u-justify-center u-mt-12"
        onclick={() => selClient && inspectedDeviceMac.set(selClient.mac)}
      >
        {tr('overviewDetail.manageDevice', 'Manage device')}
      </button>
    {:else if selBeacon}
      <OverviewDetailBeacon node={selBeacon} />
    {:else}
      <p class="hint">{tr('overviewDetail.selectADeviceOnThe', 'Select a device on the map.')}</p>
    {/if}
  </div>
</div>
