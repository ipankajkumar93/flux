<script lang="ts">
  // Outgoing VPN connections (WireGuard / OpenVPN clients) and the add-connection form.
  import { session } from '../../lib/stores';
  import { deleteOvpn, deleteWgClient, setOvpnEnabled, setWgEnabled } from '../../lib/vpn';
  import { CLIENT_PLACEHOLDER, type VpnClientRow } from '../../lib/vpnView';
  import Icon from '../Icon.svelte';

  interface Props {
    rows: VpnClientRow[];
    busy: boolean;
    cName: string;
    cType: 'ovpn' | 'wg';
    cConfig: string;
    run: (fn: () => Promise<void>, ok: string) => Promise<boolean>;
    onFile: (e: Event) => void;
    onAdd: () => void;
  }
  let {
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
  <div class="devrow2" style="cursor:default;max-width:780px">
    <span class="ic"><Icon name="i-vpn" size={18} /></span>
    <span class="dn">
      <b>
        {c.name}
        <span class="statechip {c.enabled ? 'st-ok' : 'st-sched'}" style="margin-left:6px">
          {c.enabled ? 'Connected' : 'Off'}
        </span>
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
        class="btn sm"
        style="margin-left:4px"
        onclick={() => run(() => (c.kind === 'wg' ? deleteWgClient(c.id) : deleteOvpn(c.id)), 'Removed')}
        disabled={busy}
      >
        Remove
      </button>
    {/if}
  </div>
{/each}
{#if !$session.readOnly}
  <div class="panel" style="max-width:780px;margin-top:16px">
    <div class="panel-h"><h2>Add a connection</h2></div>
    <div class="panel-b">
      <div class="form-row">
        <div class="lbl">Name</div>
        <div class="ctl"><input type="text" bind:value={cName} placeholder="e.g. Office VPN" /></div>
      </div>
      <div class="form-row">
        <div class="lbl">Type</div>
        <div class="ctl">
          <select bind:value={cType}>
            <option value="ovpn">OpenVPN (.ovpn)</option><option value="wg">WireGuard config</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <div class="lbl">Config</div>
        <div class="ctl">
          <label class="btn" style="cursor:pointer">
            Import file<input type="file" accept=".ovpn,.conf,.txt" onchange={onFile} style="display:none" />
          </label><span class="hint">or paste below</span>
        </div>
      </div>
      <textarea bind:value={cConfig} rows="5" placeholder={CLIENT_PLACEHOLDER[cType]}></textarea>
      <div class="form-actions">
        <button class="btn primary" onclick={onAdd} disabled={busy}>Add connection</button>
      </div>
    </div>
  </div>
{/if}
