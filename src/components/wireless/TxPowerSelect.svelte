<script lang="ts">
  // The one transmit power list: Wi-Fi band tabs, Unified Wi-Fi and Beacons. Entries are dBm only.
  import { tr } from '../../lib/i18n';
  import { session } from '../../lib/stores';
  import type { WifiRadio } from '../../lib/wireless';

  interface Props {
    /** dBm, empty = the highest power allowed. */
    value: string;
    options: WifiRadio['txpowerOptions'];
    label: string;
    id?: string;
    onchange?: (value: string) => void;
  }
  let { value = $bindable(), options, label, id, onchange }: Props = $props();

  // A saved value the driver does not offer (any more) stays visible.
  const steps = $derived([...new Set([...options.map((o) => String(o.dbm)), ...(value ? [value] : [])])]);
  const picked = (v: string) => {
    value = v;
    onchange?.(v);
  };
</script>

{#if options.length}
  <select
    {id}
    class="txp"
    {value}
    onchange={(e) => picked(e.currentTarget.value)}
    aria-label={label}
    disabled={$session.readOnly}
  >
    <option value="">{tr('txPowerSelect.auto', 'Auto')}</option>
    {#each steps as dbm (dbm)}<option value={dbm}>{tr('txPowerSelect.dbm', '{dbm} dBm', { dbm })}</option>{/each}
  </select>
{:else}
  <input
    {id}
    class="txp"
    type="number"
    min="0"
    max="30"
    step="1"
    {value}
    oninput={(e) => picked(e.currentTarget.value)}
    placeholder={tr('txPowerSelect.auto', 'Auto')}
    aria-label={label}
    disabled={$session.readOnly}
  />
{/if}

<style>
  .txp {
    width: 100%;
    min-width: 0;
    max-width: 140px;
  }
  /* Three bands side by side on a phone: the arrow moves closer so that "30 dBm" still fits. */
  @media (max-width: 640px) {
    select.txp {
      padding-inline: 8px 20px;
      background-position:
        calc(100% - 11px) 50%,
        calc(100% - 6px) 50%;
    }
  }
</style>
