<script lang="ts">
  import { tr } from '../lib/i18n';
  import NotInstalled from '../components/NotInstalled.svelte';
  import NatNotice from '../components/NatNotice.svelte';
  import { natNotice } from '../lib/connectionCheck';
  import { getWan, type WanStatus } from '../lib/net';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import {
    loadDdns, setDdnsEnabled, addDdns, deleteDdns,
    DDNS_PROVIDERS, type DdnsState
  } from '../lib/ddns';
  import { toast } from '../lib/toast';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let data: DdnsState = $state({ installed: false, services: [], providers: DDNS_PROVIDERS });
  let wanStatus = $state<WanStatus | null>(null);
  const nat = $derived(wanStatus ? natNotice(wanStatus) : null);
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);

  let showAdd = $state(false);
  let nProvider = $state(DDNS_PROVIDERS[0]!.value);
  let nHost = $state('');
  let nUser = $state('');
  let nPass = $state('');

  async function load() {
    loading = true;
    try {
      const [d, w] = await Promise.all([loadDdns(), getWan().catch(() => null)]);
      data = d;
      wanStatus = w;
      if (data.providers.length && !data.providers.some((p) => p.value === nProvider)) {
        nProvider = data.providers[0]!.value;
      }
      error = '';
    }
    catch { error = tr('ddns.couldNotReadTheDdns', 'Could not read the DDNS configuration.'); }
    finally { loading = false; }
  }
  onMount(load);

  async function toggle(id: string, on: boolean) {
    busy = true;
    try {
      const warnings = await setDdnsEnabled(id, on);
      await load(); // show what the router now holds before saying it worked (C-13)
      if (!error) { toast(on ? 'DDNS enabled' : 'DDNS disabled'); warnings.forEach((w) => toast(w, 'error')); }
    }
    catch (e) { toast((e instanceof Error && e.message) || 'Could not change the DDNS entry', 'error'); await load(); }
    finally { busy = false; }
  }
  async function add(): Promise<boolean> {
    if (!nHost.trim()) { toast(tr('ddns.enterTheHostnameToKeep', 'Enter the hostname to keep updated')); return false; }
    busy = true;
    try {
      const warnings = await addDdns({ name: nHost, provider: nProvider, hostname: nHost.trim(), username: nUser.trim(), password: nPass });
      nHost = nUser = nPass = ''; showAdd = false;
      await load();
      if (error) return false;
      toast(tr('ddns.ddnsEntryAdded', 'DDNS entry added'));
      warnings.forEach((w) => toast(w, 'error'));
      return true;
    } catch (e) { toast((e instanceof Error && e.message) || 'Could not add the DDNS entry', 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Dynamic DNS hostname',
    isDirty: () => showAdd && Boolean(nHost.trim() || nUser.trim() || nPass),
    save: add,
    discard: () => { nHost = nUser = nPass = ''; showAdd = false; }
  }));
  async function remove(id: string) {
    busy = true;
    try {
      const warnings = await deleteDdns(id);
      await load();
      if (!error) { toast(tr('ddns.ddnsEntryRemoved', 'DDNS entry removed')); warnings.forEach((w) => toast(w, 'error')); }
    }
    catch (e) { toast((e instanceof Error && e.message) || 'Could not remove the entry', 'error'); }
    finally { busy = false; }
  }
  const providerLabel = (v: string) => data.providers.find((p) => p.value === v)?.label || DDNS_PROVIDERS.find((p) => p.value === v)?.label || v;
  const statusChip = (s: DdnsState['services'][number]): { cls: string; text: string } => {
    if (!s.enabled || s.state === 'paused') return { cls: 'st-sched', text: tr('common.paused', 'Paused') };
    if (s.state === 'ok') return { cls: 'st-ok', text: tr('ddns.statusUpdated', 'Updated') };
    if (s.state === 'auth_error') return { cls: 'st-crit', text: tr('ddns.statusAuthRefused', 'Auth refused') };
    if (s.state === 'network_error') return { cls: 'st-warn', text: tr('ddns.statusUnreachable', 'Cannot reach') };
    if (s.state === 'error') return { cls: 'st-crit', text: tr('common.error', 'Error') };
    return { cls: 'st-ok', text: tr('common.active', 'Active') };
  };
  const statusMeta = (s: DdnsState['services'][number]): string => {
    const parts: string[] = [];
    if (s.statusError) parts.push(s.statusError);
    if (s.lastIp) parts.push(tr('ddns.lastIp', 'IP {ip}', { ip: s.lastIp }));
    if (s.lastUpdate) {
      const n = Number(s.lastUpdate);
      parts.push(Number.isFinite(n) && n > 1_000_000_000 ? new Date(n * 1000).toLocaleString() : s.lastUpdate);
    }
    return parts.join(' · ');
  };
</script>

