<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Beacons this browser is not signed in to: devices they route themselves are missing from the list.
  import type { FleetBeaconNode } from '../../lib/fleet';
  import { nodeNameOf } from '../../lib/nodeNames';
  import { session } from '../../lib/stores';
  import LimitsNote from '../LimitsNote.svelte';

  interface Props {
    nodes: FleetBeaconNode[];
    busy: boolean;
    onSignIn: (ip: string) => void;
  }
  let { nodes, busy, onSignIn }: Props = $props();
</script>

{#if nodes.length}
  <div class="u-mb-14">
    <LimitsNote warn flush>
      {tr('parentalControls.notSignedInTo', 'Not signed in to')}
      <b>{nodes.map((n) => $nodeNameOf(n.ip, n.name)).join(', ')}</b>{tr(
        'parentalControls.devicesOnTheirNetworks',
        '. Devices on a network of their own there, and limits kept there, are not shown until you sign in.'
      )}
      {#snippet action()}
        {#if !$session.readOnly}
          <span class="pc-signins">
            {#each nodes as n (n.ip)}
              <button class="btn sm" type="button" onclick={() => onSignIn(n.ip)} disabled={busy}>
                {tr('parentalControls.signInTo2', 'Sign in to {v}', { v: $nodeNameOf(n.ip, n.name) })}
              </button>
            {/each}
          </span>
        {/if}
      {/snippet}
    </LimitsNote>
  </div>
{/if}

<style>
  .pc-signins {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
