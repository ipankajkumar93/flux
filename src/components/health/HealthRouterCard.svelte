<script lang="ts">
  import { t, tr } from '../../lib/i18n';
  // One router's card: role, sync / sign-in state, its findings and the config comparison vs the Gateway.
  import type { AuditFinding, RouterAuditSummary } from '../../lib/audit';
  import { healthRoleLabel, wasScanned } from '../../lib/configHealthView';
  import { nodeBadge, nodeKindOf } from '../../lib/fleet';
  import { session } from '../../lib/stores';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import HealthFinding from './HealthFinding.svelte';

  interface Props {
    r: RouterAuditSummary;
    authFailMsg: string;
    focused: boolean;
    selectedIds: Record<string, boolean>;
    choiceById: Record<string, string>;
    passphraseById: Record<string, string>;
    fixing: boolean;
    fixingId: string;
    onPassphrase: (id: string, v: string) => void;
    onFix: (f: AuditFinding) => void;
    onSync: () => void;
    onManage: () => void;
  }
  let {
    r,
    authFailMsg,
    focused,
    selectedIds = $bindable(),
    choiceById = $bindable(),
    passphraseById,
    fixing,
    fixingId,
    onPassphrase,
    onFix,
    onSync,
    onManage
  }: Props = $props();

  // Not confirmed yet is a step to take, not a sign-in that failed.
  const signInFailed = $derived(Boolean(authFailMsg) && authFailMsg !== t('beacon.confirmNeeded'));
  const driftDiffs = $derived(r.drift.filter((d) => d.status === 'differs').length);
</script>

<div
  id={`health-router-${r.ip}`}
  class="panel"
  style="margin-bottom:16px;{focused
    ? 'border-color:var(--accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 24%,transparent)'
    : ''}"
>
  <div class="panel-h u-flex-wrap u-gap-8">
    <div class="u-flex u-items-center u-gap-10 u-min-w-0 u-flex-wrap">
      <span class="hcard-ic tone-good u-w-30 u-h-30 u-radius-8" aria-hidden="true">
        <Icon name="d-router" size={15} />
      </span>
      <div>
        <h2 class="u-m-0 u-fs-15">{r.name} {#if wasScanned(r)}<span class="cnt-pill">{r.findings.length}</span>{/if}</h2>
        <span class="mono hint u-fs-12">{r.ip}</span>
      </div>
      <span class={nodeBadge(nodeKindOf(r.role, r.role))}>
        {healthRoleLabel(r.role)}
      </span>
      {#if r.outOfSync}
        <span class="statechip st-paused">{tr('common.outOfSync', 'Out of sync')}</span>
      {/if}
      {#if signInFailed}
        <span class="statechip st-paused" title={authFailMsg}>{tr('healthRouterCard.signInFailed2', 'Sign in failed')}</span>
      {:else if !r.authenticated}
        <span class="statechip st-off">{tr('healthRouterCard.signInNeeded', 'Sign in needed')}</span>
      {/if}
    </div>
    <div class="u-ml-auto u-flex u-gap-8 u-items-center u-flex-wrap">
      {#if r.outOfSync && r.authenticated && !$session.readOnly}
        <button class="btn sm primary" type="button" disabled={fixing} onclick={onSync}>{tr('healthRouterCard.syncNow', 'Sync now')}</button>
      {/if}
      {#if r.role !== 'gateway'}
        <button class="btn sm ghost" type="button" onclick={onManage}>
          {r.authenticated ? tr('healthRouterCard.manage', 'Manage') : tr('healthRouterCard.signIn', 'Sign in ›')}
        </button>
      {/if}
    </div>
  </div>

  <div class="panel-b">
    {#if !r.authenticated}
      <p class="hint u-m-0">
        {#if authFailMsg}
          <!-- The real reason (wrong password, or not yet confirmed for the Gateway password: HIL A9). -->
          <b style={signInFailed ? 'color:var(--crit-text)' : ''}>{authFailMsg}</b> {tr('healthRouterCard.clickSignInToUnlock', 'Click')} <b>{tr('healthRouterCard.signIn', 'Sign in ›')}</b> {tr('healthRouterCard.toUnlockThisBeaconAnd', 'to unlock this beacon and return here.')}
        {:else}
          {tr('healthRouterCard.use', 'Use')} <b>{tr('healthRouterCard.signInAll', 'Sign In All')}</b> {tr('healthRouterCard.aboveOrClick', 'above or click')} <b>{tr('healthRouterCard.signIn', 'Sign in ›')}</b> {tr('healthRouterCard.toInspectLocalSecurityConfig', 'to inspect local security & config health for this beacon.')}
        {/if}
      </p>
    {:else if !r.findings.length}
      <div class="u-flex u-items-center u-gap-8 u-c-good-text u-fw-600 u-fs-13-5">
        <Icon name="i-check" size={16} /> {tr('healthRouterCard.noIssuesDetectedOn', 'No issues detected on {name}.', { name: r.name })}
      </div>
    {:else}
      <div class="u-grid u-gap-10">
        {#each r.findings as f (f.id)}
          <HealthFinding
            {f}
            bind:selected={selectedIds[f.id]}
            bind:choice={choiceById[f.id]}
            passphrase={passphraseById[f.id]}
            {fixing}
            {fixingId}
            onPassphrase={(v) => onPassphrase(f.id, v)}
            onFix={() => onFix(f)}
          />
        {/each}
      </div>
    {/if}

    {#if r.drift.length > 0}
      <details class="adv u-mt-12" open={driftDiffs > 0}>
        <summary>
          {tr('healthRouterCard.configComparisonVsGateway', 'Config Comparison vs Gateway')}
          <span class="statechip {driftDiffs > 0 ? 'st-paused' : 'st-ok'} u-ml-8">
            {driftDiffs > 0 ? `${driftDiffs} difference${driftDiffs === 1 ? '' : 's'}` : tr('healthRouterCard.aligned', 'Aligned')}
          </span>
          <Help
            text={tr('healthRouterCard.comparesWiFiSsidsSecurity', 'Compares Wi-Fi SSIDs, security modes, regulatory country, and role-expected services safely without revealing passphrases.')}
          />
        </summary>
        <div class="advb u-ox-auto">
          <table class="clients u-m-0">
            <thead>
              <tr><th>{tr('healthRouterCard.setting', 'Setting')}</th><th>{tr('common.gateway', 'Gateway')}</th><th>{r.name}</th><th>{tr('common.status', 'Status')}</th></tr>
            </thead>
            <tbody>
              {#each r.drift as d (d.key)}
                <tr>
                  <td>{d.label}</td>
                  <td class="mono u-fs-12">{d.gatewayVal}</td>
                  <td class="mono u-fs-12">{d.beaconVal}</td>
                  <td>
                    {#if d.status === 'match'}
                      <span class="statechip st-ok">{tr('healthRouterCard.matches', 'Matches')}</span>
                    {:else if d.status === 'expected_role'}
                      <span class="statechip st-sched">{tr('healthRouterCard.expectedForRole', 'Expected for role')}</span>
                    {:else}
                      <span class="statechip st-paused">{tr('healthRouterCard.differs', 'Differs')}</span>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </details>
    {/if}
  </div>
</div>
