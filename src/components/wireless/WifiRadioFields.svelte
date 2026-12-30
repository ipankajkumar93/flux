<script lang="ts">
  // Country (one for all bands) and transmit power (per band) in the forms of a Unified Wi-Fi network.
  // They are the same settings as on each band's own tab: `edit` holds only what is changed here (lib/wifiRadioEdit.ts).
  import { tr } from '../../lib/i18n';
  import { session } from '../../lib/stores';
  import type { WifiRadio } from '../../lib/wireless';
  import {
    countriesDiffer,
    countryOf,
    powerOf,
    radioEditProblem,
    radioEditWarnings,
    type RadioEdit
  } from '../../lib/wifiRadioEdit';
  import Help from '../Help.svelte';
  import Notice from '../Notice.svelte';
  import TxPowerSelect from './TxPowerSelect.svelte';

  interface Props {
    radios: WifiRadio[];
    countries: { code: string; name: string }[];
    edit: RadioEdit;
    /** Start of the ids, unique on the page. */
    id: string;
    /** In a dialog: labels above the fields. */
    stacked?: boolean;
  }
  let { radios, countries, edit = $bindable(), id, stacked = false }: Props = $props();

  const country = $derived(countryOf(radios, edit));
  const differ = $derived(countriesDiffer(radios));
  const problem = $derived(radioEditProblem(radios, edit));
  const warnings = $derived(radioEditWarnings(radios, edit));
  const newCountry = $derived(edit.country !== null && radios.some((r) => r.country.toUpperCase() !== country));
</script>

{#snippet countryField()}
  <select
    id="{id}-country"
    value={country}
    onchange={(e) => (edit.country = e.currentTarget.value)}
    disabled={$session.readOnly}
    class="u-max-w-100p"
  >
    <option value="">{tr('common.driverDefault', 'Driver default')}</option>
    {#each countries as c (c.code)}<option value={c.code}>{c.code} — {c.name}</option>{/each}
    {#if country && !countries.some((c) => c.code === country)}<option value={country}>{country}</option>{/if}
  </select>
  <span class="hint">
    {differ
      ? tr(
          'wifiRadioFields.countriesDiffer',
          'Your bands have different countries now ({list}). Saving sets this one on all of them.',
          { list: radios.map((r) => `${r.bandLabel}: ${r.country || '-'}`).join(', ') }
        )
      : tr('wifiRadioFields.sameForAll', 'The same for all bands.')}
  </span>
  {#each warnings as w (w)}<Notice role="note" class="u-m-0">{w}</Notice>{/each}
{/snippet}

{#snippet powerFields()}
  <div class="wrf-bands">
    {#each radios as r (r.id)}
      <label class="wrf-band">
        <span class="hint">{r.bandLabel}</span>
        <TxPowerSelect
          value={powerOf(r, edit)}
          options={r.txpowerOptions}
          label={tr('wifiRadioFields.powerOn', 'Transmit power on {band}', { band: r.bandLabel })}
          onchange={(v) => (edit.txpower[r.id] = v)}
        />
      </label>
    {/each}
  </div>
  <span class="hint">
    {newCountry
      ? tr(
          'wifiRadioFields.powerAfterCountry',
          'The choices are for the current country. Check the power again after saving.'
        )
      : tr(
          'wifiRadioFields.powerShared',
          'Applies to every network on that band, the same setting as on the band’s own tab. Auto = the highest power allowed.'
        )}
  </span>
  {#if problem}<span class="hint u-c-crit-text" role="alert">{problem}</span>{/if}
{/snippet}

{#if stacked}
  <div class="wrf-stack">
    <label class="hint" for="{id}-country">{tr('common.countryRegion', 'Country / region')}</label>
    {@render countryField()}
  </div>
  <div class="wrf-stack" role="group" aria-labelledby="{id}-power">
    <span class="hint" id="{id}-power">{tr('wifiRadioAdvanced.transmitPower', 'Transmit power')}</span>
    {@render powerFields()}
  </div>
{:else}
  <div class="form-row">
    <div class="lbl">
      <label for="{id}-country">{tr('common.countryRegion', 'Country / region')}</label><Help
        text={tr(
          'wifiRadioAdvanced.setsLegalChannelsAndTransmit',
          'Sets legal channels and transmit power limits for your country.'
        )}
      />
    </div>
    <div class="ctl u-flex-column u-items-flex-start u-gap-6">{@render countryField()}</div>
  </div>
  <div class="form-row" role="group" aria-labelledby="{id}-power">
    <div class="lbl">
      <span id="{id}-power">{tr('wifiRadioAdvanced.transmitPower', 'Transmit power')}</span><Help
        text={tr(
          'wifiRadioAdvanced.radioOutputPowerInDbm',
          'Radio output power in dBm. Higher values extend range; lower values cut neighbor interference and overlap. Hardware & country regulations cap the maximum.'
        )}
      />
    </div>
    <div class="ctl u-flex-column u-items-flex-start u-gap-6">{@render powerFields()}</div>
  </div>
{/if}

<style>
  /* Every band in one line, however narrow the page is. */
  .wrf-bands {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 140px);
    gap: 6px;
    width: 100%;
  }
  .wrf-band {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .wrf-stack {
    display: grid;
    gap: 4px;
  }
</style>
