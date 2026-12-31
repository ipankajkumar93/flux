<script lang="ts">
  import Icon from '../Icon.svelte';
  import { tr } from '../../lib/i18n';
  // Traffic rules: the editor for a new or edited rule, then each rule with order, edit, on/off and delete.
  import type { FwRule, FwZone } from '../../lib/firewall';
  import { POLICIES, PROTOS, decidedBy, ruleSourceText, type RuleDraft } from '../../lib/firewallView';
  import { session } from '../../lib/stores';
  import { isPortOrRange } from '../../lib/validate';
  import TagInput from '../TagInput.svelte';

  interface Props {
    rules: FwRule[];
    zones: FwZone[];
    draft: RuleDraft | null;
    editId: string | null;
    busy: boolean;
    onNew: () => void;
    onEdit: (r: FwRule) => void;
    onSave: () => void;
    onCancel: () => void;
    onToggle: (r: FwRule) => void;
    onMove: (idx: number, dir: -1 | 1) => void;
    onDelete: (r: FwRule) => void;
  }
  let {
    rules,
    zones,
    draft = $bindable(),
    editId,
    busy,
    onNew,
    onEdit,
    onSave,
    onCancel,
    onToggle,
    onMove,
    onDelete
  }: Props = $props();

  const enterSaves = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onSave();
    }
  };
</script>

