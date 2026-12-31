<script lang="ts">
  import { t, tr } from '../../lib/i18n';
  // LAN → Interfaces: netifd interfaces with Start / Stop / Restart (table on desktop, cards on mobile).
  import { onDestroy } from 'svelte';
  import PrivateNumbers from '../PrivateNumbers.svelte';
  import { session } from '../../lib/stores';
  import { formatUptime } from '../../lib/net';
  import { interfaceAction, loadInterfaces, type NetInterfaceStatus } from '../../lib/lan';
  import { ifaceActionGate, ifaceSettled } from '../../lib/lanView';
  import { carriesManagementPath } from '../../lib/mgmtGuard';
  import { pollUntil } from '../../lib/poll';
  import { toast } from '../../lib/toast';
  import Modal from '../Modal.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    ifaces: NetInterfaceStatus[];
    busy: boolean;
  }

  let { ifaces = $bindable(), busy = $bindable() }: Props = $props();

  let stopIfaceTarget = $state('');

  let watch = 0; // counts up with every action and when the tab closes: an older wait then stops
  onDestroy(() => watch++);
  /** netifd answers before the interface settles: wait for the target state (not just !pending; Wi-Fi STA starts down briefly). */
  async function followIface(name: string, action: 'up' | 'down' | 'restart') {
    const mine = ++watch;
    const timeoutMs = action === 'down' ? 30_000 : 45_000;
    await pollUntil(async () => {
      if (mine !== watch) return true;
      const next = await loadInterfaces();
      if (mine === watch) ifaces = next;
      return ifaceSettled(action, next.find((i) => i.name === name));
    }, timeoutMs, 2_000);
  }

  async function runIfaceAction(name: string, action: 'up' | 'down' | 'restart', confirmedLosingAccess = false) {
    const iface = ifaces.find((i) => i.name === name);
    const path = iface ? carriesManagementPath(iface, location.hostname) : 'unknown';
    const gate = ifaceActionGate(path, action, confirmedLosingAccess);
    if (gate === 'blocked') {
      toast(t('iface.restartMgmtBlocked', { name }), 'error');
      return;
    }
    if (gate === 'confirm') {
      stopIfaceTarget = name;
      return;
    }
    busy = true;
    try {
      await interfaceAction(name, action, { confirmedLosingAccess });
      stopIfaceTarget = '';
      ifaces = await loadInterfaces().catch(() => ifaces);
      void followIface(name, action);
      toast(tr('lan.interfaceUpdated', 'Interface "{name}" updated', { name }));
    } catch {
      toast(tr('lan.couldNotInterface', 'Could not {action} interface "{name}"', { action, name }), 'error');
    } finally {
      busy = false;
    }
  }

  const stateCls = (i: NetInterfaceStatus) => (i.up ? 'st-ok' : i.pending ? 'st-paused' : 'st-sched');
  const stateText = (i: NetInterfaceStatus) => (i.up ? 'Up' : i.pending ? 'Connecting' : 'Down');
  const protoText = (i: NetInterfaceStatus) => `${i.proto}${i.device ? ` · ${i.device}` : ''}`;
</script>

