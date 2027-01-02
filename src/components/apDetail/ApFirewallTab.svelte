<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacon detail → Firewall tab (Monitored AP): zones, flow offloading and protection features.
  import { untrack } from 'svelte';
  import { loadFirewall, saveDefaults, type FwDefaults, type FwZone } from '../../lib/firewall';
  import { serviceBootState, type ServiceBootState } from '../../lib/services';
  import { loadProtection, setFeature, type Feature } from '../../lib/protection';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { session } from '../../lib/stores';
  import type { UbusClient } from '../../lib/ubus';
  import LoadFailed from '../LoadFailed.svelte';
  import Notice from '../Notice.svelte';
  import Loading from '../Loading.svelte';

  interface Props {
    client: () => UbusClient;
    beaconLabel: string;
    reloadToken: number;
  }

  let { client, beaconLabel, reloadToken }: Props = $props();

  let fwDefaults = $state<FwDefaults | null>(null);
  let fwZones = $state<FwZone[]>([]);

  /** An access-point router often runs without its firewall; its zones then protect nothing. */
  let fwBoot = $state<ServiceBootState>('unknown');
  let protectionFeatures = $state<Feature[]>([]);
  let loadingFw = $state(false);
  let readFailed = $state(false);

  async function loadFirewallTab() {
    loadingFw = true;
    try {
      const c = client();
      const [fw, prot, svc] = await Promise.all([
        loadFirewall(c).catch(() => null),
        loadProtection(c).catch(() => null),
        serviceBootState('firewall', c)
      ]);
      fwBoot = svc;
      fwDefaults = fw?.defaults ?? null;
      fwZones = fw?.zones ?? [];
      protectionFeatures = prot ?? [];
      readFailed = !fw || !prot;
    } finally {
      loadingFw = false;
    }
  }

  async function toggleFwOffload() {
    if (!fwDefaults || $session.readOnly) return;
    try {
      await saveDefaults({ ...fwDefaults, flowOffload: !fwDefaults.flowOffload }, client());
      await loadFirewallTab();
      toast(tr('apFirewallTab.firewallDefaultsUpdated', 'Firewall defaults updated'), 'success');
    } catch (e) {
      toast(errorText(e, tr('apFirewallTab.couldNotUpdateFirewallDefaults', 'Could not update firewall defaults')), 'error');
    }
  }

  async function toggleProtFeature(f: Feature) {
    if ($session.readOnly) return;
    try {
      await setFeature(f, !f.enabled, client());
      await loadFirewallTab();
      toast(`${f.label} ${!f.enabled ? 'enabled' : 'disabled'}`, 'success');
    } catch (e) {
      toast(errorText(e, tr('apFirewallTab.couldNotUpdateProtectionSetting', 'Could not update protection setting')), 'error');
    }
  }

  // Loads when the tab opens, and again whenever the page bumps reloadToken.
  $effect(() => {
    void reloadToken;
    untrack(() => void loadFirewallTab());
  });
</script>

{#if loadingFw}
  <Loading at="ap-firewall" />
{:else}
  {#if fwBoot === 'disabled'}
    <Notice role="status">{tr('apFirewallTab.theFirewallIsTurnedOff', 'The firewall is turned off on {beaconLabel} (it does not start with the router): it works as an access point, so the Gateway\'s firewall protects its devices. The zones and settings below only take effect if the firewall is turned on.', { beaconLabel })}</Notice>
  {/if}
  {#if readFailed}
    <LoadFailed
      message={tr('apFirewallTab.couldNotReadFirewall', 'Could not read all firewall settings of {beaconLabel}.', { beaconLabel })}
      onRetry={() => void loadFirewallTab()}
    />
  {/if}
  {#if fwDefaults}
    <div class="form-row">
      <div class="lbl">{tr('apFirewallTab.softwareFlowOffloading', 'Software Flow Offloading')}<small>{tr('apFirewallTab.fastPathNatBypassesSqm', 'Fast-path NAT (bypasses SQM / Smart Queues)')}</small></div>
      <div class="ctl">
        <label class="toggle">
          <input
            type="checkbox"
            checked={fwDefaults.flowOffload}
            disabled={$session.readOnly}
            onchange={toggleFwOffload}
          />
          <span class="track"></span><span class="knob"></span>
        </label>
      </div>
    </div>
  {/if}
  {#if fwZones.length}
    <div class="form-row u-block">
      <div class="lbl u-mb-8">{tr('apFirewallTab.firewallZones', 'Firewall Zones')}</div>
      <div class="u-ox-auto">
        <table class="clients">
          <thead><tr><th>{tr('apFirewallTab.zone', 'Zone')}</th><th>{tr('apFirewallTab.incoming', 'Incoming')}</th><th>{tr('apFirewallTab.outgoing', 'Outgoing')}</th><th>{tr('apFirewallTab.forward', 'Forward')}</th></tr></thead>
          <tbody>
            {#each fwZones as z (z.id)}
              <tr>
                <td><b>{z.name}</b></td><td class="mono">{z.input}</td><td class="mono">{z.output}</td><td class="mono">
                  {z.forward}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </div>
  {/if}
  {#each protectionFeatures as f (f.id)}
    <div class="form-row">
      <div class="lbl">{f.label}<small>{f.desc}</small></div>
      <div class="ctl">
        {#if !f.installed}
          <span class="hint">{tr('common.notInstalled', 'Not installed')}</span>
        {:else}
          <label class="toggle">
            <input
              type="checkbox"
              checked={f.enabled}
              disabled={$session.readOnly}
              onchange={() => toggleProtFeature(f)}
            />
            <span class="track"></span><span class="knob"></span>
          </label>
        {/if}
      </div>
    </div>
  {/each}
{/if}
