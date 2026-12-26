<script lang="ts">
  import { tr } from '../../lib/i18n';
  // Lists what the chosen fixes change on each router; nothing is written before this is confirmed.
  import { fixChangeSummary, type AuditFinding } from '../../lib/audit';
  import { fixPlanDanger } from '../../lib/configHealthView';
  import Modal from '../Modal.svelte';

  interface Props {
    /** Null: closed. */
    plan: AuditFinding[] | null;
    busy: boolean;
    onConfirm: () => void;
    onCancel: () => void;
  }
  let { plan, busy, onConfirm, onCancel }: Props = $props();
</script>

<Modal
  open={plan !== null}
  title={`Apply ${plan?.length ?? 0} fix${plan?.length === 1 ? '' : 'es'}?`}
  confirmLabel={tr('configHealth.applyFixes', 'Apply fixes')}
  danger={fixPlanDanger(plan)}
  {busy}
  {onConfirm}
  {onCancel}
>
  <p class="hint u-m-0-0-10">
    {tr(
      'configHealth.theseChangesWillBeWritten',
      'These changes will be written to your routers. Rules removed or Wi-Fi keys changed can disconnect devices until they are updated.'
    )}
  </p>
  <ul class="u-m-0 u-pl-18 u-grid u-gap-6 u-max-h-50vh u-overflow-auto">
    {#each plan ?? [] as f (f.id)}
      <li><b>{f.routerName}</b>: {f.title} <span class="hint">{fixChangeSummary(f)}</span></li>
    {/each}
  </ul>
</Modal>
