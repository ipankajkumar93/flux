<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Fleet Flux updates: one row per router (table on desktop, cards on mobile), selection and batch buttons.
  import { nodeBadge, nodeKindOf } from '../../lib/fleet';
  import { session } from '../../lib/stores';
  import { formatCheckedAgo, roleLabel } from '../../lib/softwareView';
  import type { FleetRouterUpdateStatus } from '../../lib/update';
  import Icon from '../Icon.svelte';

  interface Props {
    routers: FleetRouterUpdateStatus[];
    selectedIps: Set<string>;
    pendingRouters: FleetRouterUpdateStatus[];
    selectedPending: FleetRouterUpdateStatus[];
    gwRouter: FleetRouterUpdateStatus | null;
    checkingNow: boolean;
    checkedAt: number | null;
    notes: string[];
    heldGateway: FleetRouterUpdateStatus | null;
    appVersion: string;
    onToggle: (ip: string) => void;
    onToggleAll: () => void;
    onUpdate: (targets: FleetRouterUpdateStatus[]) => void;
    onSignIn: (r: FleetRouterUpdateStatus) => void;
    onUpdateGatewayAnyway: () => void;
  }
  let {
    routers,
    selectedIps,
    pendingRouters,
    selectedPending,
    gwRouter,
    checkingNow,
    checkedAt,
    notes,
    heldGateway,
    appVersion,
    onToggle,
    onToggleAll,
    onUpdate,
    onSignIn,
    onUpdateGatewayAnyway
  }: Props = $props();

  const allPendingSelected = $derived(pendingRouters.length > 0 && selectedPending.length === pendingRouters.length);
  const somePendingSelected = $derived(selectedPending.length > 0 && selectedPending.length < pendingRouters.length);
  const rowTitle = (r: FleetRouterUpdateStatus) =>
    !r.hasUpdate
      ? 'Already on latest package feed version'
      : $session.readOnly
        ? 'Read-only session'
        : `Select ${r.name}`;
</script>

