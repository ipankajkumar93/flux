<script lang="ts">
  import { tr } from '../lib/i18n';
  import NotInstalled from '../components/NotInstalled.svelte';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadQos, saveQos, type QosState } from '../lib/qos';
  import { toast } from '../lib/toast';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let state: QosState | null = null;
  let orig = '';
  let loading = true;
  let error = '';
  let busy = false;

  async function load() {
    loading = true;
    try { state = await loadQos(); orig = JSON.stringify(state); error = ''; }
    catch { error = tr('qos.couldNotReadTheQos', 'Could not read the QoS configuration.'); }
    finally { loading = false; }
  }
  onMount(load);

  async function apply(): Promise<boolean> {
    if (!state) return false;
    const q = state.queue;
    if (q.enabled && (q.downMbps <= 0 || q.upMbps <= 0)) {
      toast(tr('qos.enterYourDownloadAndUpload', 'Enter your download and upload speeds first'));
      return false;
    }
    if (q.linklayer && q.linklayer !== 'none' && q.overhead?.trim() && !/^\d+$/.test(q.overhead.trim())) {
      toast(tr('qos.perPacketOverheadMustBe', 'Per-packet overhead must be a whole number of bytes (e.g. 44)'), 'error');
      return false;
    }
    busy = true;
    try { await saveQos(q); toast(q.enabled ? 'Smart Queue applied' : 'Smart Queue turned off'); await load(); return true; }
    catch { toast(tr('qos.couldNotApplyQosSettings', 'Could not apply QoS settings')); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'QoS settings',
    isDirty: () => Boolean(state?.installed && orig && JSON.stringify(state) !== orig),
    save: apply,
    discard: () => { if (orig) state = JSON.parse(orig); }
  }));
</script>

