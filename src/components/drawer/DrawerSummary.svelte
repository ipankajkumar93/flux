<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Device Inspector header (icon, name, badges, online state) and the read-only facts.
  import { getDeviceStatusBadges } from '../../lib/devices';
  import { apRoleClass, type FleetBeaconNode, type FleetDeviceRow } from '../../lib/fleet';
  import type { DeviceLimits } from '../../lib/fleetControls';
  import { bandClass, bandName } from '../../lib/net';
  import Icon from '../Icon.svelte';

  interface Props {
    row: FleetDeviceRow;
    limits: DeviceLimits;
    fleetBeacons: FleetBeaconNode[];
    fleetSelf: { ip?: string; role?: string; mode?: string; controllerIp?: string };
  }
  let { row, limits, fleetBeacons, fleetSelf }: Props = $props();

  const pRule = $derived(limits.parental ?? null);
  const bwRule = $derived(limits.bw ?? null);
  const statusBadges = $derived(getDeviceStatusBadges({ blocked: limits.blocked, parental: pRule, bandwidth: bwRule }));
  const apClass = $derived(apRoleClass(fleetBeacons, row.apIp, fleetSelf));
</script>

<div style="display:flex;gap:12px;align-items:center;padding-bottom:14px;border-bottom:1px solid var(--line-soft)">
  <div class="devicon"><Icon name={row.kind} size={24} /></div>
  <div style="min-width:0;flex:1">
    <b style="font-size:15px;display:block;overflow:hidden;text-overflow:ellipsis">{row.name}</b>
    <div class="hint mono">{row.mac}</div>
    <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px">
      {#if row.apName}
        <span class={apClass}>{row.apName}</span>
      {/if}
      {#each statusBadges as b, i (i)}
        <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
      {/each}
    </div>
  </div>
  <span class="statechip {row.online ? 'st-ok' : 'st-sched'}" style="margin-left:auto;align-self:flex-start">
    {row.online ? tr('common.online', 'Online') : tr('common.offline', 'Offline')}
  </span>
</div>

<div>
  <div class="kv">
    <span class="l">{tr('common.apNode', 'AP / Node')}</span><span class="r"><span class={apClass}>{row.apName || tr('common.gateway', 'Gateway')}</span></span>
  </div>
  <div class="kv"><span class="l">{tr('common.ipAddress', 'IP address')}</span><span class="r">{row.ip || '—'}</span></div>
  <div class="kv">
    <span class="l">{tr('common.connection', 'Connection')}</span><span class="r">
      <span class="bandchip {bandClass[row.band]}">{bandName[row.band]}</span>
    </span>
  </div>
  {#if row.signalDbm != null}
    <div class="kv"><span class="l">{tr('drawerSummary.signalStrength', 'Signal strength')}</span><span class="r">{tr('drawerSummary.dbm', '{signalDbm} dBm', { signalDbm: row.signalDbm })}</span></div>
  {/if}
  {#if row.ifname}
    <div class="kv"><span class="l">{tr('drawerSummary.wiFiRadioIface', 'Wi-Fi radio iface')}</span><span class="r">{row.ifname}</span></div>
  {/if}
  {#if row.portLabel}
    <div class="kv"><span class="l">{tr('drawerSummary.switchPort', 'Switch port')}</span><span class="r mono">{row.portLabel}</span></div>
  {/if}
  {#if row.vlanId && row.vlanId !== '—'}
    <div class="kv"><span class="l">VLAN</span><span class="r mono">{row.vlanId}</span></div>
  {/if}
  <div class="kv"><span class="l">{tr('common.staticIp', 'Static IP')}</span><span class="r">{row.reservedIp || tr('drawerSummary.dynamicDhcp', 'Dynamic (DHCP)')}</span></div>
  {#if limits.blocked}
    <div class="kv">
      <span class="l">{tr('drawerSummary.internetAccess', 'Internet access')}</span><span class="r"><span class="statechip st-paused">{tr('drawerSummary.blocked', 'Blocked')}</span></span>
    </div>
  {/if}
  {#if bwRule?.enabled && (bwRule.downMbps || bwRule.upMbps)}
    <div class="kv">
      <span class="l">{tr('common.bandwidthLimit', 'Bandwidth limit')}</span><span class="r mono">
        {bwRule.downMbps ? `↓ ${bwRule.downMbps} Mbps` : '↓ ∞'} · {bwRule.upMbps ? `↑ ${bwRule.upMbps} Mbps` : '↑ ∞'}
      </span>
    </div>
  {/if}
  {#if pRule?.paused}
    <div class="kv">
      <span class="l">{tr('drawerSummary.internetStatus', 'Internet status')}</span><span class="r"><span class="statechip st-paused">{tr('common.paused', 'Paused')}</span></span>
    </div>
  {/if}
  {#if pRule?.scheduled}
    <div class="kv">
      <span class="l">{tr('common.parentalSchedule', 'Parental schedule')}</span><span class="r">
        <span class="statechip st-sched">{pRule.from}–{pRule.to}</span>
      </span>
    </div>
  {/if}
</div>
