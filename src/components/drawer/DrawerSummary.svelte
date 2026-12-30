<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tr } from '../../lib/i18n';
  // Device Inspector header (icon, name, badges, online state), the main buttons, and the read-only facts.
  import { getDeviceStatusBadges } from '../../lib/devices';
  import { apRoleClass, type FleetBeaconNode, type FleetDeviceRow } from '../../lib/fleet';
  import type { DeviceLimits } from '../../lib/fleetControls';
  import { bandClass, bandName } from '../../lib/net';
  import Facts from '../Facts.svelte';
  import Icon from '../Icon.svelte';
  import Notice from '../Notice.svelte';
  import { isPrivateMac } from '../../lib/validate';

  interface Props {
    row: FleetDeviceRow;
    limits: DeviceLimits;
    fleetBeacons: FleetBeaconNode[];
    fleetSelf: { ip?: string; role?: string; mode?: string; controllerIp?: string };
    /** The main buttons, between the header and the facts. */
    children?: Snippet;
  }
  let { row, limits, fleetBeacons, fleetSelf, children }: Props = $props();

  const pRule = $derived(limits.parental ?? null);
  const bwRule = $derived(limits.bw ?? null);
  const statusBadges = $derived(getDeviceStatusBadges({ blocked: limits.blocked, parental: pRule, bandwidth: bwRule }));
  const apClass = $derived(apRoleClass(fleetBeacons, row.apIp, fleetSelf));
</script>

<div class="u-flex u-gap-12 u-items-center u-pb-14 u-border-bottom-1-solid-line-soft">
  <div class="devicon"><Icon name={row.kind} size={24} /></div>
  <div class="u-min-w-0 u-flex-1">
    <b class="u-fs-15 u-block u-overflow-hidden u-tov-ellipsis">{row.name}</b>
    <div class="hint mono">{row.mac}</div>
    <div class="u-flex u-gap-5 u-flex-wrap u-mt-6">
      {#if row.apName}
        <span class={apClass}>{row.apName}</span>
      {/if}
      {#each statusBadges as b, i (i)}
        <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
      {/each}
    </div>
  </div>
  <span class="statechip {row.online ? 'st-ok' : 'st-sched'} u-ml-auto u-self-flex-start">
    {row.online ? tr('common.online', 'Online') : tr('common.offline', 'Offline')}
  </span>
</div>

{@render children?.()}

<Facts wide class="u-mt-14 u-mb-14">
  <dt>{tr('common.apNode', 'AP / Node')}</dt>
  <dd><span class={apClass}>{row.apName || tr('common.gateway', 'Gateway')}</span></dd>
  <dt>{tr('common.ipAddress', 'IP address')}</dt>
  <dd>{row.ip || '—'}</dd>
  <dt>{tr('common.connection', 'Connection')}</dt>
  <dd><span class="bandchip {bandClass[row.band]}">{bandName[row.band]}</span></dd>
  {#if row.signalDbm != null}
    <dt>{tr('drawerSummary.signalStrength', 'Signal strength')}</dt>
    <dd>{tr('drawerSummary.dbm', '{signalDbm} dBm', { signalDbm: row.signalDbm })}</dd>
  {/if}
  {#if row.ifname}
    <dt>{tr('drawerSummary.wiFiRadioIface', 'Wi-Fi radio iface')}</dt>
    <dd>{row.ifname}</dd>
  {/if}
  {#if row.portLabel}
    <dt>{tr('drawerSummary.switchPort', 'Switch port')}</dt>
    <dd>{row.portLabel}</dd>
  {/if}
  {#if row.vlanId && row.vlanId !== '—'}
    <dt>VLAN</dt>
    <dd>{row.vlanId}</dd>
  {/if}
  <dt>{tr('common.staticIp', 'Static IP')}</dt>
  <dd>{row.reservedIp || tr('drawerSummary.dynamicDhcp', 'Dynamic (DHCP)')}</dd>
  {#if limits.blocked}
    <dt>{tr('drawerSummary.internetAccess', 'Internet access')}</dt>
    <dd><span class="statechip st-paused">{tr('drawerSummary.blocked', 'Blocked')}</span></dd>
  {/if}
  {#if bwRule?.enabled && (bwRule.downMbps || bwRule.upMbps)}
    <dt>{tr('common.bandwidthLimit', 'Bandwidth limit')}</dt>
    <dd>{bwRule.downMbps ? `↓ ${bwRule.downMbps} Mbps` : '↓ ∞'} · {bwRule.upMbps ? `↑ ${bwRule.upMbps} Mbps` : '↑ ∞'}</dd>
  {/if}
  {#if pRule?.paused}
    <dt>{tr('drawerSummary.internetStatus', 'Internet status')}</dt>
    <dd><span class="statechip st-paused">{tr('common.paused', 'Paused')}</span></dd>
  {/if}
  {#if pRule?.scheduled}
    <dt>{tr('common.parentalSchedule', 'Parental schedule')}</dt>
    <dd><span class="statechip st-sched">{pRule.from}–{pRule.to}</span></dd>
  {/if}
</Facts>
{#if isPrivateMac(row.mac) && row.band !== 'wired'}
  <Notice tone="info" role="note">
    <b>{tr('drawerSummary.privateAddress', 'Private Wi-Fi address.')}</b>
    {tr(
      'drawerSummary.privateAddressWhy',
      'This device can change its address. A static IP, block, pause or speed limit then no longer applies. To keep them working, turn off the private address for this Wi-Fi network on the device.'
    )}
  </Notice>
{/if}
