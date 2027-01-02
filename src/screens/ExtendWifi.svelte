<script lang="ts">
  import { onMount } from 'svelte';
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import Icon from '../components/Icon.svelte';
  import Notice from '../components/Notice.svelte';
  import PasswordInput from '../components/PasswordInput.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { checkJoin, loadCurrentUplink, scan, joinNetwork, waitForUplink, type CurrentUplink, type ScanResult } from '../lib/repeater';
  import { toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { t } from '../lib/i18n';

  type Step = 'scan' | 'pass' | 'done';
  let step: Step = $state('scan');
  let results = $state<ScanResult[]>([]);
  let scanning = $state(false);
  let busy = $state(false);
  let scanned = $state(false);
  let chosen = $state<ScanResult | null>(null);
  let password = $state('');
  let scanError = $state('');
  let current = $state<CurrentUplink | null>(null);

  onMount(() => {
    void loadCurrentUplink().then((u) => (current = u), () => {});
  });

  async function doScan() {
    scanning = true; scanError = '';
    try { results = await scan(); scanned = true; }
    catch { scanError = 'Could not scan. Your radio may not support scanning while hosting Wi-Fi.'; }
    finally { scanning = false; }
  }
  let hiddenName = $state('');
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
      const before = await loadCurrentUplink().catch(() => null);
      const { warning } = await joinNetwork(target, password);
      chosen = target;
      // Did the uplink really come up? A wrong password leaves it down (C-26, EXT-02).
      const { up, warnings } = await checkJoin(warning, undefined, before?.uptime);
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
        onRevert: () => { step = 'scan'; toast(tr('extendWifi.previousWiFiSettingsRestored', 'Previous Wi-Fi settings restored')); }
      });
    } catch (e) {
      toast((e instanceof Error && e.message) || 'Could not join the network', 'error');
    }
    finally { busy = false; }
  }
  function bars(n: number) { return [1, 2, 3, 4].map((i) => i <= n); }
</script>

<div class="page-head"><div><h1>{$pageMeta.title}</h1><p>{tr('extendWifi.connectThisRouterToA', 'Connect this router to a Wi-Fi network you already have, to extend its reach.')}</p></div></div>

