<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Flux's own updates: this router, or every router of the fleet (Beacons first, the Gateway last).
  import { signInAllBeacons } from '../../lib/beaconSession';
  import {
    fleetOutcome,
    needsSignIn,
    orderTargetsBeaconsFirst,
    runnableAfterSignIn,
    selectedFrom,
    shortVersion,
    signInIpsFor,
    type SelectionChoices
  } from '../../lib/softwareView';
  import { toast } from '../../lib/toast';
  import {
    AUTO_UPDATE_INTERVAL_MS,
    applyFleetUpdates,
    checkAndApplyLatestUpdate,
    fleetUpdateState,
    fluxUpdateState,
    pendingUpdateSummary,
    refreshFleetUpdateChecks,
    type FleetRouterUpdateStatus
  } from '../../lib/update';
  import AutoRefreshBadge from '../AutoRefreshBadge.svelte';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import BeaconSignInModal from './BeaconSignInModal.svelte';
  import FleetConfirmModal from './FleetConfirmModal.svelte';
  import FleetUpdateTable from './FleetUpdateTable.svelte';
  import SelfUpdateStatus from './SelfUpdateStatus.svelte';

  /** `show`: false while the page loads; the component stays mounted, so a running update keeps its state. */
  let { show }: { show: boolean } = $props();

  const appVersion = __APP_VERSION__;
  let updPhase = $state<'idle' | 'updating' | 'done'>('idle');
  let updStep = $state('');
  let updLocalError = $state('');
  let confirmSelfUpdate = $state(false);
  let fleetBatchNotes = $state<string[]>([]);
  /** Gateway held back because a node's update failed (C-55); the user may update it anyway. */
  let heldGateway = $state<FleetRouterUpdateStatus | null>(null);

  // Fleet selection: routers with an update are pre-checked unless the user unticked them.
  let choices = $state<SelectionChoices>({});

  let confirmTargets = $state<FleetRouterUpdateStatus[] | null>(null);
  let signInModalOpen = $state(false);
  let signInUser = $state('root');
  let signInPass = $state('');
  let signInBusy = $state(false);
  let signInError = $state('');
  let deferredBatchTargets = $state<FleetRouterUpdateStatus[]>([]);
  // HW-31: routers to sign in that are not update targets (a row's own Sign in button).
  let deferredSignInOnly = $state<FleetRouterUpdateStatus[]>([]);

  const upd = $derived($fluxUpdateState.check);
  const checkedAt = $derived($fleetUpdateState.checkedAt ?? $fluxUpdateState.checkedAt);
  const checkingNow = $derived($fleetUpdateState.checking || $fluxUpdateState.checking);
  const updError = $derived(updLocalError || $fleetUpdateState.error || $fluxUpdateState.error);
  const target = $derived(upd?.items.find((i) => i.name === 'flux') ?? upd?.items[0] ?? null);
  const hasUpdate = $derived(Boolean(upd && upd.items.length > 0 && target));

  const fleetRouters = $derived($fleetUpdateState.routers);
  const hasFleet = $derived(fleetRouters.length > 1);
  const gwRouter = $derived(fleetRouters.find((r) => r.role === 'gateway') ?? null);
  const selectedIps = $derived(selectedFrom(fleetRouters, choices));
  const pendingRouters = $derived(fleetRouters.filter((r) => r.hasUpdate));
  const selectedPending = $derived(fleetRouters.filter((r) => r.hasUpdate && selectedIps.has(r.ip)));

  function toggleRouterSelect(ip: string) {
    choices[ip] = !selectedIps.has(ip);
  }

  function toggleAllPending() {
    const selectAll = !(pendingRouters.length > 0 && selectedPending.length === pendingRouters.length);
    for (const r of pendingRouters) choices[r.ip] = selectAll;
  }

  async function check() {
    updLocalError = '';
    fleetBatchNotes = [];
    try {
      await refreshFleetUpdateChecks({ forceRefresh: true });
    } catch {
      updLocalError = 'Could not check for updates.';
    }
  }

  const reloadUpdated = () =>
    setTimeout(() => location.replace(`${location.pathname}?updated=${Date.now()}${location.hash}`), 1500);

  async function checkAndUpdate() {
    confirmSelfUpdate = false;
    updPhase = 'updating';
    updStep = 'Checking for latest update…';
    updLocalError = '';
    try {
      const res = await checkAndApplyLatestUpdate((m) => (updStep = m));
      if (!res.updated) {
        updPhase = 'idle';
        toast(tr('software.fluxIsAlreadyOnThe', 'Flux is already on the latest version.'), 'info');
        return;
      }
      updPhase = 'done';
      toast(tr('software.fluxUpdatedReloading', 'Flux updated — reloading'));
      reloadUpdated();
    } catch (e) {
      updPhase = 'idle';
      updLocalError = e instanceof Error ? e.message : 'The update did not finish.';
    }
  }

  function openSignIn(targets: FleetRouterUpdateStatus[], alsoSignIn: FleetRouterUpdateStatus[] = []) {
    deferredBatchTargets = targets;
    deferredSignInOnly = alsoSignIn;
    signInError = '';
    signInPass = '';
    signInModalOpen = true;
  }

  function requestFleetUpdate(targets: FleetRouterUpdateStatus[]) {
    if (!targets.length) {
      toast(tr('software.selectAtLeastOneRouter', 'Select at least one router with an available update.'), 'info');
      return;
    }
    const ordered = orderTargetsBeaconsFirst(targets);
    if (ordered.some(needsSignIn)) openSignIn(ordered);
    else confirmTargets = ordered;
  }

  function closeSignIn() {
    signInModalOpen = false;
    signInPass = '';
  }

  async function submitSignInAndContinue(skipUnsigned = false) {
    const targets = deferredBatchTargets;
    if (skipUnsigned) {
      signInModalOpen = false;
      const reachable = runnableAfterSignIn(targets, []);
      if (!reachable.length) {
        toast(tr('software.noSignedInRoutersLeft', 'No signed-in routers left to update.'), 'info');
        return;
      }
      confirmTargets = orderTargetsBeaconsFirst(reachable);
      return;
    }
    // HW-24: an empty password is valid (a router with no root password); the router refuses it otherwise.
    if (!signInUser.trim()) {
      signInError = tr('software.enterUsernameToUnlock', 'Enter the username to unlock beacons.');
      return;
    }
    signInBusy = true;
    signInError = '';
    try {
      const unsignedIps = signInIpsFor(targets, deferredSignInOnly);
      const res = await signInAllBeacons(unsignedIps, signInUser.trim(), signInPass);
      signInPass = '';
      await refreshFleetUpdateChecks({ forceRefresh: true }).catch(() => {});
      if (res.failed.length > 0 && res.succeeded.length === 0) {
        signInError = `Sign in failed for ${res.failed.length} beacon(s).`;
        return;
      }
      signInModalOpen = false;
      const runnable = runnableAfterSignIn(targets, res.succeeded);
      if (res.failed.length > 0) {
        toast(
          tr('software.signedInBeaconSSkipped', 'Signed in {count} beacon(s); skipped {count2} failed sign-in.', {
            count: res.succeeded.length,
            count2: res.failed.length
          }),
          'warning'
        );
      }
      if (runnable.length > 0) confirmTargets = orderTargetsBeaconsFirst(runnable);
      else if (!targets.length && res.succeeded.length > 0) {
        toast(tr('software.signedInTo', 'Signed in to {count} router(s).', { count: res.succeeded.length }), 'success');
      }
    } finally {
      signInBusy = false;
    }
  }

  function updateGatewayAnyway() {
    if (!heldGateway) return;
    confirmTargets = [heldGateway]; // the Gateway only: the failed nodes are not retried
    void executeFleetUpdate(true);
  }

  async function executeFleetUpdate(overrideHold = false) {
    const targets = confirmTargets ?? [];
    confirmTargets = null;
    heldGateway = null;
    if (!targets.length) return;
    updPhase = 'updating';
    updStep = 'Starting fleet update…';
    updLocalError = '';
    fleetBatchNotes = [];
    try {
      const res = await applyFleetUpdates(
        targets.map((r) => ({ ip: r.ip, name: r.name, role: r.role })),
        (msg) => (updStep = msg),
        { overrideHold }
      );
      const out = fleetOutcome(res, targets, overrideHold);
      heldGateway = out.heldGateway;
      fleetBatchNotes = out.notes;
      if (out.error) {
        updLocalError = out.error;
        toast(out.error, 'warning');
      } else if (out.successToast) {
        toast(out.successToast, 'success');
      }
      if (res.gatewayUpdated) {
        updPhase = 'done';
        toast(tr('software.fluxUpdatedAcrossSelectedRouters', 'Flux updated across selected routers — reloading'));
        reloadUpdated();
      } else {
        updPhase = 'idle';
        await refreshFleetUpdateChecks({ forceRefresh: false }).catch(() => {});
      }
    } catch (e) {
      updPhase = 'idle';
      updLocalError = (e instanceof Error && e.message) || 'Fleet update failed.';
    }
  }
