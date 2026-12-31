<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta, session } from '../lib/stores';
  import { onMount } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import Modal from '../components/Modal.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import FluxUpdatePanel from '../components/software/FluxUpdatePanel.svelte';
  import FeatureApps from '../components/software/FeatureApps.svelte';
  import PackageList from '../components/software/PackageList.svelte';
  import PkgUpdates from '../components/software/PkgUpdates.svelte';
  import {
    firmwareFacts,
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
  import { MIN_INSTALL_FREE_KB, installedSets } from '../lib/softwareView';
  import { toast } from '../lib/toast';
  import { errorText } from '../lib/errors';
  import { fluxUpdateState, refreshFleetUpdateChecks, shouldAutoCheckUpdate } from '../lib/update';
  import Notice from '../components/Notice.svelte';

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
    } catch (e) {
      toast(errorText(e, tr('software.searchFailed', 'The search failed')), 'error');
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
</script>

<div class="page-head">
  <div>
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
    <div class="panel-b u-grid u-gap-12">
      <div class="skel u-h-64"></div>
      <div class="skel u-h-140"></div>
    </div>
  </div>
{:else}
  <div class="panel u-mb-18">
    <div class="panel-b u-flex u-items-center u-gap-16 u-flex-wrap">
      <div class="devicon u-w-52 u-h-52"><Icon name="i-pkg" size={24} /></div>
      <div class="u-flex-1 u-min-w-200">
        <div class="u-fs-15 u-fw-700">{tr('software.firmware', 'Firmware · {v}', { v: fw?.firmware ?? 'OpenWrt' })}</div>
        <div class="hint mono">{firmwareFacts(fw, freeKb)}</div>
      </div>
    </div>
  </div>
{/if}

<!-- Stays mounted while the package list reloads: it holds a running update. -->
<FluxUpdatePanel show={!loading} />

{#if !loading}
  <PkgUpdates readOnly={$session.readOnly === true} />

  <FeatureApps
    installedNames={installed.names}
    installedFeatureIds={installed.featureIds}
    canInstall={Boolean(list.pm)}
    busy={pkgBusy}
    onInstall={doInstall}
  />

  {#if pkgLog}
    <div class="panel u-mb-18">
      <div class="panel-h">
        <h2>{tr('software.packageManagerOutput', 'Package Manager Output')}</h2>
        <button class="btn sm ghost u-ml-auto" onclick={() => (pkgLog = '')}>{tr('common.clear', 'Clear')}</button>
      </div>
      <div class="panel-b">
        <pre
          class="mono u-m-0 u-ws-pre-wrap u-fs-12 u-max-h-220 u-overflow-auto">{pkgLog}</pre>
      </div>
    </div>
  {/if}

  {#if !list.managed}
    <div class="panel">
      <div class="panel-b">
        <Notice>{list.message}</Notice>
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
