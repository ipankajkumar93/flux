<script lang="ts">
  import { tr } from '../lib/i18n';
  import { toasts, dismissToast, type ToastKind } from '../lib/toast';
  import Icon from './Icon.svelte';

  const iconFor: Record<ToastKind, string> = {
    success: 'i-check',
    error: 'i-err',
    warning: 'i-warn',
    info: 'i-info'
  };
</script>

<div class="toasts" aria-live="polite" aria-atomic="false">
  {#each $toasts as t (t.id)}
    <div class="toast toast-{t.kind}" role={t.kind === 'error' ? 'alert' : 'status'}>
      <Icon name={iconFor[t.kind]} size={22} />
      <span class="toast-msg">{t.msg}</span>
      <button type="button" class="toast-x" on:click={() => dismissToast(t.id)} aria-label={tr('toasts.dismissNotification', 'Dismiss notification')}>
        <Icon name="i-x" size={16} />
      </button>
    </div>
  {/each}
</div>