</script>

{#if show}
  <div class="panel u-mb-18">
    <div class="panel-h u-flex-wrap u-gap-10">
      <h2>
        {hasFleet ? tr('software.fleetFluxUpdates', 'Fleet Flux updates') : tr('software.fluxUpdates', 'Flux updates')}
        {#if hasFleet}<span class="cnt-pill">{fleetRouters.length}</span>{/if}
      </h2>
      {#if hasUpdate || $pendingUpdateSummary.totalCount > 0}
        <span class="statechip st-sched update-avail-chip">
          <span class="udot" aria-hidden="true"></span>
          {$pendingUpdateSummary.totalCount > 1
            ? `${$pendingUpdateSummary.totalCount} updates available`
            : tr('software.updateAvailable', 'Update available')}
        </span>
        <Help
          text={hasFleet
            ? tr(
                'software.updatesAdoptedAndMonitoredBeacons',
                'Updates Adopted and Monitored Beacons first in parallel, then updates the Gateway last before reloading. All /etc/config/* settings are preserved.'
              )
            : `Version ${shortVersion(target?.to)} is available. Clicking Check and Update always checks the feed for the newest version first, then installs it.`}
        />
      {/if}
      <div class="u-ml-auto u-flex u-items-center u-gap-10 u-flex-wrap">
        <span class="sub u-ml-0">{tr('software.installed', 'installed {appVersion}', { appVersion })}</span>
        <!-- startAutoUpdateLoop (Shell) re-checks the signed feed every 12 h while Flux is open. -->
        <AutoRefreshBadge
          prefix={tr('software.autoCheck', 'Auto-check')}
          intervalMs={AUTO_UPDATE_INTERVAL_MS}
          active={true}
          refreshing={checkingNow}
          updatedAt={checkedAt ?? 0}
        />
        {#if hasFleet}
          <button class="btn sm" type="button" onclick={check} disabled={checkingNow || updPhase === 'updating'}>
            <Icon name="i-refresh" size={14} />
            {checkingNow ? tr('common.checking', 'Checking…') : tr('common.checkForUpdates', 'Check for updates')}
          </button>
        {/if}
      </div>
    </div>
    <div class="panel-b">
      {#if updPhase === 'updating'}
        <p class="u-m-0 u-fw-600">{updStep || tr('common.updating', 'Updating…')}</p>
        <p class="hint u-m-6-0-0">
          {tr('software.keepThisPageOpenBeacons', 'Keep this page open. Beacons update before the Gateway reloads.')}
        </p>
      {:else if updPhase === 'done'}
        <p class="u-m-0 u-fw-600 u-c-good-text">{tr('software.updatedReloading', 'Updated. Reloading…')}</p>
      {:else if hasFleet}
        <FleetUpdateTable
          routers={fleetRouters}
          {selectedIps}
          {pendingRouters}
          {selectedPending}
          {gwRouter}
          {checkingNow}
          {checkedAt}
          notes={fleetBatchNotes}
          {heldGateway}
          {appVersion}
          onToggle={toggleRouterSelect}
          onToggleAll={toggleAllPending}
          onUpdate={requestFleetUpdate}
          onSignIn={(r) => openSignIn(r.hasUpdate ? [r] : [], [r])}
          onUpdateGatewayAnyway={updateGatewayAnyway}
        />
      {:else}
        <SelfUpdateStatus
          {upd}
          {target}
          {hasUpdate}
          {checkingNow}
          {checkedAt}
          onCheck={check}
          onUpdate={() => (confirmSelfUpdate = true)}
        />
      {/if}
      {#if updError}<p class="hint u-c-crit-text u-m-10-0-0">{updError}</p>{/if}
    </div>
  </div>
{/if}

<Modal
  open={confirmSelfUpdate}
  title={tr('software.checkAndUpdateFlux', 'Check and update Flux?')}
  message={tr(
    'software.fluxWillCheckTheFeed',
    'Flux will check the feed for the latest release and install it. The page reloads when finished; your router settings stay untouched.'
  )}
  confirmLabel={tr('common.checkAndUpdate', 'Check and Update')}
  onCancel={() => {
    confirmSelfUpdate = false;
  }}
  onConfirm={checkAndUpdate}
/>

<FleetConfirmModal
  targets={confirmTargets}
  onCancel={() => (confirmTargets = null)}
  onConfirm={() => void executeFleetUpdate()}
/>

<BeaconSignInModal
  open={signInModalOpen}
  bind:user={signInUser}
  bind:pass={signInPass}
  busy={signInBusy}
  error={signInError}
  canSkip={deferredBatchTargets.some((r) => !needsSignIn(r))}
  onCancel={closeSignIn}
  onSubmit={(skip) => void submitSignInAndContinue(skip)}
/>
