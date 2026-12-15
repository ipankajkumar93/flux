<script lang="ts">
  import { t as tr } from '../lib/i18n';
  import { isAdoptedAp } from '../lib/meshMembership';
  import { nodeBadge, nodeKindOf } from '../lib/fleet';
  import { pageMeta } from '../lib/stores';
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import AutoRefreshBadge from '../components/AutoRefreshBadge.svelte';
  import Modal from '../components/Modal.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    getFirmware, listPackages, getFreeStorageKb, refreshPackageFeed, searchAvailablePackages,
    installPackage, removePackage, isEssentialPackage, featureAppsFor, type FwInfo, type SoftwareList, type Pkg
  } from '../lib/software';
  import { toast } from '../lib/toast';
  import { go, session } from '../lib/stores';
  import { signInAllBeacons } from '../lib/beaconSession';
  import {
    AUTO_UPDATE_INTERVAL_MS,
    applyFleetUpdates,
    checkAndApplyLatestUpdate,
    fleetUpdateState,
    fluxUpdateState,
    pendingUpdateSummary,
    refreshFleetUpdateChecks,
    refreshFluxUpdateCheck,
    shouldAutoCheckUpdate,
    type FleetRouterUpdateStatus,
    type UpdateCheck
  } from '../lib/update';

  let fw: FwInfo | null = null;
  let list: SoftwareList = { available: false, managed: false, pm: null, packages: [] };
  let freeKb: number | null = null;
  let loading = true;
  let q = '';
  let availResults: Pkg[] = [];
  let pkgBusy = false;
  let pkgLog = '';

  async function load() {
    loading = true;
    try {
      [fw, list, freeKb] = await Promise.all([
        getFirmware().catch(() => null),
        listPackages(),
        getFreeStorageKb()
      ]);
    } finally { loading = false; }
  }
  onMount(() => {
    void load();
    void refreshFleetUpdateChecks({
      forceRefresh: !$session.readOnly && shouldAutoCheckUpdate($fluxUpdateState.checkedAt)
    }).catch(() => { /* surfaced via fluxUpdateState / fleetUpdateState */ });
  });

  $: installedNames = new Set(list.packages.map((p) => p.name));
  $: installedFeatureIds = new Set(list.packages.map((p) => p.notable?.id).filter((id): id is string => Boolean(id)));
  $: filtered = list.packages.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()));

  async function doFeedUpdate() {
    if (!list.pm) return;
    pkgBusy = true; pkgLog = `Running ${list.pm} update…`;
    const r = await refreshPackageFeed(list.pm);
    pkgLog = r.log || (r.ok ? 'Package feed updated.' : 'Feed update failed.');
    toast(r.ok ? 'Package list refreshed' : 'Could not refresh package list', r.ok ? 'success' : 'error');
    pkgBusy = false;
  }

  async function doSearchAvailable() {
    if (!list.pm || !q.trim()) return;
    pkgBusy = true;
    try { availResults = await searchAvailablePackages(list.pm, q); }
    finally { pkgBusy = false; }
  }

  async function doInstall(pkgName: string) {
    if (!list.pm) return;
    if (freeKb !== null && freeKb < 256) {
      toast(`Very low storage space (${freeKb} KB free) — installation skipped`, 'error');
      return;
    }
    pkgBusy = true; pkgLog = `Installing ${pkgName}…`;
    try {
      const r = await installPackage(list.pm, pkgName);
      pkgLog = r.log || (r.ok ? `${pkgName} installed.` : `Failed to install ${pkgName}.`);
      toast(r.ok ? `Installed ${pkgName}` : `Install failed`, r.ok ? 'success' : 'error');
      if (r.ok) await load();
    } catch (e: any) {
      pkgLog = e?.message || 'Error';
      toast('Install failed', 'error');
    } finally { pkgBusy = false; }
  }

  let removeTarget = '';
  async function confirmRemove() {
    if (!list.pm || !removeTarget) return;
    const name = removeTarget;
    removeTarget = '';
    pkgBusy = true; pkgLog = `Removing ${name}…`;
    try {
      const r = await removePackage(list.pm, name);
      pkgLog = r.log || (r.ok ? `${name} removed.` : `Failed to remove ${name}.`);
      toast(r.ok ? `Removed ${name}` : 'Remove failed', r.ok ? 'info' : 'error');
      if (r.ok) await load();
    } catch (e) {
      pkgLog = e instanceof Error ? e.message : 'Error';
      toast('Remove failed', 'error');
    } finally { pkgBusy = false; }
  }

  // ---- Flux self-update & Fleet updates
  const appVersion = __APP_VERSION__;
  let updPhase: 'idle' | 'updating' | 'done' = 'idle';
  let updStep = '';
  let updLocalError = '';
  let confirmSelfUpdate = false;
  let fleetBatchNotes: string[] = [];
  /** Gateway held back because a node's update failed (C-55); the user may update it anyway. */
  let heldGateway: FleetRouterUpdateStatus | null = null;

  // Fleet selection tracking (pre-checks pending Adopted + Monitored APs + Gateway unless user unchecked)
  let selectedIps = new Set<string>();
  let touchedIps = new Set<string>();

  // Fleet batch confirmation & Sign-in-All modal state
  let confirmTargets: FleetRouterUpdateStatus[] | null = null;
  let signInModalOpen = false;
  let signInUser = 'root';
  let signInPass = '';
  let signInBusy = false;
  let signInError = '';
  let deferredBatchTargets: FleetRouterUpdateStatus[] = [];

  $: upd = $fluxUpdateState.check;
  $: checkedAt = $fleetUpdateState.checkedAt ?? $fluxUpdateState.checkedAt;
  $: checkingNow = $fleetUpdateState.checking || $fluxUpdateState.checking;
  $: updError = updLocalError || $fleetUpdateState.error || $fluxUpdateState.error;
  $: target = upd?.items.find((i) => i.name === 'flux') ?? upd?.items[0] ?? null;
  $: hasUpdate = Boolean(upd && upd.items.length > 0 && target);

  $: fleetRouters = $fleetUpdateState.routers;
  $: hasFleet = fleetRouters.length > 1;
  $: gwRouter = fleetRouters.find((r) => r.role === 'gateway') ?? null;
  $: {
    const next = new Set(selectedIps);
    let changed = false;
    for (const r of fleetRouters) {
      if (r.hasUpdate && !touchedIps.has(r.ip) && !next.has(r.ip)) {
        next.add(r.ip);
        changed = true;
      } else if (!r.hasUpdate && next.has(r.ip)) {
        next.delete(r.ip);
        changed = true;
      }
    }
    if (changed) selectedIps = next;
  }
  $: pendingRouters = fleetRouters.filter((r) => r.hasUpdate);
  $: selectedPending = fleetRouters.filter((r) => r.hasUpdate && selectedIps.has(r.ip));
  $: allPendingSelected = pendingRouters.length > 0 && selectedPending.length === pendingRouters.length;
  $: somePendingSelected = selectedPending.length > 0 && selectedPending.length < pendingRouters.length;

  function toggleRouterSelect(ip: string) {
    touchedIps.add(ip);
    const next = new Set(selectedIps);
    if (next.has(ip)) next.delete(ip);
    else next.add(ip);
    selectedIps = next;
  }

  function toggleAllPending() {
    const next = new Set(selectedIps);
    const selectAll = !allPendingSelected;
    for (const r of pendingRouters) {
      touchedIps.add(r.ip);
      if (selectAll) next.add(r.ip);
      else next.delete(r.ip);
    }
    selectedIps = next;
  }

  function roleLabel(role: FleetRouterUpdateStatus['role']): string {
    return role === 'gateway' ? 'Gateway' : role === 'adopt' ? 'Adopted AP' : 'Monitored AP';
  }

  function formatCheckedAgo(ts: number | null): string {
    if (!ts) return 'Checks automatically every 12h';
    const mins = Math.max(0, Math.round((Date.now() - ts) / 60_000));
    if (mins < 1) return 'Checked just now · auto-checks every 12h';
    if (mins < 60) return `Checked ${mins}m ago · auto-checks every 12h`;
    const hrs = Math.round(mins / 60);
    return `Checked ${hrs}h ago · auto-checks every 12h`;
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

  async function checkAndUpdate() {
    confirmSelfUpdate = false;
    updPhase = 'updating';
    updStep = 'Checking for latest update…';
    updLocalError = '';
    try {
      const res = await checkAndApplyLatestUpdate((m) => (updStep = m));
      if (!res.updated) {
        updPhase = 'idle';
        toast('Flux is already on the latest version.', 'info');
        return;
      }
      updPhase = 'done';
      toast('Flux updated — reloading');
      setTimeout(() => location.replace(`${location.pathname}?updated=${Date.now()}${location.hash}`), 1500);
    } catch (e) {
      updPhase = 'idle';
      updLocalError = e instanceof Error ? e.message : 'The update did not finish.';
    }
  }

  function orderTargetsBeaconsFirst(targets: FleetRouterUpdateStatus[]): FleetRouterUpdateStatus[] {
    return [...targets].sort((a, b) => (a.role === 'gateway' ? 1 : 0) - (b.role === 'gateway' ? 1 : 0));
  }

  function requestFleetUpdate(targets: FleetRouterUpdateStatus[]) {
    if (!targets.length) {
      toast('Select at least one router with an available update.', 'info');
      return;
    }
    const ordered = orderTargetsBeaconsFirst(targets);
    const needAuth = ordered.filter((r) => r.role !== 'gateway' && !r.authenticated);
    if (needAuth.length > 0) {
      deferredBatchTargets = ordered;
      signInError = '';
      signInPass = '';
      signInModalOpen = true;
      return;
    }
    confirmTargets = ordered;
  }

  function openSingleSignIn(r: FleetRouterUpdateStatus) {
    deferredBatchTargets = r.hasUpdate ? [r] : [];
    signInError = '';
    signInPass = '';
    signInModalOpen = true;
  }

  async function submitSignInAndContinue(skipUnsigned = false) {
    const targets = deferredBatchTargets;
    const unsignedIps = targets
      .filter((r) => r.role !== 'gateway' && !r.authenticated)
      .map((r) => r.ip);

    if (skipUnsigned) {
      signInModalOpen = false;
      const reachable = targets.filter((r) => r.role === 'gateway' || r.authenticated);
      if (!reachable.length) {
        toast('No signed-in routers left to update.', 'info');
        return;
      }
      confirmTargets = orderTargetsBeaconsFirst(reachable);
      return;
    }

    if (!signInUser.trim() || !signInPass) {
      signInError = 'Enter username and password to unlock beacons.';
      return;
    }
    signInBusy = true;
    signInError = '';
    try {
      const res = await signInAllBeacons(unsignedIps, signInUser.trim(), signInPass);
      signInPass = '';
      await refreshFleetUpdateChecks({ forceRefresh: true }).catch(() => {});
      if (res.failed.length > 0 && res.succeeded.length === 0) {
        signInError = `Sign in failed for ${res.failed.length} beacon(s).`;
        return;
      }
      signInModalOpen = false;
      const allowedSet = new Set(res.succeeded);
      const runnable = targets.filter((r) => r.role === 'gateway' || r.authenticated || allowedSet.has(r.ip));
      if (res.failed.length > 0) {
        toast(`Signed in ${res.succeeded.length} beacon(s); skipped ${res.failed.length} failed sign-in.`, 'warning');
      }
      if (runnable.length > 0) confirmTargets = orderTargetsBeaconsFirst(runnable);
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
      const gw = targets.find((t) => t.role === 'gateway');
      if (gw && !res.gatewayUpdated && res.beaconFailed.length > 0 && !overrideHold) heldGateway = gw;
      const notes: string[] = [];
      for (const s of res.beaconSucceeded) notes.push(`${s}: updated cleanly`);
      for (const f of res.beaconFailed) notes.push(`${f.name}: ${f.error}`);
      if (res.gatewayError) notes.push(`Gateway: ${res.gatewayError}`);
      fleetBatchNotes = notes;

      if (res.beaconFailed.length > 0 || res.gatewayError) {
        updLocalError = res.gatewayError || `${res.beaconFailed.length} beacon update(s) did not complete.`;
        toast(updLocalError, 'warning');
      } else if (res.beaconSucceeded.length > 0 && !res.gatewayUpdated) {
        toast(`Updated ${res.beaconSucceeded.length} beacon(s) cleanly.`, 'success');
      }

      if (res.gatewayUpdated) {
        updPhase = 'done';
        toast('Flux updated across selected routers — reloading');
        setTimeout(() => location.replace(`${location.pathname}?updated=${Date.now()}${location.hash}`), 1500);
      } else {
        updPhase = 'idle';
        await refreshFleetUpdateChecks({ forceRefresh: false }).catch(() => {});
      }
    } catch (e: any) {
      updPhase = 'idle';
      updLocalError = e?.message || 'Fleet update failed.';
    }
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>Install router features, manage packages, and update Flux.</p></div>
  {#if list.pm && !$session.readOnly}
    <button class="btn" on:click={doFeedUpdate} disabled={pkgBusy}><Icon name="i-refresh" size={14} /> Refresh package feed ({list.pm})</button>
  {/if}
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:64px"></div><div class="skel" style="height:140px"></div></div></div>
{:else}
  <div class="panel" style="margin-bottom:18px"><div class="panel-b" style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
    <div class="devicon" style="width:52px;height:52px"><Icon name="i-pkg" size={24} /></div>
    <div style="flex:1;min-width:200px">
      <div style="font-size:15px;font-weight:700">Firmware · {fw?.firmware ?? 'OpenWrt'}</div>
      <div class="hint mono">{fw?.target ?? ''} · {fw?.kernel ?? ''}{freeKb !== null ? ` · ${(freeKb / 1024).toFixed(1)} MB free storage` : ''}</div>
    </div>
  </div></div>

  <!-- Flux Self-Update / Fleet Updates -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h" style="flex-wrap:wrap;gap:10px">
      <h2>{hasFleet ? 'Fleet Flux updates' : 'Flux updates'} {#if hasFleet}<span class="cnt-pill">{fleetRouters.length}</span>{/if}</h2>
      {#if hasUpdate || $pendingUpdateSummary.totalCount > 0}
        <span class="statechip st-sched update-avail-chip">
          <span class="udot" aria-hidden="true"></span>
          {$pendingUpdateSummary.totalCount > 1 ? `${$pendingUpdateSummary.totalCount} updates available` : 'Update available'}
        </span>
        <Help text={hasFleet
          ? 'Updates Adopted and Monitored Beacons first in parallel, then updates the Gateway last before reloading. All /etc/config/* settings are preserved.'
          : `Version ${target?.to.replace(/-r?\d+$/, '') ?? ''} is available. Clicking Check and Update always checks the feed for the newest version first, then installs it.`} />
      {/if}
      <div style="margin-left:auto;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <span class="sub" style="margin-left:0">installed {appVersion}</span>
        <!-- startAutoUpdateLoop (Shell) re-checks the signed feed every 12 h while Flux is open. -->
        <AutoRefreshBadge prefix="Auto-check" intervalMs={AUTO_UPDATE_INTERVAL_MS} active={true} refreshing={checkingNow} updatedAt={checkedAt ?? 0} />
        {#if hasFleet}
          <button class="btn sm" type="button" on:click={check} disabled={checkingNow || updPhase === 'updating'}>
            <Icon name="i-refresh" size={14} /> {checkingNow ? 'Checking…' : 'Check for updates'}
          </button>
        {/if}
      </div>
    </div>
    <div class="panel-b">
      {#if updPhase === 'updating'}
        <p style="margin:0;font-weight:600">{updStep || 'Updating…'}</p>
        <p class="hint" style="margin:6px 0 0">Keep this page open. Beacons update before the Gateway reloads.</p>
      {:else if updPhase === 'done'}
        <p style="margin:0;font-weight:600;color:var(--good)">Updated. Reloading…</p>
      {:else if hasFleet}
        <div class="tbl-desktop" style="overflow-x:auto;margin-bottom:14px">
          <table class="clients">
            <thead>
              <tr>
                <th style="width:32px">
                  <input
                    type="checkbox"
                    aria-label={allPendingSelected ? 'Uncheck all pending routers' : 'Check all pending routers'}
                    title={!pendingRouters.length ? 'No routers currently have a newer version in the package feed' : (allPendingSelected ? 'Uncheck all' : 'Check all')}
                    checked={allPendingSelected}
                    indeterminate={somePendingSelected}
                    disabled={!pendingRouters.length || $session.readOnly}
                    on:change={toggleAllPending}
                  />
                </th>
                <th>Router</th>
                <th>Role</th>
                <th>Flux Version</th>
                <th style="text-align:right">Action</th>
              </tr>
            </thead>
            <tbody>
              {#each fleetRouters as r (r.ip)}
                <tr>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${r.name} for update`}
                      title={!r.hasUpdate ? 'Already on latest package feed version' : $session.readOnly ? 'Read-only session' : `Select ${r.name}`}
                      checked={selectedIps.has(r.ip) && r.hasUpdate}
                      disabled={!r.hasUpdate || $session.readOnly}
                      on:change={() => toggleRouterSelect(r.ip)}
                    />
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
                      <span class="statechip st-paused">Feed not configured</span>
                    {:else if r.hasUpdate}
                      <span class="mono">{r.installedVersion || '—'} → <b>{r.availableVersion}</b></span>
                      {#if r.mdnsHint && !r.authenticated && r.role !== 'gateway'}
                        <span class="statechip st-paused" style="margin-left:6px">Sign in required</span>
                      {/if}
                    {:else if r.problem}
                      <span class="hint" style="color:var(--warn)">{r.problem}</span>
                    {:else}
                      <span style="color:var(--good);font-weight:600">Up to date</span>
                      <span class="hint mono">({r.installedVersion || appVersion})</span>
                    {/if}
                  </td>
                  <td style="text-align:right;white-space:nowrap">
                    {#if r.hasUpdate && !$session.readOnly}
                      <button
                        class="btn sm {r.role === 'gateway' ? 'good' : 'primary'}"
                        type="button"
                        on:click={() => requestFleetUpdate([r])}
                      >Update</button>
                    {:else if !r.authenticated && r.role !== 'gateway' && !r.feedMissing && !$session.readOnly}
                      <button class="btn sm" type="button" on:click={() => openSingleSignIn(r)}>Sign in</button>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <div class="mcard-list" style="margin-bottom:12px">
          {#each fleetRouters as r (r.ip)}
            <div class="mcard">
              <div class="mcard-h">
                <label style="display:flex;align-items:center;gap:8px;min-width:0;cursor:pointer">
                  <input
                    type="checkbox"
                    title={!r.hasUpdate ? 'Already on latest package feed version' : $session.readOnly ? 'Read-only session' : `Select ${r.name}`}
                    checked={selectedIps.has(r.ip) && r.hasUpdate}
                    disabled={!r.hasUpdate || $session.readOnly}
                    on:change={() => toggleRouterSelect(r.ip)}
                  />
                  <span><b>{r.name}</b><small class="mono" style="display:block">{r.ip}</small></span>
                </label>
                <span class={nodeBadge(nodeKindOf(r.role, r.role))}>{roleLabel(r.role)}</span>
              </div>
              <div class="mcard-meta">
                {#if r.feedMissing}
                  <span class="statechip st-paused">Feed not configured</span>
                {:else if r.hasUpdate}
                  <span class="mono">{r.installedVersion || '—'} → <b>{r.availableVersion}</b></span>
                {:else if r.problem}
                  <span style="color:var(--warn)">{r.problem}</span>
                {:else}
                  <span style="color:var(--good);font-weight:600">Up to date ({r.installedVersion || appVersion})</span>
                {/if}
              </div>
              {#if (r.hasUpdate || (!r.authenticated && r.role !== 'gateway')) && !$session.readOnly}
                <div class="mcard-actions">
                  {#if r.hasUpdate}
                    <button class="btn sm {r.role === 'gateway' ? 'good' : 'primary'}" type="button" on:click={() => requestFleetUpdate([r])}>Update</button>
                  {:else if !r.authenticated && r.role !== 'gateway' && !r.feedMissing}
                    <button class="btn sm" type="button" on:click={() => openSingleSignIn(r)}>Sign in</button>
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
            <button
              class="btn"
              type="button"
              disabled={checkingNow}
              on:click={toggleAllPending}
            >{allPendingSelected ? 'Uncheck all' : 'Check all'}</button>
          {/if}
          {#if gwRouter?.hasUpdate && !(selectedPending.length === 1 && selectedPending[0]?.role === 'gateway')}
            <button
              class="btn primary"
              type="button"
              disabled={$session.readOnly || checkingNow}
              on:click={() => gwRouter && requestFleetUpdate([gwRouter])}
            >Update Gateway only</button>
          {/if}
          {#if selectedPending.length > 0}
            <button
              class="btn good"
              type="button"
              disabled={$session.readOnly || checkingNow}
              on:click={() => requestFleetUpdate(selectedPending)}
            >Update All Selected ({selectedPending.length})</button>
          {/if}
        </div>
        {#if fleetBatchNotes.length > 0}
          <ul class="hint" style="margin:10px 0 0;padding-left:18px">
            {#each fleetBatchNotes as note}
              <li>{note}</li>
            {/each}
          </ul>
        {/if}
        {#if heldGateway && !$session.readOnly}
          <button
            class="btn"
            type="button"
            style="margin-top:10px"
            on:click={updateGatewayAnyway}
          >Update Gateway anyway</button>
        {/if}
      {:else if upd?.problem}
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
          <div class="caution" style="margin:0;flex:1;min-width:220px"><Icon name="i-pkg" size={20} /><span>{upd.problem}</span></div>
          <button class="btn primary" on:click={check} disabled={checkingNow}>
            <Icon name="i-refresh" size={14} /> {checkingNow ? 'Checking…' : 'Check for updates'}
          </button>
        </div>
      {:else if upd?.feed === false}
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
          <div class="caution" style="margin:0;flex:1;min-width:220px"><Icon name="i-pkg" size={20} /><span>The Flux package feed is not configured on this router yet.</span></div>
          <button class="btn" on:click={check} disabled={checkingNow}>
            <Icon name="i-refresh" size={14} /> {checkingNow ? 'Checking…' : 'Check for updates'}
          </button>
        </div>
      {:else if hasUpdate && target}
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
          <div style="flex:1;min-width:220px">
            <div style="font-weight:700">Version {target.to.replace(/-r?\d+$/, '')} is available</div>
            <div class="hint mono">{upd?.items.map((i) => `${i.name} ${i.from} → ${i.to}`).join(' · ')}</div>
            <div class="hint" style="margin-top:3px">{formatCheckedAgo(checkedAt)}</div>
          </div>
          <button class="btn good" on:click={() => (confirmSelfUpdate = true)} disabled={$session.readOnly || checkingNow}>
            {checkingNow ? 'Checking…' : 'Check and Update'}
          </button>
        </div>
      {:else}
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
          <div style="flex:1;min-width:220px">
            {#if upd}
              <div style="font-weight:600;color:var(--good)">Flux is up to date.</div>
            {:else}
              <span class="hint">Check the package feed for a newer version of Flux.</span>
            {/if}
            <div class="hint" style="margin-top:2px">{formatCheckedAgo(checkedAt)}</div>
          </div>
          <button class="btn primary" on:click={check} disabled={checkingNow}>
            <Icon name="i-refresh" size={14} /> {checkingNow ? 'Checking…' : 'Check for updates'}
          </button>
        </div>
      {/if}
      {#if updError}<p class="hint" style="color:var(--crit);margin:10px 0 0">{updError}</p>{/if}
    </div>
  </div>

  <!-- One-click Router Feature Apps -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h"><h2>Router Features &amp; Apps</h2><span class="sub">1-click install</span></div>
    <div class="panel-b appgrid">
      {#each featureAppsFor($isAdoptedAp) as a}
        {@const inst = installedNames.has(a.pkg) || installedFeatureIds.has(a.id)}
        <div class="appcard">
          <div class="appname">
            <span>{a.label}</span>
            <span class="statechip {inst ? 'st-ok' : 'st-sched'}">{inst ? 'Installed' : 'Available'}</span>
          </div>
          <div class="apphint">{a.hint}</div>
          <div style="display:flex;gap:8px;margin-top:10px">
            {#if inst && a.screen}
              <button class="btn sm primary" on:click={() => go(a.screen!)}>Open ›</button>
            {:else if !inst && list.pm && !$session.readOnly}
              <button class="btn sm" on:click={() => doInstall(a.pkg)} disabled={pkgBusy}>Install {a.pkg}</button>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  </div>

  {#if pkgLog}
    <div class="panel" style="margin-bottom:18px">
      <div class="panel-h"><h2>Package Manager Output</h2><button class="btn sm ghost" style="margin-left:auto" on:click={() => (pkgLog = '')}>Clear</button></div>
      <div class="panel-b"><pre class="mono" style="margin:0;white-space:pre-wrap;font-size:12px;max-height:220px;overflow:auto">{pkgLog}</pre></div>
    </div>
  {/if}

  {#if !list.managed}
    <div class="panel"><div class="panel-b"><div class="caution"><Icon name="i-pkg" size={20} /><span>{list.message}</span></div></div></div>
  {:else}
    <div class="panel">
      <div class="panel-h"><h2>All Packages <span class="cnt-pill">{list.packages.length}</span></h2><span class="sub">{list.pm}</span></div>
      <div class="panel-b" style="padding-bottom:0;display:flex;gap:8px;flex-wrap:wrap">
        <input type="search" aria-label="Search packages" bind:value={q} placeholder="Search installed or available packages…" style="flex:1;min-width:200px;margin-bottom:12px" />
        {#if list.pm && !$session.readOnly}
          <button class="btn" style="margin-bottom:12px" on:click={doSearchAvailable} disabled={pkgBusy || !q.trim()}>Search feed</button>
        {/if}
      </div>

      {#if availResults.length}
        <div class="panel-b" style="padding-top:0;border-bottom:1px solid var(--line-soft)">
          <div class="hint" style="margin-bottom:8px">Available in feed for “{q}”:</div>
          {#each availResults.slice(0, 15) as ap}
            <div class="kv">
              <span class="l mono"><b>{ap.name}</b> · {ap.version}</span>
              <span class="r">
                {#if installedNames.has(ap.name)}
                  <span class="hint">installed</span>
                {:else}
                  <button class="btn sm primary" on:click={() => doInstall(ap.name)} disabled={pkgBusy}>Install</button>
                {/if}
              </span>
            </div>
          {/each}
        </div>
      {/if}

      <div class="tbl-desktop" style="overflow-x:auto"><table class="clients">
        <thead><tr><th>Package</th><th>Version</th><th style="text-align:right">Action</th></tr></thead>
        <tbody>
          {#each filtered.slice(0, 200) as p}
            <tr style="cursor:default">
              <td><b style="font-weight:600">{p.name}</b>{#if p.notable}<span class="appbadge">{p.notable.label}</span>{/if}</td>
              <td class="mono">{p.version}</td>
              <td style="text-align:right;white-space:nowrap">
                {#if p.notable?.screen}
                  <button class="btn sm" on:click={() => go(p.notable?.screen ?? 'map')}>Open</button>
                {/if}
                {#if list.pm && !$session.readOnly}
                  <button class="btn sm ghost" on:click={() => (removeTarget = p.name)} disabled={pkgBusy || isEssentialPackage(p.name)} title={isEssentialPackage(p.name) ? tr('pkg.essential', { name: p.name }) : undefined}>Remove</button>
                {/if}
              </td>
            </tr>
          {/each}
          {#if !filtered.length}<tr><td colspan="3" style="color:var(--muted);padding:22px">No matching packages installed.</td></tr>{/if}
        </tbody>
      </table></div>
      <div class="mcard-list">
        {#each filtered.slice(0, 200) as p}
          <div class="mcard">
            <div class="mcard-h">
              <div><b style="font-weight:600">{p.name}</b>{#if p.notable}<span class="appbadge">{p.notable.label}</span>{/if}</div>
              <span class="chip mono">{p.version}</span>
            </div>
            {#if p.notable?.screen || (list.pm && !$session.readOnly)}
              <div class="mcard-actions">
                {#if p.notable?.screen}
                  <button class="btn sm" on:click={() => go(p.notable?.screen ?? 'map')}>Open</button>
                {/if}
                {#if list.pm && !$session.readOnly}
                  <button class="btn sm ghost" on:click={() => (removeTarget = p.name)} disabled={pkgBusy || isEssentialPackage(p.name)} title={isEssentialPackage(p.name) ? tr('pkg.essential', { name: p.name }) : undefined}>Remove</button>
                {/if}
              </div>
            {/if}
          </div>
        {/each}
        {#if !filtered.length}<div class="mcard-empty">No matching packages installed.</div>{/if}
      </div>
    </div>
  {/if}
{/if}

<LuciMap maxWidth="none" rows={[
  { what: 'Refresh feeds, search, install, or remove packages (apk)', luci: 'System → Software', config: '/etc/apk/*' }
]} />

<Modal
  open={confirmSelfUpdate}
  title="Check and update Flux?"
  message="Flux will check the feed for the latest release and install it. The page reloads when finished; your router settings stay untouched."
  confirmLabel="Check and Update"
  onCancel={() => (confirmSelfUpdate = false)}
  onConfirm={checkAndUpdate}
/>

<Modal
  open={confirmTargets !== null}
  title={confirmTargets && confirmTargets.length > 1 ? `Update Flux on ${confirmTargets.length} routers?` : `Update Flux on ${confirmTargets?.[0]?.name || 'router'}?`}
  confirmLabel="Update Now"
  onCancel={() => (confirmTargets = null)}
  onConfirm={() => executeFleetUpdate()}
>
  {#if confirmTargets}
    <p style="margin:0 0 8px">
      Selected beacons are updated first, and the Gateway updates last before reloading this tab.
      All router <span class="mono">/etc/config/*</span> settings (Wi-Fi, static IPs, firewall, and mesh rules) stay untouched.
    </p>
    <ul style="margin:0;padding-left:18px;font-size:13px">
      {#each confirmTargets as t}
        <li><b>{t.name}</b> ({roleLabel(t.role)}) — <span class="mono">{t.installedVersion || 'installed'} → {t.availableVersion}</span></li>
      {/each}
    </ul>
  {/if}
</Modal>

<Modal
  open={signInModalOpen}
  title="Sign in to Beacons"
  busy={signInBusy}
  onCancel={() => { signInModalOpen = false; signInPass = ''; }}
  onConfirm={() => submitSignInAndContinue(false)}
>
  <p class="hint" style="margin:0 0 12px">
    Enter the OpenWrt password for the unsigned-in beacon(s) before updating. Credentials stay in browser memory only.
  </p>
  <div class="field">
    <label for="sw-signin-user">Username</label>
    <input id="sw-signin-user" type="text" bind:value={signInUser} autocomplete="username" />
  </div>
  <div class="field">
    <label for="sw-signin-pass">Password</label>
    <PasswordInput id="sw-signin-pass" bind:value={signInPass} placeholder="Router password" />
  </div>
  {#if signInError}
    <p class="hint" style="color:var(--crit);margin:6px 0 0">{signInError}</p>
  {/if}
  <svelte:fragment slot="actions">
    <button class="btn" type="button" disabled={signInBusy} on:click={() => { signInModalOpen = false; signInPass = ''; }}>
      Cancel
    </button>
    {#if deferredBatchTargets.some((r) => r.role === 'gateway' || r.authenticated)}
      <button class="btn" type="button" disabled={signInBusy} on:click={() => submitSignInAndContinue(true)}>
        Skip unsigned-in &amp; Update Reachable
      </button>
    {/if}
    <button class="btn primary" type="button" disabled={signInBusy} on:click={() => submitSignInAndContinue(false)}>
      {signInBusy ? 'Signing in…' : 'Sign in & Continue'}
    </button>
  </svelte:fragment>
</Modal>

<Modal
  open={!!removeTarget}
  title="Remove package?"
  message={`Remove "${removeTarget}" from the router?`}
  confirmLabel="Remove"
  danger={true}
  onCancel={() => (removeTarget = '')}
  onConfirm={confirmRemove}
/>

<style>
  .appgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(225px, 100%), 1fr)); gap: 12px; }
  .appcard { text-align: left; padding: 13px 14px; border: 1px solid var(--line-soft); border-radius: 12px; background: var(--panel-2); display: flex; flex-direction: column; }
  .appname { font-weight: 700; font-size: 14.5px; display: flex; align-items: center; justify-content: space-between; gap: 6px; }
  .apphint { color: var(--muted); font-size: 13px; margin-top: 4px; flex: 1; }
  .appbadge { margin-left: 7px; font-size: 11px; font-weight: 700; letter-spacing: .3px; text-transform: uppercase; color: var(--accent-deep); background: var(--accent-soft); padding: 2px 7px; border-radius: 999px; vertical-align: middle; }
  :root[data-theme="dark"] .appbadge { color: var(--accent-text); }
</style>
