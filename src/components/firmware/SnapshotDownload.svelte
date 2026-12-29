<script lang="ts">
  // Download one snapshot. A plain file shows Wi-Fi passwords and keys to anyone who gets it, so it needs
  // a passphrase (encrypted in the browser) or an explicit "without a passphrase".
  import { tr } from '../../lib/i18n';
  import { errorText } from '../../lib/errors';
  import { toast } from '../../lib/toast';
  import { encryptSnapshot, getSnapshot, triggerJsonDownload } from '../../lib/snapshots';
  import Modal from '../Modal.svelte';
  import PasswordInput from '../PasswordInput.svelte';

  let { id, onDone }: { id: string | null; onDone: () => void } = $props();

  const uid = $props.id();
  let pass = $state('');
  let pass2 = $state('');
  let plain = $state(false);
  let busy = $state(false);

  const passMismatch = $derived(!plain && pass2 !== '' && pass2 !== pass);
  const ready = $derived(plain || (pass !== '' && pass2 === pass));

  function close() {
    pass = '';
    pass2 = '';
    plain = false;
    onDone();
  }

  async function download() {
    if (!id || !ready) return;
    busy = true;
    try {
      const raw = JSON.stringify(await getSnapshot(id), null, 2);
      if (plain) {
        triggerJsonDownload(`flux-snapshot-${id}.json`, raw);
        toast(tr('firmware.snapDownloaded', 'Snapshot downloaded'), 'success');
      } else {
        const sealed = await encryptSnapshot(raw, pass);
        triggerJsonDownload(`flux-snapshot-${id}.enc.json`, JSON.stringify(sealed, null, 2));
        toast(tr('firmware.snapDownloadedEnc', 'Encrypted snapshot downloaded'), 'success');
      }
      close();
    } catch (e) {
      toast(errorText(e, tr('firmware.snapDownloadFailed', 'Could not download snapshot')), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  open={id !== null}
  title={tr('firmware.snapDlTitle', 'Download snapshot')}
  message={tr(
    'firmware.snapDlMsg',
    'The file holds your Wi-Fi passwords, VPN keys and other secrets. Set a passphrase to encrypt it. You need the passphrase to restore the file.'
  )}
  confirmLabel={plain ? tr('firmware.snapPlainOk', 'Download anyway') : tr('firmware.snapDlEnc', 'Download encrypted')}
  confirmDisabled={!ready}
  danger={plain}
  {busy}
  onCancel={close}
  onConfirm={download}
>
  <div class="sd-form">
    {#if !plain}
      <label for="{uid}-pass">{tr('firmware.snapPassphrase', 'Passphrase')}</label>
      <PasswordInput id="{uid}-pass" bind:value={pass} policy={false} autocomplete="new-password" placeholder="" />
      <label for="{uid}-pass2">{tr('firmware.snapPassAgain', 'Repeat passphrase')}</label>
      <PasswordInput id="{uid}-pass2" bind:value={pass2} policy={false} autocomplete="new-password" placeholder="" />
      {#if passMismatch}
        <span class="sd-bad" role="alert">
          {tr('firmware.snapPassMismatch', 'The two passphrases do not match.')}
        </span>
      {/if}
    {/if}
    <label class="sd-plain">
      <input type="checkbox" bind:checked={plain} disabled={busy} />
      <span>
        {tr('firmware.snapPlain', 'Download without a passphrase')}
        <small>{tr('firmware.snapPlainHint', 'Anyone who gets the file can read these secrets.')}</small>
      </span>
    </label>
  </div>
</Modal>

<style>
  .sd-form {
    display: grid;
    gap: 6px;
  }
  .sd-form > label:not(.sd-plain) {
    font-size: 13.5px;
    font-weight: 600;
  }
  .sd-form > label[for$='-pass2'] {
    margin-top: 8px;
  }
  .sd-bad {
    color: var(--crit-text);
    font-size: 12.5px;
  }
  .sd-plain {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    margin-top: 8px;
    font-size: 14px;
    cursor: pointer;
  }
  .sd-plain input {
    flex: 0 0 auto;
  }
  .sd-plain small {
    display: block;
    color: var(--muted);
    font-size: 12.5px;
  }
</style>
