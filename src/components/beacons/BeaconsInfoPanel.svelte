<script lang="ts">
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
      <h2>Add another router</h2>
      <span class="sub">extend coverage</span>
    </div>
    <div class="panel-b"><div class="skel" style="height:108px"></div></div>
  </div>
{:else if kind === 'not-installed'}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>Add another router</h2>
      <span class="sub">extend coverage</span>
    </div>
    <div class="panel-b">
      <p style="margin:0 0 6px"><b>Mesh isn't set up on this router yet.</b></p>
      <p class="hint" style="margin:0 0 14px">
        Install the Flux Mesh backend (<span class="mono">apk add flux-full flux-mesh</span>) to add satellite routers
        or join an existing mesh.
      </p>
      <button class="btn primary" type="button" onclick={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
    </div>
  </div>
{:else}
  <div class="panel" style="margin-bottom:16px">
    <div class="panel-h">
      <h2>{isMonitoredAgent ? 'Joined to network' : 'Joined to mesh'}</h2>
      <span class="sub">{isMonitoredAgent ? 'Monitored AP' : 'Adopted AP'}</span>
    </div>
    <div class="panel-b">
      <MeshMembershipBanner
        onLeft={() => {
          void load(true);
        }}
      />
      {#if isMonitoredAgent}
        <p style="margin:0 0 6px"><b>This router is already part of a network.</b></p>
        <p class="hint" style="margin:0">
          The Gateway monitors this router; it keeps its own Wi-Fi and settings. To leave the network, press Leave next
          to the Gateway below.
        </p>
      {:else}
        <p style="margin:0 0 6px"><b>This router is already part of a mesh network.</b></p>
        <p class="hint" style="margin:0 0 14px">
          Manage roaming settings, inspect mesh routers, or leave this mesh from Mesh Wi-Fi.
        </p>
        <button class="btn primary" type="button" onclick={() => go('hub-wifi', 'mesh')}>Open Mesh Wi-Fi ›</button>
      {/if}
    </div>
  </div>
{/if}
