<script lang="ts">
  import { tr } from '../../lib/i18n';
  import ApPackageList from './ApPackageList.svelte';
  import ApSelfUpdate from './ApSelfUpdate.svelte';
  // Beacon detail → Software tab: Flux self-update, feature apps, and package search/install/remove.
  import { tick, untrack } from 'svelte';
  import Icon from '../Icon.svelte';
  import Modal from '../Modal.svelte';
  import { type BoardInfo } from '../../lib/net';
  import {
    firmwareFacts,
    listPackages,
    refreshPackageFeed,
    installPackage,
    removePackage,
    getFirmware,
    getFreeStorageKb,
    featureAppsFor,
    isAppInstalled,
    type FwInfo,
    type SoftwareList
  } from '../../lib/software';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';
  import LoadFailed from '../LoadFailed.svelte';
  import Notice from '../Notice.svelte';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    board: BoardInfo | null;
    isMonitored: boolean;
    gatewayIp: string;
    reloadToken: number;
  }

  let { client, beaconLabel, board, isMonitored, gatewayIp, reloadToken }: Props = $props();

  let swFw = $state<FwInfo | null>(null);
  let swFreeKb = $state<number | null>(null);
  let swList = $state<SoftwareList | null>(null);
  let swLoading = $state(false);
  let selfUpdate = $state<ReturnType<typeof ApSelfUpdate>>();
  let swBusy = $state(false);
  let swLog = $state('');
  let removePkgTarget = $state('');

  async function loadSoftwareTab() {
    swLoading = true;
    try {
      const c = client();
      const [fw, list, free] = await Promise.all([
        getFirmware(c).catch(() => null),
        listPackages(c).catch(() => null),
        getFreeStorageKb(c).catch(() => null)
      ]);
      swFw = fw;
      swList = list;
      swFreeKb = free;
    } finally {
      swLoading = false;
    }
    // Check the Flux update feed after the package reads, non-blockingly, so Software never waits on a slow feed
    // fetch (and apk is not asked two things at once). The panel mounts once swList is set.
    await tick();
    void selfUpdate?.doBeaconCheckUpdate();
  }

  async function doFeedUpdate() {
    if (!swList?.pm || swBusy) return;
    swBusy = true;
    swLog = `Running ${swList.pm} update…`;
    try {
      const r = await refreshPackageFeed(swList.pm, client());
      swLog = r.log || (r.ok ? 'Package feed updated.' : 'Feed update failed.');
      toast(r.ok ? 'Package list refreshed' : 'Could not refresh package list', r.ok ? 'success' : 'error');
    } finally {
      swBusy = false;
    }
  }

  async function doInstallPkg(pkgName: string) {
    const pm = swList?.pm || 'apk';
    if ($session.readOnly || swBusy) return;
    if (swFreeKb !== null && swFreeKb < 256) {
      toast(tr('apSoftwareTab.veryLowStorageSpaceKb', 'Very low storage space ({swFreeKb} KB free) — installation skipped', { swFreeKb }), 'error');
      return;
    }
    swBusy = true;
    swLog = `Installing ${pkgName}…`;
    try {
      const r = await installPackage(pm, pkgName, client());
      swLog = r.log || (r.ok ? `${pkgName} installed.` : `Failed to install ${pkgName}.`);
      if (!r.signedOut) toast(r.ok ? `Installed ${pkgName} on ${beaconLabel}` : 'Install failed', r.ok ? 'success' : 'error');
      if (r.notice) toast(r.notice.text, r.notice.kind);
      if (r.ok) await loadSoftwareTab();
    } finally {
      swBusy = false;
    }
  }

  async function doRemovePkg(pkgName: string) {
    const pm = swList?.pm || 'apk';
    if ($session.readOnly || swBusy || !pkgName) return;
    removePkgTarget = '';
    swBusy = true;
    swLog = `Removing ${pkgName}…`;
    try {
      const r = await removePackage(pm, pkgName, client());
      swLog = r.log || (r.ok ? `${pkgName} removed.` : `Failed to remove ${pkgName}.`);
      if (r.notice) toast(r.notice.text, r.notice.kind);
      else toast(r.ok ? `Removed ${pkgName}` : 'Remove failed', r.ok ? 'info' : 'error');
      if (r.ok) await loadSoftwareTab();
    } catch (e) {
      const msg = errorText(e, tr('apSoftwareTab.failedToRemove', 'Failed to remove {pkgName}.', { pkgName }));
      swLog = msg;
      toast(msg, 'error');
    } finally {
      swBusy = false;
    }
  }

  let swInstalledNames = $derived(new Set((swList?.packages ?? []).map((p) => p.name)));

  let swInstalledFeatureIds = $derived(
    new Set((swList?.packages ?? []).map((p) => p.notable?.id).filter((id): id is string => Boolean(id)))
  );
  const appsAvailable = $derived(
    featureAppsFor(!isMonitored).filter((a) => !isAppInstalled(a, swInstalledNames, swInstalledFeatureIds)).length
  );

  // Loads when the tab opens, and again whenever the page bumps reloadToken.
  $effect(() => {
    void reloadToken;
    untrack(() => void loadSoftwareTab());
  });
</script>

