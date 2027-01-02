<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail → VPN tab (Monitored AP): WireGuard status on the beacon.
  import { untrack } from 'svelte';
  import { loadVpn, setWgEnabled, setOvpnEnabled, type VpnState } from '../../lib/vpn';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';
  import Loading from '../Loading.svelte';

  interface Props {
    client: () => UbusClient;
    reloadToken: number;
  }

  let { client, reloadToken }: Props = $props();

  let vpnState = $state<VpnState | null>(null);
  let loadingVpn = $state(false);

  async function loadVpnTab() {
    loadingVpn = true;
    try {
      vpnState = await loadVpn(client());
    } catch {
      vpnState = null;
    } finally {
      loadingVpn = false;
    }
  }

  // Loads when the tab opens, and again whenever the page bumps reloadToken.
  $effect(() => {
    void reloadToken;
    untrack(() => void loadVpnTab());
  });
</script>

{#if loadingVpn}
  <Loading at="ap-vpn" />
{:else if !vpnState || (!vpnState.wg.length && !vpnState.ovpn.length)}
  <p class="hint">{tr('apVpnTab.noWireguardOrOpenvpnTunnels', 'No WireGuard or OpenVPN tunnels configured on this Monitored AP.')}</p>
{:else}
  {#each vpnState.wg as wg (wg.id)}
    <div class="form-row">
      <div class="lbl">{tr('apVpnTab.wireguard', 'WireGuard ({name})', { name: wg.name })}<small>{wg.role} · {wg.addresses.join(', ') || '—'}</small></div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            checked={!wg.disabled}
            disabled={$session.readOnly}
            onchange={async () => {
              await setWgEnabled(wg.id, wg.disabled, client());
              await loadVpnTab();
            }}
          />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
  {/each}
  {#each vpnState.ovpn as ov (ov.id)}
    <div class="form-row">
      <div class="lbl">{tr('apVpnTab.openvpn', 'OpenVPN ({name})', { name: ov.name })}<small>{ov.role}</small></div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            checked={ov.enabled}
            disabled={$session.readOnly}
            onchange={async () => {
              await setOvpnEnabled(ov.id, !ov.enabled, client());
              await loadVpnTab();
            }}
          />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
  {/each}
{/if}
