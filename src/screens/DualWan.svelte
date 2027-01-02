<script lang="ts">
  import Facts from '../components/Facts.svelte';
  import { tr } from '../lib/i18n';
  import NotInstalled from '../components/NotInstalled.svelte';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import Modal from '../components/Modal.svelte';
  import { loadDualWan, saveDualWan, DualWanReplaceNeeded, type DualWanState } from '../lib/dualwan';
  import { t } from '../lib/i18n';
  import { toast } from '../lib/toast';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let data = $state<DualWanState | null>(null);
  let orig = '';
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);
  // Sections of an mwan3 setup Flux did not create; non-empty = waiting for the user to confirm (C-07).
  let replaceSections = $state<string[]>([]);

  async function load() {
    loading = true;
    try { data = await loadDualWan(); orig = JSON.stringify(data); error = ''; }
    catch { error = tr('dualWan.couldNotReadTheNetwork', 'Could not read the network configuration.'); }
    finally { loading = false; }
  }
  onMount(load);

  async function apply(replaceForeign = false): Promise<boolean> {
    if (!data) return false;
    if (data.mode !== 'off') {
      if (!data.primary || !data.backup) { toast(tr('dualWan.pickBothAPrimaryAnd', 'Pick both a primary and a backup connection')); return false; }
      if (data.primary === data.backup) { toast(tr('dualWan.primaryAndBackupMustBe', 'Primary and backup must be different')); return false; }
    }
    busy = true;
    try {
      const mode = data.mode;
      const warnings = await saveDualWan(data.mode, data.primary, data.backup, {
        replaceForeign,
        trackIps: data.trackIps.trim().split(/[\s,;]+/).filter(Boolean)
      });
      await load(); // show what the router now holds before saying it worked (C-13)
      if (error) return false;
      toast(mode === 'off' ? 'Dual WAN turned off' : 'Dual WAN applied');
      for (const w of warnings) toast(w, 'error');
      return true;
    } catch (e) {
      if (e instanceof DualWanReplaceNeeded) { replaceSections = e.sections; return false; }
      toast((e instanceof Error && e.message) || 'Could not apply Dual WAN settings', 'error');
      return false;
    }
    finally { busy = false; }
  }
  onDestroy(registerUnsavedGuard({
    label: 'Dual WAN settings',
    isDirty: () => Boolean(data?.installed && orig && JSON.stringify(data) !== orig),
    save: () => apply(),
    discard: () => { if (orig) data = JSON.parse(orig); }
  }));
</script>

<div class="page-head"><div><h1>{$pageMeta.title}</h1><p>{tr('dualWan.useASecondInternetConnection', 'Use a second internet connection for automatic backup, or share the load across both.')}</p></div></div>

