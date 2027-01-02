<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Notice from '../components/Notice.svelte';
  import { loadIpv6, loadIpv6Status, saveIpv6, type Ipv6Cfg, type Ipv6WanStatus } from '../lib/ipv6';
  import { isIpv6 } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { registerUnsavedGuard } from '../lib/unsaved';
  import Icon from '../components/Icon.svelte';

  let cfg = $state<Ipv6Cfg | null>(null);
  let status = $state<Ipv6WanStatus>({ delegatedPrefixes: [], hasGlobalAddress: false, missingPrefix: false });
  let orig = $state('');
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  let newDns = $state('');
  let dnsErr = $state('');

  async function load() {
    loading = true;
    try {
      const [nextCfg, nextStatus] = await Promise.all([
        loadIpv6(),
        loadIpv6Status().catch(() => ({ delegatedPrefixes: [], hasGlobalAddress: false, missingPrefix: false }))
      ]);
      cfg = nextCfg;
      status = nextStatus;
      orig = JSON.stringify(cfg);
      error = '';
    }
    catch { error = tr('ipv6.couldNotReadTheIpv6', 'Could not read the IPv6 configuration.'); }
    finally { loading = false; }
  }
  onMount(load);
  let dirty = $derived(cfg ? JSON.stringify(cfg) !== orig : false);

  function addDns() {
    if (!cfg) return;
    const v = newDns.trim();
    if (!isIpv6(v)) { dnsErr = 'Enter a valid IPv6 address (e.g. 2606:4700:4700::1111).'; return; }
    if (cfg.dns.includes(v)) { dnsErr = 'That address is already in the list.'; return; }
    cfg.dns = [...cfg.dns, v];
    newDns = '';
    dnsErr = '';
  }
  function removeDns(i: number) {
    if (!cfg) return;
    cfg.dns = cfg.dns.filter((_, idx) => idx !== i);
  }

  async function apply(): Promise<boolean> {
    if (!cfg) return false; busy = true;
    try {
      await saveIpv6(cfg);
      await load(); // show what the router now holds before saying it worked (C-13)
      if (error) return false;
      toast(tr('ipv6.ipv6SettingsApplied', 'IPv6 settings applied'));
      return true;
    }
    catch (e) { toast((e instanceof Error && e.message) || 'Could not apply changes', 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'IPv6 settings',
    isDirty: () => dirty,
    save: apply,
    discard: () => { if (orig) cfg = JSON.parse(orig); newDns = ''; dnsErr = ''; }
  }));
</script>

