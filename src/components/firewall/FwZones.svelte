<script lang="ts">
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
    <h2>Network Zones</h2>
    <span class="statechip st-ok">{zones.length} {zones.length === 1 ? 'zone' : 'zones'}</span>
  </div>
  <div class="tbl-desktop" style="overflow-x:auto">
    <table class="clients">
      <thead>
        <tr>
          <th>Zone (Networks)</th><th>Incoming</th><th>Outgoing</th><th>Forward</th><th>NAT (Masq)</th><th
            style="text-align:right"
          ></th>
        </tr>
      </thead>
      <tbody>
        {#each zones as z, i (i)}
          <tr style="cursor:default">
            <td>
              <span class="chip">{z.name}</span>
              <div class="hint mono">{z.networks.join(', ') || 'none'}</div>
            </td>
            <td>
              <select aria-label="{z.name} incoming" bind:value={zones[i]!.input} disabled={$session.readOnly}>
                {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
              </select>
            </td>
            <td>
              <select aria-label="{z.name} outgoing" bind:value={zones[i]!.output} disabled={$session.readOnly}>
                {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
              </select>
            </td>
            <td>
              <select aria-label="{z.name} forward" bind:value={zones[i]!.forward} disabled={$session.readOnly}>
                {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
              </select>
            </td>
            <td>
              <label class="toggle">
                <input
                  type="checkbox"
                  aria-label="{z.name} NAT (masquerade)"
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
                  Apply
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
          <div><span class="chip">{z.name}</span> <span class="hint mono">{z.networks.join(', ') || 'none'}</span></div>
          <label class="toggle" aria-label="NAT masquerading for {z.name}">
            <input type="checkbox" bind:checked={zones[i]!.masq} disabled={$session.readOnly} /><span class="track"
            ></span><span class="knob"></span>
          </label>
        </div>
        <div class="fw-zgrid">
          <label class="fw-zf">
            <span class="hint">Incoming</span><select bind:value={zones[i]!.input} disabled={$session.readOnly}>
              {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
            </select>
          </label>
          <label class="fw-zf">
            <span class="hint">Outgoing</span><select bind:value={zones[i]!.output} disabled={$session.readOnly}>
              {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
            </select>
          </label>
          <label class="fw-zf">
            <span class="hint">Forward</span><select bind:value={zones[i]!.forward} disabled={$session.readOnly}>
              {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
            </select>
          </label>
        </div>
        {#if !$session.readOnly}
          <div class="mcard-actions" style="justify-content:flex-end">
            <button class="btn sm primary" onclick={() => onApply(i)} disabled={!zoneDirty(z, originals[i]) || busy}>
              Apply {z.name}
            </button>
          </div>
        {/if}
      </div>
    {/each}
  </div>
</div>
