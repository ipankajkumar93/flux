<script lang="ts">
  // All installed packages (table on desktop, cards on mobile), search and feed search results.
  import { t, tr } from '../../lib/i18n';
  import { isEssentialPackage, type Pkg, type SoftwareList } from '../../lib/software';
  import { filterPackages } from '../../lib/softwareView';
  import { go, session } from '../../lib/stores';
  import Icon from '../Icon.svelte';

  interface Props {
    list: SoftwareList;
    q: string;
    availResults: Pkg[];
    installedNames: Set<string>;
    busy: boolean;
    onSearchFeed: () => void;
    onInstall: (pkg: string) => void;
    onRemove: (pkg: string) => void;
  }
  let {
    list,
    q = $bindable(),
    availResults,
    installedNames,
    busy,
    onSearchFeed,
    onInstall,
    onRemove
  }: Props = $props();

  const filtered = $derived(filterPackages(list.packages, q));
  const canEdit = $derived(Boolean(list.pm) && !$session.readOnly);
</script>

{#snippet actions(p: Pkg)}
  {#if p.notable?.screen}
    <button class="btn sm" onclick={() => go(p.notable?.screen ?? 'overview')}>{tr('packageList.open', 'Open')}</button>
  {/if}
  {#if canEdit}
    <button
      class="btn sm ghost"
      onclick={() => onRemove(p.name)}
      disabled={busy || isEssentialPackage(p.name)}
      title={isEssentialPackage(p.name) ? t('pkg.essential', { name: p.name }) : undefined}
    >
      <Icon name="i-trash" size={14} />
      {tr('common.remove', 'Remove')}
    </button>
  {/if}
{/snippet}

{#snippet pkgName(p: Pkg)}
  <b class="u-fw-600">{p.name}</b>{#if p.notable}<span class="appbadge">{p.notable.label}</span>{/if}
{/snippet}

<div class="panel">
  <div class="panel-h">
    <h2>{tr('packageList.allPackages', 'All Packages')} <span class="cnt-pill">{list.packages.length}</span></h2>
    <span class="sub">{list.pm}</span>
  </div>
  <div class="panel-b u-pb-0 u-flex u-gap-8 u-flex-wrap">
    <input
      type="search"
      aria-label={tr('packageList.searchPackages', 'Search packages')}
      bind:value={q}
      placeholder={tr('packageList.searchInstalledOrAvailablePackages', 'Search installed or available packages…')}
      class="u-flex-1 u-min-w-200 u-mb-12"
    />
    {#if canEdit}
      <button class="btn u-mb-12" onclick={onSearchFeed} disabled={busy || !q.trim()}>
        {tr('packageList.searchFeed', 'Search feed')}
      </button>
    {/if}
  </div>

  {#if availResults.length}
    <div class="panel-b u-pt-0 u-border-bottom-1-solid-line-soft">
      <div class="hint u-mb-8">{tr('packageList.availableInFeedFor', 'Available in feed for “{q}”:', { q })}</div>
      {#each availResults.slice(0, 15) as ap, i (i)}
        <div class="kv">
          <span class="l mono"><b>{ap.name}</b> · {ap.version}</span>
          <span class="r">
            {#if installedNames.has(ap.name)}
              <span class="hint">{tr('common.installed', 'installed')}</span>
            {:else}
              <button class="btn sm primary" onclick={() => onInstall(ap.name)} disabled={busy}>{tr('common.install', 'Install')}</button>
            {/if}
          </span>
        </div>
      {/each}
    </div>
  {/if}

  <div class="tbl-desktop u-ox-auto">
    <table class="clients">
      <thead><tr><th>{tr('packageList.package', 'Package')}</th><th>{tr('packageList.version', 'Version')}</th><th class="u-text-right">{tr('common.action', 'Action')}</th></tr></thead>
      <tbody>
        {#each filtered.slice(0, 200) as p, i (i)}
          <tr class="u-cursor-default">
            <td>{@render pkgName(p)}</td>
            <td class="mono">{p.version}</td>
            <td class="u-text-right u-ws-nowrap">{@render actions(p)}</td>
          </tr>
        {/each}
        {#if !filtered.length}<tr>
            <td colspan="3" class="u-c-muted u-p-22">{tr('packageList.noMatchingPackagesInstalled', 'No matching packages installed.')}</td>
          </tr>{/if}
      </tbody>
    </table>
  </div>
  <div class="mcard-list">
    {#each filtered.slice(0, 200) as p, i (i)}
      <div class="mcard">
        <div class="mcard-h">
          <div>{@render pkgName(p)}</div>
          <span class="chip mono">{p.version}</span>
        </div>
        {#if p.notable?.screen || canEdit}
          <div class="mcard-actions">{@render actions(p)}</div>
        {/if}
      </div>
    {/each}
    {#if !filtered.length}<div class="mcard-empty">{tr('packageList.noMatchingPackagesInstalled', 'No matching packages installed.')}</div>{/if}
  </div>
</div>

<style>
  .appbadge {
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
  :root[data-theme='dark'] .appbadge {
    color: var(--accent-text);
  }
</style>
