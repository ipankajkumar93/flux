<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta, session } from '../lib/stores';
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import FleetUpdateTable from '../components/software/FleetUpdateTable.svelte';
  import SelfUpdateStatus from '../components/software/SelfUpdateStatus.svelte';
  import FeatureApps from '../components/software/FeatureApps.svelte';
  import PackageList from '../components/software/PackageList.svelte';
  import PkgUpdates from '../components/software/PkgUpdates.svelte';
  import BeaconSignInModal from '../components/software/BeaconSignInModal.svelte';
  import {
    getFirmware,
    listPackages,
    getFreeStorageKb,
    refreshPackageFeed,
    searchAvailablePackages,
    installPackage,
    removePackage,
    type FwInfo,
    type SoftwareList,
    type Pkg
  } from '../lib/software';
  import {
    MIN_INSTALL_FREE_KB,
    fleetOutcome,
    installedSets,
    needsSignIn,
    orderTargetsBeaconsFirst,
    roleLabel,
    runnableAfterSignIn,
    shortVersion,
    signInIpsFor,
    selectedFrom,
    type SelectionChoices
  } from '../lib/softwareView';
  import { toast } from '../lib/toast';
  import { signInAllBeacons } from '../lib/beaconSession';
  import {
    AUTO_UPDATE_INTERVAL_MS,
    applyFleetUpdates,
    checkAndApplyLatestUpdate,
    fleetUpdateState,
    fluxUpdateState,
    pendingUpdateSummary,
    refreshFleetUpdateChecks,
    shouldAutoCheckUpdate,
    type FleetRouterUpdateStatus
  } from '../lib/update';

  let fw = $state<FwInfo | null>(null);
  let list = $state<SoftwareList>({ available: false, managed: false, pm: null, packages: [] });
  let freeKb = $state<number | null>(null);
  let loading = $state(true);
  let q = $state('');
  let availResults = $state<Pkg[]>([]);
  let pkgBusy = $state(false);
  let pkgLog = $state('');

  async function load() {
    loading = true;
    try {
      [fw, list, freeKb] = await Promise.all([getFirmware().catch(() => null), listPackages(), getFreeStorageKb()]);
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    void load();
    void refreshFleetUpdateChecks({
      forceRefresh: !$session.readOnly && shouldAutoCheckUpdate($fluxUpdateState.checkedAt)
    }).catch(() => {
      /* surfaced via fluxUpdateState / fleetUpdateState */
    });
  });

  const installed = $derived(installedSets(list.packages));

  async function doFeedUpdate() {
    if (!list.pm) return;
    pkgBusy = true;
    pkgLog = `Running ${list.pm} update…`;
    const r = await refreshPackageFeed(list.pm);
    pkgLog = r.log || (r.ok ? 'Package feed updated.' : 'Feed update failed.');
    toast(r.ok ? 'Package list refreshed' : 'Could not refresh package list', r.ok ? 'success' : 'error');
    pkgBusy = false;
  }

  async function doSearchAvailable() {
    if (!list.pm || !q.trim()) return;
    pkgBusy = true;
    try {
      availResults = await searchAvailablePackages(list.pm, q);
    } finally {
      pkgBusy = false;
    }
  }

  async function doInstall(pkgName: string) {
    if (!list.pm) return;
    if (freeKb !== null && freeKb < MIN_INSTALL_FREE_KB) {
      toast(tr('software.veryLowStorageSpaceKb', 'Very low storage space ({freeKb} KB free) — installation skipped', { freeKb }), 'error');
      return;
    }
    pkgBusy = true;
    pkgLog = `Installing ${pkgName}…`;
    try {
      const r = await installPackage(list.pm, pkgName);
      pkgLog = r.log || (r.ok ? `${pkgName} installed.` : `Failed to install ${pkgName}.`);
      if (!r.signedOut) toast(r.ok ? `Installed ${pkgName}` : `Install failed`, r.ok ? 'success' : 'error');
      if (r.notice) toast(r.notice.text, r.notice.kind);
      if (r.ok) await load();
    } catch (e) {
      pkgLog = e instanceof Error ? e.message : 'Error';
      toast(tr('software.installFailed', 'Install failed'), 'error');
    } finally {
      pkgBusy = false;
    }
  }

  let removeTarget = $state('');
  // C-79: the busy flag always clears, so the Remove buttons never stay disabled after a failure.
  async function confirmRemove() {
    if (!list.pm || !removeTarget) return;
    const name = removeTarget;
    removeTarget = '';
    pkgBusy = true;
    pkgLog = `Removing ${name}…`;
    try {
      const r = await removePackage(list.pm, name);
      pkgLog = r.log || (r.ok ? `${name} removed.` : `Failed to remove ${name}.`);
      if (r.notice) toast(r.notice.text, r.notice.kind);
      else toast(r.ok ? `Removed ${name}` : 'Remove failed', r.ok ? 'info' : 'error');
      if (r.ok) await load();
    } catch (e) {
      pkgLog = e instanceof Error ? e.message : 'Error';
      toast(tr('software.removeFailed', 'Remove failed'), 'error');
    } finally {
      pkgBusy = false;
    }
  }

  // ---- Flux self-update & Fleet updates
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
        toast(tr('software.signedInBeaconSSkipped', 'Signed in {count} beacon(s); skipped {count2} failed sign-in.', { count: res.succeeded.length, count2: res.failed.length }), 'warning');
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

