<script lang="ts">
  import Facts from '../components/Facts.svelte';
  import { tr } from '../lib/i18n';
  import { pageMeta, session } from '../lib/stores';
  import { onMount, onDestroy } from 'svelte';
  import Help from '../components/Help.svelte';
  import LuciMap from '../components/LuciMap.svelte';
  import { loadDmz, loadForwardContext, repairForwardOrder, setDmz, clearDmz, type DmzState } from '../lib/firewall';
  import { routerPortLabel } from '../lib/dmzRules';
  import { getClients, type Client } from '../lib/net';
  import { isIpv4 } from '../lib/validate';
  import { failText, toast } from '../lib/toast';
  import { startRollbackConfirm } from '../lib/confirm';
  import { registerUnsavedGuard } from '../lib/unsaved';
  import Notice from '../components/Notice.svelte';

  let data: DmzState = $state({ enabled: false, host: '', redirectId: null });
  let clients = $state<Client[]>([]);
  let host = $state('');
  /** Ports of the router itself that a DMZ from LuCI or an older Flux takes. */
  let lost = $state('');
  let hostOrig = '';
  let loading = $state(true);
  let error = $state('');
  let busy = $state(false);

  async function load() {
    loading = true;
    try {
      let context;
      [data, clients, context] = await Promise.all([loadDmz(), getClients().catch(() => []), loadForwardContext()]);
      lost = context.lost.map(routerPortLabel).join(', ');
      host = data.host || '';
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
    isDirty: () => !data.enabled && host.trim() !== hostOrig.trim(),
    save: enable,
    discard: () => { host = hostOrig; }
  }));
  async function repair() {
    busy = true;
    try {
      await repairForwardOrder();
      startRollbackConfirm('DMZ', { configs: ['firewall'], onKeep: load, onRevert: load });
    } catch (e) {
      toast(failText('Could not change the order', e), 'error');
    } finally {
      busy = false;
    }
  }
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
  <div><h1>{$pageMeta.title}</h1><p>{tr('dmz.exposeASingleDeviceDirectly', 'Expose a single device directly to the internet. Use only when you understand the risk.')}</p></div>
</div>

{#if loading}
  <div class="panel"><div class="panel-b u-c-muted u-text-center u-p-44">{tr('common.readingConfiguration', 'Reading configuration…')}</div></div>
{:else if error}
  <div class="panel"><div class="panel-b u-text-center u-p-40"><p class="u-c-crit-text u-m-0-0-14">{error}</p><button class="btn primary" onclick={load}>{tr('common.retry', 'Retry')}</button></div></div>
{:else}
  <div class="panel u-max-w-720">
    <div class="panel-h">
      <h2>{tr('dmz.dmzHost', 'DMZ Host')}</h2>
      <span class="statechip {data.enabled ? 'st-paused' : 'st-ok'} u-ml-auto">
        {data.enabled ? tr('dmz.dmzActive', 'DMZ Active') : tr('dmz.offProtected', 'Off (Protected)')}
      </span>
    </div>
    <div class="panel-b">
      <Notice><b>{tr('dmz.thisRemovesTheFirewallS', 'This removes the firewall\'s protection for one device.')}</b> {tr('dmz.everyPortReachesItFrom', 'Every port reaches it from the internet. Only use it for a device you intend to expose (a dedicated server), and prefer Port Forwarding for a single app.')}</Notice>
      {#if lost}
        <Notice>
          <b>{tr('dmz.takesRouterPorts', 'The DMZ takes ports of the router itself: {list}.', { list: lost })}</b>
          {tr('dmz.takesRouterPortsWhy', 'They do not answer from the internet now.')}
          {#snippet action()}
            {#if !$session.readOnly}
              <button class="btn sm" type="button" disabled={busy} onclick={repair}>{tr('dmz.keepRouterPorts', 'Keep them on the router')}</button>
            {/if}
          {/snippet}
        </Notice>
      {/if}

      {#if data.enabled}
        <Facts class="u-mb-14">
          <dt>{tr('dmz.exposedIp', 'Exposed IP')}</dt><dd>{data.host}</dd>
          {#if clients.find((c) => c.ip === data.host)}
            <dt>{tr('common.device', 'Device')}</dt><dd>{clients.find((c) => c.ip === data.host)?.name}</dd>
          {/if}
        </Facts>
        <div class="form-actions"><button class="btn" onclick={disable} disabled={busy}>{tr('dmz.turnOffDmz', 'Turn off DMZ')}</button></div>
      {:else}
        <div class="form-row">
          <div class="lbl">{tr('dmz.exposedDevice', 'Exposed device')}<Help text={tr('dmz.allInboundInternetTrafficIs', 'All inbound internet traffic is forwarded to this device. It should have a fixed local address.')} /></div>
          <div class="ctl">
            <select bind:value={host} aria-label={tr('dmz.exposedDevice', 'Exposed device')}>
              <option value="">{tr('dmz.chooseADevice', 'Choose a device…')}</option>
              {#each clients as c, ki (ki)}<option value={c.ip}>{c.name} ({c.ip})</option>{/each}
            </select>
            <span class="hint">{tr('common.or', 'or')}</span>
            <input type="text" class="mono u-w-min-200-100p u-min-w-0" bind:value={host} aria-label={tr('dmz.exposedIp', 'Exposed IP')} placeholder="192.168.1.x" />
          </div>
        </div>
        <div class="form-actions"><button class="btn primary" onclick={enable} disabled={busy}>{busy ? tr('common.applying', 'Applying…') : tr('dmz.enableDmz', 'Enable DMZ')}</button></div>
      {/if}
    </div>
  </div>
  <details class="adv u-max-w-720"><summary>{tr('common.advancedDetails', 'Advanced details')}</summary><div class="advb">{tr('dmz.dmzIsA', 'DMZ is a')} <span class="mono">{tr('dmz.configRedirect', 'config redirect')}</span> {tr('dmz.named', 'named')} <span class="mono">DMZ</span> {tr('common.in', 'in')} <span class="mono">/etc/config/firewall</span>{tr('dmz.aFullDnatFrom', ': a full DNAT from')} <span class="mono">{tr('dmz.srcWan', 'src \'wan\'')}</span>, <span class="mono">{tr('dmz.protoAll', 'proto \'all\'')}</span> {tr('dmz.toTheChosen', 'to the chosen')} <span class="mono">dest_ip</span>{tr('dmz.disablingRemovesThatRedirect', '. Disabling removes that redirect.')}</div></details>
  <LuciMap maxWidth="720px" rows={[
    { what: 'Enable/disable DMZ & exposed host IP (all-ports DNAT)', luci: 'Network → Firewall → Port Forwards (DMZ)', config: '/etc/config/firewall' }
  ]} />
{/if}
