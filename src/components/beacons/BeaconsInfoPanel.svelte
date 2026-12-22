<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacons: the top card while loading, when flux-mesh is missing, and on an Adopted/Monitored AP.
  import MeshMembershipBanner from '../MeshMembershipBanner.svelte';
  import { go } from '../../lib/stores';

  interface Props {
    kind: 'loading' | 'not-installed' | 'agent';
    isMonitoredAgent: boolean;
    load: (forceRefresh?: boolean, silent?: boolean) => Promise<void>;
  }

  let { kind, isMonitoredAgent, load }: Props = $props();
</script>

{#if kind === 'loading'}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>{tr('common.addAnotherRouter', 'Add another router')}</h2>
      <span class="sub">{tr('common.extendCoverage', 'extend coverage')}</span>
    </div>
    <div class="panel-b"><div class="skel" style="height:108px"></div></div>
  </div>
{:else if kind === 'not-installed'}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>{tr('common.addAnotherRouter', 'Add another router')}</h2>
      <span class="sub">{tr('common.extendCoverage', 'extend coverage')}</span>
    </div>
    <div class="panel-b">
      <p style="margin:0 0 6px"><b>{tr('beaconsInfoPanel.meshIsnTSetUp', 'Mesh isn\'t set up on this router yet.')}</b></p>
      <p class="hint" style="margin:0 0 14px">
        {tr('beaconsInfoPanel.installTheFluxMeshBackend', 'Install the Flux Mesh backend (')}<span class="mono">{tr('beaconsInfoPanel.apkAddFluxFullFlux', 'apk add flux-full flux-mesh')}</span>{tr('beaconsInfoPanel.toAddSatelliteRoutersOr', ') to add satellite routers or join an existing mesh.')}
      </p>
      <button class="btn primary" type="button" onclick={() => go('hub-wifi', 'mesh')}>{tr('beaconsInfoPanel.openMeshWiFi', 'Open Mesh Wi-Fi ›')}</button>
    </div>
  </div>
{:else}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>{isMonitoredAgent ? tr('beaconsInfoPanel.joinedToNetwork', 'Joined to network') : tr('beaconsInfoPanel.joinedToMesh', 'Joined to mesh')}</h2>
      <span class="sub">{isMonitoredAgent ? tr('common.monitoredAp', 'Monitored AP') : tr('common.adoptedAp', 'Adopted AP')}</span>
    </div>
    <div class="panel-b">
      <MeshMembershipBanner
        onLeft={() => {
          void load(true);
        }}
      />
      {#if isMonitoredAgent}
        <p style="margin:0 0 6px"><b>{tr('beaconsInfoPanel.thisRouterIsAlreadyPart2', 'This router is already part of a network.')}</b></p>
        <p class="hint" style="margin:0">
          {tr('beaconsInfoPanel.theGatewayMonitorsThisRouter', 'The Gateway monitors this router; it keeps its own Wi-Fi and settings. To leave the network, press Leave next to the Gateway below.')}
        </p>
      {:else}
        <p style="margin:0 0 6px"><b>{tr('beaconsInfoPanel.thisRouterIsAlreadyPart', 'This router is already part of a mesh network.')}</b></p>
        <p class="hint" style="margin:0 0 14px">
          {tr('beaconsInfoPanel.manageRoamingSettingsInspectMesh', 'Manage roaming settings, inspect mesh routers, or leave this mesh from Mesh Wi-Fi.')}
        </p>
        <button class="btn primary" type="button" onclick={() => go('hub-wifi', 'mesh')}>{tr('beaconsInfoPanel.openMeshWiFi', 'Open Mesh Wi-Fi ›')}</button>
      {/if}
    </div>
  </div>
{/if}
