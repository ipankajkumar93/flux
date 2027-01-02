<script lang="ts">
  import { tr } from '../lib/i18n';
  import NotInstalled from '../components/NotInstalled.svelte';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Notice from '../components/Notice.svelte';
  import { SQM_HIGH_MBPS, loadQos, saveQos, sqmMatchesWan, type QosState } from '../lib/qos';
  import { errorText } from '../lib/errors';
  import { toast } from '../lib/toast';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let data = $state<QosState | null>(null);
  let orig = '';
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  const wrongDevice = $derived(
    Boolean(data?.queue.enabled && data.wanDevice && data.queue.interface && !sqmMatchesWan(data.queue.interface, data.wanDevice))
  );
  const highRate = $derived(
    Boolean(data?.queue.enabled && Math.max(data.queue.downMbps || 0, data.queue.upMbps || 0) > SQM_HIGH_MBPS)
  );

  async function load() {
    loading = true;
    try { data = await loadQos(); orig = JSON.stringify(data); error = ''; }
    catch { error = tr('qos.couldNotReadTheQos', 'Could not read the QoS configuration.'); }
    finally { loading = false; }
  }
  onMount(load);

  async function apply(): Promise<boolean> {
    if (!data) return false;
    const q = data.queue;
    if (q.enabled && (q.downMbps <= 0 || q.upMbps <= 0)) {
      toast(tr('qos.enterYourDownloadAndUpload', 'Enter your download and upload speeds first'));
      return false;
    }
    if (q.linklayer && q.linklayer !== 'none' && q.overhead?.trim() && !/^\d+$/.test(q.overhead.trim())) {
      toast(tr('qos.perPacketOverheadMustBe', 'Per-packet overhead must be a whole number of bytes (e.g. 44)'), 'error');
      return false;
    }
    busy = true;
    try { await saveQos(q); toast(q.enabled ? tr('qos.sqmApplied', 'SQM applied') : tr('qos.sqmOff', 'SQM turned off')); await load(); return true; }
    catch (e) { toast(errorText(e, tr('qos.couldNotApplyQosSettings', 'Could not apply QoS settings')), 'error'); return false; }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'QoS settings',
    isDirty: () => Boolean(data?.installed && orig && JSON.stringify(data) !== orig),
    save: apply,
    discard: () => { if (orig) data = JSON.parse(orig); }
  }));
</script>

