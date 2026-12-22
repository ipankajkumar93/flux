<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Wireless band → Advanced radio & access settings: country and transmit power, then any per-SSID rows.
  import type { Snippet } from 'svelte';
  import Help from '../Help.svelte';
  import { session } from '../../lib/stores';
  import { txpowerRangeHint, type WifiRadio } from '../../lib/wireless';

  interface Props {
    radios: WifiRadio[];
    sel: number;
    countries: { code: string; name: string }[];
    managedByGateway: boolean;
    /** Per-SSID rows after transmit power (none on a band without SSIDs). */
    children?: Snippet;
  }

  let { radios = $bindable(), sel, countries, managedByGateway, children }: Props = $props();

  // Rendered only while radios[sel] exists (the band panel is inside {:else if r}).
  const r = $derived(radios[sel]!);
</script>

<details class="adv" style="margin-top:8px">
  <summary>{tr('wifiRadioAdvanced.advancedRadioAccessSettings', 'Advanced radio & access settings')}</summary>
  <div class="advb">
    <div class="form-row">
      <div class="lbl">
        {tr('common.countryRegion', 'Country / region')}<Help
          text={tr(
            'wifiRadioAdvanced.setsLegalChannelsAndTransmit',
            'Sets legal channels and transmit power limits for your country.'
          )}
        />
      </div>
      <div class="ctl" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <select bind:value={r.country} disabled={$session.readOnly || managedByGateway}>
          <option value="">{tr('common.driverDefault', 'Driver default')}</option>
          {#each countries as c, i (i)}<option value={c.code}>{c.code} — {c.name}</option>{/each}
        </select>
        {#if managedByGateway}<span class="statechip st-ok">
            {tr('common.managedByGateway', 'Managed by Gateway')}
          </span>{/if}
      </div>
    </div>
    <div class="form-row" style={children ? undefined : 'border:0'}>
      <div class="lbl">
        {tr('wifiRadioAdvanced.transmitPower', 'Transmit power')}<Help
          text={tr(
            'wifiRadioAdvanced.radioOutputPowerInDbm',
            'Radio output power in dBm. Higher values extend range; lower values cut neighbor interference and overlap. Hardware & country regulations cap the maximum.'
          )}
        />
      </div>
      <div class="ctl" style="flex-direction:column;align-items:flex-start;gap:6px">
        {#if r.txpowerOptions.length}
          <select bind:value={r.txpower} disabled={$session.readOnly}>
            <option value="">{tr('wifiRadioAdvanced.driverDefaultAutoMax', 'Driver default (auto / max)')}</option>
            {#each r.txpowerOptions as tp, i (i)}
              <option value={String(tp.dbm)}>
                {tr('wifiRadioAdvanced.dbmMw', '{dbm} dBm ({mw} mW){v}', {
                  dbm: tp.dbm,
                  mw: tp.mw,
                  v: tp.active ? ' · active' : ''
                })}
              </option>
            {/each}
            {#if r.txpower && !r.txpowerOptions.some((o) => String(o.dbm) === r.txpower)}
              <option value={r.txpower}>
                {tr('wifiRadioAdvanced.dbmSaved', '{txpower} dBm (saved)', { txpower: r.txpower })}
              </option>
            {/if}
          </select>
        {:else}
          <div style="display:flex;align-items:center;gap:8px">
            <input
              type="number"
              min="0"
              max="30"
              step="1"
              bind:value={r.txpower}
              placeholder={tr('wifiRadioAdvanced.autoMax', 'Auto (max)')}
              style="width:120px"
              disabled={$session.readOnly}
            />
            <span class="hint">{tr('wifiRadioAdvanced.dbm030', 'dBm (0–30)')}</span>
          </div>
        {/if}
        <span class="hint">{txpowerRangeHint(r)}</span>
      </div>
    </div>
    {@render children?.()}
  </div>
</details>
