<script lang="ts">
  import { pageMeta } from '../lib/stores';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { scan, joinNetwork, waitForUplink, type ScanResult } from '../lib/repeater';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { t } from '../lib/i18n';

  type Step = 'scan' | 'pass' | 'done';
  let step: Step = 'scan';
  let results: ScanResult[] = [];
  let scanning = false;
  let busy = false;
  let scanned = false;
  let chosen: ScanResult | null = null;
  let password = '';
  let scanError = '';

  async function doScan() {
    scanning = true; scanError = '';
    try { results = await scan(); scanned = true; }
    catch { scanError = 'Could not scan. Your radio may not support scanning while hosting Wi-Fi.'; }
    finally { scanning = false; }
  }
  let hiddenName = '';
  function pick(n: ScanResult) {
    if (n.unsupported) { toast(n.unsupported, 'error'); return; }
    chosen = n; password = ''; hiddenName = '';
    if (n.locked || n.hidden) step = 'pass'; else join();
  }
  async function join() {
    if (!chosen || busy) return;
    busy = true;
    try {
      // A hidden network does not announce its name: the person types it.
      const target = chosen.hidden ? { ...chosen, ssid: hiddenName.trim() } : chosen;
      const { warning } = await joinNetwork(target, password);
      chosen = target;
      // Did the uplink really come up? A wrong password leaves it down (C-26).
      const up = await waitForUplink();
      const warnings = [
        ...(warning ? [warning] : []),
        ...(up ? [] : [t('extend.notConnected', {}, 'The router has not got an address from that network yet. The password may be wrong. Choose Revert to restore the previous settings.')])
      ];
      // Joining can move or drop this router's own Wi-Fi; keep it only if the
      // person can still reach this page, otherwise the router reverts.
      startRollbackConfirm('Wi-Fi uplink to ' + target.ssid, {
        warnings,
        onKeep: () => {
          void waitForUplink(up ? 8_000 : 20_000).then((ok) => {
            if (ok) step = 'done';
            else toast(t('extend.keptNotConnected', {}, 'Kept, but the router is not connected to that network. Check the password and try again.'), 'error');
          });
        },
        onRevert: () => { step = 'scan'; toast('Previous Wi-Fi settings restored'); }
      });
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Could not join the network', 'error');
    }
    finally { busy = false; }
  }
  function bars(n: number) { return [1, 2, 3, 4].map((i) => i <= n); }
</script>

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>Connect this router to a Wi-Fi network you already have, to extend its reach.</p></div></div>

<div class="panel" style="max-width:660px"><div class="panel-b">
  {#if step === 'scan'}
    <div class="ext-head" style="display:flex;align-items:center;gap:13px;flex-wrap:wrap;margin-bottom:16px">
      <div class="devicon"><Icon name="i-ext" size={22} /></div>
      <div style="flex:1 1 180px;min-width:0"><b style="font-size:15px">Choose a network to extend</b><div class="hint">Scan for nearby Wi-Fi the router can see.</div></div>
      <button class="btn" style="margin-left:auto" on:click={doScan} disabled={scanning}>{scanning ? 'Scanning…' : scanned ? 'Rescan' : 'Scan'}</button>
    </div>
    {#if scanError}<p class="hint" style="color:var(--crit)">{scanError}</p>{/if}
    {#each results as n}
      <button class="devrow2 devlist-row" style="width:100%;text-align:left;cursor:pointer" on:click={() => pick(n)}>
        <span class="sig" style="color:var(--accent)">{#each bars(n.signal) as on, i}<i class:on style="height:{(i + 1) * 3 + 2}px"></i>{/each}</span>
        <span class="dn" style="margin-left:8px"><b>{n.ssid || t('extend.hiddenNetwork', {}, '(hidden network)')}</b><small>{n.bandLabel}{n.unsupported ? ' · ' + t('extend.unsupported', {}, 'not supported') : ''}</small></span>
        {#if n.locked}<Icon name="i-vpn" size={15} />{:else}<span class="hint">open</span>{/if}
      </button>
    {/each}
    {#if scanned && !results.length && !scanError}<p class="hint">No networks found.</p>{/if}
  {:else if step === 'pass'}
    <div class="ext-head" style="display:flex;align-items:center;gap:13px;margin-bottom:16px">
      <div class="devicon"><Icon name="i-wifi" size={22} /></div>
      <div><b style="font-size:15px">Connect to {chosen?.hidden ? t('extend.hiddenNetwork', {}, '(hidden network)') : chosen?.ssid}</b><div class="hint">{chosen?.locked ? 'Enter the password for this network.' : t('extend.hiddenName', {}, 'Enter the name of this network.')}</div></div>
    </div>
    {#if chosen?.hidden}
      <div class="ctl"><input class="input" type="text" bind:value={hiddenName} placeholder={t('extend.hiddenNamePh', {}, 'Network name (SSID)')} maxlength="32" style="width:min(320px,100%);min-width:0;margin-bottom:10px" /></div>
    {/if}
    {#if chosen?.locked}
    <div class="ctl"><PasswordInput bind:value={password} autofocus={true} placeholder="Wi-Fi password" style="width:min(320px,100%);min-width:0" onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void join(); } }} /></div>
    {/if}
    <div class="form-actions"><button class="btn" on:click={() => (step = 'scan')}>Back</button><button class="btn primary" on:click={join} disabled={busy}>Connect</button></div>
  {:else}
    <div style="text-align:center;padding:10px 0">
      <div class="big-ic" style="margin:0 auto 12px"><Icon name="i-check" size={30} /></div>
      <h3 style="margin:0 0 4px;font-size:18px">Connected to {chosen?.ssid}</h3>
      <p class="hint">This router now gets its internet from that network.</p>
      <p class="hint" style="max-width:420px;margin:8px auto 0">Everything connected to <b>this</b> router, by Wi-Fi or cable, goes online through it. Devices here are on their own network behind this router, so they won't see devices on the other one.</p>
      <div style="margin-top:16px"><button class="btn" on:click={() => { step = 'scan'; }}>Extend another network</button></div>
    </div>
  {/if}
</div></div>

<details class="adv" style="max-width:660px"><summary>Advanced details</summary><div class="advb">This adds a client (<span class="mono">mode 'sta'</span>) Wi-Fi interface on the radio that heard the network, attached to a <span class="mono">wwan</span> network (DHCP) that is added to the <span class="mono">wan</span> firewall zone, so the LAN reaches it through NAT. Applied with a rollback timer: if you can't confirm, the previous settings come back. A same-subnet bridge (<span class="mono">relayd</span>) is not set up here.</div></details>

<LuciMap maxWidth="660px" rows={[
  { what: 'Wireless uplink client (STA) interface', luci: 'Network → Wireless → [Radio] → [Client SSID] → Edit', config: '/etc/config/wireless' },
  { what: 'WWAN DHCP uplink interface & WAN firewall zone assignment', luci: 'Network → Interfaces → wwan & Network → Firewall → General Settings (Zones: wan)', config: '/etc/config/network · /etc/config/firewall' }
]} />

<style>.big-ic{width:70px;height:70px;border-radius:50%;background:rgba(23,178,106,.14);display:grid;place-items:center}</style>
