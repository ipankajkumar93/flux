<script lang="ts">
  import { tr } from '../lib/i18n';
  import { pageMeta } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import Icon from '../components/Icon.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadDmz, setDmz, clearDmz, type DmzState } from '../lib/firewall';
  import { getClients, type Client } from '../lib/net';
  import { isIpv4 } from '../lib/validate';
  import { failText, toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { registerUnsavedGuard } from '../lib/unsaved';

  let state: DmzState = { enabled: false, host: '', redirectId: null };
  let clients: Client[] = [];
  let host = '';
  let hostOrig = '';
  let loading = true;
  let error = '';
  let busy = false;

  async function load() {
    loading = true;
    try {
      [state, clients] = await Promise.all([loadDmz(), getClients().catch(() => [])]);
      host = state.host || '';
      hostOrig = host;
      error = '';
    } catch {
      error = tr('dmz.couldNotReadTheFirewall', 'Could not read the firewall configuration.');
    } finally {
      loading = false;
    }
  }
  onMount(load);

  async function enable(): Promise<boolean> {
    if (!isIpv4(host)) { toast(tr('dmz.chooseADeviceOrEnter', 'Choose a device or enter its IP address (e.g. 192.168.1.50)')); return false; }
    busy = true;
    try {
      await setDmz(host);
      hostOrig = host;
      startRollbackConfirm('DMZ for ' + host, { onKeep: load, onRevert: load });
      return true;
    } catch (e) {
      toast(failText('Could not enable DMZ', e), 'error');
      return false;
    } finally {
      busy = false;
    }
  }
  onDestroy(registerUnsavedGuard({
    label: 'DMZ configuration',
    isDirty: () => !state.enabled && host.trim() !== hostOrig.trim(),
    save: enable,
    discard: () => { host = hostOrig; }
  }));
  async function disable() {
    busy = true;
    try {
      await clearDmz();
      toast(tr('dmz.dmzDisabled', 'DMZ disabled'));
      await load();
    } catch (e) {
      toast(failText('Could not disable DMZ', e), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<div class="page-head">
  <div><div class="breadcrumb">{$pageMeta.crumb}</div><h1>{$pageMeta.title}</h1><p>{tr('dmz.exposeASingleDeviceDirectly', 'Expose a single device directly to the internet. Use only when you understand the risk.')}</p></div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b" style="color:var(--muted);text-align:center;padding:44px">{tr('common.readingConfiguration', 'Reading configuration…')}</div></div>
{:else if error}
  <div class="panel"><div class="panel-b" style="text-align:center;padding:40px"><p style="color:var(--crit-text);margin:0 0 14px">{error}</p><button class="btn primary" on:click={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else}
  <div class="panel" style="max-width:720px">
    <div class="panel-h">
      <h2>{tr('dmz.dmzHost', 'DMZ Host')}</h2>
      <span class="statechip {state.enabled ? 'st-paused' : 'st-ok'}" style="margin-left:auto">
        {state.enabled ? tr('dmz.dmzActive', 'DMZ Active') : tr('dmz.offProtected', 'Off (Protected)')}
      </span>
    </div>
    <div class="panel-b">
      <div class="caution">
        <Icon name="i-shield" size={20} />
        <span><b>{tr('dmz.thisRemovesTheFirewallS', 'This removes the firewall\'s protection for one device.')}</b> {tr('dmz.everyPortReachesItFrom', 'Every port reaches it from the internet. Only use it for a device you intend to expose (a dedicated server), and prefer Port Forwarding for a single app.')}</span>
      </div>

      {#if state.enabled}
        <div class="ro-box" style="width:100%;margin-bottom:14px">
          <div class="ro-row"><span class="ro-tag">{tr('dmz.exposedIp', 'Exposed IP')}</span><span class="ro-val mono">{state.host}</span></div>
          {#if clients.find((c) => c.ip === state.host)}
            <div class="ro-row"><span class="ro-tag">{tr('common.device', 'Device')}</span><span class="ro-val">{clients.find((c) => c.ip === state.host)?.name}</span></div>
          {/if}
        </div>
        <div class="form-actions"><button class="btn" on:click={disable} disabled={busy}>{tr('dmz.turnOffDmz', 'Turn off DMZ')}</button></div>
      {:else}
        <div class="form-row">
          <div class="lbl">{tr('dmz.exposedDevice', 'Exposed device')}<Help text={tr('dmz.allInboundInternetTrafficIs', 'All inbound internet traffic is forwarded to this device. It should have a fixed local address.')} /></div>
          <div class="ctl">
            <select bind:value={host} aria-label={tr('dmz.exposedDevice', 'Exposed device')}>
              <option value="">{tr('dmz.chooseADevice', 'Choose a device…')}</option>
              {#each clients as c, ki (ki)}<option value={c.ip}>{c.name} ({c.ip})</option>{/each}
            </select>
            <span class="hint">{tr('common.or', 'or')}</span>
            <input type="text" class="mono" bind:value={host} aria-label={tr('dmz.exposedIp', 'Exposed IP')} placeholder="192.168.1.x" style="width:min(200px,100%);min-width:0" />
          </div>
        </div>
        <div class="form-actions"><button class="btn primary" on:click={enable} disabled={busy}>{busy ? tr('common.applying', 'Applying…') : tr('dmz.enableDmz', 'Enable DMZ')}</button></div>
      {/if}
    </div>
  </div>
  <details class="adv" style="max-width:720px"><summary>{tr('common.advancedDetails', 'Advanced details')}</summary><div class="advb">{tr('dmz.dmzIsA', 'DMZ is a')} <span class="mono">{tr('dmz.configRedirect', 'config redirect')}</span> {tr('dmz.named', 'named')} <span class="mono">DMZ</span> {tr('common.in', 'in')} <span class="mono">/etc/config/firewall</span>{tr('dmz.aFullDnatFrom', ': a full DNAT from')} <span class="mono">{tr('dmz.srcWan', 'src \'wan\'')}</span>, <span class="mono">{tr('dmz.protoAll', 'proto \'all\'')}</span> {tr('dmz.toTheChosen', 'to the chosen')} <span class="mono">dest_ip</span>{tr('dmz.disablingRemovesThatRedirect', '. Disabling removes that redirect.')}</div></details>
  <LuciMap maxWidth="720px" rows={[
    { what: 'Enable/disable DMZ & exposed host IP (all-ports DNAT)', luci: 'Network → Firewall → Port Forwards (DMZ)', config: '/etc/config/firewall' }
  ]} />
{/if}
