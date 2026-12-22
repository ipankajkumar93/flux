<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Segment wizard step 2: wired ports moved into the segment (switch / DSA routers only).
  import SegmentPortMap from '../SegmentPortMap.svelte';
  import type { SegmentsSnapshot } from '../../lib/segments';
  import type { PortMode, Segment } from '../../lib/segmentsModel';
  import { connectedSummary } from '../../lib/segmentWizard';

  interface Props {
    form: Segment;
    snapshot: SegmentsSnapshot;
  }

  let { form = $bindable(), snapshot }: Props = $props();

  const connected = $derived(connectedSummary(snapshot.portDevices));

  function setPort(port: string, mode: PortMode) {
    form.ports = { ...form.ports, [port]: mode };
  }
</script>

<section class="sw-section" aria-labelledby="sw-ports-h">
  <div class="sw-wifi-head">
    <div>
      <strong id="sw-ports-h">{tr('swPortsSection.wiredPorts', 'Wired ports')}</strong>
      <div class="muted">
        {tr('swPortsSection.optionalPlugDevicesForThis', 'Optional: plug devices for this network into these ports. Moving a port takes the devices on it off the Main LAN; if your computer is one of them you lose access until the change rolls back automatically (60 s).')}
      </div>
    </div>
  </div>
  {#if snapshot.inventory.needsVlanMigration}
    <div class="top-banner banner-warn" style="margin:0">
      <span>{tr('swPortsSection.enableVlanModeOnThe', 'Enable VLAN Mode on the Segments page first to assign wired ports, or continue for Wi-Fi only.')}</span>
    </div>
  {:else}
    <SegmentPortMap
      mode="picker"
      inventory={snapshot.inventory}
      segments={snapshot.segments}
      portStates={snapshot.portStates}
      selectedPorts={form.ports}
      editingSlug={form.slug}
      mgmtVlanId={snapshot.mgmtVlanId}
      mgmtUntaggedPorts={snapshot.mgmtUntaggedPorts}
      onChangePort={setPort}
    />
    {#if connected.length}
      <p class="muted" style="margin:8px 0 0;font-size:12px">
        {tr('swPortsSection.connectedNow', 'Connected now: {v}', { v: connected.join(' · ') })}
      </p>
    {/if}
  {/if}
</section>