{#if swLoading && !swList}
  <div class="skel u-h-72 u-mb-14"></div>
  <div class="skel u-h-140"></div>
{:else}
  <div class="u-flex u-items-center u-justify-space-between u-gap-12 u-mb-14 u-flex-wrap">
    <div class="u-flex u-items-center u-gap-14 u-flex-1 u-min-w-220">
      <div class="devicon u-w-46 u-h-46"><Icon name="i-pkg" size={22} /></div>
      <div class="u-min-w-0">
        <div class="u-fs-15 u-fw-700">{tr('apSoftwareTab.firmware', 'Firmware · {v}', { v: swFw?.firmware ?? board?.firmware ?? 'OpenWrt' })}</div>
        <div class="hint mono">{firmwareFacts(swFw, swFreeKb)}</div>
      </div>
    </div>
    <div class="u-flex u-gap-8 u-items-center u-flex-wrap">
      <button class="btn sm" type="button" disabled={swLoading} onclick={loadSoftwareTab}>
        <span class="spin-ic" class:spinning={swLoading}><Icon name="i-refresh" size={14} /></span> {tr('common.refresh', 'Refresh')}
      </button>
      {#if swList?.pm && !$session.readOnly}
        <button class="btn sm" type="button" onclick={doFeedUpdate} disabled={swBusy}>
          <Icon name="i-refresh" size={14} /> {tr('apSoftwareTab.refreshPackageFeed', 'Refresh package feed ({pm})', { pm: swList.pm })}
        </button>
      {/if}
    </div>
  </div>

  <ApSelfUpdate bind:this={selfUpdate} {client} {beaconLabel} onUpdated={loadSoftwareTab} {isMonitored} {gatewayIp} />

  <!-- One-click Router Feature Apps -->
  <div class="panel u-shadow-none u-mb-16">
    <div class="panel-h">
      <h2>
        {tr('apSoftwareTab.routerFeaturesApps', 'Router Features & Apps')}
        {#if swList?.pm && appsAvailable}<span class="cnt-pill">{tr('featureApps.nAvailable', '{n} available', { n: appsAvailable })}</span>{/if}
      </h2>
      <span class="sub">{tr('apSoftwareTab.1ClickInstall', '1-click install')}</span>
    </div>
    <div class="panel-b ap-appgrid">
      {#each featureAppsFor(!isMonitored) as a (a.id)}
        {@const inst = isAppInstalled(a, swInstalledNames, swInstalledFeatureIds)}
        <div class="ap-appcard">
          <div class="ap-appname">
            <span>{a.label}</span>
            <span class="statechip {inst ? 'st-ok' : 'st-sched'}">{inst ? tr('apSoftwareTab.installed', 'Installed') : tr('apSoftwareTab.available', 'Available')}</span>
          </div>
          <div class="ap-apphint">{a.hint}</div>
          {#if !inst && swList?.pm && !$session.readOnly}
            <div class="u-mt-10">
              <button class="btn sm" type="button" onclick={() => doInstallPkg(a.pkg)} disabled={swBusy}>
                {tr('apSoftwareTab.install', 'Install {pkg}', { pkg: a.pkg })}
              </button>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  </div>

  {#if swLog}
    <div class="panel u-shadow-none u-mb-16">
      <div class="panel-h">
        <h2>{tr('apSoftwareTab.packageManagerOutput', 'Package Manager Output')}</h2>
        <button class="btn sm ghost u-ml-auto" type="button" onclick={() => (swLog = '')}>{tr('common.clear', 'Clear')}</button>
      </div>
      <div class="panel-b">
        <pre
          class="mono u-m-0 u-ws-pre-wrap u-fs-12 u-max-h-200 u-overflow-auto">{swLog}</pre>
      </div>
    </div>
  {/if}

  {#if swList && !swList.managed}
    <div class="panel u-shadow-none">
      <div class="panel-b"><Notice>{swList.message}</Notice></div>
    </div>
  {:else if swList}
    <ApPackageList {client} {swList} {swBusy} {swInstalledNames} {doInstallPkg} bind:removePkgTarget />
  {:else}
    <LoadFailed
      message={tr('apSoftwareTab.couldNotReadPackages', 'Could not read the packages on {beaconLabel}.', { beaconLabel })}
      busy={swLoading}
      onRetry={() => void loadSoftwareTab()}
    />
  {/if}
{/if}

<Modal
  open={!!removePkgTarget}
  title={tr('apSoftwareTab.removePackage', 'Remove package?')}
  message={`Remove "${removePkgTarget}" from ${beaconLabel}?`}
  confirmLabel={tr('common.remove', 'Remove')}
  danger={true}
  busy={swBusy}
  onCancel={() => (removePkgTarget = '')}
  onConfirm={() => doRemovePkg(removePkgTarget)}
/>

<style>
  .ap-appgrid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(220px, 100%), 1fr));
    gap: 12px;
  }
  .ap-appcard {
    text-align: left;
    padding: 13px 14px;
    border: 1px solid var(--line-soft);
    border-radius: 12px;
    background: var(--panel-2);
    display: flex;
    flex-direction: column;
  }
  .ap-appname {
    font-weight: 700;
    font-size: 14.5px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .ap-apphint {
    color: var(--muted);
    font-size: 13px;
    margin-top: 4px;
    flex: 1;
  }
</style>