<div class="page-head">
  <div>
    <div class="breadcrumb">{$pageMeta.crumb}</div>
    <h1>{$pageMeta.title}</h1>
    <p>{tr('software.installRouterFeaturesManagePackages', 'Install router features, manage packages, and update Flux.')}</p>
  </div>
  {#if list.pm && !$session.readOnly}
    <button class="btn" onclick={doFeedUpdate} disabled={pkgBusy}>
      <Icon name="i-refresh" size={14} /> {tr('software.refreshPackageFeed', 'Refresh package feed ({pm})', { pm: list.pm })}
    </button>
  {/if}
</div>

{#if loading}
  <div class="panel">
    <div class="panel-b" style="display:grid;gap:12px">
      <div class="skel" style="height:64px"></div>
      <div class="skel" style="height:140px"></div>
    </div>
  </div>
{:else}
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-b" style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
      <div class="devicon" style="width:52px;height:52px"><Icon name="i-pkg" size={24} /></div>
      <div style="flex:1;min-width:200px">
        <div style="font-size:15px;font-weight:700">{tr('software.firmware', 'Firmware · {v}', { v: fw?.firmware ?? 'OpenWrt' })}</div>
        <div class="hint mono">
          {fw?.target ?? ''} · {fw?.kernel ?? ''}{freeKb !== null
            ? ` · ${(freeKb / 1024).toFixed(1)} MB free storage`
            : ''}
        </div>
      </div>
    </div>
  </div>

  <!-- Flux Self-Update / Fleet Updates -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h" style="flex-wrap:wrap;gap:10px">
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
            ? tr('software.updatesAdoptedAndMonitoredBeacons', 'Updates Adopted and Monitored Beacons first in parallel, then updates the Gateway last before reloading. All /etc/config/* settings are preserved.')
            : `Version ${shortVersion(target?.to)} is available. Clicking Check and Update always checks the feed for the newest version first, then installs it.`}
        />
      {/if}
      <div style="margin-left:auto;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <span class="sub" style="margin-left:0">{tr('software.installed', 'installed {appVersion}', { appVersion })}</span>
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
        <p style="margin:0;font-weight:600">{updStep || tr('common.updating', 'Updating…')}</p>
        <p class="hint" style="margin:6px 0 0">{tr('software.keepThisPageOpenBeacons', 'Keep this page open. Beacons update before the Gateway reloads.')}</p>
      {:else if updPhase === 'done'}
        <p style="margin:0;font-weight:600;color:var(--good-text)">{tr('software.updatedReloading', 'Updated. Reloading…')}</p>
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
      {#if updError}<p class="hint" style="color:var(--crit-text);margin:10px 0 0">{updError}</p>{/if}
    </div>
  </div>

  <PkgUpdates readOnly={$session.readOnly === true} />

  <FeatureApps
    installedNames={installed.names}
    installedFeatureIds={installed.featureIds}
    canInstall={Boolean(list.pm)}
    busy={pkgBusy}
    onInstall={doInstall}
  />

  {#if pkgLog}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h">
        <h2>{tr('software.packageManagerOutput', 'Package Manager Output')}</h2>
        <button class="btn sm ghost" style="margin-left:auto" onclick={() => (pkgLog = '')}>{tr('common.clear', 'Clear')}</button>
      </div>
      <div class="panel-b">
        <pre
          class="mono"
          style="margin:0;white-space:pre-wrap;font-size:12px;max-height:220px;overflow:auto">{pkgLog}</pre>
      </div>
    </div>
  {/if}

  {#if !list.managed}
    <div class="panel">
      <div class="panel-b">
        <div class="caution"><Icon name="i-pkg" size={20} /><span>{list.message}</span></div>
      </div>
    </div>
  {:else}
    <PackageList
      {list}
      bind:q
      {availResults}
      installedNames={installed.names}
      busy={pkgBusy}
      onSearchFeed={doSearchAvailable}
      onInstall={doInstall}
      onRemove={(name) => (removeTarget = name)}
    />
  {/if}
{/if}

<LuciMap
  maxWidth="none"
  rows={[
    {
      what: 'Refresh feeds, search, install, or remove packages (apk)',
      luci: 'System → Software',
      config: '/etc/apk/*'
    }
  ]}
/>

<Modal
  open={confirmSelfUpdate}
  title={tr('software.checkAndUpdateFlux', 'Check and update Flux?')}
  message={tr('software.fluxWillCheckTheFeed', 'Flux will check the feed for the latest release and install it. The page reloads when finished; your router settings stay untouched.')}
  confirmLabel={tr('common.checkAndUpdate', 'Check and Update')}
  onCancel={() => {
    confirmSelfUpdate = false;
  }}
  onConfirm={checkAndUpdate}
/>

<Modal
  open={confirmTargets !== null}
  title={confirmTargets && confirmTargets.length > 1
    ? `Update Flux on ${confirmTargets.length} routers?`
    : `Update Flux on ${confirmTargets?.[0]?.name || 'router'}?`}
  confirmLabel={tr('software.updateNow', 'Update Now')}
  onCancel={() => {
    confirmTargets = null;
  }}
  onConfirm={() => executeFleetUpdate()}
>
  {#if confirmTargets}
    <p style="margin:0 0 8px">
      {tr('software.selectedBeaconsAreUpdatedFirst', 'Selected beacons are updated first, and the Gateway updates last before reloading this tab. All router')} <span
        class="mono"
      >
        /etc/config/*
      </span> {tr('software.settingsWiFiStaticIps', 'settings (Wi-Fi, static IPs, firewall, and mesh rules) stay untouched.')}
    </p>
    <ul style="margin:0;padding-left:18px;font-size:13px">
      {#each confirmTargets as t (t.ip)}
        <li>
          <b>{t.name}</b> ({roleLabel(t.role)}) —
          <span class="mono">{t.installedVersion || tr('common.installed', 'installed')} → {t.availableVersion}</span>
        </li>
      {/each}
    </ul>
  {/if}
</Modal>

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

<Modal
  open={!!removeTarget}
  title={tr('software.removePackage', 'Remove package?')}
  message={`Remove "${removeTarget}" from the router?`}
  confirmLabel={tr('common.remove', 'Remove')}
  danger={true}
  onCancel={() => {
    removeTarget = '';
  }}
  onConfirm={confirmRemove}
/>
