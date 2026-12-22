<script lang="ts">
  // Access Map: the selected zone's networks, Wi-Fi, purpose picker and purpose check.
  import { tr } from '../../lib/i18n';
  import Icon from '../Icon.svelte';
  import { PURPOSES, type Mismatch, type Purpose, type ZoneInfo } from '../../lib/accessMap';
  import { mismatchText, purposeLabel } from '../../lib/accessMapView';
  import { planMismatchFix, type FixPlan } from '../../lib/accessMapFix';

  let {
    zone,
    purpose,
    mismatches,
    readOnly = false,
    busy = false,
    onpurpose,
    onfix
  }: {
    zone: ZoneInfo;
    purpose: Purpose | undefined;
    mismatches: Mismatch[];
    readOnly?: boolean;
    busy?: boolean;
    onpurpose: (value: string) => void;
    onfix?: (m: Mismatch, plan: FixPlan) => void;
  } = $props();

  const selectId = $derived(`am-purpose-${zone.name}`);
</script>

<div class="panel">
  <div class="panel-h">
    <h2>{tr('accessmap.zoneTitle', 'Zone “{zone}”', { zone: zone.name })}</h2>
    <div class="zp-purpose">
      <label for={selectId}>{tr('accessmap.purposeLabel', 'What is this network for?')}</label>
      <select id={selectId} value={purpose ?? ''} disabled={readOnly || busy} onchange={(e) => onpurpose(e.currentTarget.value)}>
        <option value="">{tr('accessmap.purposeNone', 'Not set')}</option>
        {#each PURPOSES as p (p)}<option value={p}>{purposeLabel(p)}</option>{/each}
      </select>
    </div>
  </div>
  <div class="panel-b zp-body">
    <div class="zp-facts">
      <span class="hint">{tr('accessmap.networksLabel', 'Networks')}</span>
      {#each zone.networks as n (n)}<span class="chip mono">{n}</span>{:else}<span class="hint">—</span>{/each}
    </div>
    {#if zone.wifi.length}
      <div class="zp-facts">
        <span class="hint">{tr('accessmap.wifiLabel', 'Wi-Fi')}</span>
        {#each zone.wifi as w, i (i)}
          <span class="chip">
            <Icon name="i-wifi" size={12} />{w.ssid || tr('accessmap.hiddenSsid', '(no name)')}
            <span class="zp-iso">
              {w.isolate ? tr('accessmap.isolatedShort', 'Isolated') : tr('accessmap.notIsolatedShort', 'Not isolated')}
            </span>
          </span>
        {/each}
      </div>
    {/if}

    {#if !purpose}
      <p class="hint zp-tip">
        {tr('accessmap.purposeTip', 'Pick what this network is for, and Flux checks the firewall matches it.')}
      </p>
    {:else if mismatches.length}
      <ul class="zp-mm" aria-label={tr('accessmap.mismatches', 'Does not match its purpose')}>
        {#each mismatches as m, i (i)}
          {@const plan = planMismatchFix(m)}
          <li class="caution zp-call" class:zp-crit={m.severity === 'crit'}>
            <Icon name={m.severity === 'crit' ? 'i-err' : 'i-warn'} size={16} />
            <span class="zp-mm-txt">
              <b>{m.severity === 'crit' ? tr('accessmap.sevCrit', 'Risk') : tr('accessmap.sevWarn', 'Check')}:</b>
              {mismatchText(m)}
            </span>
            {#if plan && !readOnly && onfix}
              <button class="btn sm warn zp-fix" type="button" disabled={busy} onclick={() => onfix(m, plan)}>
                {plan.label}
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    {:else}
      <div class="caution zp-call zp-good" role="status">
        <Icon name="i-check" size={16} />
        <span>
          {tr('accessmap.matchesPurpose', 'The firewall matches what this network is for ({purpose}).', {
            purpose: purposeLabel(purpose)
          })}
        </span>
      </div>
    {/if}
  </div>
</div>

<style>
  .zp-purpose {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 13.5px;
    color: var(--ink-dim);
  }
  .zp-purpose select {
    min-width: 190px;
    max-width: 100%;
  }
  .zp-body {
    display: grid;
    gap: 12px;
  }
  .zp-facts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
  }
  .zp-facts .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin: 0;
  }
  /* neutral on purpose: whether isolation is wanted depends on the zone's purpose (checked below) */
  .zp-iso {
    font-size: 11.5px;
    font-weight: 700;
    color: var(--muted);
  }
  .zp-tip {
    margin: 0;
  }
  .zp-mm {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .zp-call {
    margin: 0;
    padding: 10px 12px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .zp-mm-txt {
    flex: 1 1 200px;
    min-width: 0;
  }
  .zp-fix {
    flex: 0 0 auto;
  }
  .zp-crit {
    background: var(--crit-soft);
    border-color: color-mix(in srgb, var(--crit) 35%, transparent);
  }
  .zp-crit :global(svg) {
    color: var(--crit-text);
  }
  .zp-good {
    background: var(--good-soft);
    border-color: color-mix(in srgb, var(--good) 35%, transparent);
  }
  .zp-good :global(svg) {
    color: var(--good-text);
  }
</style>
