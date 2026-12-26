<script lang="ts">
  import { tr } from '../lib/i18n';
  // A read that failed: say so and offer Retry, instead of an empty area that looks like "nothing here".
  interface Props {
    message: string;
    busy?: boolean;
    onRetry: () => void;
  }
  let { message, busy = false, onRetry }: Props = $props();
</script>

<div class="load-failed" role="alert">
  <p>{message}</p>
  <button class="btn" type="button" disabled={busy} onclick={onRetry}>{tr('common.retry', 'Retry')}</button>
</div>

<style>
  .load-failed {
    display: grid;
    justify-items: center;
    gap: 14px;
    padding: 28px 16px;
    text-align: center;
  }
  p {
    margin: 0;
    color: var(--crit-text);
    overflow-wrap: anywhere;
  }
</style>
