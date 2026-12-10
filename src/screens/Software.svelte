<script lang="ts">
  import { onMount } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import {
    getFirmware, listPackages, getFreeFlashKb, refreshPackageFeed, searchAvailablePackages,
    installPackage, removePackage, FEATURE_APPS, type FwInfo, type SoftwareList, type Pkg
  } from '../lib/software';
  import { toast } from '../lib/toast';
  import { go, session } from '../lib/stores';
  import {
    checkAndApplyLatestUpdate,
    fluxUpdateState,
    refreshFluxUpdateCheck,
    shouldAutoCheckUpdate,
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
        getFreeFlashKb()
      ]);
    } finally { loading = false; }
  }
  onMount(() => {
    void load();
    if (!$session.readOnly && shouldAutoCheckUpdate($fluxUpdateState.checkedAt)) {
      void refreshFluxUpdateCheck().catch(() => { /* surfaced via fluxUpdateState */ });
    }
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
      toast(`Very low flash space (${freeKb} KB free) — installation skipped`, 'error');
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
    const r = await removePackage(list.pm, name);
    pkgLog = r.log || (r.ok ? `${name} removed.` : `Failed to remove ${name}.`);
    toast(r.ok ? `Removed ${name}` : 'Remove failed', r.ok ? 'info' : 'error');
    if (r.ok) await load();
    pkgBusy = false;
  }

  // ---- Flux self-update
  const appVersion = __APP_VERSION__;
  let updPhase: 'idle' | 'updating' | 'done' = 'idle';
  let updStep = '';
  let updLocalError = '';
  let confirmSelfUpdate = false;

  $: upd = $fluxUpdateState.check;
  $: checkedAt = $fluxUpdateState.checkedAt;
  $: checkingNow = $fluxUpdateState.checking;
  $: updError = updLocalError || $fluxUpdateState.error;
  $: target = upd?.items.find((i) => i.name === 'flux') ?? upd?.items[0] ?? null;
  $: hasUpdate = Boolean(upd && upd.items.length > 0 && target);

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
    try {
      await refreshFluxUpdateCheck();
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
</script>

<div class="page-head">
  <div><div class="breadcrumb">System &amp; Admin</div><h1>Software</h1><p>Install router features, manage packages, and update Flux.</p></div>
  {#if list.pm && !$session.readOnly}
    <button class="btn" on:click={doFeedUpdate} disabled={pkgBusy}>Refresh package feed ({list.pm})</button>
  {/if}
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:64px"></div><div class="skel" style="height:140px"></div></div></div>
{:else}
  <div class="panel" style="margin-bottom:18px"><div class="panel-b" style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
    <div class="devicon" style="width:52px;height:52px"><Icon name="i-pkg" size={24} /></div>
    <div style="flex:1;min-width:200px">
      <div style="font-size:15px;font-weight:700">Firmware · {fw?.firmware ?? 'OpenWRT'}</div>
      <div class="hint mono">{fw?.target ?? ''} · {fw?.kernel ?? ''}{freeKb !== null ? ` · ${(freeKb / 1024).toFixed(1)} MB free flash` : ''}</div>
    </div>
  </div></div>

  <!-- Flux Self-Update -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h" style="flex-wrap:wrap">
      <h2>Flux updates</h2>
      {#if hasUpdate}
        <span class="statechip st-sched update-avail-chip">
          <span class="udot" aria-hidden="true"></span>Update available
        </span>
        <Help text={`Version ${target?.to.replace(/-r?\d+$/, '') ?? ''} is available. Clicking Check and Update always checks the feed for the newest version first, then installs it.`} />
      {/if}
      <span class="sub">installed {appVersion}</span>
    </div>
    <div class="panel-b">
      {#if updPhase === 'updating'}
        <p style="margin:0;font-weight:600">{updStep || 'Updating…'}</p>
        <p class="hint" style="margin:6px 0 0">Keep this page open. It reloads automatically when finished.</p>
      {:else if updPhase === 'done'}
        <p style="margin:0;font-weight:600;color:var(--good-ink)">Updated. Reloading…</p>
      {:else if upd?.problem}
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
          <div class="caution" style="margin:0;flex:1;min-width:220px"><Icon name="i-pkg" size={20} /><span>{upd.problem}</span></div>
          <button class="btn primary" on:click={check} disabled={checkingNow}>{checkingNow ? 'Checking…' : 'Check for updates'}</button>
        </div>
      {:else if upd?.feed === false}
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
          <div class="caution" style="margin:0;flex:1;min-width:220px"><Icon name="i-pkg" size={20} /><span>The Flux package feed is not configured on this router yet.</span></div>
          <button class="btn" on:click={check} disabled={checkingNow}>{checkingNow ? 'Checking…' : 'Check for updates'}</button>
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
              <div style="font-weight:600;color:var(--good-ink)">Flux is up to date.</div>
            {:else}
              <span class="hint">Check the package feed for a newer version of Flux.</span>
            {/if}
            <div class="hint" style="margin-top:2px">{formatCheckedAgo(checkedAt)}</div>
          </div>
          <button class="btn primary" on:click={check} disabled={checkingNow}>
            {checkingNow ? 'Checking…' : 'Check for updates'}
          </button>
        </div>
      {/if}
      {#if updError}<p class="hint" style="color:var(--crit-ink);margin:10px 0 0">{updError}</p>{/if}
    </div>
  </div>

  <!-- One-click Router Feature Apps -->
  <div class="panel" style="margin-bottom:18px">
    <div class="panel-h"><h2>Router Features &amp; Apps</h2><span class="sub">1-click install</span></div>
    <div class="panel-b appgrid">
      {#each FEATURE_APPS as a}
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
      <div class="panel-h"><h2>All Packages</h2><span class="sub">{list.packages.length} installed · {list.pm}</span></div>
      <div class="panel-b" style="padding-bottom:0;display:flex;gap:8px;flex-wrap:wrap">
        <input type="search" bind:value={q} placeholder="Search installed or available packages…" style="flex:1;min-width:200px;margin-bottom:12px" />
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
                  <button class="btn sm ghost" on:click={() => (removeTarget = p.name)} disabled={pkgBusy}>Remove</button>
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
                  <button class="btn sm ghost" on:click={() => (removeTarget = p.name)} disabled={pkgBusy}>Remove</button>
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
  :root[data-theme="dark"] .appbadge { color: #60a5fa; }
</style>
