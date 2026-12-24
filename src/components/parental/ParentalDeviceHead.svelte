<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Selected device header: icon, name, AP and limit badges, Pause / Resume and Block buttons.
  import { getDeviceStatusBadges } from '../../lib/devices';
  import { apRoleClass, type FleetBeaconNode } from '../../lib/fleet';
  import type { DeviceLimits } from '../../lib/fleetControls';
  import type { Client } from '../../lib/net';
  import { session } from '../../lib/stores';
  import { monitoredDhcpOff } from '../../lib/meshMembership';
  import Icon from '../Icon.svelte';

  interface Props {
    sel: Client;
    merged: DeviceLimits | undefined;
    apName: string;
    apIp: string | undefined;
    fleetBeacons: FleetBeaconNode[];
    fleetSelf: { ip?: string; role?: string; mode?: string; controllerIp?: string };
    paused: boolean;
    blocked: boolean;
    busy: boolean;
    canEdit: boolean;
    onPause: () => void;
    onResume: () => void;
    onToggleBlock: () => void;
  }
  let {
    sel,
    merged,
    apName,
    apIp,
    fleetBeacons,
    fleetSelf,
    paused,
    blocked,
    busy,
    canEdit,
    onPause,
    onResume,
    onToggleBlock
  }: Props = $props();

  const badges = $derived(
    getDeviceStatusBadges({
      blocked: merged?.blocked ?? false,
      parental: merged?.parental ?? null,
      bandwidth: merged?.bw ?? null
    })
  );
</script>

<div
  class="detail big"
  style="display:flex;gap:13px;align-items:center;flex-wrap:wrap;padding-bottom:16px;border-bottom:1px solid var(--line-soft);margin-bottom:6px"
>
  <div class="devicon"><Icon name={sel.kind} size={24} /></div>
  <div style="min-width:0;flex:1 1 200px">
    <b style="font-size:15px">{sel.name}</b>
    <div class="hint mono">{sel.mac} · {sel.ip}</div>
    {#if apName || badges.length}
      <div class="dev-flags">
        {#if apName}
          <span class={apRoleClass(fleetBeacons, apIp, fleetSelf)}>{apName}</span>
        {/if}
        {#each badges as b, i (i)}
          <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
        {/each}
      </div>
    {/if}
  </div>
  {#if !$session.readOnly}
    <div class="pc-head-btns">
      {#if paused}
        <button class="btn" onclick={onResume} disabled={busy || !canEdit}>
          <Icon name="i-play" size={14} /> {tr('parentalDeviceHead.resumeInternet', 'Resume Internet')}
        </button>
      {:else}
        <!-- HW-57: on a Monitored AP with DHCP off a pause here would not take effect (ParentalOnGateway). -->
        <button
          class="btn primary"
          onclick={onPause}
          disabled={busy || !canEdit || $monitoredDhcpOff}
          title={$monitoredDhcpOff ? tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.') : undefined}
        >
          <Icon name="i-pause" size={14} /> {tr('parentalDeviceHead.pauseInternet', 'Pause Internet')}
        </button>
      {/if}
      <button
        class="btn {blocked ? '' : 'danger'}"
        onclick={onToggleBlock}
        disabled={busy || !canEdit || ($monitoredDhcpOff && !blocked)}
        title={$monitoredDhcpOff && !blocked ? tr('parentalOnGateway.title', 'Parental rules are set on the Gateway.') : undefined}
      >
        <Icon name="i-shield" size={15} />
        {blocked ? tr('parentalDeviceHead.unblockInternet', 'Unblock Internet') : tr('parentalDeviceHead.blockInternet', 'Block Internet')}
      </button>
    </div>
  {/if}
</div>

<style>
  .pc-head-btns {
    margin-left: auto;
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  @media (max-width: 600px) {
    .pc-head-btns {
      margin-left: 0;
      width: 100%;
    }
    .pc-head-btns .btn {
      flex: 1 1 140px;
      min-width: 0;
    }
  }
</style>
