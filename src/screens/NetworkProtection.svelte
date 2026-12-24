<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import {
    loadProtection, setFeature, refreshProtection, loadAdblockLists, saveAdblockLists, type Feature
  } from '../lib/protection';
  import { toast } from '../lib/toast';
  import { go, session } from '../lib/stores';
  import { registerUnsavedGuard } from '../lib/unsaved';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';

  let features: Feature[] = [];
  let allow = '';
  let block = '';
  let listsOrig = '';
  let loading = true;
  let error = '';
  let busy = false;

  async function load() {
    loading = true;
    try {
      features = await loadProtection();
      if (features.find((f) => f.id === 'adblock' && f.installed)) {
        const lists = await loadAdblockLists();
        allow = lists.allow;
        block = lists.block;
        listsOrig = JSON.stringify({ allow, block });
      }
      error = '';
    } catch { error = tr('networkProtection.couldNotReadTheConfiguration', 'Could not read the configuration.'); }
    finally { loading = false; }
  }
  onMount(load);

  $: hasAdblock = features.some((f) => f.id === 'adblock' && f.installed);

  async function toggle(f: Feature, on: boolean) {
    if (!f.installed) return;
    busy = true;
    const prev = f.enabled;
    f.enabled = on; features = features;
    try { await setFeature(f, on); toast((on ? 'Turned on: ' : 'Turned off: ') + f.label); }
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
    catch { toast(tr('networkProtection.couldNotSaveCustomLists', 'Could not save custom lists'), 'error'); return false; }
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

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>{tr('networkProtection.networkWideAdBlockingMalicious', 'Network-wide ad blocking, malicious IP protection, and custom domain allow/block lists.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="display:grid;gap:12px"><div class="skel" style="height:90px"></div></div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit-text);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else}
  <div class="cardgrid" style="margin-bottom:18px">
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
            <div style="display:flex;align-items:center;gap:8px">
              <span class="statechip {f.enabled ? 'st-ok' : 'st-paused'}">{f.enabled ? tr('common.active', 'Active') : tr('common.off', 'Off')}</span>
              <label class="toggle"><input type="checkbox" aria-label={f.label} checked={f.enabled} on:change={(e) => toggle(f, e.currentTarget.checked)} disabled={busy || $session.readOnly} /><span class="track"></span><span class="knob"></span></label>
            </div>
          {:else}
            <span class="statechip st-sched">{tr('common.notInstalled', 'Not installed')}</span>
          {/if}
        </div>
        <div class="hint">{f.desc}</div>
        {#if !f.installed}
          <div class="gc-meta"><button class="btn sm" on:click={() => go('software')}>{tr('networkProtection.install', 'Install {pkg} ›', { pkg: f.pkg })}</button></div>
        {:else if (f.id === 'adblock' || f.id === 'banip') && f.enabled && !$session.readOnly}
          <div class="gc-meta"><button class="btn sm" on:click={() => reload(f.id as 'adblock' | 'banip')} disabled={busy}><Icon name="i-refresh" size={14} /> {tr('networkProtection.refreshLists', 'Refresh lists')}</button></div>
        {/if}
      </div>
    {/each}
  </div>

  {#if hasAdblock && !$session.readOnly}
    <div class="panel" style="max-width:780px">
      <div class="panel-h"><h2>{tr('networkProtection.customDomainAllowlistBlocklist', 'Custom Domain Allowlist & Blocklist')}</h2><span class="sub">{tr('networkProtection.adblock', 'adblock')}</span></div>
      <div class="panel-b">
        <div class="form-row" style="align-items:flex-start"><div class="lbl">{tr('networkProtection.alwaysAllowDomains', 'Always allow domains')}<small>{tr('networkProtection.oneDomainPerLineFixes', 'One domain per line (fixes broken sites)')}</small></div>
          <div class="ctl" style="flex:1"><textarea rows="3" bind:value={allow} placeholder="analytics.example.com"></textarea></div></div>
        <div class="form-row" style="align-items:flex-start;border:0"><div class="lbl">{tr('networkProtection.alwaysBlockDomains', 'Always block domains')}<small>{tr('networkProtection.oneDomainPerLine', 'One domain per line')}</small></div>
          <div class="ctl" style="flex:1"><textarea rows="3" bind:value={block} placeholder="ads.example.com"></textarea></div></div>
        <div class="form-actions"><button class="btn primary" on:click={saveLists} disabled={busy}>{tr('networkProtection.saveDomainLists', 'Save domain lists')}</button></div>
      </div>
    </div>
  {/if}

  <LuciMap maxWidth="780px" rows={[
    { what: 'Adblock protection & custom domain allowlist / blocklist', luci: 'Services → Adblock', config: '/etc/config/adblock' },
    { what: 'banIP IP blocklists & feed refreshes', luci: 'Services → banIP', config: '/etc/config/banip' },
    { what: 'DNS-over-HTTPS (DoH)', luci: 'Services → HTTPS DNS Proxy', config: '/etc/config/https-dns-proxy' }
  ]} />
{/if}