<div class="panel u-max-w-660"><div class="panel-b">
  {#if step === 'scan'}
    {#if current}
      <Notice tone={current.up ? 'good' : 'warn'} class="u-mb-14">
        <b>{current.up ? tr('extendWifi.currentlyConnected', 'Currently connected to {ssid}.', { ssid: current.ssid }) : tr('extendWifi.configuredNotConnected', 'Configured for {ssid}, not connected.', { ssid: current.ssid })}</b>
        {current.ip ? tr('extendWifi.currentIp', 'Address: {ip}.', { ip: current.ip }) : ''}
      </Notice>
    {/if}
    <div class="ext-head u-flex u-items-center u-gap-13 u-flex-wrap u-mb-16">
      <div class="devicon"><Icon name="i-ext" size={22} /></div>
      <div class="u-flex-1-1-180 u-min-w-0"><b class="u-fs-15">{tr('extendWifi.chooseANetworkToExtend', 'Choose a network to extend')}</b><div class="hint">{tr('extendWifi.scanForNearbyWiFi', 'Scan for nearby Wi-Fi the router can see.')}</div></div>
      <button class="btn u-ml-auto" onclick={doScan} disabled={scanning}><Icon name="i-refresh" size={14} /> {scanning ? tr('common.scanning', 'Scanning…') : scanned ? tr('common.rescan', 'Rescan') : tr('extendWifi.scan', 'Scan')}</button>
    </div>
    {#if scanError}<p class="hint u-c-crit-text">{scanError}</p>{/if}
    {#each results as n, ki (ki)}
      <button class="devrow2 devlist-row u-w-100p u-text-left u-cursor-pointer" onclick={() => pick(n)}>
        <span class="sig u-c-accent">{#each bars(n.signal) as on, i (i)}<i class:on style="height:{(i + 1) * 3 + 2}px"></i>{/each}</span>
        <span class="dn u-ml-8"><b>{n.ssid || t('extend.hiddenNetwork', {}, '(hidden network)')}</b><small>{n.bandLabel}{n.unsupported ? ' · ' + t('extend.unsupported', {}, 'not supported') : ''}</small></span>
        {#if n.locked}<Icon name="i-lock" size={15} />{:else}<span class="hint">{tr('common.open', 'open')}</span>{/if}
      </button>
    {/each}
    {#if scanned && !results.length && !scanError}<p class="hint">{tr('extendWifi.noNetworksFound', 'No networks found.')}</p>{/if}
  {:else if step === 'pass'}
    <div class="ext-head u-flex u-items-center u-gap-13 u-mb-16">
      <div class="devicon"><Icon name="i-wifi" size={22} /></div>
      <div><b class="u-fs-15">{tr('extendWifi.connectTo', 'Connect to {ssid}', { ssid: chosen?.hidden ? t('extend.hiddenNetwork', {}, '(hidden network)') : chosen?.ssid })}</b><div class="hint">{chosen?.locked ? tr('extendWifi.enterThePasswordForThis', 'Enter the password for this network.') : t('extend.hiddenName', {}, 'Enter the name of this network.')}</div></div>
    </div>
    {#if chosen?.hidden}
      <div class="ctl"><input class="input u-w-min-320-100p u-min-w-0 u-mb-10" type="text" bind:value={hiddenName} placeholder={t('extend.hiddenNamePh', {}, 'Network name (SSID)')} maxlength="32" /></div>
    {/if}
    {#if chosen?.locked}
    <div class="ctl"><PasswordInput bind:value={password} autofocus={true} placeholder={tr('extendWifi.wiFiPassword', 'Wi-Fi password')} style="width:min(320px,100%);min-width:0" onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void join(); } }} /></div>
    {/if}
    <div class="form-actions"><button class="btn" onclick={() => (step = 'scan')}>{tr('extendWifi.back', 'Back')}</button><button class="btn primary" onclick={join} disabled={busy}>{tr('common.connect', 'Connect')}</button></div>
  {:else}
    <div class="u-text-center u-p-10-0">
      <div class="big-ic u-m-0-auto-12"><Icon name="i-check" size={30} /></div>
      <h3 class="u-m-0-0-4 u-fs-18">{tr('extendWifi.connectedTo', 'Connected to {ssid}', { ssid: chosen?.ssid })}</h3>
      <p class="hint">{tr('extendWifi.thisRouterNowGetsIts', 'This router now gets its internet from that network.')}</p>
      <p class="hint u-max-w-420 u-m-8-auto-0">{tr('extendWifi.everythingConnectedTo', 'Everything connected to')} <b>{tr('extendWifi.this', 'this')}</b> {tr('extendWifi.routerByWiFiOr', 'router, by Wi-Fi or cable, goes online through it. Devices here are on their own network behind this router, so they won\'t see devices on the other one.')}</p>
      <div class="u-mt-16"><button class="btn" onclick={() => { step = 'scan'; }}>{tr('extendWifi.extendAnotherNetwork', 'Extend another network')}</button></div>
    </div>
  {/if}
</div></div>

<details class="adv u-max-w-660"><summary>{tr('common.advancedDetails', 'Advanced details')}</summary><div class="advb">{tr('extendWifi.thisAddsAClient', 'This adds a client (')}<span class="mono">{tr('extendWifi.modeSta', 'mode \'sta\'')}</span>{tr('extendWifi.wiFiInterfaceOnThe', ') Wi-Fi interface on the radio that heard the network, attached to a')} <span class="mono">{tr('extendWifi.wwan', 'wwan')}</span> {tr('extendWifi.networkDhcpThatIsAdded', 'network (DHCP) that is added to the')} <span class="mono">{tr('common.wan', 'wan')}</span> {tr('extendWifi.firewallZoneSoTheLan', 'firewall zone, so the LAN reaches it through NAT. Applied with a rollback timer: if you can\'t confirm, the previous settings come back. A same-subnet bridge (')}<span class="mono">{tr('extendWifi.relayd', 'relayd')}</span>{tr('extendWifi.isNotSetUpHere', ') is not set up here.')}</div></details>

<LuciMap maxWidth="660px" rows={[
  { what: 'Wireless uplink client (STA) interface', luci: 'Network → Wireless → [Radio] → [Client SSID] → Edit', config: '/etc/config/wireless' },
  { what: 'WWAN DHCP uplink interface & WAN firewall zone assignment', luci: 'Network → Interfaces → wwan & Network → Firewall → General Settings (Zones: wan)', config: '/etc/config/network · /etc/config/firewall' }
]} />

<style>.big-ic{width:70px;height:70px;border-radius:50%;background:rgba(23,178,106,.14);display:grid;place-items:center}</style>
