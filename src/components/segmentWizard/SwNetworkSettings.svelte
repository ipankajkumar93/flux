<script lang="ts">
  // Segment wizard step 2: VLAN, router address, subnet and DHCP (collapsed; filled in from the purpose).
  import Help from '../Help.svelte';
  import TagInput from '../TagInput.svelte';
  import { DEFAULT_NETMASK, EXAMPLE } from '../../lib/defaults';
  import type { SegmentsSnapshot } from '../../lib/segments';
  import type { Segment } from '../../lib/segmentsModel';
  import { isIpv4, isIpv6 } from '../../lib/validate';

  interface Props {
    form: Segment;
    inventory: SegmentsSnapshot['inventory'];
    /** Open the block (a current-step error is fixed in here). */
    open: boolean;
  }

  let { form = $bindable(), inventory, open }: Props = $props();
</script>

<details class="adv sw-adv" {open}>
  <summary>Network settings (VLAN, IP range, DHCP) · filled in automatically</summary>
  <div style="display:grid;gap:12px;margin-top:10px">
    <div class="sw-field-row">
      {#if inventory.model !== 'none' && !inventory.needsVlanMigration}
        <label class="sw-field">
          <span>
            VLAN Number
            <Help text="Tags wired traffic on ports and AP trunks so networks stay strictly separated (1–4094)." />
          </span>
          <input type="number" min="2" max="4094" bind:value={form.vlanId} />
        </label>
      {:else}
        <div class="top-banner banner-warn" style="margin:0">
          <span>
            {inventory.model === 'none'
              ? 'No switch VLAN hardware detected — creates an isolated Wi-Fi segment.'
              : 'VLAN mode is off — creating a Wi-Fi-only segment.'}
          </span>
        </div>
      {/if}

      <label class="sw-field">
        <span>Router address for this network</span>
        <input type="text" bind:value={form.gatewayIp} placeholder={EXAMPLE.segmentGw} />
      </label>

      <label class="sw-field">
        <span>Subnet mask</span>
        <input type="text" bind:value={form.netmask} placeholder={DEFAULT_NETMASK} />
      </label>
    </div>

    <label class="sw-check">
      <input type="checkbox" bind:checked={form.dhcpEnabled} />
      <div>
        <strong>Automatically assign IP addresses (DHCP server)</strong>
        <div class="muted">Recommended for phones, laptops, smart home gear, and cameras.</div>
      </div>
    </label>

    {#if form.dhcpEnabled}
      <div class="sw-field-row">
        <label class="sw-field">
          <span>Start IP offset</span>
          <input type="number" min="2" max="250" bind:value={form.dhcpStart} />
        </label>
        <label class="sw-field">
          <span>Max devices in pool</span>
          <input type="number" min="1" max="250" bind:value={form.dhcpLimit} />
        </label>
        <label class="sw-field">
          <span>Lease duration</span>
          <input type="text" bind:value={form.dhcpLeasetime} placeholder="12h" />
        </label>
        <div class="sw-field">
          <span>Custom DNS (optional)</span>
          <TagInput
            bind:value={form.dhcpDns}
            sep=","
            placeholder={EXAMPLE.segmentDns}
            validate={(d) => isIpv4(d) || isIpv6(d)}
            compact
          />
        </div>
      </div>
    {/if}
  </div>
</details>
