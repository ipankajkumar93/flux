<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Devices → Static IP column: reserve the current address, change it, or delete the reservation.
  import type { FleetDeviceRow } from '../../lib/fleet';
  import { meshMembership, staticLeasePlace } from '../../lib/meshMembership';
  import { session } from '../../lib/stores';
  import { isIpv4 } from '../../lib/validate';
  import StaticOnGateway from '../StaticOnGateway.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    r: FleetDeviceRow;
    busy: boolean;
    onDraftIp: (mac: string, value: string) => void;
    onReserve: (r: FleetDeviceRow) => void;
    onUnreserve: (r: FleetDeviceRow) => void;
  }
  let { r, busy, onDraftIp, onReserve, onUnreserve }: Props = $props();
  /** Adopted AP: static addresses are set on the Gateway; none while membership is not read yet. */
  const staticPlace = $derived(staticLeasePlace($meshMembership));
</script>

{#if staticPlace === 'gateway'}
  <StaticOnGateway short />
{:else if staticPlace === 'pending'}
  <!-- membership not read yet: no static-address action until it is known -->
{:else if r.reservedIp}
  <div class="fixip">
    <input
      class="ipin"
      type="text"
      aria-label={`Static IP address for ${r.name}`}
      value={r.draftIp}
      oninput={(e) => onDraftIp(r.mac, e.currentTarget.value)}
      spellcheck="false"
      disabled={$session.readOnly}
      onkeydown={(e) => {
        if (e.key === 'Enter' && r.draftIp.trim() !== r.reservedIp) {
          e.preventDefault();
          onReserve(r);
        }
      }}
    />
    {#if !$session.readOnly}
      <button
        type="button"
        class="btn sm primary fixbtn"
        onclick={() => onReserve(r)}
        disabled={busy || r.draftIp.trim() === r.reservedIp}
      >
        {tr('common.save', 'Save')}
      </button>
      <button type="button" class="btn sm danger fixbtn" onclick={() => onUnreserve(r)} disabled={busy}>
        <Icon name="i-trash" size={14} />
        {tr('common.deleteStaticIp', 'Delete static IP')}
      </button>
    {/if}
  </div>
{:else}
  <button
    type="button"
    class="btn sm fixbtn"
    onclick={() => onReserve(r)}
    disabled={$session.readOnly || busy || !isIpv4(r.ip)}
  >
    {isIpv4(r.ip)
      ? `Reserve ${r.ip}`
      : r.ip
        ? tr('devicesTable.noIpv4Address', 'No IPv4 address')
        : tr('devicesTable.noAddressYet', 'No address yet')}
  </button>
{/if}

<style>
  .fixip {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
  }
  .ipin {
    min-width: 126px;
    width: 126px;
    height: 32px;
    padding: 5px 9px;
    font-family: var(--font-body);
    font-variant-numeric: tabular-nums;
    font-size: 13px;
  }
  .btn.sm.fixbtn {
    min-width: auto;
    height: 32px;
    padding: 0 11px;
    font-size: 13px;
  }
  @media (max-width: 760px) {
    .fixip {
      width: 100%;
    }
    .ipin {
      flex: 1 1 130px;
      width: auto;
      min-width: 0;
    }
  }
</style>
