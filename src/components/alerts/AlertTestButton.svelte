<script lang="ts">
  // "Send test" for the Alerts cards: one message to every channel set up, result per channel.
  import { tr } from '../../lib/i18n';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import { sendTestAlert, testResultText } from '../../lib/alerts';

  let { disabled = false }: { disabled?: boolean } = $props();
  let busy = $state(false);

  async function send() {
    busy = true;
    try {
      const r = await sendTestAlert();
      toast(testResultText(r), r.ok ? 'success' : 'error');
    } catch (e) {
      toast(errorText(e, tr('alerts.testFailed', 'Test alert failed')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<button class="btn" type="button" onclick={send} disabled={disabled || busy}>
  {busy ? tr('alerts.sending', 'Sending…') : tr('alerts.sendTest', 'Send test')}
</button>
