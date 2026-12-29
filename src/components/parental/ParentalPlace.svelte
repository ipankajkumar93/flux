<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Which router keeps the selected device's limits, why they cannot be changed, and limits left on a router
  // that no longer forwards it.
  import type { deviceGate } from '../../lib/fleetControls';
  import { session } from '../../lib/stores';
  import ApSignInNote from '../ApSignInNote.svelte';
  import Notice from '../Notice.svelte';
  import Icon from '../Icon.svelte';

  interface Props {
    gate: ReturnType<typeof deviceGate>;
    /** The limits are kept on a Beacon / on this router. */
    onNode: boolean;
    self: boolean;
    ownerName: string;
    strays: { ip: string; name: string }[];
    busy: boolean;
    onSignedIn: () => unknown;
    onRemoveStray: (ip: string) => void;
  }
  let { gate, onNode, self, ownerName, strays, busy, onSignedIn, onRemoveStray }: Props = $props();
  const signInIp = $derived(gate.ok ? '' : (gate.signInIp ?? ''));
</script>

{#if signInIp}
  <div class="u-mt-12">
    <ApSignInNote nodes={[{ ip: signInIp, name: ownerName }]} disabled={busy} {onSignedIn}>
      {tr(
        'parentalControls.signInToChange',
        'It gives this device its internet and keeps its limits. Sign in to change them.'
      )}
    </ApSignInNote>
  </div>
{:else if !gate.ok}
  <Notice class="u-mt-12">{gate.reason}</Notice>
{:else if onNode}
  <Notice tone="info" role="note" class="u-mt-12">
    {tr('parentalControls.limitsForThisDeviceAre', 'Limits for this device are kept on')} <b>{ownerName}</b>{tr(
      'parentalControls.thatRouterGivesItIts',
      ': that router gives it its own network, so the Gateway cannot tell it apart from other devices there.'
    )}
  </Notice>
{/if}
{#each strays as stray (stray.ip)}
  <Notice class="u-mt-12">
    {tr('parentalControls.thisDeviceAlsoHasLimits', 'This device also has limits on')} <b>{stray.name}</b>
    {tr(
      'parentalControls.thatNoLongerApplyBecause',
      'that no longer apply, because it now connects through {selOwnerName}.',
      { selOwnerName: self ? tr('parentalPlace.thisRouter', 'this router') : ownerName }
    )}
    {#snippet action()}
      {#if !$session.readOnly}
        <button class="btn sm" type="button" onclick={() => onRemoveStray(stray.ip)} disabled={busy}>
          <Icon name="i-trash" size={14} />
          {tr('parentalControls.removeThem', 'Remove them')}
        </button>
      {/if}
    {/snippet}
  </Notice>
{/each}
