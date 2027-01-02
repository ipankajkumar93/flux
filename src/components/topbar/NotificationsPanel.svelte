<script lang="ts">
  import { tr } from '../../lib/i18n';
  // The bell's pop-up: fleet updates, Config Health alerts and the footer links.
  import { fleetAuditState, startFleetAudit } from '../../lib/auditStore';
  import { session } from '../../lib/stores';
  import { alertChipText, updateChipVersion, updateRowHint, type AlertRouter } from '../../lib/topbarView';
  import { refreshFleetUpdateChecks, type FleetRouterUpdateStatus } from '../../lib/update';
  import Loading from '../Loading.svelte';

  interface Props {
    /** Routers without a root password; '' is this one. */
    noPassword: { ip: string; name: string }[];
    onOpenPassword: (ip: string) => void;
    pendingUpdates: FleetRouterUpdateStatus[];
    alertRouters: AlertRouter[];
    hasReport: boolean;
    onOpenHealth: (targetIp?: string) => void;
    onOpenSoftware: () => void;
  }
  let { noPassword, onOpenPassword, pendingUpdates, alertRouters, hasReport, onOpenHealth, onOpenSoftware }: Props = $props();

  function scan() {
    void startFleetAudit();
    if (!$session.readOnly) void refreshFleetUpdateChecks({ forceRefresh: true }).catch(() => {});
  }
</script>

<div class="notif-pop panel" role="dialog" aria-label={tr('notificationsPanel.notifications', 'Notifications')}>
  <div class="panel-h u-p-10-14 u-flex-0-0-auto">
    <h2 class="u-fs-13-5 u-m-0">{tr('notificationsPanel.notifications', 'Notifications')}</h2>
    <button
      class="btn sm ghost u-min-w-auto u-h-24 u-p-0-8 u-ml-auto"
      type="button"
      onclick={scan}
    >
      {$fleetAuditState.loading ? tr('common.scanning', 'Scanning…') : tr('notificationsPanel.scan', 'Scan')}
    </button>
  </div>
  <div class="notif-scroll">
    {#each noPassword as r (r.ip)}
      <button type="button" class="notif-row" onclick={() => onOpenPassword(r.ip)}>
        <div class="u-flex u-justify-space-between u-items-center u-gap-6">
          <b>{r.name}</b>
          <span class="statechip st-paused">{tr('notificationsPanel.critical', 'Critical')}</span>
        </div>
        <div class="hint u-fs-12 u-text-left">
          {tr('notificationsPanel.noPassword', 'No router password is set. Stays here until you set one.')}
        </div>
      </button>
    {/each}
    {#if pendingUpdates.length > 0}
      <div class="notif-sec-lbl">{tr('notificationsPanel.fleetUpdates', 'Fleet Updates ({count})', { count: pendingUpdates.length })}</div>
      {#each pendingUpdates as pu (pu.ip)}
        <button type="button" class="notif-row" onclick={onOpenSoftware}>
          <div class="u-flex u-justify-space-between u-items-center u-gap-6">
            <b>{pu.name}</b>
            <span class="statechip st-sched">
              {tr('notificationsPanel.flux', 'Flux {v}', { v: updateChipVersion(pu.availableVersion) })}
            </span>
          </div>
          <div class="hint u-fs-12 u-text-left">
            {updateRowHint(pu)}
          </div>
        </button>
      {/each}
    {/if}
    {#if $fleetAuditState.loading && !hasReport && !pendingUpdates.length}
      <Loading at="notifications" line label={tr('notificationsPanel.scanningGatewayBeacons', 'Scanning Gateway & Beacons…')} />
    {:else if alertRouters.length > 0}
      {#if pendingUpdates.length > 0}
        <div class="notif-sec-lbl">{tr('notificationsPanel.configHealthAlerts', 'Config Health Alerts')}</div>
      {/if}
      {#each alertRouters as ar (ar.ip)}
        <button type="button" class="notif-row" onclick={() => onOpenHealth(ar.ip)}>
          <div class="u-flex u-justify-space-between u-items-center u-gap-6">
            <b>{ar.name}</b>
            <span class="statechip {ar.outOfSync ? 'st-paused' : 'st-sched'}">
              {alertChipText(ar)}
            </span>
          </div>
          <div class="hint u-fs-12 u-text-left">{ar.topTitle}</div>
        </button>
      {/each}
    {:else if !pendingUpdates.length && !noPassword.length}
      <div class="u-fs-13 u-c-good-text">{tr('notificationsPanel.noSecurityRisksConfigDrift', 'No security risks, config drift, or pending updates.')}</div>
    {/if}
  </div>
  <div class="notif-foot">
    {#if alertRouters.length > 0 && pendingUpdates.length > 0}
      <div class="u-flex u-gap-8">
        <button
          class="btn sm primary u-flex-1 u-justify-center"
          type="button"
          onclick={() => onOpenHealth()}
        >
          {tr('notificationsPanel.configHealth', 'Config Health ›')}
        </button>
        <button class="btn sm u-flex-1 u-justify-center" type="button" onclick={onOpenSoftware}>
          {tr('notificationsPanel.software', 'Software ›')}
        </button>
      </div>
    {:else if pendingUpdates.length > 0}
      <button class="btn sm primary u-w-100p u-justify-center" type="button" onclick={onOpenSoftware}>
        {tr('notificationsPanel.openSoftwareUpdates', 'Open Software Updates ›')}
      </button>
    {:else}
      <button
        class="btn sm primary u-w-100p u-justify-center"
        type="button"
        onclick={() => onOpenHealth()}
      >
        {tr('notificationsPanel.openConfigHealth', 'Open Config Health ›')}
      </button>
    {/if}
  </div>
</div>

<style>
  .notif-pop {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    width: min(360px, calc(100vw - 24px));
    max-height: min(440px, 74vh);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    z-index: 60;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
  }
  /* Phones: the bell is not at the screen edge (WAN pill, theme, logout follow it), so a panel
     anchored to it ran off the left side. Pin it as a full-width sheet under the top bar. */
  @media (max-width: 640px) {
    .notif-pop {
      position: fixed;
      top: calc(env(safe-area-inset-top, 0px) + 64px);
      left: 10px;
      right: 10px;
      width: auto;
      max-height: calc(100dvh - env(safe-area-inset-top, 0px) - 84px);
    }
  }
  .notif-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 10px 14px;
    display: grid;
    gap: 8px;
    align-content: start;
  }
  .notif-foot {
    flex: 0 0 auto;
    padding: 10px 14px;
    border-top: 1px solid var(--line-soft);
    background: var(--panel);
  }
  .notif-row {
    width: 100%;
    text-align: left;
    background: var(--panel-2);
    border: 1px solid var(--line);
    border-radius: 9px;
    padding: 8px 10px;
    cursor: pointer;
    color: inherit;
    display: grid;
    gap: 3px;
  }
  .notif-row:hover {
    border-color: var(--accent);
  }
  .notif-sec-lbl {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--ink-dim);
    margin-top: 2px;
  }
</style>
