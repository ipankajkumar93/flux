<script lang="ts">
  import { tr } from '../../lib/i18n';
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

<div class="panel u-max-w-860">
  <div class="panel-h">
    <h2>{tr('pfRuleList.configuredPortForwards', 'Configured Port Forwards')}</h2>
    <span class="statechip {rules.some((r) => r.enabled) ? 'st-ok' : 'st-sched'}">
      {tr('pfRuleList.active', '{count} active', { count: rules.filter((r) => r.enabled).length })}
    </span>
  </div>
  <div class="panel-b u-p-12">
    {#each rules as r, i (i)}
      {@const title = pfRuleTitle(r, clients)}
      <div class="devrow2 u-cursor-default">
        <span class="ic"><Icon name="i-port" size={20} /></span>
        <span class="dn">
          <b>
            {title}
            <span class="statechip {r.enabled ? 'st-ok' : 'st-paused'} u-ml-6">
              {r.enabled ? tr('common.active', 'Active') : tr('common.paused', 'Paused')}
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
          <button class="btn sm" onclick={() => onEdit(r)} disabled={busy}><Icon name="i-edit" size={14} /> {tr('common.edit', 'Edit')}</button>
          <button
            class="btn icon-only ghost"
            onclick={() => onRemove(r)}
            disabled={busy}
            title={tr('common.delete', 'Delete')}
            aria-label={tr('pfRuleList.delete', 'Delete {title}', { title })}
          >
            <Icon name="i-trash" size={15} />
          </button>
        {/if}
      </div>
    {/each}
    {#if !rules.length}
      <p class="hint u-p-16 u-text-center">
        {tr('pfRuleList.nothingIsOpenYetPress', 'Nothing is open yet. Press “Open access” to let a device be reached from the internet.')}
      </p>
    {/if}
  </div>
</div>
