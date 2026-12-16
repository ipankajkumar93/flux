<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadIpv6, saveIpv6, type Ipv6Cfg } from '../lib/ipv6';
  import { isIpv6 } from '../lib/validate';
  import { toast } from '../lib/toast';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let cfg: Ipv6Cfg | null = null;
  let orig = '';
  let loading = true;
  let error = '';
  let busy = false;
  let newDns = '';
  let dnsErr = '';

  async function load() {
    loading = true;
    try { cfg = await loadIpv6(); orig = JSON.stringify(cfg); error = ''; }
    catch { error = 'Could not read the IPv6 configuration.'; }
    finally { loading = false; }
  }
  onMount(load);
  $: dirty = cfg ? JSON.stringify(cfg) !== orig : false;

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
      toast('IPv6 settings applied');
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

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>The newer internet addressing, alongside IPv4.</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">Reading configuration…</div></div>
{:else if error || !cfg}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>Retry</button></div></div>
{:else}
  <div class="panel" style="max-width:720px">
    <div class="panel-h">
      <h2>IPv6 Addressing &amp; DNS</h2>
      <span class="statechip {cfg.lanMode === 'disabled' && !cfg.wanEnabled ? 'st-sched' : 'st-ok'}">
        {cfg.lanMode === 'disabled' ? 'LAN Off' : cfg.lanMode === 'relay' ? 'Relay' : cfg.lanMode === 'custom' ? 'Custom' : 'Server Active'}
      </span>
    </div>
    <div class="panel-b">
      {#if cfg.hasWan6}
        <div class="form-row"><div class="lbl">IPv6 on the internet connection<Help text="Turn off only if your ISP has no IPv6 or it causes trouble." /></div><div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={cfg.wanEnabled} /><span class="track"></span><span class="knob"></span></label></div></div>
      {:else}
        <p class="hint" style="margin:0 0 14px">No IPv6 WAN interface (<span class="mono">wan6</span>) is configured, so there's nothing to enable on the internet side here.</p>
      {/if}
      <div class="form-row"><div class="lbl">Hand out IPv6 to devices<Help text="Server: the router advertises IPv6 and runs DHCPv6. Relay: pass the ISP's IPv6 straight through. Off: no IPv6 on the LAN." /></div>
        <div class="ctl"><select bind:value={cfg.lanMode}><option value="server">Server (recommended)</option><option value="relay">Relay</option><option value="disabled">Off</option>{#if cfg.lanMode === 'custom'}<option value="custom">Custom (router advertisements and DHCPv6 differ; unchanged)</option>{/if}</select></div></div>

      {#if cfg.lanMode === 'server'}
        <div class="form-row" style="align-items:flex-start">
          <div class="lbl">IPv6 DNS servers<Help text="IPv6 DNS addresses the router announces to devices (via Router Advertisements and DHCPv6). Leave empty to announce the router itself as the DNS server." /></div>
          <div class="ctl" style="flex-direction:column;align-items:stretch;gap:8px;width:100%;max-width:380px">
            {#each cfg.dns as addr, i (i)}
              <div class="devrow2" style="padding:8px 10px">
                <span class="mono" style="flex:1;overflow:hidden;text-overflow:ellipsis;font-size:13px">{addr}</span>
                <button class="btn sm ghost" type="button" on:click={() => removeDns(i)} aria-label={`Remove ${addr}`}>Remove</button>
              </div>
            {/each}
            {#if !cfg.dns.length}
              <p class="hint" style="margin:0">None set — the router announces itself as the IPv6 DNS server.</p>
            {/if}
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <input type="text" class="mono" placeholder="2606:4700:4700::1111" bind:value={newDns}
                     on:input={() => (dnsErr = '')}
                     on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addDns(); } }}
                     style="flex:1;min-width:160px" />
              <button class="btn sm" type="button" on:click={addDns}>Add</button>
            </div>
            {#if dnsErr}<p class="hint" style="margin:0;color:var(--crit)">{dnsErr}</p>{/if}
          </div>
        </div>
      {/if}

      <div class="form-actions"><button class="btn primary" on:click={apply} disabled={!dirty || busy}>{busy ? 'Applying…' : 'Apply'}</button></div>
    </div>
  </div>

  <LuciMap maxWidth="720px" rows={[
    { what: 'WAN IPv6 interface (Automatic / Disabled)', luci: 'Network → Interfaces → wan6 → Edit', config: '/etc/config/network' },
    { what: 'LAN IPv6 RA / DHCPv6 mode & announced IPv6 DNS servers', luci: 'Network → Interfaces → lan → Edit → DHCP Server → IPv6 Settings', config: '/etc/config/dhcp' }
  ]} />
{/if}
