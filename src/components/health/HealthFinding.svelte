<script lang="ts">
  import { tr } from '../../lib/i18n';
  // One finding: select box (safe fixes), severity, Fix button, preferred option and new passphrase.
  import type { AuditFinding } from '../../lib/audit';
  import { sevChipCls } from '../../lib/configHealthView';
  import { session } from '../../lib/stores';
  import { generateWifiPassphrase } from '../../lib/wifiNetTx';
  import PasswordInput from '../PasswordInput.svelte';

  interface Props {
    f: AuditFinding;
    selected?: boolean | undefined;
    choice?: string | undefined;
    passphrase: string | undefined;
    fixing: boolean;
    fixingId: string;
    onPassphrase: (v: string) => void;
    onFix: () => void;
  }
  let {
    f,
    selected = $bindable(),
    choice = $bindable(),
    passphrase,
    fixing,
    fixingId,
    onPassphrase,
    onFix
  }: Props = $props();

  const isChecked = $derived(Boolean(selected));
</script>

<div
  style="padding:12px 14px;border:1px solid {isChecked ? 'var(--accent)' : 'var(--line)'};background:{isChecked
    ? 'color-mix(in srgb,var(--accent) 6%,var(--panel))'
    : 'transparent'};border-radius:12px;display:grid;gap:8px;transition:.14s"
>
  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      {#if f.fixable && !$session.readOnly && !f.allowPassphraseInput}
        <label class="cbhit"><input type="checkbox" aria-label={`Select fix: ${f.title}`} bind:checked={selected} /></label>
      {/if}
      <span class="statechip {sevChipCls(f.severity)}">{f.severity.toUpperCase()}</span>
      <b>{f.title}</b>
      {#if isChecked}
        <span class="statechip st-ok">{tr('healthFinding.selected', 'Selected')}</span>
      {/if}
    </div>
    {#if f.fixable && !$session.readOnly}
      <button class="btn sm primary" type="button" disabled={fixing} onclick={onFix}>
        {fixingId === f.id ? tr('healthFinding.fixing', 'Fixing…') : f.fixLabel || tr('healthFinding.fixNow', 'Fix Now')}
      </button>
    {/if}
  </div>
  <p class="hint" style="margin:0">{f.description}</p>

  {#if f.options?.length && !$session.readOnly}
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <span class="hint" style="font-size:12px">{tr('healthFinding.preferredOption', 'Preferred option:')}</span>
      <select aria-label={tr('healthFinding.preferredFixOption', 'Preferred fix option')} bind:value={choice} style="max-width:340px">
        {#each f.options as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
      </select>
    </div>
  {/if}

  {#if f.allowPassphraseInput && !$session.readOnly}
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <div style="flex:1 1 240px;min-width:200px;max-width:340px">
        <PasswordInput
          value={passphrase ?? ''}
          oninput={onPassphrase}
          policy={true}
          placeholder={tr('healthFinding.new12CharacterPassword', 'New 12+ character password')}
        />
      </div>
      <button class="btn sm ghost" type="button" onclick={() => onPassphrase(generateWifiPassphrase())}>
        {tr('healthFinding.generateStrongPassword', 'Generate strong password')}
      </button>
    </div>
  {/if}
</div>
