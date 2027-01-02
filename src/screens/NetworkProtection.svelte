<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import {
    loadProtection, setFeature, refreshProtection, loadAdblockLists, saveAdblockLists, type Feature
  } from '../lib/protection';
  import { failText, toast } from '../lib/toast';
  import { go, session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';
  import Icon from '../components/Icon.svelte';
  import Notice from '../components/Notice.svelte';
  import LuciMap from '../components/LuciMap.svelte';

  let features = $state<Feature[]>([]);
  let allow = $state('');
  let block = $state('');
  let listsOrig = '';
  /** The lists on the router could not be read: no editor, a Save would erase them. */
  let listsUnread = $state(false);
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);

  async function load() {
    loading = true;
    try {
      features = await loadProtection();
      if (features.find((f) => f.id === 'adblock' && f.installed)) {
        const lists = await loadAdblockLists().catch(() => null);
        listsUnread = !lists;
        allow = lists?.allow ?? '';
        block = lists?.block ?? '';
        listsOrig = lists ? JSON.stringify({ allow, block }) : '';
      }
      error = '';
    } catch { error = tr('networkProtection.couldNotReadTheConfiguration', 'Could not read the configuration.'); }
    finally { loading = false; }
  }
  onMount(load);

  let hasAdblock = $derived(features.some((f) => f.id === 'adblock' && f.installed));
  let bothDnsBlockers = $derived(
    features.some((f) => f.id === 'adblock' && f.installed && f.enabled) &&
      features.some((f) => f.id === 'adguardhome' && f.installed && f.enabled)
  );

  async function toggle(f: Feature, on: boolean) {
    if (!f.installed) return;
    busy = true;
    const prev = f.enabled;
    const adguardOn = f.id === 'adblock' && on && features.some((x) => x.id === 'adguardhome' && x.installed && x.enabled);
    f.enabled = on; features = features;
    try {
      await setFeature(f, on);
      if (adguardOn) toast(tr('networkProtection.bothDnsToast', 'Adblock enabled while AdGuard Home is active: both filter DNS. Turn one off to avoid conflicts.'), 'warning');
      else toast((on ? 'Turned on: ' : 'Turned off: ') + f.label);
    }
    catch (e) { f.enabled = prev; features = features; toast((e instanceof Error && e.message) || tr('networkProtection.couldNotChangeSetting', 'Could not change setting'), 'error'); }
    finally { busy = false; }
  }

  async function reload(id: 'adblock' | 'banip') {
    busy = true;
    try { await refreshProtection(id); toast(tr('networkProtection.refreshingLists', 'Refreshing {id} lists…', { id })); }
    catch (e) { toast((e instanceof Error && e.message) || tr('networkProtection.couldNotRefreshLists', 'Could not refresh lists'), 'error'); }
    finally { busy = false; }
  }

  async function saveLists(): Promise<boolean> {
    busy = true;
    try { await saveAdblockLists(allow, block); listsOrig = JSON.stringify({ allow, block }); toast(tr('networkProtection.customAdblockDomainsSaved', 'Custom adblock domains saved')); return true; }
    catch (e) { toast(failText('Could not save custom lists', e), 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Adblock domain lists',
    isDirty: () => !$session.readOnly && hasAdblock && Boolean(listsOrig && JSON.stringify({ allow, block }) !== listsOrig),
    save: saveLists,
    discard: () => {
      if (listsOrig) {
        const s = JSON.parse(listsOrig);
        allow = s.allow;
        block = s.block;
      }
    }
  }));
</script>