<div class="page-head"><div><h1>{$pageMeta.title}</h1><p>{tr('ipv6.theNewerInternetAddressingAlongside', 'The newer internet addressing, alongside IPv4.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b u-c-muted u-text-center u-p-44">{tr('common.readingConfiguration', 'Reading configuration…')}</div></div>
{:else if error || !cfg}
  <div class="panel"><div class="panel-b u-text-center u-p-40"><p class="u-c-crit-text u-m-0-0-14">{error}</p><button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else}
  <div class="panel u-max-w-720">
    <div class="panel-h">
      <h2>{tr('ipv6.ipv6AddressingDns', 'IPv6 Addressing & DNS')}</h2>
      <span class="statechip {cfg.lanMode === 'disabled' && !cfg.wanEnabled ? 'st-sched' : 'st-ok'}">
        {cfg.lanMode === 'disabled' ? tr('ipv6.lanOff', 'LAN Off') : cfg.lanMode === 'relay' ? tr('ipv6.relay', 'Relay') : cfg.lanMode === 'custom' ? tr('ipv6.custom', 'Custom') : tr('ipv6.serverActive', 'Server Active')}
      </span>
    </div>
    <div class="panel-b">
      {#if cfg.hasWan6}
        <div class="form-row"><div class="lbl">{tr('ipv6.ipv6OnTheInternetConnection', 'IPv6 on the internet connection')}<Help text={tr('ipv6.turnOffOnlyIfYour', 'Turn off only if your ISP has no IPv6 or it causes trouble.')} /></div><div class="ctl"><label class="toggle"><input type="checkbox" aria-label={tr('ipv6.ipv6OnTheInternetConnection', 'IPv6 on the internet connection')} bind:checked={cfg.wanEnabled} /><span class="track"></span><span class="knob"></span></label></div></div>
        {#if status.delegatedPrefixes.length}
          <div class="form-row"><div class="lbl">{tr('ipv6.delegatedPrefix', 'Delegated prefix')}<Help text={tr('ipv6.delegatedPrefixHelp', 'The IPv6 range your provider gave this router to share with your networks.')} /></div><div class="ctl"><span class="mono">{status.delegatedPrefixes.join(', ')}</span></div></div>
        {/if}
        {#if status.missingPrefix && cfg.lanMode !== 'relay'}
          <Notice tone="info">
            <b>{tr('ipv6.noPrefixTitle', 'Your provider gives no IPv6 prefix.')}</b>
            {tr('ipv6.noPrefixBody', 'Your internet connection has an IPv6 address, but no prefix for devices on your network. Choose Relay below if your provider supports passing addresses through.')}
          </Notice>
        {/if}
      {:else}
        <p class="hint u-m-0-0-14">{tr('ipv6.noIpv6WanInterface', 'No IPv6 WAN interface (')}<span class="mono">{tr('ipv6.wan6', 'wan6')}</span>{tr('ipv6.isConfiguredSoThereS', ') is configured, so there\'s nothing to enable on the internet side here.')}</p>
      {/if}
      <div class="form-row"><div class="lbl">{tr('ipv6.handOutIpv6ToDevices', 'Hand out IPv6 to devices')}<Help text={tr('ipv6.serverTheRouterAdvertisesIpv6', 'Server: the router advertises IPv6 and runs DHCPv6. Relay: pass the ISP\'s IPv6 straight through. Off: no IPv6 on the LAN.')} /></div>
        <div class="ctl"><select aria-label={tr('ipv6.handOutIpv6ToDevices', 'Hand out IPv6 to devices')} bind:value={cfg.lanMode}><option value="server">{tr('ipv6.serverRecommended', 'Server (recommended)')}</option><option value="relay">{tr('ipv6.relay', 'Relay')}</option><option value="disabled">{tr('common.off', 'Off')}</option>{#if cfg.lanMode === 'custom'}<option value="custom">{tr('ipv6.customRouterAdvertisementsAndDhcpv6', 'Custom (router advertisements and DHCPv6 differ; unchanged)')}</option>{/if}</select></div></div>

      {#if cfg.lanMode === 'server'}
        <div class="form-row u-items-flex-start">
          <div class="lbl">{tr('ipv6.ipv6DnsServers', 'IPv6 DNS servers')}<Help text={tr('ipv6.ipv6DnsAddressesTheRouter', 'IPv6 DNS addresses the router announces to devices (via Router Advertisements and DHCPv6). Leave empty to announce the router itself as the DNS server.')} /></div>
          <div class="ctl u-flex-column u-items-stretch u-gap-8 u-w-100p u-max-w-380">
            {#each cfg.dns as addr, i (i)}
              <div class="devrow2 u-p-8-10">
                <span class="mono u-flex-1 u-overflow-hidden u-tov-ellipsis u-fs-13">{addr}</span>
                <button class="btn sm ghost" type="button" onclick={() => removeDns(i)} aria-label={`Remove ${addr}`}><Icon name="i-trash" size={14} /> {tr('common.remove', 'Remove')}</button>
              </div>
            {/each}
            {#if !cfg.dns.length}
              <p class="hint u-m-0">{tr('ipv6.noneSetTheRouterAnnounces', 'None set — the router announces itself as the IPv6 DNS server.')}</p>
            {/if}
            <div class="u-flex u-items-center u-gap-8 u-flex-wrap">
              <input type="text" class="mono u-flex-1 u-min-w-160" aria-label={tr('ipv6.ipv6DnsServers', 'IPv6 DNS servers')} placeholder="2606:4700:4700::1111" bind:value={newDns}
                     oninput={() => (dnsErr = '')}
                     onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addDns(); } }} />
              <button class="btn sm" type="button" onclick={addDns}>{tr('common.add', 'Add')}</button>
            </div>
            {#if dnsErr}<p class="hint u-m-0 u-c-crit-text">{dnsErr}</p>{/if}
          </div>
        </div>
      {/if}

      <div class="form-actions"><button class="btn primary" onclick={apply} disabled={!dirty || busy}>{busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}</button></div>
    </div>
  </div>

  <LuciMap maxWidth="720px" rows={[
    { what: 'WAN IPv6 interface (Automatic / Disabled)', luci: 'Network → Interfaces → wan6 → Edit', config: '/etc/config/network' },
    { what: 'LAN IPv6 RA / DHCPv6 mode & announced IPv6 DNS servers', luci: 'Network → Interfaces → lan → Edit → DHCP Server → IPv6 Settings', config: '/etc/config/dhcp' }
  ]} />
{/if}
