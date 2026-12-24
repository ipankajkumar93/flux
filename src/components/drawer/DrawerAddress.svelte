<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Friendly name and static IP (DHCP reservation) of the inspected device; Enter saves.
  import { EXAMPLE } from '../../lib/defaults';
  import type { FleetDeviceRow } from '../../lib/fleet';
  import { meshMembership, staticLeasePlace } from '../../lib/meshMembership';
  import StaticOnGateway from '../StaticOnGateway.svelte';

  interface Props {
    row: FleetDeviceRow;
    draftName: string;
    draftIp: string;
    busy: boolean;
    gateOk: boolean;
    onRename: () => void;
    onReserve: () => void;
    onUnreserve: () => void;
  }
  let {
    row,
    draftName = $bindable(),
    draftIp = $bindable(),
    busy,
    gateOk,
    onRename,
    onReserve,
    onUnreserve
  }: Props = $props();

  const ipUnchanged = $derived(draftIp.trim() === (row.reservedIp || ''));
  /** Adopted AP: the AP's DHCP is off, so the static IP is set on the Gateway (none while unknown). */
  const staticPlace = $derived(staticLeasePlace($meshMembership));
</script>

<div class="panel" style="box-shadow:none">
  <div class="panel-b" style="padding:14px;display:grid;gap:12px">
    <div>
      <label class="hint" for="dr-name" style="display:block;margin-bottom:5px">{tr('drawerAddress.friendlyName', 'Friendly name')}</label>
      <div style="display:flex;gap:6px">
        <input
          id="dr-name"
          type="text"
          bind:value={draftName}
          placeholder={tr('common.deviceName', 'Device name')}
          style="flex:1;min-width:0"
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onRename();
            }
          }}
        />
        <button class="btn sm" type="button" onclick={onRename} disabled={busy || !gateOk}>{tr('common.save', 'Save')}</button>
      </div>
    </div>

    {#if staticPlace === 'gateway'}
      <div>
        <span class="hint" style="display:block;margin-bottom:5px">{tr('drawerAddress.staticIpAddress', 'Static IP address')}</span>
        <StaticOnGateway />
      </div>
    {:else if staticPlace === 'here'}
    <div>
      <label class="hint" for="dr-ip" style="display:block;margin-bottom:5px">{tr('drawerAddress.staticIpAddress', 'Static IP address')}</label>
      <div style="display:flex;gap:6px">
        <input
          id="dr-ip"
          type="text"
          class="mono"
          bind:value={draftIp}
          placeholder={EXAMPLE.hostIp}
          style="flex:1;min-width:0"
          onkeydown={(e) => {
            if (e.key === 'Enter' && !ipUnchanged) {
              e.preventDefault();
              onReserve();
            }
          }}
        />
        <button
          class="btn sm primary"
          style="min-width:auto;padding:0 12px"
          type="button"
          onclick={onReserve}
          disabled={busy || !gateOk || ipUnchanged}
        >
          {tr('common.save', 'Save')}
        </button>
      </div>
      {#if row.reserveId}
        <button
          class="btn sm danger"
          style="width:100%;margin-top:8px"
          type="button"
          onclick={onUnreserve}
          disabled={busy || !gateOk}
        >
          {tr('drawerAddress.deleteStaticIp', 'Delete static IP ({reservedIp})', { reservedIp: row.reservedIp })}
        </button>
      {/if}
    </div>
    {/if}
  </div>
</div>
