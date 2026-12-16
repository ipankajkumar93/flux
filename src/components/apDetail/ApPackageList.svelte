<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon Software tab → All Packages: search the feed, install, and list/remove installed packages.
  import { searchAvailablePackages, type SoftwareList, type Pkg } from '../../lib/software';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';

  interface Props {
    client: () => UbusClient;
    swList: SoftwareList;
    swBusy: boolean;
    swInstalledNames: Set<string>;
    doInstallPkg: (pkgName: string) => Promise<void>;
    removePkgTarget: string;
  }

  let { client, swList, swBusy, swInstalledNames, doInstallPkg, removePkgTarget = $bindable() }: Props = $props();

  let swSearch = $state('');
  let swSearchResults = $state<Pkg[]>([]);
  let swSearching = $state(false);

  async function doSearchPkg() {
    const pm = swList?.pm || 'apk';
    if (!swSearch.trim() || swSearching) return;
    swSearching = true;
    try {
      swSearchResults = await searchAvailablePackages(pm, swSearch.trim(), client());
    } finally {
      swSearching = false;
    }
  }

  let swFiltered = $derived(
    (swList?.packages ?? []).filter((p) => !swSearch || p.name.toLowerCase().includes(swSearch.toLowerCase()))
  );
</script>

<div class="panel" style="box-shadow:none">
  <div class="panel-h">
    <h2>{tr('apPackageList.allPackages', 'All Packages')} <span class="cnt-pill">{swList.packages.length}</span></h2>
    <span class="sub">{swList.pm}</span>
  </div>
  <div class="panel-b" style="padding-bottom:0;display:flex;gap:8px;flex-wrap:wrap">
    <input
      id="ap-pkg-search"
      type="search"
      bind:value={swSearch}
      placeholder={tr('apPackageList.searchInstalledOrAvailablePackages', 'Search installed or available packages…')}
      style="flex:1;min-width:200px;margin-bottom:12px"
      onkeydown={(e) => {
        if (e.key === 'Enter') void doSearchPkg();
      }}
    />
    {#if swList.pm && !$session.readOnly}
      <button
        class="btn"
        type="button"
        style="margin-bottom:12px"
        onclick={doSearchPkg}
        disabled={swSearching || !swSearch.trim()}
      >
        {swSearching ? tr('apPackageList.searching', 'Searching…') : tr('apPackageList.searchFeed', 'Search feed')}
      </button>
    {/if}
  </div>

  {#if swSearchResults.length}
    <div class="panel-b" style="padding-top:0;border-bottom:1px solid var(--line-soft)">
      <div class="hint" style="margin-bottom:8px">{tr('apPackageList.availableInFeedFor', 'Available in feed for “{swSearch}”:', { swSearch })}</div>
      {#each swSearchResults.slice(0, 15) as ap (ap.name)}
        <div class="kv">
          <span class="l mono"><b>{ap.name}</b> · {ap.version}</span>
          <span class="r">
            {#if swInstalledNames.has(ap.name)}
              <span class="hint">{tr('common.installed', 'installed')}</span>
            {:else}
              <button class="btn sm primary" type="button" onclick={() => doInstallPkg(ap.name)} disabled={swBusy}>
                {tr('common.install', 'Install')}
              </button>
            {/if}
          </span>
        </div>
      {/each}
    </div>
  {/if}

  <div class="tbl-desktop" style="overflow-x:auto">
    <table class="clients">
      <thead><tr><th>{tr('apPackageList.package', 'Package')}</th><th>{tr('apPackageList.version', 'Version')}</th><th style="text-align:right">{tr('common.action', 'Action')}</th></tr></thead>
      <tbody>
        {#each swFiltered.slice(0, 200) as p (p.name)}
          <tr style="cursor:default">
            <td>
              <b style="font-weight:600">{p.name}</b>{#if p.notable}<span class="ap-appbadge">
                  {p.notable.label}
                </span>{/if}
            </td>
            <td class="mono">{p.version}</td>
            <td style="text-align:right;white-space:nowrap">
              {#if swList.pm && !$session.readOnly}
                <button class="btn sm ghost" type="button" onclick={() => (removePkgTarget = p.name)} disabled={swBusy}>
                  {tr('common.remove', 'Remove')}
                </button>
              {/if}
            </td>
          </tr>
        {/each}
        {#if !swFiltered.length}<tr>
            <td colspan="3" style="color:var(--muted);padding:22px">{tr('apPackageList.noMatchingPackagesInstalled', 'No matching packages installed.')}</td>
          </tr>{/if}
      </tbody>
    </table>
  </div>
  <div class="mcard-list">
    {#each swFiltered.slice(0, 200) as p (p.name)}
      <div class="mcard">
        <div class="mcard-h">
          <div>
            <b style="font-weight:600">{p.name}</b>{#if p.notable}<span class="ap-appbadge">
                {p.notable.label}
              </span>{/if}
          </div>
          <span class="chip mono">{p.version}</span>
        </div>
        {#if swList.pm && !$session.readOnly}
          <div class="mcard-actions">
            <button class="btn sm ghost" type="button" onclick={() => (removePkgTarget = p.name)} disabled={swBusy}>
              {tr('common.remove', 'Remove')}
            </button>
          </div>
        {/if}
      </div>
    {/each}
    {#if !swFiltered.length}<div class="mcard-empty">{tr('apPackageList.noMatchingPackagesInstalled', 'No matching packages installed.')}</div>{/if}
  </div>
</div>

<style>
  .ap-appbadge {
    margin-left: 7px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.3px;
    text-transform: uppercase;
    color: var(--accent-deep);
    background: var(--accent-soft);
    padding: 2px 7px;
    border-radius: 999px;
    vertical-align: middle;
  }
  :global(:root[data-theme='dark']) .ap-appbadge {
    color: var(--accent-text);
  }
</style>
