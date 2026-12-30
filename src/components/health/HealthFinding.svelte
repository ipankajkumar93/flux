<script lang="ts">
  import { tr } from '../../lib/i18n';
  // One finding: select box (safe fixes), severity, Fix button, preferred option and new passphrase.
  import { fleetAuditState, type AuditFinding } from '../../lib/audit';
  import { NO_ROOT_PASSWORD } from '../../lib/rootPassword';
  import { sevChipCls } from '../../lib/configHealthView';
  import { openPasswordCard } from '../../lib/jump';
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
  <div class="u-flex u-items-flex-start u-justify-space-between u-gap-10 u-flex-wrap">
    <div class="u-flex u-items-center u-gap-8 u-flex-wrap">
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
    {:else if f.ruleId === NO_ROOT_PASSWORD && !$session.readOnly}
      <button
        class="btn sm"
        type="button"
        onclick={() => openPasswordCard(f.routerIp === $fleetAuditState.report?.localIp ? '' : f.routerIp)}
      >
        {tr('common.setPassword', 'Set password')}
      </button>
    {/if}
  </div>
  <p class="hint u-m-0">{f.description}</p>

  {#if f.options?.length && !$session.readOnly}
    <div class="u-flex u-items-center u-gap-8 u-flex-wrap">
      <span class="hint u-fs-12">{tr('healthFinding.preferredOption', 'Preferred option:')}</span>
      <select aria-label={tr('healthFinding.preferredFixOption', 'Preferred fix option')} bind:value={choice} class="u-max-w-340">
        {#each f.options as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
      </select>
    </div>
  {/if}

  {#if f.allowPassphraseInput && !$session.readOnly}
    <div class="u-flex u-items-center u-gap-8 u-flex-wrap">
      <div class="u-flex-1-1-240 u-min-w-200 u-max-w-340">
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
