<script lang="ts">
  import PrivateNumbers from '../PrivateNumbers.svelte';
  import { tr } from '../../lib/i18n';
  // Parental Controls device list: search, limited devices first, AP and limit badges per device.
  import { getDeviceStatusBadges } from '../../lib/devices';
  import { apRoleClass, type FleetBeaconNode } from '../../lib/fleet';
  import type { DeviceLimits } from '../../lib/fleetControls';
  import type { Client } from '../../lib/net';
  import Icon from '../Icon.svelte';

  interface Props {
    clients: Client[];
    filtered: Client[];
    mergedByMac: Record<string, DeviceLimits>;
    apByMac: Record<string, string>;
    apIpByMac: Record<string, string>;
    fleetBeacons: FleetBeaconNode[];
    fleetSelf: { ip?: string; role?: string; mode?: string; controllerIp?: string };
    selId: string;
    query: string;
    onSelect: (c: Client) => void;
  }
  let {
    clients,
    filtered,
    mergedByMac,
    apByMac,
    apIpByMac,
    fleetBeacons,
    fleetSelf,
    selId,
    query = $bindable(),
    onSelect
  }: Props = $props();
</script>

<div class="panel">
  <div class="panel-h">
    <h2>
      {tr('common.devices', 'Devices')} <span class="cnt-pill">
        <PrivateNumbers text={filtered.length === clients.length ? clients.length : `${filtered.length} / ${clients.length}`} />
      </span>
    </h2>
  </div>
  {#if clients.length > 5}
    <div class="u-p-10-14-0">
      <input
        class="tsearch u-w-100p u-max-w-100p u-m-0"
        type="search"
        bind:value={query}
        placeholder={tr('parentalDeviceList.searchDeviceIpOrMac', 'Search device, IP, or MAC…')}
        aria-label={tr('parentalDeviceList.searchDevices', 'Search devices')}
      />
    </div>
  {/if}
  <div class="panel-b devlist pc-devlist">
    {#each filtered as c, i (i)}
      {@const macKey = c.mac.toUpperCase()}
      {@const rowAp = apByMac[macKey] || ''}
      {@const merged = mergedByMac[macKey]}
      {@const rowBadges = getDeviceStatusBadges({
        blocked: merged?.blocked ?? false,
        parental: merged?.parental ?? null,
        bandwidth: merged?.bw ?? null
      })}
      <button class="devrow2" class:sel={c.id === selId} onclick={() => onSelect(c)}>
        <span class="ic"><Icon name={c.kind} size={18} /></span>
        <span class="dn">
          <b>{c.name}</b>
          {#if c.ip !== c.name}<small>{c.ip}</small>{/if}
          {#if rowAp || rowBadges.length}
            <span class="dev-flags">
              {#if rowAp}
                <span class={apRoleClass(fleetBeacons, apIpByMac[macKey], fleetSelf)}>{rowAp}</span>
              {/if}
              {#each rowBadges as b, j (j)}
                <span class="statechip {b.cls}" title={b.title}>{b.text}</span>
              {/each}
            </span>
          {/if}
        </span>
        {#if !rowBadges.length}
          <span class="statechip st-ok">{tr('parentalDeviceList.allowed', 'Allowed')}</span>
        {/if}
      </button>
    {/each}
    {#if !clients.length}<p class="hint">{tr('parentalDeviceList.noDevicesSeenYet', 'No devices seen yet.')}</p>
    {:else if !filtered.length}<p class="hint">{tr('parentalDeviceList.noDevicesMatch', 'No devices match “{query}”.', { query })}</p>{/if}
  </div>
</div>

<style>
  .pc-devlist {
    max-height: 540px;
    overflow-y: auto;
  }
  @media (max-width: 900px) {
    .pc-devlist {
      max-height: 260px;
    }
  }
</style>