<div class="panel u-mb-18">
  <div class="panel-h">
    <h2>{tr('fwRules.trafficRules', 'Traffic rules')}</h2>
    <span class="statechip {rules.some((r) => r.enabled) ? 'st-ok' : 'st-sched'}">
      {tr('fwRules.active', '{count} active', { count: rules.filter((r) => r.enabled).length })}
    </span>
    {#if !$session.readOnly}
      <button class="btn sm u-ml-auto" onclick={onNew} disabled={busy || !!draft}>{tr('fwRules.addRule', '+ Add rule')}</button>
    {/if}
  </div>
  <div class="panel-b u-pt-0">
    <div class="tbl-desktop u-ox-auto">
      <table class="clients">
        <thead>
          <tr><th>{tr('common.name', 'Name')}</th><th>{tr('fwRules.fromTo', 'From → To')}</th><th>{tr('fwRules.match', 'Match')}</th><th>{tr('common.action', 'Action')}</th><th class="u-text-right"></th></tr>
        </thead>
        <tbody>
          {#if draft}
            <tr>
              <td>
                <input
                  type="text"
                  aria-label={tr('fwRules.ruleName', 'Rule name')}
                  bind:value={draft.name}
                  placeholder={tr('fwRules.eGAllowSsh', 'e.g. Allow SSH')}
                  class="u-min-w-130"
                  onkeydown={enterSaves}
                />
              </td>
              <td>
                <select aria-label={tr('fwRules.fromZone', 'From zone')} bind:value={draft.src}>
                  <option value="">{tr('fwRules.anyAllZones', 'any (all zones)')}</option>{#each zones as z (z.id)}<option value={z.name}>
                      {z.name}
                    </option>{/each}
                </select>
                →
                <select aria-label={tr('fwRules.toZone', 'To zone')} bind:value={draft.dest}>
                  <option value="">{tr('fwRules.routerThisDevice', 'router (this device)')}</option>{#each zones as z (z.id)}<option value={z.name}>
                      {z.name}
                    </option>{/each}
                </select>
              </td>
              <td>
                <select aria-label={tr('fwRules.protocol', 'Protocol')} bind:value={draft.proto}>
                  {#each PROTOS as p (p.v)}<option value={p.v}>{p.label}</option>{/each}
                  {#if draft.proto && !PROTOS.some((p) => p.v === draft?.proto)}<option value={draft.proto}>
                      {draft.proto}
                    </option>{/if}
                </select>
                <div class="u-mt-6">
                  <TagInput
                    bind:value={draft.destPort}
                    sep=" "
                    placeholder={tr('fwRules.portsEG80443', 'Ports (e.g. 80, 443)')}
                    validate={isPortOrRange}
                    compact
                  />
                </div>
              </td>
              <td>
                <select aria-label={tr('common.action', 'Action')} bind:value={draft.target}>
                  {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
                </select>
              </td>
              <td class="u-text-right u-ws-nowrap">
                <button class="btn sm primary" onclick={onSave} disabled={busy}>{tr('common.save', 'Save')}</button>
                <button class="btn icon-only ghost" onclick={onCancel} disabled={busy} title={tr('common.cancel', 'Cancel')} aria-label={tr('common.cancel', 'Cancel')}><Icon name="i-x" size={15} /></button>
              </td>
            </tr>
            <tr class="srcrow">
              <td class="hint">{tr('fwRules.limitSource', 'Limit source')}</td>
              <td colspan="4">
                <div class="u-flex u-gap-8 u-flex-wrap u-items-flex-start">
                  <input
                    type="text"
                    class="mono u-flex-1-1-160 u-min-w-0"
                    bind:value={draft.srcMac}
                    aria-label={tr('fwRules.sourceMac', 'Source MAC')}
                    placeholder={tr('fwRules.macAaBbCcDd', 'MAC (AA:BB:CC:DD:EE:FF)')}
                    spellcheck="false"
                    onkeydown={enterSaves}
                  />
                  <input
                    type="text"
                    class="mono u-flex-1-1-130 u-min-w-0"
                    bind:value={draft.srcIp}
                    aria-label={tr('fwRules.sourceIpOrCidr', 'Source IP or CIDR')}
                    placeholder={tr('fwRules.ipOrCidr', 'IP or CIDR')}
                    spellcheck="false"
                    onkeydown={enterSaves}
                  />
                  <TagInput
                    bind:value={draft.srcPort}
                    sep=" "
                    placeholder={tr('fwRules.sourcePortsEG1024', 'Source ports (e.g. 1024-65535)')}
                    validate={isPortOrRange}
                    compact
                  />
                </div>
              </td>
            </tr>
          {/if}
          {#each rules as r, idx (r.id)}
            {@const from = ruleSourceText(r)}
            {@const above = decidedBy(rules, idx)}
            <tr class:offline={!r.enabled}>
              <td><b>{r.name || tr('fwRules.unnamed', '(unnamed)')}</b></td>
              <td>
                {r.src || tr('fwRules.any', 'any')} → {r.dest || tr('fwRules.any', 'any')}
                {#if from}<div class="hint mono">{from}</div>{/if}
                {#if r.more?.length}<div class="hint">
                    {tr('fwRules.moreOptions', 'More conditions, set outside Flux: {options}', { options: r.more.join(', ') })}
                  </div>{/if}
                {#if above}<div class="hint">
                    {tr('fwRules.noEffect', 'No effect: "{name}" above already decides this traffic.', { name: above.name || tr('fwRules.unnamed', '(unnamed)') })}
                  </div>{/if}
              </td>
              <td class="mono">
                {r.proto === 'all' ? tr('fwRules.any', 'any') : r.proto}{#if r.destPort}
                  :{r.destPort}{/if}
              </td>
              <td><span class="chip">{r.target}</span></td>
              <td class="u-text-right u-ws-nowrap">
                {#if !$session.readOnly}
                  <button
                    class="btn icon-only ghost"
                    onclick={() => onMove(idx, -1)}
                    disabled={busy || idx === 0}
                    title={tr('fwRules.moveUp', 'Move up')}
                  >
                    <Icon name="i-arrow-up" size={14} />
                  </button>
                  <button
                    class="btn icon-only ghost"
                    onclick={() => onMove(idx, 1)}
                    disabled={busy || idx === rules.length - 1}
                    title={tr('fwRules.moveDown', 'Move down')}
                  >
                    <Icon name="i-arrow-down" size={14} />
                  </button>
                  <button class="btn sm" onclick={() => onEdit(r)} disabled={busy}><Icon name="i-edit" size={14} /> {tr('common.edit', 'Edit')}</button>
                  <button class="btn sm" onclick={() => onToggle(r)} disabled={busy}>
                    {r.enabled ? tr('common.disable', 'Disable') : tr('fwRules.enable', 'Enable')}
                  </button>
                  <button
                    class="btn icon-only ghost"
                    onclick={() => onDelete(r)}
                    disabled={busy}
                    title={tr('common.delete', 'Delete')}
                    aria-label={tr('fwRules.deleteRule', 'Delete rule {v}', { v: r.name || 'Unnamed' })}
                  >
                    <Icon name="i-trash" size={15} />
                  </button>
                {/if}
              </td>
            </tr>
          {/each}
          {#if !rules.length && !draft}
            <tr>
              <td colspan="5" class="u-c-muted u-p-18">
                {tr('fwRules.noCustomRulesYetDevice', 'No custom rules yet. Device blocks and parental schedules are managed on their own screens.')}
              </td>
            </tr>
          {/if}
        </tbody>
      </table>
    </div>
    <div class="mcard-list u-p-12-0-0">
      {#if draft}
        <div class="mcard sel">
          <div class="mcard-h"><b>{editId ? tr('fwRules.editRule', 'Edit Rule') : tr('fwRules.newTrafficRule', 'New Traffic Rule')}</b></div>
          <input type="text" aria-label={tr('fwRules.ruleName', 'Rule name')} bind:value={draft.name} placeholder={tr('fwRules.ruleNameEGAllow', 'Rule name (e.g. Allow SSH)')} />
          <div class="fw-zgrid">
            <label class="fw-zf">
              <span class="hint">{tr('fwRules.fromZone', 'From zone')}</span><select bind:value={draft.src}>
                <option value="">{tr('fwRules.any', 'any')}</option>{#each zones as z (z.id)}<option value={z.name}>{z.name}</option>{/each}
              </select>
            </label>
            <label class="fw-zf">
              <span class="hint">{tr('fwRules.toZone', 'To zone')}</span><select bind:value={draft.dest}>
                <option value="">{tr('fwRules.router', 'router')}</option>{#each zones as z (z.id)}<option value={z.name}>{z.name}</option>{/each}
              </select>
            </label>
            <label class="fw-zf">
              <span class="hint">{tr('common.action', 'Action')}</span><select bind:value={draft.target}>
                {#each POLICIES as p (p)}<option value={p}>{p}</option>{/each}
              </select>
            </label>
          </div>
          <div class="fw-zgrid">
            <label class="fw-zf">
              <span class="hint">{tr('fwRules.protocol', 'Protocol')}</span><select aria-label={tr('fwRules.protocol', 'Protocol')} bind:value={draft.proto}>
                {#each PROTOS as p (p.v)}<option value={p.v}>{p.label}</option>{/each}
              </select>
            </label>
            <div class="fw-zf u-col-span-2">
              <span class="hint">{tr('fwRules.destPorts', 'Dest ports')}</span><TagInput
                bind:value={draft.destPort}
                sep=" "
                placeholder="80, 443"
                validate={isPortOrRange}
                compact
              />
            </div>
          </div>
          <div class="fw-zgrid">
            <label class="fw-zf u-col-span-2">
              <span class="hint">{tr('fwRules.sourceMac', 'Source MAC')}</span><input
                type="text"
                class="mono"
                bind:value={draft.srcMac}
                placeholder={tr('fwRules.macAaBbCcDd', 'MAC (AA:BB:CC:DD:EE:FF)')}
                spellcheck="false"
              />
            </label>
            <label class="fw-zf">
              <span class="hint">{tr('fwRules.sourceIpOrCidr', 'Source IP or CIDR')}</span><input
                type="text"
                class="mono"
                bind:value={draft.srcIp}
                placeholder={tr('fwRules.ipOrCidr', 'IP or CIDR')}
                spellcheck="false"
              />
            </label>
            <div class="fw-zf">
              <span class="hint">{tr('fwRules.sourcePorts', 'Source ports')}</span><TagInput
                bind:value={draft.srcPort}
                sep=" "
                placeholder="1024-65535"
                validate={isPortOrRange}
                compact
              />
            </div>
          </div>
          <div class="mcard-actions">
            <button class="btn sm primary" onclick={onSave} disabled={busy}>{tr('common.save', 'Save')}</button>
            <button class="btn sm ghost" onclick={onCancel} disabled={busy}>{tr('common.cancel', 'Cancel')}</button>
          </div>
        </div>
      {/if}
      {#each rules as r, idx (r.id)}
        {@const from = ruleSourceText(r)}
        {@const above = decidedBy(rules, idx)}
        <div class="mcard" style={!r.enabled ? 'opacity:.62' : ''}>
          <div class="mcard-h">
            <b>{r.name || tr('fwRules.unnamed', '(unnamed)')}</b>
            <div class="u-flex u-items-center u-gap-6">
              <span class="chip">{r.target}</span>
              <span class="statechip {r.enabled ? 'st-ok' : 'st-paused'}">{r.enabled ? tr('common.on', 'On') : tr('common.off', 'Off')}</span>
            </div>
          </div>
          <div class="mcard-meta mono">
            <span>{r.src || tr('fwRules.any', 'any')} → {r.dest || tr('fwRules.any', 'any')}</span>
            <span>{r.proto === 'all' ? tr('fwRules.any', 'any') : r.proto}{r.destPort ? `:${r.destPort}` : ''}</span>
            {#if from}<span>{from}</span>{/if}
          </div>
          {#if r.more?.length}<div class="hint">
            {tr('fwRules.moreOptions', 'More conditions, set outside Flux: {options}', { options: r.more.join(', ') })}
          </div>{/if}
          {#if above}<div class="hint">
            {tr('fwRules.noEffect', 'No effect: "{name}" above already decides this traffic.', { name: above.name || tr('fwRules.unnamed', '(unnamed)') })}
          </div>{/if}
          {#if !$session.readOnly}
            <div class="mcard-actions">
              <button class="btn sm" onclick={() => onEdit(r)} disabled={busy}><Icon name="i-edit" size={14} /> {tr('common.edit', 'Edit')}</button>
              <button class="btn sm" onclick={() => onToggle(r)} disabled={busy}>
                {r.enabled ? tr('common.disable', 'Disable') : tr('fwRules.enable', 'Enable')}
              </button>
              <button
                class="btn icon-only ghost"
                onclick={() => onMove(idx, -1)}
                disabled={busy || idx === 0}
                title={tr('fwRules.moveUp', 'Move up')}
              >
                <Icon name="i-arrow-up" size={14} />
              </button>
              <button
                class="btn icon-only ghost"
                onclick={() => onMove(idx, 1)}
                disabled={busy || idx === rules.length - 1}
                title={tr('fwRules.moveDown', 'Move down')}
              >
                <Icon name="i-arrow-down" size={14} />
              </button>
              <button
                class="btn icon-only ghost"
                onclick={() => onDelete(r)}
                disabled={busy}
                title={tr('common.delete', 'Delete')}
                aria-label={tr('fwRules.deleteRule', 'Delete rule {v}', { v: r.name || 'Unnamed' })}
              >
                <Icon name="i-trash" size={15} />
              </button>
            </div>
          {/if}
        </div>
      {/each}
      {#if !rules.length && !draft}
        <div class="mcard-empty">
          {tr('fwRules.noCustomRulesYetDevice', 'No custom rules yet. Device blocks and parental schedules are managed on their own screens.')}
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  tr.offline b {
    color: var(--muted);
  }
  tr.srcrow td {
    border-top: 0;
    padding-top: 0;
  }
  tr.srcrow input {
    margin-right: 6px;
  }
</style>
