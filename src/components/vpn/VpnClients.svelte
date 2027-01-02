<script lang="ts">
  import { tr } from '../../lib/i18n';
  import { go } from '../../lib/stores';
  // Outgoing VPN connections (WireGuard / OpenVPN clients) and the add-connection form.
  import { session } from '../../lib/stores';
  import { deleteOvpn, deleteWgClient, setOvpnEnabled, setWgEnabled, type WgSupport } from '../../lib/vpn';
  import { CLIENT_PLACEHOLDER, type VpnClientRow } from '../../lib/vpnView';
  import Icon from '../Icon.svelte';
  import WgKillSwitchCard from './WgKillSwitchCard.svelte';

  interface Props {
    rows: VpnClientRow[];
    /** WireGuard installed and loaded by netifd (HW-33/HW-34). */
    wgSupport: WgSupport;
    busy: boolean;
    cName: string;
    cType: 'ovpn' | 'wg';
    cConfig: string;
    run: (fn: () => Promise<void>, ok: string) => Promise<boolean>;
    onFile: (e: Event) => void;
    onAdd: () => void;
  }
  let {
    wgSupport,
    rows,
    busy,
    cName = $bindable(),
    cType = $bindable(),
    cConfig = $bindable(),
    run,
    onFile,
    onAdd
  }: Props = $props();

  function onToggle(c: VpnClientRow, e: Event & { currentTarget: HTMLInputElement }) {
    const on = e.currentTarget.checked;
    void run(
      () => (c.kind === 'wg' ? setWgEnabled(c.id, on) : setOvpnEnabled(c.id, on)),
      on ? 'Connected' : 'Disconnected'
    );
  }
</script>

{#each rows as c, i (i)}
  <div class="devrow2 u-cursor-default u-max-w-780">
    <span class="ic"><Icon name="i-vpn" size={18} /></span>
    <span class="dn">
      <b>
        {c.name}
        <span class="statechip {c.enabled ? 'st-ok' : 'st-sched'} u-ml-6">
          {c.enabled ? tr('common.connected', 'Connected') : tr('common.off', 'Off')}
        </span>
        {#if c.routeRole === 'active'}
          <span class="statechip st-gw u-ml-6">{tr('vpnClients.routeActive', 'Active route')}</span>
        {:else if c.routeRole === 'standby'}
          <span class="statechip st-sched u-ml-6">{tr('vpnClients.routeStandby', 'Standby')}</span>
        {/if}
      </b><small>{c.sub}</small>
    </span>
    <label class="toggle">
      <input
        type="checkbox"
        checked={c.enabled}
        disabled={$session.readOnly || busy}
        onchange={(e) => onToggle(c, e)}
      /><span class="track"></span><span class="knob"></span>
    </label>
    {#if !$session.readOnly}
      <button
        class="btn sm u-ml-4"
        onclick={() => run(() => (c.kind === 'wg' ? deleteWgClient(c.id) : deleteOvpn(c.id)), 'Removed')}
        disabled={busy}
      >
        <Icon name="i-trash" size={14} />
        {tr('common.remove', 'Remove')}
      </button>
    {/if}
  </div>
{/each}
{#if !$session.readOnly}
  <div class="panel u-max-w-780 u-mt-16">
    <div class="panel-h"><h2>{tr('vpnClients.addAConnection', 'Add a connection')}</h2></div>
    <div class="panel-b">
      <div class="form-row">
        <div class="lbl">{tr('common.name', 'Name')}</div>
        <div class="ctl"><input type="text" bind:value={cName} placeholder={tr('vpnClients.eGOfficeVpn', 'e.g. Office VPN')} /></div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('vpnClients.type', 'Type')}</div>
        <div class="ctl">
          <select bind:value={cType}>
            <option value="ovpn">{tr('vpnClients.openvpnOvpn', 'OpenVPN (.ovpn)')}</option><option value="wg">{tr('vpnClients.wireguardConfig', 'WireGuard config')}</option>
          </select>
          {#if cType === 'wg' && wgSupport === 'missing'}
            <span class="hint wg-missing" role="status">
              {tr('vpnClients.wgNotInstalled', 'WireGuard is not installed on this router.')}
              <button class="btn sm" type="button" onclick={() => go('system-admin', 'software')}>{tr('common.openSoftware', 'Open Software ›')}</button>
            </span>
          {:else if cType === 'wg' && wgSupport === 'needs-restart'}
            <span class="hint wg-missing" role="status">{tr('vpnClients.wgNotLoaded', 'WireGuard is not loaded yet: restart the network service (above).')}</span>
          {/if}
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('vpnClients.config', 'Config')}</div>
        <div class="ctl">
          <label class="btn u-cursor-pointer">
            {tr('vpnClients.importFile', 'Import file')}<input type="file" accept=".ovpn,.conf,.txt" onchange={onFile} class="u-none" />
          </label><span class="hint">{tr('vpnClients.orPasteBelow', 'or paste below')}</span>
        </div>
      </div>
      <textarea bind:value={cConfig} rows="5" aria-label={tr('vpnClients.config', 'Config')} placeholder={CLIENT_PLACEHOLDER[cType]}></textarea>
      <div class="form-actions">
        <button class="btn primary" onclick={onAdd} disabled={busy || (cType === 'wg' && wgSupport !== 'ready')}>{tr('vpnClients.addConnection', 'Add connection')}</button>
      </div>
    </div>
  </div>
{/if}
<WgKillSwitchCard clients={rows.filter((r) => r.kind === 'wg').map((r) => ({ id: r.id, name: r.name }))} />

<style>
  .wg-missing{display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;color:var(--warn-text)}
</style>
