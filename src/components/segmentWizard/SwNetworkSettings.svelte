<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Segment wizard step 2: VLAN, router address, subnet and DHCP (collapsed; filled in from the purpose).
  import Help from '../Help.svelte';
  import TagInput from '../TagInput.svelte';
  import { DEFAULT_NETMASK, EXAMPLE } from '../../lib/defaults';
  import { LEASE_PRESETS } from '../../lib/lanView';
  import type { SegmentsSnapshot } from '../../lib/segments';
  import type { Segment } from '../../lib/segmentsModel';
  import { isIpv4 } from '../../lib/validate';
  import Notice from '../Notice.svelte';

  interface Props {
    form: Segment;
    inventory: SegmentsSnapshot['inventory'];
    /** Open the block (a current-step error is fixed in here). */
    open: boolean;
  }

  let { form = $bindable(), inventory, open }: Props = $props();
  let isOpen = $state(false);
  $effect(() => {
    // Open automatically when a validation error is inside, without snapping shut once it is fixed.
    if (open) isOpen = true;
  });
</script>

<details class="adv sw-adv" bind:open={isOpen}>
  <summary>{tr('swNetworkSettings.networkSettingsVlanIpRange', 'Network settings (VLAN, IP range, DHCP) · filled in automatically')}</summary>
  <div class="u-grid u-gap-12 u-mt-10">
    <div class="sw-field-row">
      {#if inventory.model !== 'none' && !inventory.needsVlanMigration}
        <label class="sw-field">
          <span>
            {tr('swNetworkSettings.vlanNumber', 'VLAN Number')}
            <Help text={tr('swNetworkSettings.tagsWiredTrafficOnPorts', 'Tags wired traffic on ports and AP trunks so networks stay strictly separated (1–4094).')} />
          </span>
          <input type="number" min="2" max="4094" bind:value={form.vlanId} aria-label={tr('swNetworkSettings.vlanNumber', 'VLAN Number')} />
        </label>
      {:else}
        <Notice class="u-m-0">
          {inventory.model === 'none'
            ? tr('swNetworkSettings.noSwitchVlanHardwareDetected', 'No switch VLAN hardware detected — creates an isolated Wi-Fi segment.')
            : tr('swNetworkSettings.vlanModeIsOffCreating', 'VLAN mode is off — creating a Wi-Fi-only segment.')}
        </Notice>
      {/if}

      <label class="sw-field">
        <span>{tr('swNetworkSettings.routerAddressForThisNetwork', 'Router address for this network')}</span>
        <input type="text" bind:value={form.gatewayIp} placeholder={EXAMPLE.segmentGw} />
      </label>

      <label class="sw-field">
        <span>{tr('common.subnetMask', 'Subnet mask')}</span>
        <input type="text" bind:value={form.netmask} placeholder={DEFAULT_NETMASK} />
      </label>
    </div>

    <label class="sw-check">
      <input type="checkbox" bind:checked={form.dhcpEnabled} />
      <div>
        <strong>{tr('swNetworkSettings.automaticallyAssignIpAddressesDhcp', 'Automatically assign IP addresses (DHCP server)')}</strong>
        <div class="muted">{tr('swNetworkSettings.recommendedForPhonesLaptopsSmart', 'Recommended for phones, laptops, smart home gear, and cameras.')}</div>
      </div>
    </label>

    {#if form.dhcpEnabled}
      <div class="sw-field-row">
        <label class="sw-field">
          <span>{tr('swNetworkSettings.startIpOffset', 'Start IP offset')}</span>
          <input type="number" data-private-always min="2" max="250" bind:value={form.dhcpStart} />
        </label>
        <label class="sw-field">
          <span>{tr('swNetworkSettings.maxDevicesInPool', 'Max devices in pool')}</span>
          <input type="number" data-private-always min="1" max="250" bind:value={form.dhcpLimit} />
        </label>
        <label class="sw-field">
          <span>{tr('swNetworkSettings.leaseDuration', 'Lease duration')}</span>
          <select bind:value={form.dhcpLeasetime}>
            {#each LEASE_PRESETS as p (p.value)}<option value={p.value}>{p.label}</option>{/each}
            {#if !LEASE_PRESETS.some((p) => p.value === form.dhcpLeasetime)}<option value={form.dhcpLeasetime}>{form.dhcpLeasetime}</option>{/if}
          </select>
        </label>
        <div class="sw-field">
          <span>{tr('swNetworkSettings.customDnsOptional', 'Custom DNS (optional)')}</span>
          <TagInput
            bind:value={form.dhcpDns}
            sep=","
            placeholder={EXAMPLE.segmentDns}
            validate={isIpv4}
            rejectInvalid
            invalidMsg={tr('swNetworkSettings.invalidDnsIpv4', 'Enter valid IPv4 DNS addresses only.')}
            compact
          />
        </div>
      </div>
    {/if}
  </div>
</details>
