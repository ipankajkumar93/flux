<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Join modal buttons for each step: Adopt / Monitor / Cancel, then the step's own confirm.
  interface Props {
    joinStep: 'choose' | 'adopt' | 'monitor_conflict';
    joining: boolean;
    /** The Monitored AP address is valid and free. */
    monitorIpReady: boolean;
    adoptInvalid: boolean;
    alreadyAp: boolean;
    runMonitorJoin: (bypassConflictCheck: boolean) => Promise<void>;
    runAdoptJoin: () => Promise<void>;
    cancelJoinModal: () => void;
  }

  let {
    joinStep = $bindable(),
    joining,
    monitorIpReady,
    adoptInvalid,
    alreadyAp,
    runMonitorJoin,
    runAdoptJoin,
    cancelJoinModal
  }: Props = $props();
</script>

{#if joinStep === 'choose'}
  <button
    class="btn primary"
    type="button"
    disabled={joining}
    onclick={() => {
      joinStep = 'adopt';
    }}
  >
    {tr('common.adopt', 'Adopt')}
  </button>
  <button class="btn" type="button" disabled={joining} onclick={() => void runMonitorJoin(false)}>
    {joining ? tr('beaconsJoinActions.adding', 'Adding…') : tr('common.monitor', 'Monitor')}
  </button>
  <button class="btn" type="button" disabled={joining} onclick={cancelJoinModal}>{tr('common.cancel', 'Cancel')}</button>
{:else if joinStep === 'monitor_conflict'}
  <button
    class="btn primary"
    type="button"
    disabled={joining || !monitorIpReady}
    onclick={() => void runMonitorJoin(true)}
  >
    {joining ? tr('common.applying', 'Applying…') : tr('beaconsJoinActions.assignIpAddMonitor', 'Assign IP & Add Monitor')}
  </button>
  <button class="btn" type="button" disabled={joining} onclick={cancelJoinModal}>{tr('common.cancel', 'Cancel')}</button>
{:else}
  <button class="btn primary" type="button" disabled={joining || adoptInvalid} onclick={() => void runAdoptJoin()}>
    {joining ? tr('beaconsJoinActions.adding', 'Adding…') : alreadyAp ? tr('beaconsJoinActions.continueWithExisting', 'Continue with existing') : tr('beaconsJoinActions.addToMesh', 'Add to Mesh')}
  </button>
  <button class="btn" type="button" disabled={joining} onclick={cancelJoinModal}>{tr('common.cancel', 'Cancel')}</button>
{/if}
