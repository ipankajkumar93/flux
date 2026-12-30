<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon radio panel → Advanced radio & access settings: client isolation, country, transmit power.
  import Help from '../Help.svelte';
  import { session } from '../../lib/stores';
  import TxPowerSelect from '../wireless/TxPowerSelect.svelte';
  import { txpowerRangeHint, type WifiRadio } from '../../lib/wireless';

  interface Props {
    radios: WifiRadio[];
    selectedRadio: number;
    selectedSsid: number;
    countries: { code: string; name: string }[];
    isMonitored: boolean;
  }

  let { radios = $bindable(), selectedRadio, selectedSsid, countries, isMonitored }: Props = $props();

  // The radio panel only renders this when radios is non-empty and selectedRadio is clamped on load.
  let rr = $derived(radios[selectedRadio]!);
</script>

<details class="adv u-mt-10">
  <summary>{tr('apRadioAdvanced.advancedRadioAccessSettings', 'Advanced radio & access settings')}</summary>
  <div class="advb">
    {#if isMonitored && rr.ssids[selectedSsid]}
      <div class="form-row">
        <div class="lbl">
          {tr('common.clientIsolation', 'Client isolation')}<Help text={tr('apRadioAdvanced.blocksWirelessDevicesOnThis', 'Blocks wireless devices on this SSID from reaching each other.')} />
        </div>
        <div class="ctl">
          <label class="toggle">
            <input
              type="checkbox"
              aria-label={tr('common.clientIsolation', 'Client isolation')}
              bind:checked={
                () => rr.ssids[selectedSsid]?.isolate ?? false,
                (v) => {
                  const ss = rr.ssids[selectedSsid];
                  if (ss) ss.isolate = v;
                }
              }
              disabled={$session.readOnly}
            /><span class="track"></span><span class="knob"></span>
          </label>
        </div>
      </div>
    {/if}
    <div class="form-row">
      <div class="lbl">
        {tr('common.countryRegion', 'Country / region')}
        {#if !isMonitored}
          <span class="statechip st-ok u-ml-6">{tr('common.managedByGateway', 'Managed by Gateway')}</span>
        {/if}
      </div>
      <div class="ctl">
        <select bind:value={rr.country} disabled={$session.readOnly || !isMonitored}>
          <option value="">{tr('common.driverDefault', 'Driver default')}</option>
          {#each countries as c (c.code)}<option value={c.code}>{c.code} — {c.name}</option>{/each}
        </select>
      </div>
    </div>
    <div class="form-row u-border-0">
      <label class="lbl" for="ap-wifi-tx">{tr('apRadioAdvanced.transmitPowerDbm', 'Transmit power (dBm)')}<small>{txpowerRangeHint(rr)}</small></label>
      <div class="ctl u-flex-column u-items-flex-start u-gap-6">
        <TxPowerSelect id="ap-wifi-tx" bind:value={rr.txpower} options={rr.txpowerOptions ?? []} label={tr('apRadioAdvanced.transmitPowerDbm', 'Transmit power (dBm)')} />
      </div>
    </div>
  </div>
</details>
