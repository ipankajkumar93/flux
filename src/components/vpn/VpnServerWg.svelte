<script lang="ts">
  // WireGuard server: create wizard, each server interface with its peers, add-device form.
  import { WG_DEFAULT_PEER_IP } from '../../lib/defaults';
  import { session } from '../../lib/stores';
  import { deletePeer, setWgEnabled, type WgIface } from '../../lib/vpn';
  import { peerSummary } from '../../lib/vpnView';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import TagInput from '../TagInput.svelte';

  interface Props {
    serverWg: WgIface[];
    busy: boolean;
    srvSubnet: string;
    srvPort: string;
    addingFor: string;
    pName: string;
    pKey: string;
    pIp: string;
    run: (fn: () => Promise<void>, ok: string) => Promise<boolean>;
    onCreate: () => void;
    onStartAdd: (w: WgIface) => void;
    onAddPeer: (w: WgIface) => void;
  }
  let {
    serverWg,
    busy,
    srvSubnet = $bindable(),
    srvPort = $bindable(),
    addingFor = $bindable(),
    pName = $bindable(),
    pKey = $bindable(),
    pIp = $bindable(),
    run,
    onCreate,
    onStartAdd,
    onAddPeer
  }: Props = $props();
</script>

{#if !serverWg.length && !$session.readOnly}
  <div class="panel" style="max-width:780px">
    <div class="panel-h"><h2>Create WireGuard Server</h2></div>
    <div class="panel-b">
      <p class="hint" style="margin:0 0 12px">
        Sets up a private <span class="mono">wg0</span> tunnel, generates keys in your browser, and opens the UDP port on
        the firewall.
      </p>
      <div class="form-row">
        <div class="lbl">VPN Subnet</div>
        <div class="ctl"><input type="text" class="mono" bind:value={srvSubnet} /></div>
      </div>
      <div class="form-row">
        <div class="lbl">Listen port (UDP)</div>
        <div class="ctl"><input type="text" class="mono" bind:value={srvPort} style="width:110px" /></div>
      </div>
      <div class="form-actions">
        <button class="btn primary" onclick={onCreate} disabled={busy}>
          {busy ? 'Creating…' : 'Create WireGuard server'}
        </button>
      </div>
    </div>
  </div>
{/if}
{#each serverWg as w, wi (wi)}
  <div class="panel" style="max-width:780px;margin-bottom:16px">
    <div class="panel-h">
      <h2>{w.name}</h2>
      <span class="statechip {w.disabled ? 'st-paused' : 'st-ok'}">{w.disabled ? 'Disabled' : 'Active'}</span>
      <span class="sub">{w.addresses.join(', ') || 'no address'} · udp/{w.listenPort || '?'}</span>
    </div>
    <div class="panel-b">
      <div class="form-row">
        <div class="lbl">Enabled</div>
        <div class="ctl">
          <label class="toggle">
            <input
              type="checkbox"
              checked={!w.disabled}
              disabled={$session.readOnly}
              onchange={(e) => run(() => setWgEnabled(w.id, e.currentTarget.checked), 'Saved')}
            /><span class="track"></span><span class="knob"></span>
          </label>
        </div>
      </div>
      {#each w.peers as p, pi (pi)}
        <div class="devrow2" style="cursor:default">
          <span class="ic"><Icon name="d-phone" size={18} /></span>
          <span class="dn">
            <b>{p.description || 'Device'}</b>
            <small>{peerSummary(p)}</small>
          </span>
          {#if !$session.readOnly}
            <button class="btn sm" onclick={() => run(() => deletePeer(p.id), 'Removed')} disabled={busy}>
              Remove
            </button>
          {/if}
        </div>
      {/each}
      {#if !w.peers.length}<p class="hint" style="padding:4px 0">No devices yet.</p>{/if}
      {#if addingFor === w.id}
        <div style="border-top:1px solid var(--line-soft);margin-top:12px;padding-top:14px">
          <div class="form-row">
            <div class="lbl">Device name</div>
            <div class="ctl"><input type="text" bind:value={pName} placeholder="My phone" /></div>
          </div>
          <div class="form-row">
            <div class="lbl">
              Client public key<Help
                text="Auto-generated in your browser so we can build a ready-to-scan QR code, or paste your own."
              />
            </div>
            <div class="ctl">
              <input type="text" class="mono" bind:value={pKey} style="width:min(360px,100%);min-width:0" />
            </div>
          </div>
          <div class="form-row">
            <div class="lbl">
              Allowed address<Help text="One or more IPv4/IPv6 CIDR subnets routed to this device." />
            </div>
            <div class="ctl"><TagInput bind:value={pIp} sep=", " placeholder={WG_DEFAULT_PEER_IP} /></div>
          </div>
          <div class="form-actions">
            <button class="btn" onclick={() => (addingFor = '')}>Cancel</button><button
              class="btn primary"
              onclick={() => onAddPeer(w)}
              disabled={busy}
            >
              Add device &amp; get QR
            </button>
          </div>
        </div>
      {:else if !$session.readOnly}
        <div class="form-actions">
          <button class="btn primary" onclick={() => onStartAdd(w)}>+ Add device</button>
        </div>
      {/if}
    </div>
  </div>
{/each}