<div class="page-head"><div><h1>{$pageMeta.title}</h1><p>{tr('networkProtection.networkWideAdBlockingMalicious', 'Network-wide ad blocking, malicious IP protection, and custom domain allow/block lists.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b u-grid u-gap-12"><div class="skel u-h-90"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b u-text-center u-p-40"><p class="u-c-crit-text u-m-0-0-14">{error}</p><button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else}
  {#if bothDnsBlockers}
    <Notice tone="warn" class="u-max-w-780 u-mb-16">
      <b>{tr('networkProtection.bothDnsTitle', 'Both Adblock and AdGuard Home are active.')}</b>
      {tr('networkProtection.bothDnsBody', 'Both filter DNS and can conflict or double-block lookups. Turn one off to avoid problems.')}
    </Notice>
  {/if}
  {#if hasAdblock || features.some((f) => f.id === 'adguardhome' && f.installed && f.enabled)}
    <Notice tone="info" class="u-max-w-780 u-mb-16">
      <b>{tr('networkProtection.dnsBypassTitle', 'Devices using another DNS server bypass blocking.')}</b>
      {tr('networkProtection.dnsBypassBody', 'Phones, browsers, or apps set to a custom or private DNS (such as DoH/DoT) skip router DNS filtering.')}
    </Notice>
  {/if}
  <div class="cardgrid u-mb-18">
    {#each features as f, ki (ki)}
      <div class="gcard" class:off={!f.enabled || !f.installed}>
        <div class="gc-top"><b>{f.label}</b>
          {#if f.link}
            {#if f.installed}
              <a class="btn sm" href={f.link} target="_blank" rel="noopener">{tr('common.open2', 'Open ›')}</a>
            {:else}
              <span class="statechip st-sched">{tr('common.notInstalled', 'Not installed')}</span>
            {/if}
          {:else if f.installed}
            <div class="u-flex u-items-center u-gap-8">
              <span class="statechip {f.enabled ? 'st-ok' : 'st-paused'}">{f.enabled ? tr('common.active', 'Active') : tr('common.off', 'Off')}</span>
              <label class="toggle"><input type="checkbox" aria-label={f.label} checked={f.enabled} onchange={(e) => toggle(f, e.currentTarget.checked)} disabled={busy || $session.readOnly} /><span class="track"></span><span class="knob"></span></label>
            </div>
          {:else}
            <span class="statechip st-sched">{tr('common.notInstalled', 'Not installed')}</span>
          {/if}
        </div>
        <div class="hint">{f.desc}</div>
        {#if !f.installed}
          <div class="gc-meta"><button class="btn sm" onclick={() => go('software')}>{tr('networkProtection.install', 'Install {pkg} ›', { pkg: f.pkg })}</button></div>
        {:else if (f.id === 'adblock' || f.id === 'banip') && f.enabled && !$session.readOnly}
          <div class="gc-meta"><button class="btn sm" onclick={() => reload(f.id as 'adblock' | 'banip')} disabled={busy}><Icon name="i-refresh" size={14} /> {tr('networkProtection.refreshLists', 'Refresh lists')}</button></div>
        {/if}
      </div>
    {/each}
  </div>

  {#if hasAdblock && !$session.readOnly}
    <div class="panel u-max-w-780">
      <div class="panel-h"><h2>{tr('networkProtection.customDomainAllowlistBlocklist', 'Custom Domain Allowlist & Blocklist')}</h2><span class="sub">{tr('networkProtection.adblock', 'adblock')}</span></div>
      <div class="panel-b">
        {#if listsUnread}
          <Notice>
            <b>{tr('networkProtection.listsUnread', 'Your lists could not be read from the router.')}</b>
            {tr('networkProtection.listsUnreadWhy', 'They are still there. They can be edited here once they are read.')}
            {#snippet action()}<button class="btn sm" type="button" onclick={load}>{tr('common.retry', 'Retry')}</button>{/snippet}
          </Notice>
        {:else}
        <div class="form-row u-items-flex-start"><div class="lbl">{tr('networkProtection.alwaysAllowDomains', 'Always allow domains')}<small>{tr('networkProtection.oneDomainPerLineFixes', 'One domain per line (fixes broken sites)')}</small></div>
          <div class="ctl u-flex-1"><textarea rows="3" bind:value={allow} placeholder="analytics.example.com"></textarea></div></div>
        <div class="form-row u-items-flex-start u-border-0"><div class="lbl">{tr('networkProtection.alwaysBlockDomains', 'Always block domains')}<small>{tr('networkProtection.oneDomainPerLine', 'One domain per line')}</small></div>
          <div class="ctl u-flex-1"><textarea rows="3" bind:value={block} placeholder="ads.example.com"></textarea></div></div>
        <div class="form-actions"><button class="btn primary" onclick={saveLists} disabled={busy}>{tr('networkProtection.saveDomainLists', 'Save domain lists')}</button></div>
        {/if}
      </div>
    </div>
  {/if}

  <LuciMap maxWidth="780px" rows={[
    { what: 'Adblock protection & custom domain allowlist / blocklist', luci: 'Services → Adblock', config: '/etc/config/adblock' },
    { what: 'banIP IP blocklists & feed refreshes', luci: 'Services → banIP', config: '/etc/config/banip' },
    { what: 'DNS-over-HTTPS (DoH)', luci: 'Services → HTTPS DNS Proxy', config: '/etc/config/https-dns-proxy' }
  ]} />
{/if}
