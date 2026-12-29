<script lang="ts">
  // "Restore from file…" (U-SNAP-MORE): reads a downloaded snapshot in the browser, asks for the
  // passphrase when it is encrypted, and hands the checked snapshot on. Nothing is sent anywhere.
  import { tr } from '../../lib/i18n';
  import { toast } from '../../lib/toast';
  import { errorText } from '../../lib/errors';
  import {
    SNAPSHOT_MAX_BYTES,
    SnapshotFileError,
    readSnapshotFile,
    type ImportedSnapshot
  } from '../../lib/snapshotCopies';
  import Modal from '../Modal.svelte';
  import PasswordInput from '../PasswordInput.svelte';

  let { disabled, onRead }: { disabled: boolean; onRead: (s: ImportedSnapshot, origin: string) => void } = $props();

  const uid = $props.id();
  let input = $state<HTMLInputElement | null>(null);
  let pending = $state<{ name: string; text: string } | null>(null);
  let pass = $state('');
  let passErr = $state('');
  let busy = $state(false);

  async function pick(e: Event) {
    const el = e.currentTarget as HTMLInputElement;
    const file = el.files?.[0];
    el.value = ''; // the same file can be picked again after an error
    if (!file) return;
    if (file.size > SNAPSHOT_MAX_BYTES * 2) {
      toast(tr('firmware.snapBadFile', 'This is not a Flux snapshot file, or it is damaged.'), 'error');
      return;
    }
    const text = await file.text();
    await tryRead(file.name, text, '');
  }

  async function tryRead(name: string, text: string, passphrase: string) {
    busy = true;
    try {
      const snap = await readSnapshotFile(text, passphrase);
      pending = null;
      pass = '';
      passErr = '';
      onRead(snap, name);
    } catch (e) {
      if (e instanceof SnapshotFileError && e.reason === 'passphrase') {
        if (pending) passErr = e.message;
        pending = { name, text };
      } else {
        pending = null;
        toast(errorText(e, tr('firmware.snapBadFile', 'This is not a Flux snapshot file, or it is damaged.')), 'error');
      }
    } finally {
      busy = false;
    }
  }

  function cancel() {
    pending = null;
    pass = '';
    passErr = '';
  }
</script>

<input
  bind:this={input}
  class="sfi-input"
  type="file"
  accept=".json,application/json"
  tabindex="-1"
  aria-hidden="true"
  onchange={pick}
/>
<button class="btn sm" type="button" {disabled} onclick={() => input?.click()}>
  {tr('firmware.importFile', 'Restore from file…')}
</button>

<Modal
  open={pending !== null}
  title={tr('firmware.importPassTitle', 'Encrypted snapshot')}
  message={tr('firmware.snapNeedPass', 'This snapshot is encrypted. Enter its passphrase.')}
  confirmLabel={tr('firmware.importUnlock', 'Unlock')}
  confirmDisabled={!pass}
  {busy}
  onCancel={cancel}
  onConfirm={() => (pending ? tryRead(pending.name, pending.text, pass) : undefined)}
>
  <div class="sfi-pass">
    <label for="{uid}-pass">{tr('firmware.snapPassphrase', 'Passphrase')}</label>
    <PasswordInput id="{uid}-pass" bind:value={pass} placeholder="" autocomplete="off" />
    {#if passErr}<p class="sfi-err" role="alert">{passErr}</p>{/if}
  </div>
</Modal>

<style>
  .sfi-input {
    display: none;
  }
  .sfi-pass {
    display: grid;
    gap: 6px;
    margin-bottom: 12px;
  }
  .sfi-pass label {
    font-weight: 600;
  }
  .sfi-err {
    margin: 0;
    color: var(--crit-text);
    font-size: 13px;
  }
</style>
