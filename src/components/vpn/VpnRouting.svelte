<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Per-device VPN routing (pbr): install hint, policies, add-rule bar.
  import type { NetInterfaceStatus } from '../../lib/lan';
  import type { Client } from '../../lib/net';
  import { go, session } from '../../lib/stores';
  import { deletePbrPolicy, type PbrPolicy, type WgIface } from '../../lib/vpn';
  import Icon from '../Icon.svelte';

  interface Props {
    pbrInstalled: boolean;
    policies: PbrPolicy[];
    clients: Client[];
    clientWg: WgIface[];
    otherIfaces: NetInterfaceStatus[];
    pbrSrc: string;
    pbrIf: string;
    busy: boolean;
    run: (fn: () => Promise<void>, ok: string) => Promise<boolean>;
    onSave: () => void;
  }
  let {
    pbrInstalled,
    policies,
    clients,
    clientWg,
    otherIfaces,
    pbrSrc = $bindable(),
    pbrIf = $bindable(),
    busy,
    run,
    onSave
  }: Props = $props();
</script>

{#if !pbrInstalled}
  <div class="panel" style="max-width:780px">
    <div class="panel-b">
      <p style="margin:0 0 8px"><b>{tr('vpnRouting.perDeviceVpnRoutingVpn', 'Per-Device VPN Routing (VPN Director)')}</b></p>
      <p class="hint" style="margin:0 0 14px">
        {tr('common.installThe', 'Install the')} <span class="mono">{tr('vpnRouting.pbr', 'pbr')}</span> {tr('vpnRouting.packageToChooseWhichDevices', 'package to choose which devices route through a VPN tunnel vs. your direct ISP connection.')}
      </p>
      <button class="btn primary" onclick={() => go('software')}>{tr('vpnRouting.openSoftwareToInstallPbr', 'Open Software to install pbr ›')}</button>
    </div>
  </div>
{:else}
  <div class="panel" style="max-width:780px">
    <div class="panel-h">
      <h2>{tr('vpnRouting.deviceRoutingPolicies', 'Device Routing Policies')}</h2>
      <span class="sub">{tr('vpnRouting.pbr', 'pbr')}</span>
    </div>
    <div class="panel-b">
      {#each policies as p, i (i)}
        <div class="devrow2" style="cursor:default">
          <span class="ic"><Icon name="i-vpn" size={18} /></span>
          <span class="dn"><b>{p.name}</b><small class="mono">{p.srcAddr} → {p.iface}</small></span>
          {#if !$session.readOnly}<button
              class="btn sm ghost"
              onclick={() => run(() => deletePbrPolicy(p.id), 'Removed')}
            >
              {tr('common.remove', 'Remove')}
            </button>{/if}
        </div>
      {/each}
      {#if !$session.readOnly}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
          <select bind:value={pbrSrc} aria-label={tr('vpnRouting.deviceToRoute', 'Device to route')} style="flex:1 1 160px;min-width:0">
            <option value="">{tr('vpnRouting.chooseDevice', 'Choose device…')}</option>{#each clients as c, i (i)}<option value={c.ip}>
                {c.name} ({c.ip})
              </option>{/each}
          </select>
          <input
            type="text"
            class="mono"
            bind:value={pbrSrc}
            aria-label={tr('vpnRouting.deviceIpAddress', 'Device IP address')}
            placeholder={tr('vpnRouting.orIp1921681', 'or IP (192.168.1.50)')}
            style="flex:1 1 140px;min-width:0"
          />
          <select bind:value={pbrIf} aria-label={tr('vpnRouting.routeThrough', 'Route through')} style="flex:1 1 150px;min-width:0">
            <option value="wan">{tr('vpnRouting.directIspWan', 'Direct ISP (wan)')}</option>
            {#each clientWg as w, i (i)}<option value={w.name}>{tr('vpnRouting.vpn', 'VPN: {name}', { name: w.name })}</option>{/each}
            {#each otherIfaces as iface, i (i)}<option value={iface.name}>
                {iface.name} ({iface.proto || tr('vpnRouting.interface', 'interface')})
              </option>{/each}
          </select>
          <button class="btn primary" onclick={onSave} disabled={busy}>{tr('vpnRouting.addRule', 'Add rule')}</button>
        </div>
      {/if}
    </div>
  </div>
{/if}
