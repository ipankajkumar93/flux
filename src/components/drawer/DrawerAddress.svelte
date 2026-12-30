<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Friendly name and static IP (DHCP reservation) of the inspected device; Enter saves.
  import { EXAMPLE } from '../../lib/defaults';
  import type { FleetDeviceRow } from '../../lib/fleet';
  import { meshMembership, staticLeasePlace } from '../../lib/meshMembership';
  import StaticOnGateway from '../StaticOnGateway.svelte';
  import Icon from '../Icon.svelte';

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

  /** Nothing to save: what is typed is the name saved on the router (none saved and none typed counts too). */
  const nameUnchanged = $derived(draftName.trim() === (row.savedName ?? ''));
  const ipUnchanged = $derived(draftIp.trim() === (row.reservedIp || ''));
  /** Adopted AP: the AP's DHCP is off, so the static IP is set on the Gateway (none while unknown). */
  const staticPlace = $derived(staticLeasePlace($meshMembership));
</script>

<div class="panel u-shadow-none">
  <div class="panel-b u-p-14 u-grid u-gap-12 rows">
    <div>
      <label class="hint u-block u-mb-5" for="dr-name">{tr('drawerAddress.friendlyName', 'Friendly name')}</label>
      <div class="u-flex u-gap-6">
        <input
          id="dr-name"
          type="text"
          bind:value={draftName}
          placeholder={tr('common.deviceName', 'Device name')}
          class="u-flex-1 u-min-w-0"
          onkeydown={(e) => {
            if (e.key === 'Enter' && !nameUnchanged) {
              e.preventDefault();
              onRename();
            }
          }}
        />
        <button
          class="btn sm u-min-w-auto u-p-0-12"
          type="button"
          onclick={onRename}
          disabled={busy || !gateOk || nameUnchanged}
        >
          {tr('common.save', 'Save')}
        </button>
      </div>
    </div>

    {#if staticPlace === 'gateway'}
      <div>
        <span class="hint u-block u-mb-5">{tr('drawerAddress.staticIpAddress', 'Static IP address')}</span>
        <StaticOnGateway />
      </div>
    {:else if staticPlace === 'here'}
      <div>
        <label class="hint u-block u-mb-5" for="dr-ip">
          {tr('drawerAddress.staticIpAddress', 'Static IP address')}
        </label>
        <div class="u-flex u-gap-6">
          <input
            id="dr-ip"
            type="text"
            class="mono u-flex-1 u-min-w-0"
            bind:value={draftIp}
            placeholder={EXAMPLE.hostIp}
            onkeydown={(e) => {
              if (e.key === 'Enter' && !ipUnchanged) {
                e.preventDefault();
                onReserve();
              }
            }}
          />
          <button
            class="btn sm primary u-min-w-auto u-p-0-12"
            type="button"
            onclick={onReserve}
            disabled={busy || !gateOk || ipUnchanged}
          >
            {tr('common.save', 'Save')}
          </button>
        </div>
        {#if row.reserveId && row.reservedIp}
          <button class="btn sm danger u-w-100p u-mt-8" type="button" onclick={onUnreserve} disabled={busy || !gateOk}>
            <Icon name="i-trash" size={14} />
            {tr('drawerAddress.deleteStaticIp', 'Delete static IP ({reservedIp})', { reservedIp: row.reservedIp })}
          </button>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  /* The fields shrink with the drawer; otherwise their own width pushes Save past its edge on phones. */
  .rows {
    grid-template-columns: minmax(0, 1fr);
  }
</style>
