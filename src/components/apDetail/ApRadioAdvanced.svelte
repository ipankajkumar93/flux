<script lang="ts">
  // Beacon radio panel → Advanced radio & access settings: client isolation, country, transmit power.
  import Help from '../Help.svelte';
  import { session } from '../../lib/stores';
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

<details class="adv" style="margin-top:10px">
  <summary>Advanced radio &amp; access settings</summary>
  <div class="advb">
    {#if isMonitored && rr.ssids[selectedSsid]}
      <div class="form-row">
        <div class="lbl">
          Client isolation<Help text="Blocks wireless devices on this SSID from reaching each other." />
        </div>
        <div class="ctl">
          <label class="toggle">
            <input
              type="checkbox"
              aria-label="Client isolation"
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
        Country / region
        {#if !isMonitored}
          <span class="statechip st-ok" style="margin-left:6px">Managed by Gateway</span>
        {/if}
      </div>
      <div class="ctl">
        <select bind:value={rr.country} disabled={$session.readOnly || !isMonitored}>
          <option value="">Driver default</option>
          {#each countries as c (c.code)}<option value={c.code}>{c.code} — {c.name}</option>{/each}
        </select>
      </div>
    </div>
    <div class="form-row" style="border:0">
      <label class="lbl" for="ap-wifi-tx">Transmit power (dBm)<small>{txpowerRangeHint(rr)}</small></label>
      <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:6px">
        {#if rr.txpowerOptions?.length}
          <select id="ap-wifi-tx" bind:value={rr.txpower} disabled={$session.readOnly}>
            <option value="">Driver default (auto / max)</option>
            {#each rr.txpowerOptions as tp (tp.dbm)}
              <option value={String(tp.dbm)}>{tp.dbm} dBm ({tp.mw} mW){tp.active ? ' · active' : ''}</option>
            {/each}
            {#if rr.txpower && !rr.txpowerOptions.some((o) => String(o.dbm) === rr.txpower)}
              <option value={rr.txpower}>{rr.txpower} dBm (saved)</option>
            {/if}
          </select>
        {:else}
          <input
            id="ap-wifi-tx"
            type="text"
            class="mono"
            bind:value={rr.txpower}
            placeholder="Auto"
            style="width:140px"
            disabled={$session.readOnly}
          />
        {/if}
      </div>
    </div>
  </div>
</details>
