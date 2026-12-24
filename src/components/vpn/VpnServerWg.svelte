<script lang="ts">
  import { tr } from '../../lib/i18n';
  // WireGuard server: create wizard, each server interface with its peers, add-device form.
  import { WG_DEFAULT_PEER_IP } from '../../lib/defaults';
  import { session } from '../../lib/stores';
  import { WG_PACKAGE, deletePeer, setWgEnabled, type WgIface, type WgSupport } from '../../lib/vpn';
  import { peerSummary, wgIfaceState } from '../../lib/vpnView';
  import NotInstalled from '../NotInstalled.svelte';
  import Help from '../Help.svelte';
  import Icon from '../Icon.svelte';
  import TagInput from '../TagInput.svelte';

  interface Props {
    serverWg: WgIface[];
    /** WireGuard installed and loaded by netifd (HW-33/HW-34). */
    wgSupport: WgSupport;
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
    onRemoveServer: (w: WgIface) => void;
  }
  let {
    serverWg,
    wgSupport,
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
    onAddPeer,
    onRemoveServer
  }: Props = $props();
</script>

{#if !serverWg.length && wgSupport === 'missing'}
  <NotInstalled
    feature={tr('vpn.wireguard', 'WireGuard')}
    pkg={WG_PACKAGE}
    then={tr('vpnServerWg.thenComeBackToCreate', 'then come back here to create the server.')}
  />
{:else if !serverWg.length && wgSupport === 'ready' && !$session.readOnly}
  <div class="panel" style="max-width:780px">
    <div class="panel-h"><h2>{tr('vpnServerWg.createWireguardServer2', 'Create WireGuard Server')}</h2></div>
    <div class="panel-b">
      <p class="hint" style="margin:0 0 12px">
        {tr('vpnServerWg.setsUpAPrivate', 'Sets up a private')} <span class="mono">{tr('vpnServerWg.wg0', 'wg0')}</span> {tr('vpnServerWg.tunnelGeneratesKeysInYour', 'tunnel, generates keys in your browser, and opens the UDP port on the firewall.')}
      </p>
      <div class="form-row">
        <div class="lbl">{tr('vpnServerWg.vpnSubnet', 'VPN Subnet')}</div>
        <div class="ctl"><input type="text" class="mono" bind:value={srvSubnet} /></div>
      </div>
      <div class="form-row">
        <div class="lbl">{tr('vpnServerWg.listenPortUdp', 'Listen port (UDP)')}</div>
        <div class="ctl"><input type="text" class="mono" bind:value={srvPort} style="width:110px" /></div>
      </div>
      <div class="form-actions">
        <button class="btn primary" onclick={onCreate} disabled={busy}>
          {busy ? tr('common.creating', 'Creating…') : tr('vpnServerWg.createWireguardServer', 'Create WireGuard server')}
        </button>
      </div>
    </div>
  </div>
{/if}
{#each serverWg as w, wi (wi)}
  {@const st = wgIfaceState(w, wgSupport)}
  <div class="panel" style="max-width:780px;margin-bottom:16px">
    <div class="panel-h">
      <h2>{w.name}</h2>
      <span class="statechip {st.cls}">{st.label}</span>
      <span class="sub">{tr('vpnServerWg.udp', '{v} · udp/{v2}', { v: w.addresses.join(', ') || 'no address', v2: w.listenPort || '?' })}</span>
    </div>
    <div class="panel-b">
      {#if st.reason}<p class="hint wg-reason" role="status">{st.reason}</p>{/if}
      <div class="form-row">
        <div class="lbl">{tr('vpnServerWg.enabled', 'Enabled')}</div>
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
            <b>{p.description || tr('common.device', 'Device')}</b>
            <small>{peerSummary(p)}</small>
          </span>
          {#if !$session.readOnly}
            <button class="btn sm" onclick={() => run(() => deletePeer(p.id), 'Removed')} disabled={busy}>
              {tr('common.remove', 'Remove')}
            </button>
          {/if}
        </div>
      {/each}
      {#if !w.peers.length}<p class="hint" style="padding:4px 0">{tr('vpnServerWg.noDevicesYet', 'No devices yet.')}</p>{/if}
      {#if addingFor === w.id}
        <div style="border-top:1px solid var(--line-soft);margin-top:12px;padding-top:14px">
          <div class="form-row">
            <div class="lbl">{tr('common.deviceName', 'Device name')}</div>
            <div class="ctl"><input type="text" bind:value={pName} placeholder={tr('vpnServerWg.myPhone', 'My phone')} /></div>
          </div>
          <div class="form-row">
            <div class="lbl">
              {tr('vpnServerWg.clientPublicKey', 'Client public key')}<Help
                text={tr('vpnServerWg.autoGeneratedInYourBrowser', 'Auto-generated in your browser so we can build a ready-to-scan QR code, or paste your own.')}
              />
            </div>
            <div class="ctl">
              <input type="text" class="mono" bind:value={pKey} style="width:min(360px,100%);min-width:0" />
            </div>
          </div>
          <div class="form-row">
            <div class="lbl">
              {tr('vpnServerWg.allowedAddress', 'Allowed address')}<Help text={tr('vpnServerWg.oneOrMoreIpv4Ipv6', 'One or more IPv4/IPv6 CIDR subnets routed to this device.')} />
            </div>
            <div class="ctl"><TagInput bind:value={pIp} sep=", " placeholder={WG_DEFAULT_PEER_IP} /></div>
          </div>
          <div class="form-actions">
            <button class="btn" onclick={() => (addingFor = '')}>{tr('common.cancel', 'Cancel')}</button><button
              class="btn primary"
              onclick={() => onAddPeer(w)}
              disabled={busy}
            >
              {tr('vpnServerWg.addDeviceGetQr', 'Add device & get QR')}
            </button>
          </div>
        </div>
      {:else if !$session.readOnly}
        <div class="form-actions">
          <button class="btn danger" onclick={() => onRemoveServer(w)} disabled={busy}>{tr('vpnServerWg.removeServer', 'Remove server')}</button>
          {#if wgSupport === 'ready'}<button class="btn primary" onclick={() => onStartAdd(w)}>{tr('vpnServerWg.addDevice', '+ Add device')}</button>{/if}
        </div>
      {/if}
    </div>
  </div>
{/each}

<style>
  .wg-reason{margin:0 0 12px;color:var(--warn-text)}
</style>
