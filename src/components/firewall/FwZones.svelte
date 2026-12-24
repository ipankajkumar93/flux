<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Zone policies (incoming / outgoing / forward, NAT) as a table, or cards on narrow screens.
  import type { FwZone } from '../../lib/firewall';
  import { POLICIES, zoneDirty } from '../../lib/firewallView';
  import { session } from '../../lib/stores';

  interface Props {
    zones: FwZone[];
    originals: FwZone[];
    busy: boolean;
    onApply: (i: number) => void;
  }
  let { zones = $bindable(), originals, busy, onApply }: Props = $props();
</script>

<div class="panel" style="margin-bottom:18px">
  <div class="panel-h">
    <h2>{tr('fwZones.networkZones', 'Network Zones')}</h2>
    <span class="statechip st-ok">{zones.length} {zones.length === 1 ? tr('fwZones.zone', 'zone') : tr('fwZones.zones', 'zones')}</span>
  </div>
  <div class="tbl-desktop" style="overflow-x:auto">
    <table class="clients">
      <thead>
        <tr>
          <th>{tr('fwZones.zoneNetworks', 'Zone (Networks)')}</th><th>{tr('fwZones.incoming', 'Incoming')}</th><th>{tr('fwZones.outgoing', 'Outgoing')}</th><th>{tr('fwZones.forward', 'Forward')}</th><th>{tr('fwZones.natMasq', 'NAT (Masq)')}</th><th
            style="text-align:right"
          ></th>
        </tr>
      </thead>
      <tbody>
        {#each zones as z, i (i)}
          <tr style="cursor:default">
            <td>
              <span class="chip">{z.name}</span>
              <div class="hint mono">{z.networks.join(', ') || tr('common.none', 'none')}</div>
            </td>
            <td>
              <select aria-label={tr('fwZones.incoming2', '{name} incoming', { name: z.name })} bind:value={zones[i]!.input} disabled={$session.readOnly}>
                {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
              </select>
            </td>
            <td>
              <select aria-label={tr('fwZones.outgoing2', '{name} outgoing', { name: z.name })} bind:value={zones[i]!.output} disabled={$session.readOnly}>
                {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
              </select>
            </td>
            <td>
              <select aria-label={tr('fwZones.forward2', '{name} forward', { name: z.name })} bind:value={zones[i]!.forward} disabled={$session.readOnly}>
                {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
              </select>
            </td>
            <td>
              <label class="toggle">
                <input
                  type="checkbox"
                  aria-label={tr('fwZones.natMasquerade', '{name} NAT (masquerade)', { name: z.name })}
                  bind:checked={zones[i]!.masq}
                  disabled={$session.readOnly}
                /><span class="track"></span><span class="knob"></span>
              </label>
            </td>
            <td style="text-align:right">
              {#if !$session.readOnly}
                <button
                  class="btn sm primary"
                  onclick={() => onApply(i)}
                  disabled={!zoneDirty(z, originals[i]) || busy}
                >
                  {tr('common.apply', 'Apply')}
                </button>
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  <div class="mcard-list">
    {#each zones as z, i (i)}
      <div class="mcard">
        <div class="mcard-h">
          <div><span class="chip">{z.name}</span> <span class="hint mono">{z.networks.join(', ') || tr('common.none', 'none')}</span></div>
          <label class="toggle">
            <input
              type="checkbox"
              aria-label={tr('fwZones.natMasqueradingFor', 'NAT masquerading for {name}', { name: z.name })}
              bind:checked={zones[i]!.masq}
              disabled={$session.readOnly}
            /><span class="track"
            ></span><span class="knob"></span>
          </label>
        </div>
        <div class="fw-zgrid">
          <label class="fw-zf">
            <span class="hint">{tr('fwZones.incoming', 'Incoming')}</span><select bind:value={zones[i]!.input} disabled={$session.readOnly}>
              {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
            </select>
          </label>
          <label class="fw-zf">
            <span class="hint">{tr('fwZones.outgoing', 'Outgoing')}</span><select bind:value={zones[i]!.output} disabled={$session.readOnly}>
              {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
            </select>
          </label>
          <label class="fw-zf">
            <span class="hint">{tr('fwZones.forward', 'Forward')}</span><select bind:value={zones[i]!.forward} disabled={$session.readOnly}>
              {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
            </select>
          </label>
        </div>
        {#if !$session.readOnly}
          <div class="mcard-actions" style="justify-content:flex-end">
            <button class="btn sm primary" onclick={() => onApply(i)} disabled={!zoneDirty(z, originals[i]) || busy}>
              {tr('fwZones.apply', 'Apply {name}', { name: z.name })}
            </button>
          </div>
        {/if}
      </div>
    {/each}
  </div>
</div>
