<script lang="ts">
  // Configured port forwards with on/off, edit and delete.
  import type { PortFwd } from '../../lib/firewall';
  import type { Client } from '../../lib/net';
  import { pfRuleSummary, pfRuleTitle } from '../../lib/portForwardView';
  import { session } from '../../lib/stores';
  import Icon from '../Icon.svelte';

  interface Props {
    rules: PortFwd[];
    wanIp: string;
    clients: Client[];
    busy: boolean;
    onToggle: (r: PortFwd) => void;
    onEdit: (r: PortFwd) => void;
    onRemove: (r: PortFwd) => void;
  }
  let { rules, wanIp, clients, busy, onToggle, onEdit, onRemove }: Props = $props();
</script>

<div class="panel" style="max-width:860px">
  <div class="panel-h">
    <h2>Configured Port Forwards</h2>
    <span class="statechip {rules.some((r) => r.enabled) ? 'st-ok' : 'st-sched'}">
      {rules.filter((r) => r.enabled).length} active
    </span>
  </div>
  <div class="panel-b" style="padding:12px">
    {#each rules as r, i (i)}
      {@const title = pfRuleTitle(r, clients)}
      <div class="devrow2" style="cursor:default">
        <span class="ic"><Icon name="i-port" size={20} /></span>
        <span class="dn">
          <b>
            {title}
            <span class="statechip {r.enabled ? 'st-ok' : 'st-paused'}" style="margin-left:6px">
              {r.enabled ? 'Active' : 'Paused'}
            </span>
          </b>
          <small>{pfRuleSummary(r, wanIp, clients)}</small>
        </span>
        {#if !$session.readOnly}
          <label class="toggle">
            <input type="checkbox" checked={r.enabled} onchange={() => onToggle(r)} /><span class="track"></span><span
              class="knob"
            ></span>
          </label>
          <button class="btn sm" onclick={() => onEdit(r)} disabled={busy}>Edit</button>
          <button
            class="btn icon-only ghost"
            onclick={() => onRemove(r)}
            disabled={busy}
            title="Delete"
            aria-label="Delete {title}"
          >
            ✕
          </button>
        {/if}
      </div>
    {/each}
    {#if !rules.length}
      <p class="hint" style="padding:16px;text-align:center">
        Nothing is open yet. Press “Open access” to let a device be reached from the internet.
      </p>
    {/if}
  </div>
</div>