<div class="page-head"><div><h1>{$pageMeta.title}</h1><p>{tr('qos.keepVideoCallsGamingAnd', 'Keep video calls, gaming and browsing smooth when the connection is busy, by taming bufferbloat.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b u-c-muted u-text-center u-p-44">{tr('common.readingConfiguration', 'Reading configuration…')}</div></div>
{:else if error || !data}
  <div class="panel"><div class="panel-b u-text-center u-p-40"><p class="u-c-crit-text u-m-0-0-14">{error}</p><button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else if !data.installed}
  <NotInstalled feature={tr('qos.sqm', 'SQM')} pkg="sqm-scripts" then={tr('qos.thenComeBackHereTo', 'then come back here to set your speeds.')} />
{:else}
  <div class="panel u-max-w-720">
    <div class="panel-h">
      <h2>{tr('qos.sqmCake', 'SQM (CAKE)')}</h2>
      <span class="statechip {data.queue.enabled && data.running ? 'st-ok' : wrongDevice ? 'st-sched' : 'st-paused'} u-ml-auto">
        {data.queue.enabled && data.running ? tr('common.active', 'Active') : wrongDevice ? tr('qos.notShapingWan', 'Not shaping WAN') : data.queue.enabled ? tr('qos.enabledStopped', 'Enabled (stopped)') : tr('qos.stopped', 'Stopped')}
      </span>
    </div>
    <div class="panel-b">
    {#if wrongDevice}
      <Notice tone="warn">
        <b>{tr('qos.wrongDeviceTitle', 'SQM is not shaping your internet line.')}</b>
        {tr('qos.wrongDeviceBody', 'SQM is configured on {iface}, but your active internet device is {wan}. Open Advanced details and select {wan} to shape internet traffic.', { iface: data.queue.interface, wan: data.wanDevice })}
      </Notice>
    {/if}
    <div class="form-row"><div class="lbl">{tr('qos.turnOnSqm', 'Turn on SQM')}<Help text={tr('qos.shapesYourTrafficJustBelow', 'Shapes your traffic just below your real line speed so no single download can hog the link. Greatly reduces lag during heavy use.')} /></div>
      <div class="ctl"><label class="toggle"><input type="checkbox" bind:checked={data.queue.enabled} /><span class="track"></span><span class="knob"></span></label></div></div>

    {#if data.queue.enabled}
      <div class="form-row"><div class="lbl">{tr('qos.measuredDownloadSpeed', 'Measured download speed')}<Help text={tr('qos.yourRealTestedDownloadSpeed', 'Your real, tested download speed in Mbps — from a speed test, NOT your plan\'s advertised number. Set it to about 90–95% of the tested result.')} /></div>
        <div class="ctl"><input type="number" min="0" step="0.1" bind:value={data.queue.downMbps} class="u-min-w-120" /><span class="hint">{tr('common.mbps', 'Mbps')}</span></div></div>
      <div class="form-row"><div class="lbl">{tr('qos.measuredUploadSpeed', 'Measured upload speed')}<Help text={tr('qos.yourRealTestedUploadSpeed', 'Your real, tested upload speed in Mbps — from a speed test, NOT your plan\'s number. Set it to about 85–90% of the tested result. Correct upload is the biggest factor for call/gaming lag.')} /></div>
        <div class="ctl"><input type="number" min="0" step="0.1" bind:value={data.queue.upMbps} class="u-min-w-120" /><span class="hint">{tr('common.mbps', 'Mbps')}</span></div></div>
      <p class="hint u-m-n4-0-10">{tr('qos.useSpeedsFromAReal', 'Use speeds from a real speed test, not the plan you pay for. Set them a bit below your tested result so SQM stays in control of the queue.')}</p>
      {#if highRate}
        <Notice tone="info">
          <b>{tr('qos.highRateTitle', 'Speed may be too high for software shaping.')}</b>
          {tr('qos.highRateBody', 'Above {limit} Mbps, most home router CPUs cannot keep up with CAKE shaping. Use your real tested speed rather than a higher number.', { limit: SQM_HIGH_MBPS })}
        </Notice>
      {/if}
      <div class="form-row"><div class="lbl">{tr('common.mode', 'Mode')}<Help text={tr('qos.simpleSharesTheLinkFairly', 'Simple shares the link fairly between devices. Prioritised also gives interactive traffic (calls, games, DNS) a head start.')} /></div>
        <div class="ctl"><select bind:value={data.queue.script}>
          <option value="piece_of_cake.qos">{tr('qos.simpleFairSharing', 'Simple (fair sharing)')}</option>
          <option value="layer_cake.qos">{tr('qos.prioritisedCallsGamesFirst', 'Prioritised (calls & games first)')}</option>
        </select></div></div>
      <details class="adv"><summary>{tr('common.advancedDetails', 'Advanced details')}</summary><div class="advb">
        <div class="form-row u-pt-4"><div class="lbl">{tr('qos.wanInterface', 'WAN interface')}<Help text={tr('qos.theNetworkDeviceTheShaper', 'The network device the shaper attaches to — normally your WAN/internet port.')} /></div>
          <div class="ctl">
            <select bind:value={data.queue.interface} class="u-min-w-160">
              {#each data.devices as dev, ki (ki)}
                <option value={dev}>{dev}{dev === data.wanDevice ? tr('qos.wan', ' (WAN)') : ''}</option>
              {/each}
            </select>
          </div></div>
        <div class="form-row"><div class="lbl">{tr('qos.linkLayerAdaptation', 'Link layer adaptation')}<Help text={tr('qos.accountsForFramingOverheadOn', 'Accounts for framing overhead on VDSL/cable (Ethernet, e.g. 22–44 bytes) or ADSL (ATM).')} /></div>
          <div class="ctl">
            <select bind:value={data.queue.linklayer} class="u-min-w-160">
              <option value="none">{tr('qos.noneDefault', 'None (default)')}</option>
              <option value="ethernet">{tr('qos.ethernetFiberCableVdsl', 'Ethernet (Fiber / Cable / VDSL)')}</option>
              <option value="atm">{tr('qos.atmAdsl', 'ATM (ADSL)')}</option>
            </select>
          </div></div>
        {#if data.queue.linklayer && data.queue.linklayer !== 'none'}
          <div class="form-row u-border-0"><div class="lbl">{tr('qos.perPacketOverhead', 'Per-packet overhead')}<Help text={tr('qos.bytesOfFramingOverheadTypical', 'Bytes of framing overhead: typical values are 44 (PPPoE/VDSL/ATM), 22 (bridged VDSL), or 18 (DOCSIS cable).')} /></div>
            <div class="ctl"><input type="text" class="mono u-min-w-100" bind:value={data.queue.overhead} placeholder="e.g. 44" /><span class="hint">{tr('qos.bytes', 'bytes')}</span></div></div>
        {/if}
        <p class="u-m-6-0-0">{tr('qos.shaper', 'Shaper')} <span class="mono">{tr('qos.cake', 'cake')}</span> {tr('qos.via', 'via')} <span class="mono">{tr('qos.sqmScripts', 'sqm-scripts')}</span>{tr('qos.storedAsA', ', stored as a')} <span class="mono">{tr('qos.configQueue', 'config queue')}</span> {tr('common.in', 'in')} <span class="mono">/etc/config/sqm</span>{tr('qos.detectedWanDevice', '. Detected WAN device:')} <span class="mono">{data.wanDevice}</span>.</p>
      </div></details>
    {/if}

    <div class="form-actions"><button class="btn primary" onclick={apply} disabled={busy}>{busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}</button></div>
  </div></div>

  <LuciMap maxWidth="720px" rows={[
    { what: 'SQM toggle, download/upload limits, queue discipline & WAN device', luci: 'Network → SQM QoS', config: '/etc/config/sqm' }
  ]} />
{/if}