<div class="page-head"><div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>{tr('qos.keepVideoCallsGamingAnd', 'Keep video calls, gaming and browsing smooth when the connection is busy, by taming bufferbloat.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">{tr('common.readingConfiguration', 'Reading configuration…')}</div></div>
{:else if error || !state}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit-text);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else if !state.installed}
  <NotInstalled feature={tr('qos.smartQueue', 'Smart Queue')} pkg="sqm-scripts" then={tr('qos.thenComeBackHereTo', 'then come back here to set your speeds.')} />
{:else}
  <div class="panel" style="max-width:720px">
    <div class="panel-h">
      <h2>{tr('qos.smartQueueCake', 'Smart Queue (CAKE)')}</h2>
      <span class="statechip {state.queue.enabled && state.running ? 'st-ok' : 'st-paused'}" style="margin-left:auto">
        {state.queue.enabled && state.running ? tr('common.active', 'Active') : state.queue.enabled ? tr('qos.enabledStopped', 'Enabled (stopped)') : tr('qos.stopped', 'Stopped')}
      </span>
    </div>
    <div class="panel-b">
    <div class="form-row"><div class="lbl">{tr('qos.turnOnSmartQueue', 'Turn on Smart Queue')}<Help text={tr('qos.shapesYourTrafficJustBelow', 'Shapes your traffic just below your real line speed so no single download can hog the link. Greatly reduces lag during heavy use.')} /></div>
      <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={state.queue.enabled} /><span class="track"></span><span class="knob"></span></label></div></div>

    {#if state.queue.enabled}
      <div class="form-row"><div class="lbl">{tr('qos.measuredDownloadSpeed', 'Measured download speed')}<Help text={tr('qos.yourRealTestedDownloadSpeed', 'Your real, tested download speed in Mbps — from a speed test, NOT your plan\'s advertised number. Set it to about 90–95% of the tested result.')} /></div>
        <div class="ctl"><input type="number" min="0" step="0.1" bind:value={state.queue.downMbps} style="min-width:120px" /><span class="hint">{tr('common.mbps', 'Mbps')}</span></div></div>
      <div class="form-row"><div class="lbl">{tr('qos.measuredUploadSpeed', 'Measured upload speed')}<Help text={tr('qos.yourRealTestedUploadSpeed', 'Your real, tested upload speed in Mbps — from a speed test, NOT your plan\'s number. Set it to about 85–90% of the tested result. Correct upload is the biggest factor for call/gaming lag.')} /></div>
        <div class="ctl"><input type="number" min="0" step="0.1" bind:value={state.queue.upMbps} style="min-width:120px" /><span class="hint">{tr('common.mbps', 'Mbps')}</span></div></div>
      <p class="hint" style="margin:-4px 0 10px">{tr('qos.useSpeedsFromAReal', 'Use speeds from a real speed test, not the plan you pay for. Set them a bit below your tested result so Smart Queue stays in control of the queue.')}</p>
      <div class="form-row"><div class="lbl">{tr('common.mode', 'Mode')}<Help text={tr('qos.simpleSharesTheLinkFairly', 'Simple shares the link fairly between devices. Prioritised also gives interactive traffic (calls, games, DNS) a head start.')} /></div>
        <div class="ctl"><select bind:value={state.queue.script}>
          <option value="piece_of_cake.qos">{tr('qos.simpleFairSharing', 'Simple (fair sharing)')}</option>
          <option value="layer_cake.qos">{tr('qos.prioritisedCallsGamesFirst', 'Prioritised (calls & games first)')}</option>
        </select></div></div>
      <details class="adv"><summary>{tr('common.advancedDetails', 'Advanced details')}</summary><div class="advb">
        <div class="form-row" style="padding-top:4px"><div class="lbl">{tr('qos.wanInterface', 'WAN interface')}<Help text={tr('qos.theNetworkDeviceTheShaper', 'The network device the shaper attaches to — normally your WAN/internet port.')} /></div>
          <div class="ctl">
            <select bind:value={state.queue.interface} style="min-width:160px">
              {#each state.devices as dev, ki (ki)}
                <option value={dev}>{dev}{dev === state.wanDevice ? tr('qos.wan', ' (WAN)') : ''}</option>
              {/each}
            </select>
          </div></div>
        <div class="form-row"><div class="lbl">{tr('qos.linkLayerAdaptation', 'Link layer adaptation')}<Help text={tr('qos.accountsForFramingOverheadOn', 'Accounts for framing overhead on VDSL/cable (Ethernet, e.g. 22–44 bytes) or ADSL (ATM).')} /></div>
          <div class="ctl">
            <select bind:value={state.queue.linklayer} style="min-width:160px">
              <option value="none">{tr('qos.noneDefault', 'None (default)')}</option>
              <option value="ethernet">{tr('qos.ethernetFiberCableVdsl', 'Ethernet (Fiber / Cable / VDSL)')}</option>
              <option value="atm">{tr('qos.atmAdsl', 'ATM (ADSL)')}</option>
            </select>
          </div></div>
        {#if state.queue.linklayer && state.queue.linklayer !== 'none'}
          <div class="form-row" style="border:0"><div class="lbl">{tr('qos.perPacketOverhead', 'Per-packet overhead')}<Help text={tr('qos.bytesOfFramingOverheadTypical', 'Bytes of framing overhead: typical values are 44 (PPPoE/VDSL/ATM), 22 (bridged VDSL), or 18 (DOCSIS cable).')} /></div>
            <div class="ctl"><input type="text" class="mono" bind:value={state.queue.overhead} placeholder="e.g. 44" style="min-width:100px" /><span class="hint">{tr('qos.bytes', 'bytes')}</span></div></div>
        {/if}
        <p style="margin:6px 0 0">{tr('qos.shaper', 'Shaper')} <span class="mono">{tr('qos.cake', 'cake')}</span> {tr('qos.via', 'via')} <span class="mono">{tr('qos.sqmScripts', 'sqm-scripts')}</span>{tr('qos.storedAsA', ', stored as a')} <span class="mono">{tr('qos.configQueue', 'config queue')}</span> {tr('common.in', 'in')} <span class="mono">/etc/config/sqm</span>{tr('qos.detectedWanDevice', '. Detected WAN device:')} <span class="mono">{state.wanDevice}</span>.</p>
      </div></details>
    {/if}

    <div class="form-actions"><button class="btn primary" on:click={apply} disabled={busy}>{busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}</button></div>
  </div></div>

  <LuciMap maxWidth="720px" rows={[
    { what: 'Smart Queue toggle, download/upload limits, queue discipline & WAN device', luci: 'Network → SQM QoS', config: '/etc/config/sqm' }
  ]} />
{/if}