{#snippet actions(iface: NetInterfaceStatus)}
  {#if iface.up}
    <button class="btn sm" onclick={() => void runIfaceAction(iface.name, 'restart')} disabled={busy}><Icon name="i-restart" size={14} /> {tr('lanIfacesTab.restart', 'Restart')}</button>
    <button class="btn sm danger" onclick={() => void runIfaceAction(iface.name, 'down')} disabled={busy}><Icon name="i-stop" size={14} /> {tr('lanIfacesTab.stop', 'Stop')}</button>
  {:else}
    <button class="btn sm primary" onclick={() => void runIfaceAction(iface.name, 'up')} disabled={busy}><Icon name="i-play" size={14} /> {tr('lanIfacesTab.start', 'Start')}</button>
  {/if}
{/snippet}

<div class="panel">
  <div class="panel-h">
    <h2>{tr('lanIfacesTab.networkInterfaces', 'Network Interfaces')}</h2>
    <span class="statechip {ifaces.some((i) => i.up) ? 'st-ok' : 'st-sched'}">
      {tr('lanIfacesTab.up2', '{count} / {count2} up', { count: ifaces.filter((i) => i.up).length, count2: ifaces.length })}
    </span>
  </div>
  <div class="tbl-desktop u-ox-auto">
    <table class="clients">
      <thead>
        <tr>
          <th>{tr('common.interface', 'Interface')}</th><th>{tr('lanIfacesTab.protocolDevice', 'Protocol / Device')}</th><th>{tr('lanIfacesTab.addresses', 'Addresses')}</th><th>{tr('common.uptime', 'Uptime')}</th><th class="u-text-right">
            {tr('common.actions', 'Actions')}
          </th>
        </tr>
      </thead>
      <tbody>
        {#each ifaces as iface (iface.name)}
          <tr class="u-cursor-default">
            <td>
              <b>{iface.name}</b>
              <div><span class="statechip {stateCls(iface)}">{stateText(iface)}</span></div>
            </td>
            <td class="mono">{protoText(iface)}</td>
            <td class="mono">
              {#if iface.ipv4.length || iface.ipv6.length}
                {#each iface.ipv4 as a, i (i)}<div>{a}</div>{/each}
                {#each iface.ipv6 as a, i (i)}<div class="hint">{a}</div>{/each}
              {:else}
                <span class="hint">—</span>
              {/if}
            </td>
            <td class="mono hint"><PrivateNumbers text={iface.up ? formatUptime(iface.uptimeSec) : '—'} /></td>
            <td class="u-text-right u-ws-nowrap">
              {#if !$session.readOnly}{@render actions(iface)}{/if}
            </td>
          </tr>
        {/each}
        {#if !ifaces.length}
          <tr>
            <td colspan="5" class="u-c-muted u-p-22">
              {tr('lanIfacesTab.noLogicalNetworkInterfacesReported', 'No logical network interfaces reported by netifd.')}
            </td>
          </tr>
        {/if}
      </tbody>
    </table>
  </div>
  <div class="mcard-list">
    {#each ifaces as iface (iface.name)}
      <div class="mcard">
        <div class="mcard-h">
          <div>
            <b>{iface.name}</b>
            <div class="hint mono">{protoText(iface)}</div>
          </div>
          <span class="statechip {stateCls(iface)}">{stateText(iface)}</span>
        </div>
        <div class="mcard-meta mono">
          {#if iface.ipv4.length || iface.ipv6.length}
            {#each iface.ipv4 as a, i (i)}<span>{a}</span>{/each}
            {#each iface.ipv6 as a, i (i)}<span class="hint">{a}</span>{/each}
          {:else}
            <span>{tr('lanIfacesTab.noIpAssigned', 'No IP assigned')}</span>
          {/if}
          {#if iface.up}<span><PrivateNumbers text={tr('lanIfacesTab.up', 'Up {v}', { v: formatUptime(iface.uptimeSec) })} /></span>{/if}
        </div>
        {#if !$session.readOnly}
          <div class="mcard-actions">{@render actions(iface)}</div>
        {/if}
      </div>
    {/each}
    {#if !ifaces.length}
      <div class="mcard-empty">{tr('lanIfacesTab.noLogicalNetworkInterfacesReported', 'No logical network interfaces reported by netifd.')}</div>
    {/if}
  </div>
</div>

<Modal
  open={!!stopIfaceTarget}
  title={tr('lan.stopInterface2', 'Stop \'{stopIfaceTarget}\' interface?', { stopIfaceTarget })}
  message={t('iface.stopMgmtNeedsConfirm', { name: stopIfaceTarget })}
  confirmLabel={tr('lan.stopInterface', 'Stop interface')}
  danger={true}
  {busy}
  onConfirm={() => {
    const target = stopIfaceTarget;
    stopIfaceTarget = '';
    void runIfaceAction(target, 'down', true);
  }}
  onCancel={() => {
    stopIfaceTarget = '';
  }}
/>
