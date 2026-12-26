<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Which router keeps the selected device's limits, why they cannot be changed, and limits left on a router
  // that no longer forwards it.
  import type { deviceGate } from '../../lib/fleetControls';
  import { session } from '../../lib/stores';
  import LimitsNote from '../LimitsNote.svelte';

  interface Props {
    gate: ReturnType<typeof deviceGate>;
    /** The limits are kept on a Beacon / on this router. */
    onNode: boolean;
    self: boolean;
    ownerName: string;
    strays: { ip: string; name: string }[];
    busy: boolean;
    onSignIn: (ip: string) => void;
    onRemoveStray: (ip: string) => void;
  }
  let { gate, onNode, self, ownerName, strays, busy, onSignIn, onRemoveStray }: Props = $props();
  const signInIp = $derived(gate.ok ? '' : (gate.signInIp ?? ''));
</script>

{#if !gate.ok}
  <LimitsNote warn>
    {gate.reason}
    {#snippet action()}
      {#if signInIp && !$session.readOnly}
        <button class="btn sm" type="button" onclick={() => onSignIn(signInIp)} disabled={busy}>
          {tr('parentalControls.signInTo', 'Sign in to {selOwnerName}', { selOwnerName: ownerName })}
        </button>
      {/if}
    {/snippet}
  </LimitsNote>
{:else if onNode}
  <LimitsNote role="note">
    {tr('parentalControls.limitsForThisDeviceAre', 'Limits for this device are kept on')} <b>{ownerName}</b>{tr(
      'parentalControls.thatRouterGivesItIts',
      ': that router gives it its own network, so the Gateway cannot tell it apart from other devices there.'
    )}
  </LimitsNote>
{/if}
{#each strays as stray (stray.ip)}
  <LimitsNote>
    {tr('parentalControls.thisDeviceAlsoHasLimits', 'This device also has limits on')} <b>{stray.name}</b>
    {tr(
      'parentalControls.thatNoLongerApplyBecause',
      'that no longer apply, because it now connects through {selOwnerName}.',
      { selOwnerName: self ? tr('parentalPlace.thisRouter', 'this router') : ownerName }
    )}
    {#snippet action()}
      {#if !$session.readOnly}
        <button class="btn sm" type="button" onclick={() => onRemoveStray(stray.ip)} disabled={busy}>
          {tr('parentalControls.removeThem', 'Remove them')}
        </button>
      {/if}
    {/snippet}
  </LimitsNote>
{/each}
