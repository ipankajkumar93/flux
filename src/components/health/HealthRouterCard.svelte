<script lang="ts">
  import { tr } from '../../lib/i18n';
  // One router's card: role, sync / sign-in state, its findings and the config comparison vs the Gateway.
  import type { AuditFinding, RouterAuditSummary } from '../../lib/audit';
  import { healthRoleLabel } from '../../lib/configHealthView';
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

  const driftDiffs = $derived(r.drift.filter((d) => d.status === 'differs').length);
</script>

<div
  id={`health-router-${r.ip}`}
  class="panel"
  style="margin-bottom:16px;{focused
    ? 'border-color:var(--accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 24%,transparent)'
    : ''}"
>
  <div class="panel-h" style="flex-wrap:wrap;gap:8px">
    <div style="display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap">
      <span class="hcard-ic tone-good" style="width:30px;height:30px;border-radius:8px" aria-hidden="true">
        <Icon name="d-router" size={15} />
      </span>
      <div>
        <h2 style="margin:0;font-size:15px">{r.name} <span class="cnt-pill">{r.findings.length}</span></h2>
        <span class="mono hint" style="font-size:12px">{r.ip}</span>
      </div>
      <span class={nodeBadge(nodeKindOf(r.role, r.role))}>
        {healthRoleLabel(r.role)}
      </span>
      {#if r.outOfSync}
        <span class="statechip st-paused">{tr('common.outOfSync', 'Out of sync')}</span>
      {/if}
      {#if authFailMsg}
        <span class="statechip st-paused" title={authFailMsg}>{tr('healthRouterCard.signInFailed2', 'Sign in failed')}</span>
      {/if}
    </div>
    <div style="margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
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
      <p class="hint" style="margin:0">
        {#if authFailMsg}
          <b style="color:var(--crit-text)">{tr('healthRouterCard.signInFailed', 'Sign in failed:')}</b> {tr('healthRouterCard.couldNotSignInAutomatically', 'Could not sign in automatically (password differs from Gateway). Click')} <b>{tr('healthRouterCard.signIn', 'Sign in ›')}</b> {tr('healthRouterCard.toUnlockThisBeaconAnd', 'to unlock this beacon and return here.')}
        {:else}
          {tr('healthRouterCard.use', 'Use')} <b>{tr('healthRouterCard.signInAll', 'Sign In All')}</b> {tr('healthRouterCard.aboveOrClick', 'above or click')} <b>{tr('healthRouterCard.signIn', 'Sign in ›')}</b> {tr('healthRouterCard.toInspectLocalSecurityConfig', 'to inspect local security & config health for this beacon.')}
        {/if}
      </p>
    {:else if !r.findings.length}
      <div style="display:flex;align-items:center;gap:8px;color:var(--good-text);font-weight:600;font-size:13.5px">
        <Icon name="i-check" size={16} /> {tr('healthRouterCard.noIssuesDetectedOn', 'No issues detected on {name}.', { name: r.name })}
      </div>
    {:else}
      <div style="display:grid;gap:10px">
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
      <details class="adv" open={driftDiffs > 0} style="margin-top:12px">
        <summary>
          {tr('healthRouterCard.configComparisonVsGateway', 'Config Comparison vs Gateway')}
          <span class="statechip {driftDiffs > 0 ? 'st-paused' : 'st-ok'}" style="margin-left:8px">
            {driftDiffs > 0 ? `${driftDiffs} difference${driftDiffs === 1 ? '' : 's'}` : tr('healthRouterCard.aligned', 'Aligned')}
          </span>
          <Help
            text={tr('healthRouterCard.comparesWiFiSsidsSecurity', 'Compares Wi-Fi SSIDs, security modes, regulatory country, and role-expected services safely without revealing passphrases.')}
          />
        </summary>
        <div class="advb" style="overflow-x:auto">
          <table class="clients" style="margin:0">
            <thead>
              <tr><th>{tr('healthRouterCard.setting', 'Setting')}</th><th>{tr('common.gateway', 'Gateway')}</th><th>{r.name}</th><th>{tr('common.status', 'Status')}</th></tr>
            </thead>
            <tbody>
              {#each r.drift as d (d.key)}
                <tr>
                  <td>{d.label}</td>
                  <td class="mono" style="font-size:12px">{d.gatewayVal}</td>
                  <td class="mono" style="font-size:12px">{d.beaconVal}</td>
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