<div class="page-head"><div><h1>{$pageMeta.title}</h1><p>{tr('ddns.reachYourRouterByName', 'Reach your router by name even when your internet provider changes its IP address.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b u-c-muted u-text-center u-p-44">{tr('common.readingConfiguration', 'Reading configuration…')}</div></div>
{:else if error}
  <div class="panel"><div class="panel-b u-text-center u-p-40"><p class="u-c-crit-text u-m-0-0-14">{error}</p><button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else}
  {#if nat}
    <NatNotice {nat} class="u-max-w-720 u-mb-16" />
  {/if}
  {#if !data.installed}
    <NotInstalled feature={tr('ddns.dynamicDns', 'Dynamic DNS')} pkg="ddns-scripts" then={tr('ddns.thenComeBackHereTo', 'then come back here to add a hostname.')} />
  {:else}
  <div class="panel u-max-w-720 u-mb-16">
    <div class="panel-h"><h2>{tr('ddns.hostnames', 'Hostnames')}</h2><span class="sub">{tr('ddns.configured', '{count} configured', { count: data.services.length })}</span></div>
    <div class="panel-b">
      {#each data.services as s (s.id)}
        {@const chip = statusChip(s)}
        {@const meta = statusMeta(s)}
        <div class="devrow2 u-cursor-default">
          <span class="ic"><Icon name="i-dns" size={18} /></span>
          <span class="dn">
            <b>{s.hostname || s.name}</b>
            <small>{providerLabel(s.provider)}{s.username ? ' · ' + s.username : ''}{meta ? ' · ' + meta : ''}</small>
          </span>
          <span class="statechip {chip.cls}">{chip.text}</span>
          <label class="toggle"><input type="checkbox" aria-label={tr('ddns.useName', 'Keep {name} up to date', { name: s.hostname || s.name })} checked={s.enabled} onchange={(e) => toggle(s.id, e.currentTarget.checked)} disabled={busy} /><span class="track"></span><span class="knob"></span></label>
          <button class="btn sm" onclick={() => remove(s.id)} disabled={busy}><Icon name="i-trash" size={14} /> {tr('common.remove', 'Remove')}</button>
        </div>
      {/each}
      {#if !data.services.length}
        <p class="hint u-m-0-0-4">{tr('ddns.noHostnamesYetAddOne', 'No hostnames yet. Add one below.')}</p>
      {/if}
    </div>
  </div>

  {#if showAdd}
    <div class="panel u-max-w-720"><div class="panel-h"><h2>{tr('ddns.addAHostname2', 'Add a hostname')}</h2></div><div class="panel-b">
      <div class="form-row"><div class="lbl">{tr('ddns.provider', 'Provider')}<Help text={tr('ddns.theDdnsServiceYouHave', 'The DDNS service you have an account with. Create the free account on their site first.')} /></div>
        <div class="ctl"><select bind:value={nProvider}>{#each data.providers as p, ki (ki)}<option value={p.value}>{p.label}</option>{/each}</select></div></div>
      <div class="form-row"><div class="lbl">{tr('common.hostname', 'Hostname')}<Help text={tr('ddns.theFullNameYouLl', 'The full name you\'ll use to reach your network, e.g. myhome.duckdns.org.')} /></div>
        <div class="ctl"><input type="text" bind:value={nHost} placeholder="myhome.duckdns.org" spellcheck="false" class="u-w-min-280-100p u-min-w-0" onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} /></div></div>
      <div class="form-row"><div class="lbl">{tr('common.username', 'Username')}<Help text={tr('ddns.forMostProvidersThisIs', 'For most providers this is your account name; some (like DuckDNS) leave it blank and use only a token.')} /></div>
        <div class="ctl"><input type="text" bind:value={nUser} spellcheck="false" class="u-w-min-260-100p u-min-w-0" onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} /></div></div>
      <div class="form-row"><div class="lbl">{tr('ddns.passwordToken', 'Password / token')}<Help text={tr('ddns.theAccountPasswordOrApi', 'The account password or API token from the provider. It\'s stored on the router only.')} /></div>
        <div class="ctl"><PasswordInput bind:value={nPass} style="width:min(260px,100%);min-width:0" onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(); } }} /></div></div>
      <div class="form-actions"><button class="btn" onclick={() => (showAdd = false)}>{tr('common.cancel', 'Cancel')}</button><button class="btn primary" onclick={add} disabled={busy}>{busy ? tr('ddns.adding', 'Adding…') : tr('ddns.addHostname', 'Add hostname')}</button></div>
    </div></div>
  {:else}
    <div class="u-max-w-720 u-w-100p u-m-0-auto u-flex u-justify-center">
      <button class="btn primary" onclick={() => (showAdd = true)}>{tr('ddns.addAHostname', '+ Add a hostname')}</button>
    </div>
  {/if}

  <details class="adv u-max-w-720 u-mt-16"><summary>{tr('common.advancedDetails', 'Advanced details')}</summary><div class="advb">{tr('ddns.eachHostnameIsA', 'Each hostname is a')} <span class="mono">{tr('ddns.configService', 'config service')}</span> {tr('common.in', 'in')} <span class="mono">/etc/config/ddns</span> {tr('ddns.ddnsScriptsCheckingTheInternet', '(ddns-scripts), checking the internet connection\'s address every 10 minutes over HTTPS and updating the provider when it changes.')}</div></details>
  <LuciMap maxWidth="720px" rows={[
    { what: 'Add, enable/disable, or delete DDNS hostnames & provider credentials', luci: 'Services → Dynamic DNS', config: '/etc/config/ddns' }
  ]} />
  {/if}
{/if}