<div class="tbl-desktop" style="overflow-x:auto;margin-bottom:14px">
  <table class="clients">
    <thead>
      <tr>
        <th style="width:32px">
          <label class="cbhit"><input
            type="checkbox"
            aria-label={allPendingSelected ? tr('fleetUpdateTable.uncheckAllPendingRouters', 'Uncheck all pending routers') : tr('fleetUpdateTable.checkAllPendingRouters', 'Check all pending routers')}
            title={!pendingRouters.length
              ? tr('fleetUpdateTable.noRoutersCurrentlyHaveA', 'No routers currently have a newer version in the package feed')
              : allPendingSelected
                ? tr('fleetUpdateTable.uncheckAll', 'Uncheck all')
                : tr('fleetUpdateTable.checkAll', 'Check all')}
            checked={allPendingSelected}
            indeterminate={somePendingSelected}
            disabled={!pendingRouters.length || $session.readOnly}
            onchange={onToggleAll}
          /></label>
        </th>
        <th>{tr('common.router', 'Router')}</th>
        <th>{tr('fleetUpdateTable.role', 'Role')}</th>
        <th>{tr('fleetUpdateTable.fluxVersion', 'Flux Version')}</th>
        <th style="text-align:right">{tr('common.action', 'Action')}</th>
      </tr>
    </thead>
    <tbody>
      {#each routers as r (r.ip)}
        <tr>
          <td>
            <label class="cbhit"><input
              type="checkbox"
              aria-label={`Select ${r.name} for update`}
              title={rowTitle(r)}
              checked={selectedIps.has(r.ip) && r.hasUpdate}
              disabled={!r.hasUpdate || $session.readOnly}
              onchange={() => onToggle(r.ip)}
            /></label>
          </td>
          <td>
            <div class="cname">
              <span class="mi"><Icon name="d-router" size={17} /></span>
              <span><b>{r.name}</b><small class="mono">{r.ip}</small></span>
            </div>
          </td>
          <td>
            <span class={nodeBadge(nodeKindOf(r.role, r.role))}>{roleLabel(r.role)}</span>
          </td>
          <td>
            {#if r.feedMissing}
              <span class="statechip st-paused">{tr('fleetUpdateTable.feedNotConfigured', 'Feed not configured')}</span>
            {:else if r.hasUpdate}
              <span class="mono">{r.installedVersion || '—'} → <b>{r.availableVersion}</b></span>
              {#if r.mdnsHint && !r.authenticated && r.role !== 'gateway'}
                <span class="statechip st-paused" style="margin-left:6px">{tr('fleetUpdateTable.signInRequired', 'Sign in required')}</span>
              {/if}
            {:else if r.problem}
              <span class="hint" style="color:var(--warn-text)">{r.problem}</span>
            {:else}
              <span style="color:var(--good-text);font-weight:600">{tr('fleetUpdateTable.upToDate2', 'Up to date')}</span>
              <span class="hint mono">({r.installedVersion || appVersion})</span>
            {/if}
          </td>
          <td style="text-align:right;white-space:nowrap">
            {#if r.hasUpdate && !$session.readOnly}
              <button
                class="btn sm {r.role === 'gateway' ? 'good' : 'primary'}"
                type="button"
                onclick={() => onUpdate([r])}
              >
                {tr('common.update', 'Update')}
              </button>
            {:else if !r.authenticated && r.role !== 'gateway' && !r.feedMissing && !$session.readOnly}
              <button class="btn sm" type="button" onclick={() => onSignIn(r)}>{tr('common.signIn', 'Sign in')}</button>
            {/if}
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
<div class="mcard-list" style="margin-bottom:12px">
  {#each routers as r (r.ip)}
    <div class="mcard">
      <div class="mcard-h">
        <label style="display:flex;align-items:center;gap:8px;min-width:0;cursor:pointer">
          <input
            type="checkbox"
            title={rowTitle(r)}
            checked={selectedIps.has(r.ip) && r.hasUpdate}
            disabled={!r.hasUpdate || $session.readOnly}
            onchange={() => onToggle(r.ip)}
          />
          <span><b>{r.name}</b><small class="mono" style="display:block">{r.ip}</small></span>
        </label>
        <span class={nodeBadge(nodeKindOf(r.role, r.role))}>{roleLabel(r.role)}</span>
      </div>
      <div class="mcard-meta">
        {#if r.feedMissing}
          <span class="statechip st-paused">{tr('fleetUpdateTable.feedNotConfigured', 'Feed not configured')}</span>
        {:else if r.hasUpdate}
          <span class="mono">{r.installedVersion || '—'} → <b>{r.availableVersion}</b></span>
        {:else if r.problem}
          <span style="color:var(--warn-text)">{r.problem}</span>
        {:else}
          <span style="color:var(--good-text);font-weight:600">{tr('fleetUpdateTable.upToDate', 'Up to date ({appVersion})', { appVersion: r.installedVersion || appVersion })}</span>
        {/if}
      </div>
      {#if (r.hasUpdate || (!r.authenticated && r.role !== 'gateway')) && !$session.readOnly}
        <div class="mcard-actions">
          {#if r.hasUpdate}
            <button
              class="btn sm {r.role === 'gateway' ? 'good' : 'primary'}"
              type="button"
              onclick={() => onUpdate([r])}
            >
              {tr('common.update', 'Update')}
            </button>
          {:else if !r.authenticated && r.role !== 'gateway' && !r.feedMissing}
            <button class="btn sm" type="button" onclick={() => onSignIn(r)}>{tr('common.signIn', 'Sign in')}</button>
          {/if}
        </div>
      {/if}
    </div>
  {/each}
</div>
<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
  <div style="flex:1;min-width:200px">
    <div class="hint">{formatCheckedAgo(checkedAt)}</div>
  </div>
  {#if pendingRouters.length > 0 && !$session.readOnly}
    <button class="btn" type="button" disabled={checkingNow} onclick={onToggleAll}>
      {allPendingSelected ? tr('fleetUpdateTable.uncheckAll', 'Uncheck all') : tr('fleetUpdateTable.checkAll', 'Check all')}
    </button>
  {/if}
  {#if gwRouter?.hasUpdate && !(selectedPending.length === 1 && selectedPending[0]?.role === 'gateway')}
    <button
      class="btn primary"
      type="button"
      disabled={$session.readOnly || checkingNow}
      onclick={() => gwRouter && onUpdate([gwRouter])}
    >
      {tr('fleetUpdateTable.updateGatewayOnly', 'Update Gateway only')}
    </button>
  {/if}
  {#if selectedPending.length > 0}
    <button
      class="btn good"
      type="button"
      disabled={$session.readOnly || checkingNow}
      onclick={() => onUpdate(selectedPending)}
    >
      {tr('fleetUpdateTable.updateAllSelected', 'Update All Selected ({count})', { count: selectedPending.length })}
    </button>
  {/if}
</div>
{#if notes.length > 0}
  <ul class="hint" style="margin:10px 0 0;padding-left:18px">
    {#each notes as note, i (i)}
      <li>{note}</li>
    {/each}
  </ul>
{/if}
{#if heldGateway && !$session.readOnly}
  <button class="btn" type="button" style="margin-top:10px" onclick={onUpdateGatewayAnyway}>
    {tr('fleetUpdateTable.updateGatewayAnyway', 'Update Gateway anyway')}
  </button>
{/if}
