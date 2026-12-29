<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Per-device VPN routing (pbr): install hint, policies, add-rule bar.
  import type { NetInterfaceStatus } from '../../lib/lan';
  import type { Client } from '../../lib/net';
  import { go, session } from '../../lib/stores';
  import { deletePbrPolicy, type PbrPolicy, type WgIface } from '../../lib/vpn';
  import Icon from '../Icon.svelte';
  import PbrOffNotice from './PbrOffNotice.svelte';

  interface Props {
    pbrInstalled: boolean;
    /** HW-47: pbr's own switch; off = rules are saved but do nothing. */
    pbrEnabled: boolean;
    pbrUplink: string;
    /** HW-47: interfaces holding the default route now; listed first as "Direct ISP". */
    uplinks: string[];
    onTurnOn: () => Promise<void>;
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
    pbrEnabled,
    pbrUplink,
    uplinks,
    onTurnOn,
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
  <div class="panel u-max-w-780">
    <div class="panel-b">
      <p class="u-m-0-0-8"><b>{tr('vpnRouting.perDeviceVpnRoutingVpn', 'Per-Device VPN Routing (VPN Director)')}</b></p>
      <p class="hint u-m-0-0-14">
        {tr('common.installThe', 'Install the')} <span class="mono">{tr('vpnRouting.pbr', 'pbr')}</span> {tr('vpnRouting.packageToChooseWhichDevices', 'package to choose which devices route through a VPN tunnel vs. your direct ISP connection.')}
      </p>
      <button class="btn primary" onclick={() => go('software')}>{tr('vpnRouting.openSoftwareToInstallPbr', 'Open Software to install pbr ›')}</button>
    </div>
  </div>
{:else}
  {#if !pbrEnabled}<PbrOffNotice {pbrUplink} {uplinks} {busy} {onTurnOn} />{/if}
  <div class="panel u-max-w-780">
    <div class="panel-h">
      <h2>{tr('vpnRouting.deviceRoutingPolicies', 'Device Routing Policies')}</h2>
      <span class="sub">{tr('vpnRouting.pbr', 'pbr')}</span>
    </div>
    <div class="panel-b">
      {#each policies as p, i (i)}
        <div class="devrow2 u-cursor-default">
          <span class="ic"><Icon name="i-route" size={18} /></span>
          <span class="dn"><b>{p.name}</b><small class="mono">{p.srcAddr} → {p.iface}</small></span>
          {#if !$session.readOnly}<button
              class="btn sm ghost"
              onclick={() => run(() => deletePbrPolicy(p.id), 'Removed')}
            >
              <Icon name="i-trash" size={14} />
              {tr('common.remove', 'Remove')}
            </button>{/if}
        </div>
      {/each}
      {#if !$session.readOnly}
        <div class="u-flex u-gap-8 u-flex-wrap u-mt-12">
          <select bind:value={pbrSrc} aria-label={tr('vpnRouting.deviceToRoute', 'Device to route')} class="u-flex-1-1-160 u-min-w-0">
            <option value="">{tr('vpnRouting.chooseDevice', 'Choose device…')}</option>{#each clients as c, i (i)}<option value={c.ip}>
                {c.name} ({c.ip})
              </option>{/each}
          </select>
          <input
            type="text"
            class="mono u-flex-1-1-140 u-min-w-0"
            bind:value={pbrSrc}
            aria-label={tr('vpnRouting.deviceIpAddress', 'Device IP address')}
            placeholder={tr('vpnRouting.orIp1921681', 'or IP (192.168.1.50)')}
          />
          <select bind:value={pbrIf} aria-label={tr('vpnRouting.routeThrough', 'Route through')} class="u-flex-1-1-150 u-min-w-0">
            {#each uplinks as u (u)}<option value={u}>{tr('vpnRouting.directIsp', 'Direct ISP ({name})', { name: u })}</option>{/each}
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