{#if loading}
  <div class="panel"><div class="panel-b u-c-muted u-text-center u-p-44">{tr('common.readingConfiguration', 'Reading configuration…')}</div></div>
{:else if error || !data}
  <div class="panel"><div class="panel-b u-text-center u-p-40"><p class="u-c-crit-text u-m-0-0-14">{error}</p><button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else if !data.installed}
  <NotInstalled feature={tr('dualWan.dualWan', 'Dual WAN')} pkg="mwan3" />
{:else}
  <div class="panel u-max-w-720">
    <div class="panel-h">
      <h2>{tr('dualWan.failoverLoadBalancing', 'Failover & Load Balancing')}</h2>
      <span class="statechip {data.mode === 'off' ? 'st-sched' : 'st-ok'}">
        {data.mode === 'off' ? tr('common.off', 'Off') : data.mode === 'failover' ? tr('dualWan.failoverActive', 'Failover Active') : tr('dualWan.loadBalanceActive', 'Load Balance Active')}
      </span>
    </div>
    <div class="panel-b">
      {#if data.mode !== 'off'}
        <Facts class="u-mb-14">
          <dt>{data.mode === 'balance' ? tr('dualWan.uplinkA', 'Uplink A') : tr('dualWan.primary', 'Primary')}</dt><dd>{data.primary || '—'}{#if data.activeLine === data.primary} <span class="statechip st-ok">{tr('dualWan.inUse', 'In use')}</span>{:else if data.lineStatus?.[data.primary] === 'offline'} <span class="statechip st-paused">{tr('common.offline', 'Offline')}</span>{/if}</dd>
          <dt>{data.mode === 'balance' ? tr('dualWan.uplinkB', 'Uplink B') : tr('dualWan.backup', 'Backup')}</dt><dd>{data.backup || '—'}{#if data.activeLine === data.backup} <span class="statechip st-ok">{tr('dualWan.inUse', 'In use')}</span>{:else if data.lineStatus?.[data.backup] === 'offline'} <span class="statechip st-paused">{tr('common.offline', 'Offline')}</span>{/if}</dd>
          <dt>{tr('dualWan.healthCheck', 'Health check')}</dt><dd class="quiet">{tr('dualWan.pingsViaMwan3', 'Pings {v} via mwan3', { v: data.trackIps.split(/\s+/).filter(Boolean).join(' & ') })}</dd>
        </Facts>
      {/if}
      <div class="form-row"><div class="lbl">{tr('common.mode', 'Mode')}<Help text={tr('dualWan.failoverUseTheBackupOnly', 'Failover: use the backup only when the primary goes down. Load balance: use both at once, spreading connections across them. Off: single connection as normal.')} /></div>
        <div class="ctl"><select bind:value={data.mode}>
          <option value="off">{tr('dualWan.offSingleConnection', 'Off (single connection)')}</option>
          <option value="failover">{tr('dualWan.failoverBackupKicksIn', 'Failover (backup kicks in)')}</option>
          <option value="balance">{tr('dualWan.loadBalanceUseBoth', 'Load balance (use both)')}</option>
        </select></div></div>

      {#if data.mode !== 'off'}
        <div class="form-row"><div class="lbl">{data.mode === 'balance' ? tr('dualWan.firstConnection', 'First connection') : tr('dualWan.primary', 'Primary')}<Help text={tr('dualWan.theConnectionUsedFirstHealth', 'The connection used first. Health is checked by pinging the addresses below.')} /></div>
          <div class="ctl"><select bind:value={data.primary}>{#each data.candidates as c, ki (ki)}<option value={c.name}>{c.name} ({c.proto})</option>{/each}</select></div></div>
        <div class="form-row"><div class="lbl">{data.mode === 'balance' ? tr('dualWan.secondConnection', 'Second connection') : tr('dualWan.backup', 'Backup')}<Help text={tr('dualWan.theOtherConnectionInFailover', 'The other connection. In failover it\'s used only when the primary fails; in load balance it carries traffic too.')} /></div>
          <div class="ctl"><select bind:value={data.backup}>{#each data.candidates as c, ki (ki)}<option value={c.name}>{c.name} ({c.proto})</option>{/each}</select></div></div>
        <div class="form-row"><div class="lbl">{tr('dualWan.healthCheckAddresses', 'Health-check addresses')}<Help text={tr('dualWan.publicAddressesPingedThroughEach', 'Public addresses pinged through each connection to decide whether it is up. Separate several with spaces.')} /></div>
          <div class="ctl"><input type="text" class="mono u-w-min-280-100p u-min-w-0" bind:value={data.trackIps} spellcheck="false" /></div></div>
      {/if}

      {#if data.candidates.length < 2}
        <p class="hint u-m-0-0-4">{tr('dualWan.onlyOneInternetTypeInterface', 'Only one internet-type interface is configured. Add a second WAN (for example a USB modem or a second port) on the Internet screen first.')}</p>
      {:else if data.candidates.filter((c) => c.up).length < 2}
        <p class="hint u-m-0-0-4">{tr('dualWan.onlyOneConnectionWorking', 'Only one internet connection is online right now. Dual WAN needs a second working connection to fail over or balance load.')}</p>
      {/if}

      <div class="form-actions"><button class="btn primary" onclick={() => apply()} disabled={busy}>{busy ? tr('common.applying', 'Applying…') : tr('common.apply', 'Apply')}</button></div>
    </div>
  </div>
  <details class="adv u-max-w-720"><summary>{tr('common.advancedDetails', 'Advanced details')}</summary><div class="advb">{tr('dualWan.writesAClean', 'Writes a clean')} <span class="mono">{tr('dualWan.mwan3', 'mwan3')}</span> {tr('dualWan.configIn', 'config in')} <span class="mono">/etc/config/mwan3</span>{tr('dualWan.twoTracked', ': two tracked')} <span class="mono">{tr('dualWan.interface', 'interface')}</span>{tr('dualWan.sPingHealthCheckTwo', 's (ping health check), two')} <span class="mono">{tr('dualWan.member', 'member')}</span>{tr('dualWan.sEqualMetricBalanceStepped', 's (equal metric = balance, stepped = failover), one')} <span class="mono">{tr('dualWan.policy', 'policy')}</span> {tr('dualWan.andACatchAll', 'and a catch-all')} <span class="mono">{tr('dualWan.rule', 'rule')}</span>{tr('dualWan.applyingRewritesTheseSections', '. Applying rewrites these sections. Health checks ping every 5 s (2 s timeout); a line is treated as down after 3 missed replies (~25–30 s) and back up after 3 replies (~25–30 s).')}</div></details>
  <LuciMap maxWidth="720px" rows={[
    { what: 'Failover / load-balance mode & primary / backup WAN interfaces', luci: 'Network → MultiWAN Manager → Interface / Member / Policy / Rule (status: Status → MultiWAN Manager)', config: '/etc/config/mwan3' }
  ]} />
{/if}

<Modal
  open={replaceSections.length > 0}
  title={t('dualwan.replaceTitle')}
  message={t('dualwan.replaceMessage', { sections: replaceSections.join(', ') })}
  confirmLabel={t('dualwan.replaceConfirm')}
  danger={true}
  {busy}
  onConfirm={() => { replaceSections = []; void apply(true); }}
  onCancel={() => { replaceSections = []; }}
/>
