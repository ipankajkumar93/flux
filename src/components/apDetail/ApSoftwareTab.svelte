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
    listPackages,
    refreshPackageFeed,
    installPackage,
    removePackage,
    getFirmware,
    getFreeStorageKb,
    featureAppsFor,
    type FwInfo,
    type SoftwareList
  } from '../../lib/software';
  import { toast } from '../../lib/toast';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';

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
    } finally {
      swBusy = false;
    }
  }

  let swInstalledNames = $derived(new Set((swList?.packages ?? []).map((p) => p.name)));

  let swInstalledFeatureIds = $derived(
    new Set((swList?.packages ?? []).map((p) => p.notable?.id).filter((id): id is string => Boolean(id)))
  );

  // Loads when the tab opens, and again whenever the page bumps reloadToken.
  $effect(() => {
    void reloadToken;
    untrack(() => void loadSoftwareTab());
  });
</script>

{#if swLoading && !swList}
  <div class="skel" style="height:72px;margin-bottom:14px"></div>
  <div class="skel" style="height:140px"></div>
{:else}
  <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap">
    <div style="display:flex;align-items:center;gap:14px;flex:1;min-width:220px">
      <div class="devicon" style="width:46px;height:46px"><Icon name="i-pkg" size={22} /></div>
      <div style="min-width:0">
        <div style="font-size:15px;font-weight:700">{tr('apSoftwareTab.firmware', 'Firmware · {v}', { v: swFw?.firmware ?? board?.firmware ?? 'OpenWrt' })}</div>
        <div class="hint mono">
          {swFw?.target ?? ''} · {swFw?.kernel ?? ''}{swFreeKb !== null
            ? ` · ${(swFreeKb / 1024).toFixed(1)} MB free storage`
            : ''}
        </div>
      </div>
    </div>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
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
  <div class="panel" style="box-shadow:none;margin-bottom:16px">
    <div class="panel-h">
      <h2>{tr('apSoftwareTab.routerFeaturesApps', 'Router Features & Apps')}</h2>
      <span class="sub">{tr('apSoftwareTab.1ClickInstall', '1-click install')}</span>
    </div>
    <div class="panel-b ap-appgrid">
      {#each featureAppsFor(!isMonitored) as a (a.id)}
        {@const inst = swInstalledNames.has(a.pkg) || swInstalledFeatureIds.has(a.id)}
        <div class="ap-appcard">
          <div class="ap-appname">
            <span>{a.label}</span>
            <span class="statechip {inst ? 'st-ok' : 'st-sched'}">{inst ? tr('apSoftwareTab.installed', 'Installed') : tr('apSoftwareTab.available', 'Available')}</span>
          </div>
          <div class="ap-apphint">{a.hint}</div>
          {#if !inst && swList?.pm && !$session.readOnly}
            <div style="margin-top:10px">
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
    <div class="panel" style="box-shadow:none;margin-bottom:16px">
      <div class="panel-h">
        <h2>{tr('apSoftwareTab.packageManagerOutput', 'Package Manager Output')}</h2>
        <button class="btn sm ghost" type="button" style="margin-left:auto" onclick={() => (swLog = '')}>{tr('common.clear', 'Clear')}</button>
      </div>
      <div class="panel-b">
        <pre
          class="mono"
          style="margin:0;white-space:pre-wrap;font-size:12px;max-height:200px;overflow:auto">{swLog}</pre>
      </div>
    </div>
  {/if}

  {#if swList && !swList.managed}
    <div class="panel" style="box-shadow:none">
      <div class="panel-b"><div class="caution"><Icon name="i-pkg" size={20} /><span>{swList.message}</span></div></div>
    </div>
  {:else if swList}
    <ApPackageList {client} {swList} {swBusy} {swInstalledNames} {doInstallPkg} bind:removePkgTarget />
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
