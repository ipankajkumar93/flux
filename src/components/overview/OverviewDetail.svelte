<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Overview: detail of what the topology selected (this router, Internet, a device or a node).
  import Icon from '../Icon.svelte';
  import OverviewDetailBeacon from './OverviewDetailBeacon.svelte';
  import {
    bandClass,
    bandName,
    formatBytes,
    formatUptime,
    getPublicIp,
    isPrivateIp,
    type BoardInfo,
    type SysInfo,
    type WanStatus
  } from '../../lib/net';
  import type { Client } from '../../lib/clients';
  import type { FleetBeaconNode } from '../../lib/fleet';
  import type { LimitMaps } from '../../lib/fleetControls';
  import { formatSubnetRange } from '../../lib/validate';
  import { detailTitle, deviceBadges, ipWithMask, signalBars, type ApInfo } from '../../lib/overview';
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
  const subnet = $derived(wan?.ipv4 ? formatSubnetRange(wan.ipv4, wan.ipv4Mask ?? 24) || '—' : '—');
  const title = $derived(detailTitle(selected, selBeacon ? selBeacon.name : null));
</script>

<div class="panel detail">
  <div class="panel-h">
    <h2>{title}</h2>
    {#if selected === 'router' || selected === 'internet'}
      <span class="statechip {wan?.up ? 'st-ok' : 'st-paused'}" style="margin-left:auto">
        {wan?.up ? tr('common.connected', 'Connected') : tr('common.disconnected', 'Disconnected')}
      </span>
    {:else if selBeacon}
      <span class="statechip {selBeacon.mode === 'monitor' ? 'st-sched' : 'st-ok'}" style="margin-left:auto">
        {selBeacon.mode === 'monitor' ? tr('common.monitoredAp', 'Monitored AP') : tr('common.adoptedAp', 'Adopted AP')}
      </span>
    {:else if selClient}
      <span class="statechip st-ok" style="margin-left:auto">{tr('common.online', 'Online')}</span>
    {/if}
  </div>
  <div class="panel-b">
    {#if selected === 'router'}
      <div class="big">
        <div class="devicon"><Icon name="d-router" size={24} /></div>
        <div style="min-width:0">
          <b>{board?.model ?? tr('common.router', 'Router')}</b>
          <div class="m mono">{board?.hostname ?? tr('overviewDetail.openwrt', 'openwrt')}</div>
        </div>
      </div>
      <div class="ro-box" style="width:100%">
        <div class="ro-row">
          <span class="ro-tag">{tr('common.firmware', 'Firmware')}</span><span class="ro-val mono fw-ellipsis" title={board?.firmware ?? ''}>
            {board?.firmware ?? '—'}
          </span>
        </div>
        {#if wan?.up && isPrivateIp(wan?.ipv4) && publicIp && publicIp !== wan?.ipv4}
          <div class="ro-row"><span class="ro-tag">{tr('overviewDetail.publicIp', 'Public IP')}</span><span class="ro-val mono">{publicIp}</span></div>
        {/if}
        <div class="ro-row">
          <span class="ro-tag">{tr('overviewDetail.wanIp', 'WAN IP')}</span><span class="ro-val mono">{ipWithMask(wan?.ipv4, wan?.ipv4Mask)}</span>
        </div>
        <div class="ro-row"><span class="ro-tag">{tr('common.subnet', 'Subnet')}</span><span class="ro-val mono">{subnet}</span></div>
        <div class="ro-row">
          <span class="ro-tag">{tr('common.gateway', 'Gateway')}</span><span class="ro-val mono">{wan?.gateway ?? '—'}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">{tr('overviewDetail.activeDns', 'Active DNS')}</span><span class="ro-val mono">
            {activeDns.length ? activeDns.join(', ') : '—'}
          </span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">{tr('common.uptime', 'Uptime')}</span><span class="ro-val mono">{formatUptime(sys?.uptimeSec ?? 0)}</span>
        </div>
        {#if sys?.storageTotalKb != null && sys?.storageFreeKb != null}
          <div class="ro-row">
            <span class="ro-tag">{tr('overviewDetail.storage', 'Storage')}</span><span class="ro-val mono">
              {tr('overviewDetail.free', '{v} / {v2} ({v3} free)', { v: formatBytes((sys.storageUsedKb ?? 0) * 1024), v2: formatBytes(sys.storageTotalKb * 1024), v3: formatBytes(
                sys.storageFreeKb * 1024
              ) })}
            </span>
          </div>
        {/if}
        <div class="ro-row">
          <span class="ro-tag">{tr('common.devices', 'Devices')}</span><span class="ro-val mono">{tr('overviewDetail.online', '{count} online', { count: clients.length })}</span>
        </div>
      </div>
      {#if diag && clients.length && clients.every((c) => c.band === '?')}
        <div class="hint" style="margin-top:10px">{tr('overviewDetail.wiFiStatusUnavailable', 'Wi-Fi status unavailable: {diag}', { diag })}</div>
      {/if}
    {:else if selected === 'internet'}
      <div class="big">
        <div class="devicon"><Icon name="d-cloud" size={24} /></div>
        <div>
          <b>{tr('overviewDetail.wan', 'WAN · {v}', { v: wan?.up ? 'Connected' : 'Offline' })}</b>
          <div class="m">{wan?.proto || tr('common.wan', 'wan')}</div>
        </div>
      </div>
      <div class="ro-box" style="width:100%">
        {#if isPrivateIp(wan?.ipv4)}
          <div class="ro-row">
            <span class="ro-tag">{tr('overviewDetail.publicIp', 'Public IP')}</span>
            {#if publicIp}
              <span class="ro-val mono">{publicIp}</span>
            {:else}
              <span class="ro-val">
                <button
                  class="btn sm"
                  type="button"
                  onclick={lookupPublicIp}
                  disabled={publicIpBusy}
                  title={tr('overviewDetail.yourRouterIsBehindAnother', 'Your router is behind another router or carrier NAT. This asks api.ipify.org (an internet service) for your public address.')}
                >
                  {publicIpBusy ? tr('overviewDetail.lookingUp', 'Looking up…') : tr('overviewDetail.lookUp', 'Look up')}
                </button>
              </span>
            {/if}
          </div>
          <div class="ro-row">
            <span class="ro-tag">{tr('overviewDetail.wanIp', 'WAN IP')}</span><span class="ro-val mono">
              {wan?.ipv4}{wan?.ipv4Mask != null ? `/${wan.ipv4Mask}` : ''}
            </span>
          </div>
        {:else}
          <div class="ro-row">
            <span class="ro-tag">{tr('common.ipAddress', 'IP address')}</span><span class="ro-val mono">
              {ipWithMask(wan?.ipv4, wan?.ipv4Mask)}
            </span>
          </div>
        {/if}
        <div class="ro-row"><span class="ro-tag">{tr('common.subnet', 'Subnet')}</span><span class="ro-val mono">{subnet}</span></div>
        <div class="ro-row">
          <span class="ro-tag">{tr('common.gateway', 'Gateway')}</span><span class="ro-val mono">{wan?.gateway ?? '—'}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">{tr('overviewDetail.activeDns', 'Active DNS')}</span><span class="ro-val mono">{wan?.dns?.join(', ') || '—'}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">{tr('common.uptime', 'Uptime')}</span><span class="ro-val mono">{formatUptime(wan?.uptimeSec ?? 0)}</span>
        </div>
      </div>
      {#if isPrivateIp(wan?.ipv4)}
        <div class="hint" style="margin-top:10px">
          {tr('overviewDetail.yourIspPutsThisRouter', 'Your ISP puts this router behind carrier-grade NAT. Port forwarding and DMZ cannot be reached from outside; Tailscale or outbound WireGuard still work.')}
        </div>
      {/if}
      <div style="margin-top:12px">
        <button class="btn sm" type="button" onclick={() => go('speedlog')}>{tr('overviewDetail.speedUptime', 'Speed & Uptime ›')}</button>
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
      <div class="ro-box" style="width:100%">
        <div class="ro-row">
          <span class="ro-tag">{tr('common.apNode', 'AP / Node')}</span><span class="ro-val">{ap?.apName || gatewayApLabel}</span>
        </div>
        <div class="ro-row">
          <span class="ro-tag">{tr('common.connection', 'Connection')}</span><span class="ro-val">
            <span class="bandchip {bandClass[selClient.band]}">{bandName[selClient.band]}</span>
          </span>
        </div>
        <div class="ro-row"><span class="ro-tag">{tr('common.ipAddress', 'IP address')}</span><span class="ro-val mono">{selClient.ip}</span></div>
        <div class="ro-row">
          <span class="ro-tag">{tr('common.signal', 'Signal')}</span><span class="ro-val">
            <span class="sig">
              {#each signalBars(selClient.signal) as on, bi (bi)}<i class:on style="height:{(bi + 1) * 3 + 2}px"
                ></i>{/each}
            </span>
          </span>
        </div>
        {#if badges.length}
          <div class="ro-row">
            <span class="ro-tag">{tr('overviewDetail.controls', 'Controls')}</span>
            <span class="ro-val" style="display:flex;gap:5px;flex-wrap:wrap">
              {#each badges as b (b.text)}<span class="statechip {b.cls}" title={b.title}>{b.text}</span>{/each}
            </span>
          </div>
        {/if}
      </div>
      <button
        class="btn primary"
        style="width:100%;justify-content:center;margin-top:12px"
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
